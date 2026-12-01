import crypto from 'node:crypto';
import { extractApprovalTargetKey } from '@/lib/db/approval-executions-db';
import {
  claimDecisionOutcomeRemediation,
  type DecisionOutcomeEvaluation,
  type DecisionOutcomeRecord,
} from '@/lib/db/decision-outcomes-db';
import { getEffectivePatrolConfig } from '@/lib/db/patrol-db';
import { type PersistedSession, upsertSessionToDb } from '@/lib/db/sessions-db';
import type {
  HarnessMessage,
  PendingApproval,
  PendingApprovalBatch,
  TraceStep,
} from '@/lib/harness/protocol';
import { saveSuspendedRun } from '@/lib/harness/suspend-store';
import type { PatrolAnomaly } from '@/lib/patrol/types';
import { sendPatrolWebhookNotification } from '@/lib/patrol/webhook-notifier';

export interface RemediationTriggerResult {
  triggered: boolean;
  sessionId: string | null;
  webhookSent: boolean;
  hasRollbackProposal: boolean;
}

/**
 * 为可逆广告变更构造待人工审批的回滚提案（严禁自动执行，必须经由 HITL 审批卡片确认）：
 * - 调价/调预算且基线存有 beforeBid / beforeDailyBudget → 建议恢复至变更前竞价/预算；
 * - 暂停广告（pause）→ 建议重新启用（enable）。
 */
function buildOptionalRollbackProposal(
  decision: DecisionOutcomeRecord
): { approval: PendingApproval; toolArgs: Record<string, unknown> } | null {
  if (decision.toolName !== 'mutate_ad_campaign' || !decision.campaignId) {
    return null;
  }

  const callId = `rollback-${decision.decisionId}-${crypto.randomUUID().slice(0, 6)}`;
  const targetLabel = decision.campaignName || decision.campaignId;

  if (decision.action === 'pause') {
    const toolArgs = {
      action: 'enable',
      campaignId: decision.campaignId,
      reason: `T+10 后窗观察显示暂停后指标承压，按基线建议人工确认是否恢复投放（原决策 ${decision.decisionId}）`,
    };
    return {
      toolArgs,
      approval: {
        callId,
        toolName: 'mutate_ad_campaign',
        title: `回滚建议：重新启用广告活动 (${targetLabel})`,
        description: toolArgs.reason,
        args: toolArgs,
        diffPreview: [
          {
            field: '广告投放状态',
            before: '已暂停 (Paused)',
            after: '恢复投放 (Enabled)',
            impact: '恢复原广告流量（需人工确认当前库存充足）',
          },
        ],
      },
    };
  }

  if (decision.action === 'adjust_budget_bid') {
    const beforeBid = decision.baseline?.beforeBid;
    const beforeBudget = decision.baseline?.beforeDailyBudget;
    const hasBid = typeof beforeBid === 'number' && beforeBid > 0;
    const hasBudget = typeof beforeBudget === 'number' && beforeBudget > 0;
    if (!hasBid && !hasBudget) return null;

    const toolArgs: Record<string, unknown> = {
      action: 'adjust_budget_bid',
      campaignId: decision.campaignId,
      ...(hasBid ? { newBid: beforeBid } : {}),
      ...(hasBudget ? { newDailyBudget: beforeBudget } : {}),
      reason: `T+10 后窗观察显示指标回落，建议人工审核是否恢复变更前基线参数（原决策 ${decision.decisionId}）`,
    };

    const diffPreview: Array<{ field: string; before: string; after: string; impact: string }> = [];
    if (hasBid) {
      const currentBid = typeof decision.args.newBid === 'number' ? `$${decision.args.newBid}` : '当前值';
      diffPreview.push({
        field: 'CPC 默认竞价',
        before: currentBid,
        after: `$${beforeBid.toFixed(2)}`,
        impact: '恢复变更前基线竞价（可审批前微调）',
      });
    }
    if (hasBudget) {
      const currentBudget =
        typeof decision.args.newDailyBudget === 'number' ? `$${decision.args.newDailyBudget}` : '当前值';
      diffPreview.push({
        field: '每日广告预算',
        before: currentBudget,
        after: `$${beforeBudget}`,
        impact: '恢复变更前基线预算（可审批前微调）',
      });
    }

    return {
      toolArgs,
      approval: {
        callId,
        toolName: 'mutate_ad_campaign',
        title: `回滚建议：恢复变更前竞价/预算 (${targetLabel})`,
        description: toolArgs.reason as string,
        args: toolArgs,
        diffPreview,
      },
    };
  }

  return null;
}

/**
 * T+10 后窗观察判出「指标承压/回落（regressed）」后的自动纠偏闭环：
 * 1. 通过 DB 原子抢占保证每条决策仅触发一次；
 * 2. 自动创建「复盘纠偏会话」落盘（可逆广告变更附带待审批回滚卡片，严格保留 HITL 确认，绝不自动写入亚马逊）；
 * 3. 若工作区已配置企微/飞书/钉钉 Webhook，自动推送告警与直达复盘会话链接。
 */
export async function triggerRegressedRemediation(params: {
  decision: DecisionOutcomeRecord;
  evaluation: DecisionOutcomeEvaluation;
  now?: number;
}): Promise<RemediationTriggerResult> {
  const { decision, evaluation } = params;
  const now = params.now ?? Date.now();

  if (decision.remediationNotifiedAt) {
    return { triggered: false, sessionId: decision.remediationSessionId ?? null, webhookSent: false, hasRollbackProposal: false };
  }

  const sessionId = `remedy-${decision.decisionId}-${now}`;
  const claimed = await claimDecisionOutcomeRemediation(decision.decisionId, sessionId, now);
  if (!claimed) {
    return { triggered: false, sessionId: null, webhookSent: false, hasRollbackProposal: false };
  }

  const targetLabel =
    decision.campaignName || decision.sku || decision.asin || decision.targetId;
  const createdDate = new Date(decision.createdAt).toISOString().slice(0, 10);
  const rollback = buildOptionalRollbackProposal(decision);

  let pendingApprovalBatch: PendingApprovalBatch | null = null;
  if (rollback) {
    const resumeToken = `res-remedy-${now}-${crypto.randomUUID().slice(0, 6)}`;
    await saveSuspendedRun({
      resumeToken,
      workspaceUserId: decision.workspaceUserId,
      mode: 'llm',
      stepIndex: 1,
      messages: [
        {
          role: 'user',
          content: `请核查决策 ${decision.decisionId}（对象 ${targetLabel}）的 T+10 后窗回落情况并处理回滚审批。`,
        },
      ],
      pendingAssistantParts: [
        {
          type: 'tool-call',
          toolCallId: rollback.approval.callId,
          toolName: rollback.approval.toolName,
          input: rollback.toolArgs,
        },
      ],
      pendingApprovals: [
        {
          callId: rollback.approval.callId,
          toolName: rollback.approval.toolName,
          targetKey: extractApprovalTargetKey(rollback.approval.toolName, rollback.toolArgs),
          args: rollback.toolArgs,
        },
      ],
      completedToolResults: [],
      createdAt: now,
    });
    pendingApprovalBatch = {
      resumeToken,
      approvals: [rollback.approval],
    };
  }

  const userMsg: HarnessMessage = {
    id: `msg-remedy-usr-${now}`,
    role: 'user',
    content: `【T+10 决策后窗回落提醒】系统自动复盘 ${createdDate} 执行的「${decision.toolName} / ${targetLabel}」发现同对象指标承压，请输出复盘对照与纠偏建议。`,
    createdAt: now,
  };

  const assistantLines = [
    `### 📉 决策后窗回落复盘提醒 · \`${targetLabel}\``,
    '',
    `- **原决策编号**：\`${decision.decisionId}\`（执行日期：${createdDate}，动作：\`${decision.action}\`）`,
    `- **后窗观察结论**：${evaluation.summary}`,
    '',
    rollback
      ? '已基于变更前基线生成**可选回滚审批卡片**（在下方，系统绝不会自动写入亚马逊）。建议先确认是否受大盘波动/竞品降价影响，再决定「一键批准恢复原参数」或「拒绝并继续观察」。'
      : '该项变更缺少可直接一键回滚的数值基线（或为 Listing 文案变更），建议先下钻核查近 7 天流量与转化变化，再决定是否重新发起调整。',
  ];

  const assistantMsg: HarnessMessage = {
    id: `msg-remedy-ai-${now + 1}`,
    role: 'assistant',
    content: assistantLines.join('\n'),
    createdAt: now + 1,
    followups: [
      `帮我深挖 ${targetLabel} 最近 7 天的搜索词和转化率变化，确认是不是大盘波动导致`,
      `对比 ${targetLabel} 当前库存与竞品价格，再决定是否恢复变更前参数`,
    ],
  };

  const traces: TraceStep[] = [
    {
      id: `tr-remedy-eval-${now}`,
      stepIndex: 1,
      type: 'thought',
      title: 'T+10 后窗观察判定指标回落（regressed）',
      detail: evaluation.summary,
      timestamp: now,
      status: 'warning',
    },
    ...(pendingApprovalBatch
      ? [
          {
            id: `tr-remedy-approval-${now}`,
            stepIndex: 2,
            type: 'approval' as const,
            title: '已生成可选回滚审批提案（等待人工确认）',
            detail: pendingApprovalBatch.approvals[0].title,
            timestamp: now + 1,
            status: 'paused' as const,
          },
        ]
      : []),
  ];

  const persisted: PersistedSession = {
    id: sessionId,
    title: `📉 回落复盘 · ${targetLabel.slice(0, 14)}`,
    modelId: 'default',
    updatedAt: now,
    messages: [userMsg, assistantMsg],
    traces,
    checkpoints: [],
    artifact: null,
    pendingApprovalBatch,
    totalTokens: 0,
  };

  try {
    await upsertSessionToDb(decision.workspaceUserId, persisted);
  } catch {
    // 即使会话落盘异常也继续尝试推送 Webhook
  }

  let webhookSent = false;
  try {
    const patrolCfg = await getEffectivePatrolConfig(decision.workspaceUserId);
    if (patrolCfg.webhookUrl) {
      const baseUrl = patrolCfg.appBaseUrl.replace(/\/+$/, '');
      const sessionUrl = `${baseUrl}/?session=${encodeURIComponent(sessionId)}`;
      const anomaly: PatrolAnomaly = {
        id: `remedy-${decision.decisionId}`,
        category: decision.toolName === 'propose_listing_update' ? 'acos' : 'acos',
        severity: 'critical',
        sku: decision.sku || decision.campaignId || undefined,
        title: `${targetLabel} 变更后 T+10 指标回落`,
        detail: evaluation.summary,
        metricValue:
          evaluation.deltas.acos7dDeltaPctPts !== null &&
          evaluation.deltas.acos7dDeltaPctPts !== undefined
            ? `ACOS ${evaluation.deltas.acos7dDeltaPctPts >= 0 ? '+' : ''}${evaluation.deltas.acos7dDeltaPctPts}pp`
            : evaluation.deltas.conversionRateDeltaPctPts !== null &&
                evaluation.deltas.conversionRateDeltaPctPts !== undefined
              ? `CVR ${evaluation.deltas.conversionRateDeltaPctPts >= 0 ? '+' : ''}${evaluation.deltas.conversionRateDeltaPctPts}pp`
              : '指标承压',
        thresholdValue: 'T+10 后窗回归监控',
      };
      await sendPatrolWebhookNotification({
        channel: patrolCfg.webhookChannel,
        webhookUrl: patrolCfg.webhookUrl,
        webhookSecret: patrolCfg.webhookSecret || undefined,
        title: `📉 SellBino 决策复盘告警：${targetLabel} 指标回落`,
        summary: `原执行于 ${createdDate} 的「${decision.action}」在 T+10 后窗观察中指标承压，系统已生成复盘会话${rollback ? '与待审批回滚建议' : ''}。`,
        anomalies: [anomaly],
        sessionUrl,
        pendingApprovalCount: rollback ? 1 : 0,
      });
      webhookSent = true;
    }
  } catch {
    // Webhook 推送失败不回滚已生成的复盘会话
  }

  return {
    triggered: true,
    sessionId,
    webhookSent,
    hasRollbackProposal: Boolean(rollback),
  };
}
