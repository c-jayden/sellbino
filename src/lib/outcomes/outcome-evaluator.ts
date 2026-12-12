import { type AdsReportMetrics30d, getAdsMetricsCacheEntry } from '@/lib/db/ads-metrics-db';
import {
  amazonApprovalScope, amazonReportScope, getEffectiveAmazonSettings, verifiedAmazonConfig,
} from '@/lib/db/amazon-settings-db';
import {
  type DecisionMetricSnapshot,
  type DecisionOutcomeRecord,
  type DecisionOutcomeStatus,
  listDueDecisionOutcomes,
  listUnsyncedDecisionOutcomes,
  markDecisionOutcomeKbSynced,
  updateDecisionOutcomeEvaluation,
  upsertDecisionOutcomeRecord,
} from '@/lib/db/decision-outcomes-db';
import {
  getSpSalesTrafficCacheEntry,
  type SpSalesTrafficReport30d,
} from '@/lib/db/reports-cache-db';
import { ingestApprovalDecisionToKb } from '@/lib/rag/service';
import { classifyToolExecutionResult, type ExecutionClassification } from './classifier';
import { triggerRegressedRemediation } from './remediation';
import { buildStrictObjectSnapshot, DAY_MS, resolveAsinFromAdsCache } from './snapshot';
import { evaluateSingleDecision } from './verdict-engine';

export { classifyToolExecutionResult, type ExecutionClassification };

/**
 * 真实变更决策基线采集 + 定时后窗观察推进编排层
 * 分类、同对象快照与单条判定规则分别拆至 ./classifier、./snapshot 与 ./verdict-engine。
 */

const ATTRIBUTION_WINDOW_DAYS = 10;

/** 审批执行后登记决策台账（仅 confirmed live apply 采集同对象基线并进入 T+10 归因队列） */
export async function recordApprovalDecisionOutcome(params: {
  workspaceUserId: string;
  approvalScope?: string;
  actorUserId: string;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
}): Promise<DecisionOutcomeRecord> {
  const classification = classifyToolExecutionResult(params.toolName, params.result);
  const resObj =
    params.result && typeof params.result === 'object'
      ? (params.result as Record<string, unknown>)
      : {};

  const action =
    typeof params.args.action === 'string'
      ? params.args.action
      : params.toolName === 'propose_listing_update'
        ? 'update_listing'
        : params.toolName;

  const campaignId =
    typeof params.args.campaignId === 'string'
      ? params.args.campaignId.trim()
      : typeof resObj.campaignId === 'string'
        ? resObj.campaignId.trim()
        : null;
  const campaignName =
    typeof resObj.campaignName === 'string' && resObj.campaignName !== campaignId
      ? resObj.campaignName
      : typeof params.args.campaignName === 'string'
        ? params.args.campaignName
        : campaignId;

  // Live 广告回执在无独立 SKU 时会临时以 campaignId 占位，此处剔除占位值避免污染商品级匹配
  const rawSku =
    typeof params.args.sku === 'string' && params.args.sku.trim()
      ? params.args.sku.trim()
      : typeof resObj.sku === 'string' && resObj.sku.trim() && resObj.sku.trim() !== campaignId
        ? resObj.sku.trim()
        : null;

  let resolvedAsin =
    typeof resObj.asin === 'string' && resObj.asin.trim()
      ? resObj.asin.trim()
      : typeof params.args.asin === 'string' && params.args.asin.trim()
        ? params.args.asin.trim()
        : null;

  const targetType: 'campaign' | 'sku' =
    params.toolName === 'propose_listing_update' ? 'sku' : 'campaign';
  const targetId = targetType === 'sku' ? rawSku || 'unknown' : campaignId || rawSku || 'unknown';

  const beforeObj =
    resObj.before && typeof resObj.before === 'object'
      ? (resObj.before as { bid?: number; dailyBudget?: number; status?: string; adGroupIds?: string[] })
      : undefined;

  // 演练、失败、待核实同样会进入历史检索。只记录所属站点，不构造可比指标。
  const settings = await getEffectiveAmazonSettings(params.workspaceUserId, 'user');
  const scope = amazonReportScope(verifiedAmazonConfig(settings));
  const sameSite = !params.approvalScope || params.approvalScope === amazonApprovalScope(settings);
  let baseline: DecisionMetricSnapshot = { capturedAt: Date.now(), metricScope: 'unmatched' };
  if (classification.isApplied) {
    const [adsEntry, spEntry] = await Promise.all([
      sameSite ? getAdsMetricsCacheEntry(params.workspaceUserId, scope) : null,
      sameSite ? getSpSalesTrafficCacheEntry(params.workspaceUserId, scope) : null,
    ]);
    if (!resolvedAsin && rawSku) {
      resolvedAsin = resolveAsinFromAdsCache(adsEntry?.metrics ?? null, rawSku);
    }
    baseline = buildStrictObjectSnapshot({
      toolName: params.toolName,
      ads: adsEntry?.metrics ?? null,
      sp: spEntry?.data ?? null,
      campaignId,
      sku: rawSku,
      asin: resolvedAsin,
      beforeMeta: beforeObj,
    });
  }
  if (sameSite) baseline.reportScope = scope;

  const now = Date.now();
  const hasMatchedBaseline =
    baseline.metricScope === 'campaign' || baseline.metricScope === 'sku';

  const outcomeStatus: DecisionOutcomeStatus = classification.isApplied
    ? hasMatchedBaseline
      ? 'pending_observation'
      : 'uncomparable'
    : 'not_applicable';

  const evalDueAt =
    outcomeStatus === 'pending_observation' ? now + ATTRIBUTION_WINDOW_DAYS * DAY_MS : null;

  const resultNote = typeof resObj.note === 'string' ? resObj.note.trim() : '';
  const outcomeSummary = classification.isDryRun
    ? '仅演练校验，未对亚马逊线上数据生效，不纳入后窗观察'
    : classification.isNotApplied
      ? resultNote || '已批准但未向亚马逊发出写请求（无符合条件的启用广告组或无变更），不纳入后窗观察'
      : classification.isUnverified
        ? '缺少明确线上提交凭据，状态待确认，暂不纳入后窗观察'
        : outcomeStatus === 'uncomparable'
          ? '已实际提交，但执行时未匹配到该对象的独立活动级或 SKU/ASIN 级基线指标（不以全店汇总替代），无法自动比较'
          : `等待归因窗口结束（预计 ${new Date(evalDueAt!).toISOString().slice(0, 10)} 关联同对象同期指标）`;

  const record: DecisionOutcomeRecord = {
    decisionId: `dec-${params.callId}`,
    workspaceUserId: params.workspaceUserId,
    actorUserId: params.actorUserId,
    callId: params.callId,
    toolName: params.toolName,
    action,
    targetType,
    targetId,
    sku: rawSku,
    asin: resolvedAsin,
    campaignId,
    campaignName,
    executionMode: classification.executionMode,
    executionStatus: classification.executionStatus,
    args: params.args,
    baseline,
    outcomeStatus,
    evalDueAt,
    evaluatedAt: null,
    outcome: null,
    outcomeVerdict: outcomeStatus === 'uncomparable' ? 'uncomparable' : null,
    outcomeSummary,
    kbSynced: false,
    createdAt: now,
    updatedAt: now,
  };

  await upsertDecisionOutcomeRecord(record);
  return record;
}

async function syncDecisionRecordToKb(decision: DecisionOutcomeRecord): Promise<boolean> {
  try {
    await ingestApprovalDecisionToKb({
      userId: decision.workspaceUserId,
      decisionId: decision.decisionId,
      callId: decision.callId,
      toolName: decision.toolName,
      args: decision.args,
      result: {
        status: decision.executionStatus,
        dryRun: decision.executionMode === 'dry_run',
        applied: decision.executionMode === 'applied',
        asin: decision.asin ?? undefined,
        sku: decision.sku ?? undefined,
        campaignId: decision.campaignId ?? undefined,
        note: decision.outcomeSummary ?? undefined,
      },
      executionMode: decision.executionMode,
      executionStatus: decision.executionStatus,
      baseline: decision.baseline,
      outcomeStatus: decision.outcomeStatus,
      outcome: decision.outcome,
      outcomeSummary: decision.outcomeSummary ?? undefined,
      evalDueAt: decision.evalDueAt,
      createdAt: decision.createdAt,
    });
    await markDecisionOutcomeKbSynced(decision.decisionId);
    return true;
  } catch {
    return false;
  }
}

export interface OutcomeEvalTickReport {
  checked: number;
  evaluated: number;
  insufficientSample: number;
  uncomparable: number;
  deferred: number;
  kbSynced: number;
  kbRetrySynced: number;
  remediationTriggered: number;
}

/** 定时归因回填推进器（接入 /api/cron/sync-reports） */
export async function runScheduledOutcomeEvaluationTick(
  now = Date.now()
): Promise<OutcomeEvalTickReport> {
  const due = await listDueDecisionOutcomes(now, 20);
  const report: OutcomeEvalTickReport = {
    checked: due.length,
    evaluated: 0,
    insufficientSample: 0,
    uncomparable: 0,
    deferred: 0,
    kbSynced: 0,
    kbRetrySynced: 0,
    remediationTriggered: 0,
  };

  const adsByUser = new Map<string, AdsReportMetrics30d | null>();
  const spByUser = new Map<string, SpSalesTrafficReport30d | null>();
  const scopeByUser = new Map<string, string>();
  const touchedDecisionIds = new Set<string>();

  for (const decision of due) {
    touchedDecisionIds.add(decision.decisionId);
    if (!adsByUser.has(decision.workspaceUserId)) {
      const settings = await getEffectiveAmazonSettings(decision.workspaceUserId, 'user');
      const scope = amazonReportScope(verifiedAmazonConfig(settings));
      scopeByUser.set(decision.workspaceUserId, scope);
      const [adsEntry, spEntry] = await Promise.all([
        getAdsMetricsCacheEntry(decision.workspaceUserId, scope),
        getSpSalesTrafficCacheEntry(decision.workspaceUserId, scope),
      ]);
      adsByUser.set(decision.workspaceUserId, adsEntry?.metrics ?? null);
      spByUser.set(decision.workspaceUserId, spEntry?.data ?? null);
    }

    const evalRes = evaluateSingleDecision(
      decision,
      adsByUser.get(decision.workspaceUserId) ?? null,
      spByUser.get(decision.workspaceUserId) ?? null,
      now,
      scopeByUser.get(decision.workspaceUserId)
    );

    if (!evalRes.ready) {
      report.deferred += 1;
      await updateDecisionOutcomeEvaluation({
        decisionId: decision.decisionId,
        outcomeStatus: evalRes.nextStatus,
        evalDueAt: evalRes.nextEvalDueAt,
        evaluatedAt: null,
        outcome: null,
        outcomeVerdict: null,
        outcomeSummary: evalRes.summary,
        kbSynced: decision.kbSynced,
      });
      continue;
    }

    await updateDecisionOutcomeEvaluation({
      decisionId: decision.decisionId,
      outcomeStatus: evalRes.nextStatus,
      evalDueAt: evalRes.nextEvalDueAt,
      evaluatedAt: evalRes.evaluation?.evaluatedAt ?? now,
      outcome: evalRes.evaluation,
      outcomeVerdict: evalRes.evaluation?.verdict ?? null,
      outcomeSummary: evalRes.summary,
      kbSynced: false,
    });

    if (evalRes.nextStatus === 'evaluated') report.evaluated += 1;
    else if (evalRes.nextStatus === 'uncomparable') report.uncomparable += 1;
    else report.insufficientSample += 1;

    const updatedDecision: DecisionOutcomeRecord = {
      ...decision,
      outcomeStatus: evalRes.nextStatus,
      evalDueAt: evalRes.nextEvalDueAt,
      evaluatedAt: evalRes.evaluation?.evaluatedAt ?? now,
      outcome: evalRes.evaluation,
      outcomeVerdict: evalRes.evaluation?.verdict ?? null,
      outcomeSummary: evalRes.summary,
      kbSynced: false,
    };

    const synced = await syncDecisionRecordToKb(updatedDecision);
    if (synced) report.kbSynced += 1;

    // 指标回落（regressed）时触发一次性纠偏闭环：建复盘会话（含可选 HITL 回滚卡）+ 推 Webhook 告警
    if (evalRes.evaluation?.verdict === 'regressed') {
      const rem = await triggerRegressedRemediation({
        decision: updatedDecision,
        evaluation: evalRes.evaluation,
        now,
      });
      if (rem.triggered) report.remediationTriggered += 1;
    }
  }

  const unsynced = await listUnsyncedDecisionOutcomes(20);
  for (const item of unsynced) {
    if (touchedDecisionIds.has(item.decisionId)) continue;
    const ok = await syncDecisionRecordToKb(item);
    if (ok) report.kbRetrySynced += 1;
  }

  return report;
}
