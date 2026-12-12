import crypto from 'node:crypto';
import { runWithApprovalScope } from '@/lib/amazon';
import { readLiveConfig } from '@/lib/amazon/ads-sync';
import { amazonReportScope } from '@/lib/db/amazon-settings-db';
import { runWithRequestUser } from '@/lib/auth/session';
import { type AuthUser, getAuthUserById } from '@/lib/db/auth-db';
import {
  getEffectivePatrolConfig,
  listEnabledPatrolUserIds,
  recordPatrolRun,
  updatePatrolConfig,
} from '@/lib/db/patrol-db';
import { type PersistedSession, upsertSessionToDb } from '@/lib/db/sessions-db';
import { ingestPatrolReportToKb } from '@/lib/rag/service';
import { executePatrolHarnessBriefing, getShanghaiNow, patrolScope } from './patrol-briefing';
import { scanStoreAnomalies } from './rule-scanner';
import type { PatrolAnomaly, PatrolRunRecord } from './types';
import { sendPatrolWebhookNotification } from './webhook-notifier';

/**
 * 主动巡检混合执行引擎（Hybrid Proactive Agent）
 * 阶段 1：确定性规则扫描（0 Token）
 * 阶段 2：命中异常（或手动强制早报）时，调用 ./patrol-briefing 生成只读早报
 * 阶段 3：若配置了企微/飞书/钉钉 Webhook，自动推送告警与会话直达链接
 */
export async function runProactivePatrolForUser(params: {
  user: AuthUser;
  trigger: 'cron' | 'manual';
  forceBriefing?: boolean;
}): Promise<{
  run: PatrolRunRecord;
  anomalies: PatrolAnomaly[];
  sessionId: string | null;
}> {
  const { user, trigger, forceBriefing = false } = params;
  const config = await getEffectivePatrolConfig(user.workspaceUserId);
  const { dateStr, shortLabel } = getShanghaiNow();
  const runId = `patrol-run-${crypto.randomUUID()}`;

  try {
    // 同一次巡检固定初始店铺，防止规则扫描与模型复核之间切站后串用两份数据。
    const { approvalScope, liveConfig } = await readLiveConfig(user.workspaceUserId, user.role);
    return await runWithRequestUser(user, () => runWithApprovalScope(approvalScope, async () => {
      let scan;
      try {
        scan = await scanStoreAnomalies({
          userId: user.workspaceUserId,
          role: user.role,
          rules: config.rules,
        });
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        if (/fetch failed|ECONNRESET|ETIMEDOUT|UND_ERR/i.test(msg)) {
          await new Promise((r) => setTimeout(r, 600));
          scan = await scanStoreAnomalies({
            userId: user.workspaceUserId,
            role: user.role,
            rules: config.rules,
          });
        } else {
          throw firstErr;
        }
      }

      const anomalies = scan.anomalies;
      const coverage = scan.coverageNotes.length > 0;
      const scanSummary = patrolScope(scan);
      const live = user.role !== 'demo' && scan.connectorMode === 'live';
      const status = anomalies.length > 0 ? 'anomalies_found' : coverage ? 'incomplete' : 'healthy';

      if (anomalies.length === 0 && !forceBriefing) {
        const summary = coverage ? scanSummary : `${scanSummary}库存、广告和搜索词均未触发预警。`;
        const run: PatrolRunRecord = {
          id: runId,
          userId: user.id,
          trigger,
          status,
          anomalyCount: 0,
          sessionId: null,
          webhookSent: false,
          webhookError: null,
          summary,
          createdAt: Date.now(),
        };
        await recordPatrolRun(run);
        await updatePatrolConfig(user.workspaceUserId, {
          lastRunAt: run.createdAt,
          ...(trigger === 'cron' ? { lastRunDate: dateStr } : {}),
        });
        return { run, anomalies: [], sessionId: null };
      }

      const briefing = await executePatrolHarnessBriefing({
        user,
        preferredModelId: config.modelId,
        scan,
      });

      const reportName = briefing.reportKind === 'model' ? '诊断早报' : '规则报告';
      const sessionId = `patrol-${crypto.randomUUID()}`;
      const sessionTitle =
        anomalies.length > 0
          ? `🛰️ 异常巡检(${anomalies.length}) · ${shortLabel}`
          : `🛰️ 每日早报 · ${shortLabel}`;

      const persisted: PersistedSession = {
        id: sessionId,
        title: sessionTitle,
        modelId: briefing.model.id,
        updatedAt: Date.now(),
        messages: [briefing.userMsg, briefing.assistantMsg],
        traces: briefing.traces,
        checkpoints: [
          {
            id: `cp-patrol-${Date.now()}`,
            label: '巡检早报初始状态',
            createdAt: Date.now(),
            messages: [briefing.userMsg, briefing.assistantMsg],
            traces: briefing.traces,
            artifact: null,
            totalTokens: briefing.totalTokens,
          },
        ],
        artifact: null,
        pendingApprovalBatch: null,
        totalTokens: briefing.totalTokens,
      };

      await upsertSessionToDb(user.id, persisted);

      // 仅将覆盖完整的实店分析归档，模拟剧情、降级和缺失数据不作为历史证据。
      if (live && !coverage && briefing.reportKind === 'model') {
        try {
          await ingestPatrolReportToKb({
            userId: user.workspaceUserId,
            reportScope: amazonReportScope(liveConfig),
            runId,
            dateLabel: `${dateStr} ${shortLabel.split(' ')[1] || ''}`.trim(),
            anomalies,
            reportMarkdown: briefing.assistantMsg.content,
            creds: {
              chatBaseUrl: briefing.model.baseUrl,
              chatApiKey: briefing.model.mode === 'llm' ? briefing.model.apiKey : undefined,
              chatModel: briefing.model.modelName,
            },
          });
        } catch {
          // 归档失败不影响早检通知和会话落盘
        }
      }

      let webhookSent = false;
      let webhookError: string | null = null;
      if (live && config.webhookUrl && anomalies.length > 0) {
        const baseUrl = config.appBaseUrl.replace(/\/+$/, '');
        const sessionUrl = `${baseUrl}/?session=${encodeURIComponent(sessionId)}`;

        try {
          await sendPatrolWebhookNotification({
            channel: config.webhookChannel,
            webhookUrl: config.webhookUrl,
            webhookSecret: config.webhookSecret || undefined,
            title: `🛰️ SellBino 店铺异常巡检告警（${anomalies.length} 项）`,
            summary: `${scanSummary}发现 ${anomalies.length} 项异常，已生成${reportName}。`,
            anomalies,
            sessionUrl,
          });
          webhookSent = true;
        } catch (err) {
          webhookError = err instanceof Error ? err.message : String(err);
        }
      }

      const summary =
        anomalies.length > 0
          ? `${scanSummary}发现 ${anomalies.length} 项异常，已生成${reportName}「${sessionTitle}」${
              webhookSent ? '，群机器人已接收' : webhookError ? '，群通知未确认送达' : ''
            }。`
          : `${scanSummary}已生成${reportName}。`;

      const run: PatrolRunRecord = {
        id: runId,
        userId: user.id,
        trigger,
        status,
        anomalyCount: anomalies.length,
        sessionId,
        webhookSent,
        webhookError,
        summary,
        createdAt: Date.now(),
      };

      await recordPatrolRun(run);
      await updatePatrolConfig(user.workspaceUserId, {
        lastRunAt: run.createdAt,
        ...(trigger === 'cron' ? { lastRunDate: dateStr } : {}),
      });

      return { run, anomalies, sessionId };
    }));
  } catch (err) {
    const baseMsg = err instanceof Error ? err.message : String(err);
    const causeObj =
      err && typeof err === 'object' && 'cause' in err
        ? (err as { cause?: { code?: string; message?: string } }).cause
        : undefined;
    const causeText = causeObj?.code || causeObj?.message || '';
    const msg =
      baseMsg === 'fetch failed'
        ? `网络请求失败${causeText ? ` (${causeText})` : ''}，请检查本地代理或 Amazon/LLM 接口连通性`
        : causeText && !baseMsg.includes(causeText)
          ? `${baseMsg} (${causeText})`
          : baseMsg;
    const run: PatrolRunRecord = {
      id: runId,
      userId: user.id,
      trigger,
      status: 'error',
      anomalyCount: 0,
      sessionId: null,
      webhookSent: false,
      webhookError: null,
      summary: `巡检执行异常：${msg}`,
      createdAt: Date.now(),
    };
    await recordPatrolRun(run);
    return { run, anomalies: [], sessionId: null };
  }
}

export interface PatrolTickReport {
  checked: number;
  triggered: number;
  skipped: number;
  details: Array<{ userId: string; status: string; note?: string }>;
}

/** 无状态定时巡检推进器（接入 /api/cron/sync-reports） */
export async function runScheduledPatrolTick(): Promise<PatrolTickReport> {
  const userIds = await listEnabledPatrolUserIds();
  const { dateStr, timeStr } = getShanghaiNow();
  const report: PatrolTickReport = {
    checked: userIds.length,
    triggered: 0,
    skipped: 0,
    details: [],
  };

  for (const userId of userIds) {
    const config = await getEffectivePatrolConfig(userId);
    if (!config.enabled) {
      report.skipped += 1;
      report.details.push({ userId, status: 'skipped', note: 'disabled' });
      continue;
    }
    if (config.lastRunDate === dateStr) {
      report.skipped += 1;
      report.details.push({ userId, status: 'skipped', note: `already_ran_${dateStr}` });
      continue;
    }
    if (timeStr < config.scheduleTime) {
      report.skipped += 1;
      report.details.push({
        userId,
        status: 'skipped',
        note: `waiting_${config.scheduleTime}_now_${timeStr}`,
      });
      continue;
    }

    const user = await getAuthUserById(userId);
    if (!user || user.role === 'demo') {
      report.skipped += 1;
      report.details.push({ userId, status: 'skipped', note: 'user_not_found' });
      continue;
    }

    const res = await runProactivePatrolForUser({ user, trigger: 'cron' });
    report.triggered += 1;
    report.details.push({
      userId,
      status: res.run.status,
      note: `anomalies=${res.run.anomalyCount}, webhook=${res.run.webhookSent}`,
    });
  }

  return report;
}
