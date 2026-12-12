import { amazonReportScope, getEffectiveAmazonSettings, verifiedAmazonConfig } from './amazon-settings-db';
import { getD1 } from './d1';

/**
 * 真实变更决策台账与归因窗口效果复盘仓库（Cloudflare D1）
 * - 演练记录（dry_run）与状态待确认记录（unverified）标记 outcome_status = 'not_applicable'，绝不进入效果复盘；
 * - 实际提交记录（applied）保留决策 ID、关联对象、同对象基线快照与归因窗到期时间；
 * - 独立维护 `kb_synced` 标记，确保台账评估完成后若 RAG 回写临时失败，后续 Cron Tick 会自动重试直至同步成功。
 */

export type DecisionExecutionMode = 'applied' | 'dry_run' | 'not_applied' | 'unverified';
export type DecisionOutcomeStatus =
  | 'not_applicable'
  | 'pending_observation'
  | 'insufficient_sample'
  | 'uncomparable'
  | 'evaluated';
export type DecisionOutcomeVerdict =
  | 'improved'
  | 'neutral'
  | 'regressed'
  | 'insufficient_sample'
  | 'uncomparable';

export interface DecisionMetricSnapshot {
  capturedAt: number;
  reportScope?: string;
  /** 仅精确匹配到目标广告活动（campaignId）或商品（SKU/ASIN）才记为可比口径；绝不拿全店汇总顶替 */
  metricScope: 'campaign' | 'sku' | 'unmatched';
  reportStartDate?: string;
  reportEndDate?: string;
  windowLabel?: string;
  spend7d?: number;
  sales7d?: number;
  acos7d?: number | null;
  spend30d?: number;
  sales30d?: number;
  clicks30d?: number;
  impressions30d?: number;
  acos30d?: number | null;
  units30d?: number;
  totalSales30d?: number;
  sessions30d?: number;
  conversionRate?: number;
  beforeBid?: number;
  beforeAdGroupIds?: string[];
  beforeDailyBudget?: number;
  beforeStatus?: string;
  /** 全店大盘仅作为背景参考保存，严禁参与单个活动/SKU 的效果结论判定 */
  storeContext?: {
    spend7d?: number;
    sales7d?: number;
    acos7d?: number | null;
    units30d?: number;
    totalSales30d?: number;
  };
}

export interface DecisionOutcomeEvaluation {
  evaluatedAt: number;
  postSnapshot: DecisionMetricSnapshot;
  deltas: {
    spend7dDeltaPct?: number | null;
    sales7dDeltaPct?: number | null;
    acos7dDeltaPctPts?: number | null;
    conversionRateDeltaPctPts?: number | null;
    units30dDeltaPct?: number | null;
  };
  sampleSufficient: boolean;
  verdict: DecisionOutcomeVerdict;
  summary: string;
}

export interface DecisionOutcomeRecord {
  decisionId: string;
  workspaceUserId: string;
  actorUserId: string;
  callId: string;
  toolName: string;
  action: string;
  targetType: 'campaign' | 'sku';
  targetId: string;
  sku: string | null;
  asin: string | null;
  campaignId: string | null;
  campaignName: string | null;
  executionMode: DecisionExecutionMode;
  executionStatus: string;
  args: Record<string, unknown>;
  baseline: DecisionMetricSnapshot | null;
  outcomeStatus: DecisionOutcomeStatus;
  evalDueAt: number | null;
  evaluatedAt: number | null;
  outcome: DecisionOutcomeEvaluation | null;
  outcomeVerdict: DecisionOutcomeVerdict | null;
  outcomeSummary: string | null;
  kbSynced: boolean;
  remediationNotifiedAt?: number | null;
  remediationSessionId?: string | null;
  createdAt: number;
  updatedAt: number;
}

interface RawDecisionRow {
  decision_id: string;
  workspace_user_id: string;
  actor_user_id: string;
  call_id: string;
  tool_name: string;
  action: string;
  target_type: 'campaign' | 'sku';
  target_id: string;
  sku: string | null;
  asin: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  execution_mode: DecisionExecutionMode;
  execution_status: string;
  args_json: string;
  baseline_json: string | null;
  outcome_status: DecisionOutcomeStatus;
  eval_due_at: number | null;
  evaluated_at: number | null;
  outcome_json: string | null;
  outcome_verdict: DecisionOutcomeVerdict | null;
  outcome_summary: string | null;
  kb_synced?: number;
  remediation_notified_at?: number | null;
  remediation_session_id?: string | null;
  created_at: number;
  updated_at: number;
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function mapRow(row: RawDecisionRow): DecisionOutcomeRecord {
  return {
    decisionId: row.decision_id,
    workspaceUserId: row.workspace_user_id,
    actorUserId: row.actor_user_id,
    callId: row.call_id,
    toolName: row.tool_name,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    sku: row.sku,
    asin: row.asin,
    campaignId: row.campaign_id,
    campaignName: row.campaign_name,
    executionMode: row.execution_mode,
    executionStatus: row.execution_status,
    args: safeParseJson<Record<string, unknown>>(row.args_json) ?? {},
    baseline: safeParseJson<DecisionMetricSnapshot>(row.baseline_json),
    outcomeStatus: row.outcome_status,
    evalDueAt: row.eval_due_at,
    evaluatedAt: row.evaluated_at,
    outcome: safeParseJson<DecisionOutcomeEvaluation>(row.outcome_json),
    outcomeVerdict: row.outcome_verdict,
    outcomeSummary: row.outcome_summary,
    kbSynced: row.kb_synced === 1,
    remediationNotifiedAt: row.remediation_notified_at ?? null,
    remediationSessionId: row.remediation_session_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 幂等写入或更新决策台账；冲突时用 COALESCE 保护初次采集的同对象基线不被后续覆盖 */
export async function upsertDecisionOutcomeRecord(record: DecisionOutcomeRecord): Promise<void> {
  const db = await getD1();
  await db
    .prepare(
      `INSERT INTO decision_outcomes (
         decision_id, workspace_user_id, actor_user_id, call_id,
         tool_name, action, target_type, target_id,
         sku, asin, campaign_id, campaign_name,
         execution_mode, execution_status, args_json, baseline_json,
         outcome_status, eval_due_at, evaluated_at, outcome_json,
         outcome_verdict, outcome_summary, kb_synced, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(call_id) DO UPDATE SET
         execution_mode = excluded.execution_mode,
         execution_status = excluded.execution_status,
         baseline_json = COALESCE(decision_outcomes.baseline_json, excluded.baseline_json),
         outcome_status = excluded.outcome_status,
         eval_due_at = excluded.eval_due_at,
         evaluated_at = excluded.evaluated_at,
         outcome_json = excluded.outcome_json,
         outcome_verdict = excluded.outcome_verdict,
         outcome_summary = excluded.outcome_summary,
         kb_synced = excluded.kb_synced,
         updated_at = excluded.updated_at`
    )
    .bind(
      record.decisionId,
      record.workspaceUserId,
      record.actorUserId,
      record.callId,
      record.toolName,
      record.action,
      record.targetType,
      record.targetId,
      record.sku,
      record.asin,
      record.campaignId,
      record.campaignName,
      record.executionMode,
      record.executionStatus,
      JSON.stringify(record.args),
      record.baseline ? JSON.stringify(record.baseline) : null,
      record.outcomeStatus,
      record.evalDueAt,
      record.evaluatedAt,
      record.outcome ? JSON.stringify(record.outcome) : null,
      record.outcomeVerdict,
      record.outcomeSummary,
      record.kbSynced ? 1 : 0,
      record.createdAt,
      record.updatedAt
    )
    .run();
}

/** 拉取已到达 T+10 归因窗口且处于待观察/样本不足状态的真实生效决策，供定时复盘任务推进 */
export async function listDueDecisionOutcomes(
  now = Date.now(),
  limit = 20
): Promise<DecisionOutcomeRecord[]> {
  try {
    const db = await getD1();
    const res = await db
      .prepare(
        `SELECT * FROM decision_outcomes
         WHERE execution_mode = 'applied'
           AND outcome_status IN ('pending_observation', 'insufficient_sample')
           AND eval_due_at IS NOT NULL
           AND eval_due_at <= ?
         ORDER BY eval_due_at ASC
         LIMIT ?`
      )
      .bind(now, limit)
      .all<RawDecisionRow>();
    return (res.results ?? []).map(mapRow);
  } catch {
    return [];
  }
}

/** 扫描所有执行模式下台账已落盘但 RAG 知识库尚未回写成功的记录（含 applied / dry_run / not_applied / unverified），供定时任务自动重试 */
export async function listUnsyncedDecisionOutcomes(limit = 20): Promise<DecisionOutcomeRecord[]> {
  try {
    const db = await getD1();
    const res = await db
      .prepare(
        `SELECT * FROM decision_outcomes
         WHERE kb_synced = 0
         ORDER BY updated_at ASC
         LIMIT ?`
      )
      .bind(limit)
      .all<RawDecisionRow>();
    return (res.results ?? []).map(mapRow);
  } catch {
    return [];
  }
}

/** 落盘单条决策的后窗观察结果、结论判定及 RAG 同步状态 */
export async function updateDecisionOutcomeEvaluation(params: {
  decisionId: string;
  outcomeStatus: DecisionOutcomeStatus;
  evalDueAt: number | null;
  evaluatedAt: number | null;
  outcome: DecisionOutcomeEvaluation | null;
  outcomeVerdict: DecisionOutcomeVerdict | null;
  outcomeSummary: string;
  kbSynced?: boolean;
}): Promise<void> {
  const db = await getD1();
  await db
    .prepare(
      `UPDATE decision_outcomes
       SET outcome_status = ?,
           eval_due_at = ?,
           evaluated_at = ?,
           outcome_json = ?,
           outcome_verdict = ?,
           outcome_summary = ?,
           kb_synced = ?,
           updated_at = ?
       WHERE decision_id = ?`
    )
    .bind(
      params.outcomeStatus,
      params.evalDueAt,
      params.evaluatedAt,
      params.outcome ? JSON.stringify(params.outcome) : null,
      params.outcomeVerdict,
      params.outcomeSummary,
      params.kbSynced ? 1 : 0,
      Date.now(),
      params.decisionId
    )
    .run();
}

export async function markDecisionOutcomeKbSynced(decisionId: string): Promise<void> {
  const db = await getD1();
  await db
    .prepare('UPDATE decision_outcomes SET kb_synced = 1, updated_at = ? WHERE decision_id = ?')
    .bind(Date.now(), decisionId)
    .run();
}

/**
 * 原子抢占单条 regressed 决策的纠偏告警与复盘会话创建权：
 * 仅当 `remediation_notified_at IS NULL` 时写入并返回 true，避免 Cron 重试重复发告警或建重复会话。
 */
export async function claimDecisionOutcomeRemediation(
  decisionId: string,
  sessionId: string,
  notifiedAt = Date.now()
): Promise<boolean> {
  try {
    const db = await getD1();
    const res = await db
      .prepare(
        `UPDATE decision_outcomes
         SET remediation_notified_at = ?,
             remediation_session_id = ?,
             updated_at = ?
         WHERE decision_id = ?
           AND remediation_notified_at IS NULL`
      )
      .bind(notifiedAt, sessionId, notifiedAt, decisionId)
      .run();
    return (res.meta?.changes ?? 0) === 1;
  } catch {
    return false;
  }
}

/** 与报表使用同一站点和授权范围，缺少范围的历史记录不能作为当前店铺的决策依据。 */
async function currentReportScope(workspaceUserId: string) {
  const settings = await getEffectiveAmazonSettings(workspaceUserId, 'user');
  return amazonReportScope(verifiedAmazonConfig(settings));
}

/** 查询工作区近期已真实提交的决策台账（用于对话与早检前置注入冷却期与回落教训） */
export async function listRecentAppliedDecisionsByWorkspace(
  workspaceUserId: string,
  sinceMs: number,
  limit = 8
): Promise<DecisionOutcomeRecord[]> {
  try {
    const db = await getD1();
    const res = await db
      .prepare(
        `SELECT * FROM decision_outcomes
         WHERE workspace_user_id = ?
           AND execution_mode = 'applied'
           AND created_at >= ?
           AND json_extract(baseline_json, '$.reportScope') = ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .bind(workspaceUserId, sinceMs, await currentReportScope(workspaceUserId), limit)
      .all<RawDecisionRow>();
    return (res.results ?? []).map(mapRow);
  } catch {
    return [];
  }
}

/** 按精确对象（campaignId / SKU / ASIN）查询近 30 天已生效决策，供审批卡硬提示冷却期与回落史 */
export async function listRecentDecisionsForTarget(
  workspaceUserId: string,
  target: { campaignId?: string | null; sku?: string | null; asin?: string | null },
  sinceMs: number,
  limit = 5
): Promise<DecisionOutcomeRecord[]> {
  const camp = target.campaignId?.trim() || '';
  const sku = target.sku?.trim() || '';
  const asin = target.asin?.trim() || '';
  if (!camp && !sku && !asin) return [];

  const clauses: string[] = [];
  const binds: string[] = [];
  if (camp) {
    clauses.push('campaign_id = ?');
    binds.push(camp);
  }
  if (sku) {
    clauses.push('LOWER(sku) = LOWER(?)');
    binds.push(sku);
  }
  if (asin) {
    clauses.push('LOWER(asin) = LOWER(?)');
    binds.push(asin);
  }
  try {
    const db = await getD1();
    const res = await db
      .prepare(
        `SELECT * FROM decision_outcomes
         WHERE workspace_user_id = ?
           AND execution_mode = 'applied'
           AND created_at >= ?
           AND json_extract(baseline_json, '$.reportScope') = ?
           AND (${clauses.join(' OR ')})
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .bind(workspaceUserId, sinceMs, await currentReportScope(workspaceUserId), ...binds, limit)
      .all<RawDecisionRow>();
    return (res.results ?? []).map(mapRow);
  } catch {
    return [];
  }
}
