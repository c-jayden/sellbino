import crypto from 'node:crypto';
import { runWithRequestUser } from '@/lib/auth/session';
import { AuthUser, getAuthUserById } from '@/lib/db/auth-db';
import { getMaskedModelRegistry, resolveModelForExecution } from '@/lib/db/models-db';
import {
  getEffectivePatrolConfig,
  listEnabledPatrolUserIds,
  recordPatrolRun,
  updatePatrolConfig,
} from '@/lib/db/patrol-db';
import { PersistedSession, upsertSessionToDb } from '@/lib/db/sessions-db';
import { runAgentHarness } from '@/lib/harness/engine';
import { ingestPatrolReportToKb } from '@/lib/rag/service';
import {
  HarnessMessage,
  HarnessRequestPayload,
  HarnessStreamEvent,
  PendingApprovalBatch,
  SandboxArtifact,
  ToolCallRecord,
  TraceStep,
} from '@/lib/harness/protocol';
import { scanStoreAnomalies } from './rule-scanner';
import { PatrolAnomaly, PatrolRunRecord } from './types';
import { sendPatrolWebhookNotification } from './webhook-notifier';

/** 获取上海时区当前日期与时间（YYYY-MM-DD / HH:mm） */
function getShanghaiNow(): { dateStr: string; timeStr: string; shortLabel: string } {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  const hh = get('hour') === '24' ? '00' : get('hour');
  const mm = get('minute');
  return {
    dateStr: `${y}-${m}-${d}`,
    timeStr: `${hh}:${mm}`,
    shortLabel: `${m}/${d} ${hh}:${mm}`,
  };
}

function buildPatrolPrompt(anomalies: PatrolAnomaly[], skuCount: number): string {
  const list = anomalies
    .map(
      (a, idx) =>
        `${idx + 1}. [${a.severity === 'critical' ? '严重' : '警告'}] ${a.title}\n   详情：${a.detail}`
    )
    .join('\n');

  return [
    `【系统主动巡检触发】确定性规则引擎刚完成全店 ${skuCount} 个 SKU 扫描，共发现 ${anomalies.length} 项异常：`,
    list,
    '',
    '请你作为店铺老板身边懂行、说话利索的资深亚马逊运营搭档完成以下动作：',
    '1. 用大白话 + 精确数据给出「今日异常巡检早报」：先用一句话点透全店整体健康度，再按轻重缓急列出最该盯的库存与广告问题（顺手把 ACOS/TACOS 翻译成老板一眼秒懂的盈亏体感，少说冷冰冰的免责套话）。',
    '2. 针对最紧急的 1~2 项高耗广告或断货风险，严格遵守温和调价（单次 10%~20%）与防断货梯度控速原则（优先降预算/降竞价而非轻率暂停），调用对应工具发起人工审批请求（由护栏挂起等待人工确认，严禁越权）。',
    '3. 在结尾给出 2~3 条今天立刻能动手的排查建议。',
  ].join('\n');
}

async function pickPatrolModel(user: AuthUser, preferredModelId?: string) {
  if (preferredModelId) {
    return resolveModelForExecution(user.workspaceUserId, user.role, preferredModelId);
  }
  const masked = await getMaskedModelRegistry(user.workspaceUserId, user.role);
  const firstReadyLlm = masked.models.find((m) => m.mode === 'llm' && m.hasApiKey);
  if (firstReadyLlm) {
    return resolveModelForExecution(user.workspaceUserId, user.role, firstReadyLlm.id);
  }
  return resolveModelForExecution(user.workspaceUserId, user.role);
}

/**
 * 主动巡检混合执行引擎（Hybrid Proactive Agent）
 * 阶段 1：确定性规则扫描（0 Token）
 * 阶段 2：命中异常（或手动强制早报）时，唤醒 Harness 引擎生成早报会话与 HITL 审批卡片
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
  const runId = `patrol-run-${crypto.randomUUID().slice(0, 8)}`;

  try {
    return await runWithRequestUser(user, async () => {
      // 阶段 1：零 Token 确定性规则扫描（遇到瞬时网络抖动 fetch failed 自动重试 1 次）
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

      if (anomalies.length === 0 && !forceBriefing) {
        const summary = `已扫描 ${scan.skuCount} 个 SKU，库存、ACOS、ROAS 与搜索词均在健康阈值内，无需唤醒 LLM（节省 Token）。`;
        const run: PatrolRunRecord = {
          id: runId,
          userId: user.id,
          trigger,
          status: 'healthy',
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

      // 阶段 2：唤醒 Harness 引擎生成早报会话与审批建议
      const model = await pickPatrolModel(user, config.modelId);
      const prompt =
        anomalies.length > 0
          ? buildPatrolPrompt(anomalies, scan.skuCount)
          : `【系统主动巡检触发】已扫描全店 ${scan.skuCount} 个 SKU，当前未触发任何异常阈值。请简明生成一份今日健康经营早报，总结核心表现并给出 2 条增长建议。`;

      const now = Date.now();
      const userMsg: HarnessMessage = {
        id: `msg-patrol-user-${now}`,
        role: 'user',
        content: prompt,
        createdAt: now,
      };

      let assistantText = '';
      const toolCalls: ToolCallRecord[] = [];
      const traces: TraceStep[] = [];
      let artifact: SandboxArtifact | null = null;
      let pendingApprovalBatch: PendingApprovalBatch | null = null;
      let totalTokens = 0;
      let followups: string[] | undefined;

      const emit = (event: HarnessStreamEvent) => {
        switch (event.type) {
          case 'thought':
            traces.push({
              id: `tr-thought-${event.stepIndex}-${traces.length}`,
              stepIndex: event.stepIndex,
              type: 'thought',
              title: event.title,
              detail: event.content,
              timestamp: Date.now(),
              status: 'success',
            });
            break;
          case 'tool_start':
            toolCalls.push(event.call);
            traces.push({
              id: `tr-tool-${event.call.callId}`,
              stepIndex: event.stepIndex,
              type: 'tool_call',
              title: `调用工具 ${event.call.toolName}`,
              detail: JSON.stringify(event.call.args),
              timestamp: Date.now(),
              status: 'running',
            });
            break;
          case 'tool_result': {
            const idx = toolCalls.findIndex((c) => c.callId === event.callId);
            if (idx >= 0) {
              toolCalls[idx] = {
                ...toolCalls[idx],
                status: 'completed',
                result: event.result,
                durationMs: event.durationMs,
                uiComponent: event.uiComponent,
              };
            }
            const tIdx = traces.findIndex((t) => t.id === `tr-tool-${event.callId}`);
            if (tIdx >= 0) {
              traces[tIdx] = { ...traces[tIdx], status: 'success' };
            }
            break;
          }
          case 'approvals_required':
            pendingApprovalBatch = event.batch;
            for (const ap of event.batch.approvals) {
              const idx = toolCalls.findIndex((c) => c.callId === ap.callId);
              if (idx >= 0) {
                toolCalls[idx] = { ...toolCalls[idx], status: 'awaiting_approval' };
              }
            }
            traces.push({
              id: `tr-approval-${event.stepIndex}-${traces.length}`,
              stepIndex: event.stepIndex,
              type: 'approval',
              title: `护栏挂起 ${event.batch.approvals.length} 项高危审批`,
              detail: event.batch.approvals.map((a) => a.title).join('；'),
              timestamp: Date.now(),
              status: 'paused',
            });
            break;
          case 'text_delta':
            assistantText += event.delta;
            break;
          case 'sandbox_artifact':
            artifact = event.artifact;
            break;
          case 'token_usage':
            totalTokens = event.totalTokens;
            break;
          case 'guardrail_triggered':
            traces.push({
              id: `tr-guard-${traces.length}`,
              stepIndex: traces.length + 1,
              type: 'guardrail',
              title: `护栏拦截：${event.code}`,
              detail: event.reason,
              timestamp: Date.now(),
              status: 'warning',
            });
            break;
          case 'run_completed':
            if (event.finalMessage && !assistantText) {
              assistantText = event.finalMessage;
            }
            totalTokens = event.totalTokens || totalTokens;
            followups = event.followups;
            traces.push({
              id: `tr-done-${traces.length}`,
              stepIndex: traces.length + 1,
              type: 'final_answer',
              title: '主动巡检早报生成完成',
              timestamp: Date.now(),
              tokensUsed: totalTokens,
              status: 'success',
            });
            break;
          case 'error':
            assistantText = assistantText
              ? `${assistantText}\n\n⚠️ ${event.message}`
              : `⚠️ ${event.message}`;
            break;
        }
      };

      const harnessPayload: HarnessRequestPayload = {
        prompt,
        history: [],
        config: {
          modelId: model.id,
          mode: model.mode,
          maxSteps: model.maxSteps,
          tokenBudget: model.tokenBudget,
          apiKey: model.apiKey,
          baseUrl: model.baseUrl,
          model: model.modelName,
        },
      };

      await runAgentHarness(harnessPayload, emit);

      const assistantMsg: HarnessMessage = {
        id: `msg-patrol-ai-${Date.now()}`,
        role: 'assistant',
        content:
          assistantText.trim() ||
          `已完成全店异常扫描，共发现 ${anomalies.length} 项异常，请查看上方工具卡片与审批建议。`,
        createdAt: Date.now(),
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        followups,
      };

      const sessionId = `patrol-${Date.now()}`;
      const sessionTitle =
        anomalies.length > 0
          ? `🛰️ 异常巡检(${anomalies.length}) · ${shortLabel}`
          : `🛰️ 每日早报 · ${shortLabel}`;

      const persisted: PersistedSession = {
        id: sessionId,
        title: sessionTitle,
        modelId: model.id,
        updatedAt: Date.now(),
        messages: [userMsg, assistantMsg],
        traces,
        checkpoints: [
          {
            id: `cp-patrol-${Date.now()}`,
            label: '巡检早报初始状态',
            createdAt: Date.now(),
            messages: [userMsg, assistantMsg],
            traces,
            artifact,
            totalTokens,
          },
        ],
        artifact,
        pendingApprovalBatch,
        totalTokens,
      };

      await upsertSessionToDb(user.id, persisted);

      // 自动将本次早检异常与 AI 诊断复盘沉淀到 RAG 知识库（非阻塞兜底）
      if (user.role !== 'demo') {
        try {
          await ingestPatrolReportToKb({
            userId: user.workspaceUserId,
            runId,
            dateLabel: `${dateStr} ${shortLabel.split(' ')[1] || ''}`.trim(),
            anomalies,
            reportMarkdown: assistantMsg.content,
            creds: {
              chatBaseUrl: model.baseUrl,
              chatApiKey: model.mode === 'llm' ? model.apiKey : undefined,
              chatModel: model.modelName,
            },
          });
        } catch {
          // 归档失败不影响早检通知和会话落盘
        }
      }

      // 阶段 3：外部 Webhook 推送（仅存在异常且已配置 Webhook 时发送）
      let webhookSent = false;
      let webhookError: string | null = null;
      if (config.webhookUrl && anomalies.length > 0) {
        const baseUrl = config.appBaseUrl.replace(/\/+$/, '');
        const sessionUrl = `${baseUrl}/?session=${encodeURIComponent(sessionId)}`;
        const approvalCount =
          (pendingApprovalBatch as PendingApprovalBatch | null)?.approvals?.length ?? 0;

        try {
          await sendPatrolWebhookNotification({
            channel: config.webhookChannel,
            webhookUrl: config.webhookUrl,
            webhookSecret: config.webhookSecret || undefined,
            title: `🛰️ SellBino 店铺异常巡检告警（${anomalies.length} 项）`,
            summary: `全店扫描 ${scan.skuCount} 个 SKU，发现 ${anomalies.length} 项需关注异常，AI 运营助理已生成诊断早报会话。`,
            anomalies,
            sessionUrl,
            pendingApprovalCount: approvalCount,
          });
          webhookSent = true;
        } catch (err) {
          webhookError = err instanceof Error ? err.message : String(err);
        }
      }

      const summary =
        anomalies.length > 0
          ? `发现 ${anomalies.length} 项异常，已生成早报会话「${sessionTitle}」${
              webhookSent ? '并推送至外部通知群' : ''
            }。`
          : `全店健康（0 异常），已按手动要求生成经营早报会话。`;

      const run: PatrolRunRecord = {
        id: runId,
        userId: user.id,
        trigger,
        status: anomalies.length > 0 ? 'anomalies_found' : 'healthy',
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
    });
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

/**
 * 无状态定时巡检推进器（接入 /api/cron/sync-reports）
 * 每次 Cron Tick 检查所有启用了主动巡检的主账号：
 * - 若上海时间已到达/超过设定 scheduleTime 且今天尚未巡检过（lastRunDate !== today），自动执行一次混合巡检。
 */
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
