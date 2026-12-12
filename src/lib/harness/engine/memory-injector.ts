import {
  type DecisionOutcomeRecord,
  listRecentAppliedDecisionsByWorkspace,
  listRecentDecisionsForTarget,
} from '@/lib/db/decision-outcomes-db';
import { listRecentCorrectionFeedback } from '@/lib/db/feedback-db';

const DAY_MS = 24 * 60 * 60 * 1000;
const COOLDOWN_DAYS = 10;

function formatShortDate(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/** 只产生工作区历史数据。反馈及活动名称可能含有指令式文本，不能拼入系统规则。 */
export async function buildWorkspaceMemoryBrief(
  workspaceUserId: string,
  now = Date.now()
): Promise<string> {
  const [corrections, recentDecisions] = await Promise.all([
    listRecentCorrectionFeedback(workspaceUserId, now - 14 * DAY_MS, 5),
    listRecentAppliedDecisionsByWorkspace(workspaceUserId, now - 30 * DAY_MS, 8),
  ]);

  // 优先展示「后窗回落」与「仍在 T+10 冷却期内」的决策，其次展示近期其他已生效决策（总计最多 5 条）
  const prioritizedDecisions = [...recentDecisions]
    .sort((a, b) => {
      const score = (d: DecisionOutcomeRecord) =>
        d.outcomeVerdict === 'regressed'
          ? 0
          : d.outcomeStatus === 'pending_observation'
            ? 1
            : 2;
      return score(a) - score(b) || b.createdAt - a.createdAt;
    })
    .slice(0, 5);

  if (corrections.length === 0 && prioritizedDecisions.length === 0) {
    return '';
  }

  return JSON.stringify({
    corrections: corrections.map((record) => ({
      scope: 'workspace',
      date: formatShortDate(record.updatedAt),
      rating: record.rating,
      note: record.note.slice(0, 300),
      messageExcerpt: record.messageExcerpt.slice(0, 100),
    })),
    decisions: prioritizedDecisions.map((d) => ({
      date: formatShortDate(d.createdAt),
      target: d.targetId,
      campaignName: d.campaignName?.slice(0, 120),
      sku: d.sku ?? undefined,
      asin: d.asin ?? undefined,
      action: d.action,
      executionStatus: d.executionStatus,
      outcomeStatus: d.outcomeStatus,
      outcomeVerdict: d.outcomeVerdict,
      outcomeSummary: d.outcomeSummary?.slice(0, 140),
      inCooldown: now - d.createdAt < COOLDOWN_DAYS * DAY_MS,
    })),
  });
}

/**
 * 审批卡片强制挂载历史决策提示：
 * 在 llm-loop 挂起高危写工具生成审批卡前，按精确目标查询近 30 天已生效记录；
 * 若命中 10 天内刚调过（冷却期）或上次结果 regressed，直接作为高亮 diff 条目展示给审批人。
 */
export async function buildApprovalHistoryDiffItems(
  workspaceUserId: string,
  toolName: string,
  args: Record<string, unknown>,
  now = Date.now()
): Promise<Array<{ field: string; before: string; after: string; impact: string }>> {
  const campaignId = typeof args.campaignId === 'string' ? args.campaignId.trim() : null;
  const sku = typeof args.sku === 'string' ? args.sku.trim() : null;
  const asin = typeof args.asin === 'string' ? args.asin.trim() : null;
  if (!campaignId && !sku && !asin) return [];

  const history = await listRecentDecisionsForTarget(
    workspaceUserId,
    { campaignId, sku, asin },
    now - 30 * DAY_MS,
    3
  );
  if (history.length === 0) return [];

  const items: Array<{ field: string; before: string; after: string; impact: string }> = [];
  const cooldownHit = history.find((d) => now - d.createdAt < COOLDOWN_DAYS * DAY_MS);
  if (cooldownHit) {
    const daysAgo = Math.max(0, Math.floor((now - cooldownHit.createdAt) / DAY_MS));
    items.push({
      field: '⚠️ 归因冷却期提醒',
      before: `${formatShortDate(cooldownHit.createdAt)}（${daysAgo} 天前）执行过 ${cooldownHit.action}`,
      after: `本次拟再次执行 ${toolName}`,
      impact: `距上次生效不足 ${COOLDOWN_DAYS} 天，前次效果尚未完全归因，请确认是否确需二次调整`,
    });
  }

  const regressedHit = history.find((d) => d.outcomeVerdict === 'regressed');
  if (regressedHit) {
    items.push({
      field: '📉 历史回落警示',
      before: `${formatShortDate(regressedHit.createdAt)} 执行 ${regressedHit.action}`,
      after: 'T+10 后窗观察：指标承压/回落',
      impact: (regressedHit.outcomeSummary || '上次同对象调整后指标回落，审批前请核对方向与幅度').slice(
        0,
        120
      ),
    });
  }

  return items;
}
