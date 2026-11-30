import {
  type AdsReportMetrics30d,
  type AsinAdMetric,
  getAdsMetricsCacheEntry,
} from '@/lib/db/ads-metrics-db';
import {
  type DecisionExecutionMode,
  type DecisionMetricSnapshot,
  type DecisionOutcomeEvaluation,
  type DecisionOutcomeRecord,
  type DecisionOutcomeStatus,
  type DecisionOutcomeVerdict,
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

/**
 * 真实变更决策基线采集 + 归因窗口效果自动复盘引擎（严谨证据版）
 *
 * 硬规则：
 * 1. 执行分类必须由实际发出写请求的回执凭据决定：
 *    - `dry_run`: dryRun === true || status === 'DRY_RUN_VALIDATED' || connectorMode === 'mock'
 *    - `not_applied`: status ∈ {'NO_ELIGIBLE_AD_GROUPS', 'NO_CHANGES_APPLIED'} || applied === false（例如空广告组跳过写入）
 *    - `applied`: dryRun === false && applied !== false && connectorMode !== 'mock' && status ∈ {'APPLIED_TO_AMAZON_ADS', 'PATCHED_TO_SP_API'}
 *    - `unverified`: 其余缺少明确凭据的回执，记为状态待确认，不进入复盘
 * 2. 同对象严格归因：
 *    - 广告变更优先匹配 `ads.byCampaign[campaignId]`（同活动口径），其次才按精确 `sku/asin` 匹配；
 *    - Listing 变更通过已核实的 `SKU -> ASIN` 映射精确匹配 `sp.byAsin[asin]`；
 *    - 全店汇总仅作 `storeContext` 背景留存，绝不替代单对象结论。
 * 3. 逐项核对对应报表抓取时间、合法 `endDate` 覆盖日期与前后值；缺少 `endDate`、缺少基线或前后口径不一致时绝不判「基本持平」。
 * 4. 所有执行模式均纳入 `kb_synced = 0` 失败重试闭环，避免知识库遗漏任何审批或复盘记录。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const ATTRIBUTION_WINDOW_DAYS = 10; // 7 天生效 + 3 天归因延迟
const MIN_POST_REPORT_LAG_MS = 7 * DAY_MS;
const RECHECK_INTERVAL_MS = 7 * DAY_MS;
const MAX_OBSERVATION_AGE_MS = 30 * DAY_MS;

const CONFIRMED_LIVE_STATUSES = new Set([
  'APPLIED_TO_AMAZON_ADS',
  'PARTIALLY_APPLIED',
  'PATCHED_TO_SP_API',
  'ACCEPTED_BY_SP_API',
]);
const NOT_APPLIED_STATUSES = new Set([
  'NO_ELIGIBLE_AD_GROUPS',
  'NO_CHANGES_APPLIED',
  'FAILED_UPSTREAM',
  'REJECTED_BY_SP_API',
]);

export interface ExecutionClassification {
  executionMode: DecisionExecutionMode;
  executionStatus: string;
  isDryRun: boolean;
  isNotApplied: boolean;
  isApplied: boolean;
  isUnverified: boolean;
  summaryPrefix: string;
}

/** 严格依据底层写回执分类：区分 演练 / 未执行(空目标) / 已实际提交 / 状态待确认 */
export function classifyToolExecutionResult(
  _toolName: string,
  result: unknown
): ExecutionClassification {
  const obj =
    result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
  const rawStatus = typeof obj?.status === 'string' ? obj.status.trim() : '';
  const connectorMode = typeof obj?.connectorMode === 'string' ? obj.connectorMode.trim() : '';
  const note = typeof obj?.note === 'string' ? obj.note.trim() : '';

  if (obj?.dryRun === true || rawStatus === 'DRY_RUN_VALIDATED' || connectorMode === 'mock') {
    return {
      executionMode: 'dry_run',
      executionStatus: 'DRY_RUN_VALIDATED',
      isDryRun: true,
      isNotApplied: false,
      isApplied: false,
      isUnverified: false,
      summaryPrefix: '已批准，仅演练（未写入亚马逊）',
    };
  }

  if (NOT_APPLIED_STATUSES.has(rawStatus) || obj?.applied === false) {
    return {
      executionMode: 'not_applied',
      executionStatus: rawStatus || 'NO_CHANGES_APPLIED',
      isDryRun: false,
      isNotApplied: true,
      isApplied: false,
      isUnverified: false,
      summaryPrefix:
        rawStatus === 'NO_ELIGIBLE_AD_GROUPS'
          ? '已批准，未执行（没有可更新的启用广告组）'
          : rawStatus === 'FAILED_UPSTREAM' || rawStatus === 'REJECTED_BY_SP_API'
            ? note
              ? `已批准，上游拒绝/未生效（${note}）`
              : '已批准，上游拒绝/未生效'
            : note
              ? `已批准，未执行（${note}）`
              : '已批准，未执行（未发出写请求）',
    };
  }

  if (obj?.dryRun === false && obj?.applied !== false && CONFIRMED_LIVE_STATUSES.has(rawStatus)) {
    const summaryPrefix =
      rawStatus === 'PARTIALLY_APPLIED'
        ? note
          ? `已部分提交（${note}）`
          : '已部分提交（存在失败或跳过的目标，请核对回执）'
        : rawStatus === 'ACCEPTED_BY_SP_API'
          ? '已提交 SP-API 受理（异步生效中）'
          : '已实际提交';
    return {
      executionMode: 'applied',
      executionStatus: rawStatus,
      isDryRun: false,
      isNotApplied: false,
      isApplied: true,
      isUnverified: false,
      summaryPrefix,
    };
  }

  return {
    executionMode: 'unverified',
    executionStatus: rawStatus || 'STATUS_UNVERIFIED',
    isDryRun: false,
    isNotApplied: false,
    isApplied: false,
    isUnverified: true,
    summaryPrefix: '已批准，状态待确认（缺少明确提交凭据）',
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function calcAcos(spend?: number, sales?: number): number | null {
  if (spend === undefined || sales === undefined) return null;
  if (spend <= 0) return 0;
  if (sales <= 0) return null;
  return round2((spend / sales) * 100);
}

function parseReportEndUtcMs(dateStr?: string): number | null {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const ms = Date.parse(`${dateStr}T23:59:59Z`);
  return Number.isFinite(ms) ? ms : null;
}

function resolveAsinFromAdsCache(ads: AdsReportMetrics30d | null, sku?: string | null): string | null {
  if (!ads?.skuToAsin || !sku?.trim()) return null;
  const key = sku.trim();
  const direct = ads.skuToAsin[key] ?? ads.skuToAsin[key.toUpperCase()];
  if (direct) return direct;
  const found = Object.entries(ads.skuToAsin).find(
    ([k]) => k.toLowerCase() === key.toLowerCase()
  );
  return found?.[1] ?? null;
}

function lookupStrictAdMetric(params: {
  ads: AdsReportMetrics30d | null;
  campaignId?: string | null;
  sku?: string | null;
  asin?: string | null;
}): { metric: AsinAdMetric | null; scope: 'campaign' | 'sku' | 'unmatched' } {
  const { ads, campaignId, sku, asin } = params;
  if (!ads) return { metric: null, scope: 'unmatched' };

  const campKey = campaignId?.trim();
  if (campKey && ads.byCampaign?.[campKey]) {
    return { metric: ads.byCampaign[campKey], scope: 'campaign' };
  }

  const skuKey = sku?.trim();
  if (skuKey) {
    const direct = ads.bySku[skuKey] ?? ads.bySku[skuKey.toUpperCase()];
    if (direct) return { metric: direct, scope: 'sku' };
    const foundKey = Object.keys(ads.bySku).find(
      (k) => k.toLowerCase() === skuKey.toLowerCase()
    );
    if (foundKey) return { metric: ads.bySku[foundKey], scope: 'sku' };
  }

  const asinKey = asin?.trim();
  if (asinKey) {
    const direct = ads.byAsin[asinKey] ?? ads.byAsin[asinKey.toUpperCase()];
    if (direct) return { metric: direct, scope: 'sku' };
  }

  return { metric: null, scope: 'unmatched' };
}

function buildStrictObjectSnapshot(params: {
  toolName: string;
  ads: AdsReportMetrics30d | null;
  sp: SpSalesTrafficReport30d | null;
  campaignId?: string | null;
  sku?: string | null;
  asin?: string | null;
  beforeMeta?: { bid?: number; dailyBudget?: number; status?: string };
}): DecisionMetricSnapshot {
  const { toolName, ads, sp, campaignId, sku, beforeMeta } = params;
  const isListing = toolName === 'propose_listing_update';
  const resolvedAsin = params.asin?.trim() || resolveAsinFromAdsCache(ads, sku);

  const adLookup = isListing
    ? { metric: null, scope: 'unmatched' as const }
    : lookupStrictAdMetric({ ads, campaignId, sku, asin: resolvedAsin });

  const spAsinMetric =
    resolvedAsin && sp?.byAsin
      ? sp.byAsin[resolvedAsin] ?? sp.byAsin[resolvedAsin.toUpperCase()] ?? null
      : null;

  const metricScope: 'campaign' | 'sku' | 'unmatched' = isListing
    ? spAsinMetric
      ? 'sku'
      : 'unmatched'
    : adLookup.scope;

  const adMetric = adLookup.metric;
  const spend7d = adMetric?.spend7d !== undefined ? round2(adMetric.spend7d) : undefined;
  const sales7d = adMetric?.sales7d !== undefined ? round2(adMetric.sales7d) : undefined;
  const spend30d = adMetric ? round2(adMetric.spend) : undefined;
  const sales30d = adMetric ? round2(adMetric.sales) : undefined;

  const storeContext =
    ads || sp
      ? {
          spend7d: ads?.totalAdSpend7d !== undefined ? round2(ads.totalAdSpend7d) : undefined,
          sales7d: ads?.totalAdSales7d !== undefined ? round2(ads.totalAdSales7d) : undefined,
          acos7d: calcAcos(ads?.totalAdSpend7d, ads?.totalAdSales7d),
          units30d: sp?.storeTotalUnits30d,
          totalSales30d: sp ? round2(sp.storeTotalSales30d) : undefined,
        }
      : undefined;

  const primaryReport = isListing ? sp : ads;

  return {
    capturedAt: primaryReport?.fetchedAt || Date.now(),
    metricScope,
    reportStartDate: primaryReport?.startDate,
    reportEndDate: primaryReport?.endDate,
    windowLabel: isListing
      ? sp
        ? `${sp.startDate}~${sp.endDate}`
        : undefined
      : ads?.trend7dWindow || (ads ? `${ads.startDate}~${ads.endDate}` : undefined),
    spend7d,
    sales7d,
    acos7d: calcAcos(spend7d, sales7d),
    spend30d,
    sales30d,
    clicks30d: adMetric?.clicks,
    impressions30d: adMetric?.impressions,
    acos30d: calcAcos(spend30d, sales30d),
    units30d: spAsinMetric?.units30d,
    totalSales30d: spAsinMetric ? round2(spAsinMetric.sales30d) : undefined,
    sessions30d: spAsinMetric?.sessions30d,
    conversionRate: spAsinMetric ? round2(spAsinMetric.conversionRate) : undefined,
    beforeBid: beforeMeta?.bid,
    beforeDailyBudget: beforeMeta?.dailyBudget,
    beforeStatus: beforeMeta?.status,
    storeContext,
  };
}

/** 审批执行后登记决策台账（仅 confirmed live apply 采集同对象基线并进入 T+10 归因队列） */
export async function recordApprovalDecisionOutcome(params: {
  workspaceUserId: string;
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
      ? (resObj.before as { bid?: number; dailyBudget?: number; status?: string })
      : undefined;

  let baseline: DecisionMetricSnapshot | null = null;
  if (classification.isApplied) {
    const [adsEntry, spEntry] = await Promise.all([
      getAdsMetricsCacheEntry(params.workspaceUserId),
      getSpSalesTrafficCacheEntry(params.workspaceUserId),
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

  const now = Date.now();
  const hasMatchedBaseline =
    baseline?.metricScope === 'campaign' || baseline?.metricScope === 'sku';

  const outcomeStatus: DecisionOutcomeStatus = classification.isApplied
    ? hasMatchedBaseline
      ? 'pending_observation'
      : 'uncomparable'
    : 'not_applicable';

  const evalDueAt =
    outcomeStatus === 'pending_observation' ? now + ATTRIBUTION_WINDOW_DAYS * DAY_MS : null;

  const resultNote = typeof resObj.note === 'string' ? resObj.note.trim() : '';
  const outcomeSummary = classification.isDryRun
    ? '仅演练校验，未对亚马逊线上数据生效，不纳入效果复盘'
    : classification.isNotApplied
      ? resultNote || '已批准但未向亚马逊发出写请求（无符合条件的启用广告组或无变更），不纳入效果复盘'
      : classification.isUnverified
        ? '缺少明确线上提交凭据，状态待确认，暂不纳入效果复盘'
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

function pctDelta(before?: number, after?: number): number | null {
  if (before === undefined || after === undefined || before <= 0) return null;
  return round2(((after - before) / before) * 100);
}

/** 严格校验对应报表的抓取时间 AND 有效覆盖结束日期（endDate 缺失或非法时一律视为证据不足、不放行） */
function isPrimaryReportFreshAfterDecision(
  report: { fetchedAt: number; endDate?: string } | null,
  decisionCreatedAt: number
): { ok: boolean; reason?: string } {
  if (!report) {
    return { ok: false, reason: '尚无对应业务报表缓存' };
  }
  const minReadyTs = decisionCreatedAt + MIN_POST_REPORT_LAG_MS;
  if (report.fetchedAt < minReadyTs) {
    return { ok: false, reason: '报表抓取时间早于归因窗口最低要求' };
  }
  const endMs = parseReportEndUtcMs(report.endDate);
  if (endMs === null) {
    return { ok: false, reason: '报表缺少合法的覆盖结束日期 (endDate)，证据不足暂不判定' };
  }
  if (endMs < minReadyTs) {
    return { ok: false, reason: `报表覆盖日期 (${report.endDate}) 尚未覆盖变更后完整归因窗口` };
  }
  return { ok: true };
}

function evaluateSingleDecision(
  decision: DecisionOutcomeRecord,
  ads: AdsReportMetrics30d | null,
  sp: SpSalesTrafficReport30d | null,
  now: number
): {
  ready: boolean;
  nextStatus: 'pending_observation' | 'insufficient_sample' | 'uncomparable' | 'evaluated';
  nextEvalDueAt: number | null;
  evaluation: DecisionOutcomeEvaluation | null;
  summary: string;
} {
  const isListing = decision.toolName === 'propose_listing_update';
  const primaryReport = isListing ? sp : ads;

  // 1. 严格按对应业务报表核对抓取时间与合法覆盖日期
  const freshness = isPrimaryReportFreshAfterDecision(primaryReport, decision.createdAt);
  if (!freshness.ok) {
    return {
      ready: false,
      nextStatus: 'pending_observation',
      nextEvalDueAt: now + DAY_MS,
      evaluation: null,
      summary: `待观察（${freshness.reason}）`,
    };
  }

  const base = decision.baseline;
  const post = buildStrictObjectSnapshot({
    toolName: decision.toolName,
    ads,
    sp,
    campaignId: decision.campaignId,
    sku: decision.sku,
    asin: decision.asin,
  });

  // 2. 严格同对象、同口径核对：绝不用全店汇总替代单个活动/商品
  const baseMatched = base && (base.metricScope === 'campaign' || base.metricScope === 'sku');
  const scopeMatches = baseMatched && post.metricScope === base.metricScope;
  if (!scopeMatches) {
    const summary =
      '无法比较：变更前或归因窗口后缺少同一对象的独立指标口径（全店大盘变化不作为单对象效果结论）。';
    return {
      ready: true,
      nextStatus: 'uncomparable',
      nextEvalDueAt: null,
      evaluation: {
        evaluatedAt: now,
        postSnapshot: post,
        deltas: {},
        sampleSufficient: false,
        verdict: 'uncomparable',
        summary,
      },
      summary,
    };
  }

  const spend7dDeltaPct = pctDelta(base.spend7d, post.spend7d);
  const sales7dDeltaPct = pctDelta(base.sales7d, post.sales7d);
  const acos7dDeltaPctPts =
    base.acos7d !== null &&
    base.acos7d !== undefined &&
    post.acos7d !== null &&
    post.acos7d !== undefined
      ? round2(post.acos7d - base.acos7d)
      : null;
  const conversionRateDeltaPctPts =
    base.conversionRate !== undefined && post.conversionRate !== undefined
      ? round2(post.conversionRate - base.conversionRate)
      : null;
  const units30dDeltaPct = pctDelta(base.units30d, post.units30d);

  // 3. 核对是否存在至少一项有效的前后对照差值；缺少基线数值时严禁判成「基本持平」
  const isPause = decision.action === 'pause';
  const hasComparablePair = isListing
    ? conversionRateDeltaPctPts !== null || units30dDeltaPct !== null
    : isPause
      ? spend7dDeltaPct !== null
      : acos7dDeltaPctPts !== null || sales7dDeltaPct !== null || spend7dDeltaPct !== null;

  if (!hasComparablePair) {
    const summary =
      '无法比较：变更前基线或变更后报表缺少可对照的核心指标值，已停止自动判定，避免误判为持平。';
    return {
      ready: true,
      nextStatus: 'uncomparable',
      nextEvalDueAt: null,
      evaluation: {
        evaluatedAt: now,
        postSnapshot: post,
        deltas: {
          spend7dDeltaPct,
          sales7dDeltaPct,
          acos7dDeltaPctPts,
          conversionRateDeltaPctPts,
          units30dDeltaPct,
        },
        sampleSufficient: false,
        verdict: 'uncomparable',
        summary,
      },
      summary,
    };
  }

  // 4. 样本量守门：低流量/低花费噪音保留为「样本不足待观察」
  const sampleSufficient = isListing
    ? (post.sessions30d ?? 0) >= 30 || (post.units30d ?? 0) >= 3
    : isPause
      ? base.spend7d !== undefined && post.spend7d !== undefined
      : (post.spend7d ?? 0) >= 5 || (post.clicks30d ?? 0) >= 15 || (post.sales7d ?? 0) >= 20;

  if (!sampleSufficient) {
    const summary =
      '归因窗口结束但同对象样本量不足（花费/点击/流量未达判定门槛），保留为「待观察」。';
    return {
      ready: true,
      nextStatus: 'insufficient_sample',
      nextEvalDueAt:
        now - decision.createdAt < MAX_OBSERVATION_AGE_MS ? now + RECHECK_INTERVAL_MS : null,
      evaluation: {
        evaluatedAt: now,
        postSnapshot: post,
        deltas: {
          spend7dDeltaPct,
          sales7dDeltaPct,
          acos7dDeltaPctPts,
          conversionRateDeltaPctPts,
          units30dDeltaPct,
        },
        sampleSufficient: false,
        verdict: 'insufficient_sample',
        summary,
      },
      summary,
    };
  }

  // 5. 具备同对象 + 合法覆盖日期 + 有效前后值 + 充足样本后，输出可验证结论
  let verdict: DecisionOutcomeVerdict = 'neutral';
  if (isListing) {
    if ((conversionRateDeltaPctPts ?? 0) >= 1.0 || (units30dDeltaPct ?? 0) >= 10) {
      verdict = 'improved';
    } else if ((conversionRateDeltaPctPts ?? 0) <= -1.0 || (units30dDeltaPct ?? 0) <= -10) {
      verdict = 'regressed';
    }
  } else if (isPause) {
    if ((spend7dDeltaPct ?? 0) <= -30) {
      verdict = 'improved';
    }
  } else if (acos7dDeltaPctPts !== null) {
    if (acos7dDeltaPctPts <= -3 && (sales7dDeltaPct ?? 0) >= -20) {
      verdict = 'improved';
    } else if (acos7dDeltaPctPts >= 3 || (sales7dDeltaPct ?? 0) <= -30) {
      verdict = 'regressed';
    }
  } else if (sales7dDeltaPct !== null) {
    if (sales7dDeltaPct >= 10) verdict = 'improved';
    else if (sales7dDeltaPct <= -15) verdict = 'regressed';
  }

  const parts: string[] = [];
  if (post.spend7d !== undefined) {
    parts.push(
      `7日花费 $${post.spend7d}${spend7dDeltaPct !== null ? ` (${spend7dDeltaPct >= 0 ? '+' : ''}${spend7dDeltaPct}%)` : ''}`
    );
  }
  if (post.sales7d !== undefined) {
    parts.push(
      `7日广告销 $${post.sales7d}${sales7dDeltaPct !== null ? ` (${sales7dDeltaPct >= 0 ? '+' : ''}${sales7dDeltaPct}%)` : ''}`
    );
  }
  if (post.acos7d !== null && post.acos7d !== undefined) {
    parts.push(
      `7日 ACOS ${post.acos7d}%${acos7dDeltaPctPts !== null ? ` (${acos7dDeltaPctPts >= 0 ? '+' : ''}${acos7dDeltaPctPts}pp)` : ''}`
    );
  }
  if (isListing && post.conversionRate !== undefined) {
    parts.push(
      `30日转化率 ${post.conversionRate}%${conversionRateDeltaPctPts !== null ? ` (${conversionRateDeltaPctPts >= 0 ? '+' : ''}${conversionRateDeltaPctPts}pp)` : ''}`
    );
  }
  if (isListing && post.units30d !== undefined) {
    parts.push(
      `30日销量 ${post.units30d} 件${units30dDeltaPct !== null ? ` (${units30dDeltaPct >= 0 ? '+' : ''}${units30dDeltaPct}%)` : ''}`
    );
  }

  const verdictLabel =
    verdict === 'improved' ? '指标向好' : verdict === 'regressed' ? '指标承压/回落' : '指标基本持平';
  const scopeLabel = post.metricScope === 'campaign' ? '同广告活动口径' : '同 SKU/ASIN 口径';
  const windowCaveat = isListing
    ? '注：SP-API 为 30 日滚动窗口（含部分变更前数据），且受大盘与同期动作影响，仅作后窗观察而非因果定论。'
    : '注：仅代表归因后窗观察到的同对象变化，受大盘与同期操作影响，非严格因果定论。';
  const summary = `后窗观察（${verdictLabel} · ${scopeLabel}）：${parts.join('，')}。${windowCaveat}`;

  return {
    ready: true,
    nextStatus: 'evaluated',
    nextEvalDueAt: null,
    evaluation: {
      evaluatedAt: now,
      postSnapshot: post,
      deltas: {
        spend7dDeltaPct,
        sales7dDeltaPct,
        acos7dDeltaPctPts,
        conversionRateDeltaPctPts,
        units30dDeltaPct,
      },
      sampleSufficient: true,
      verdict,
      summary,
    },
    summary,
  };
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
}

/**
 * 定时归因回填推进器（接入 /api/cron/sync-reports）：
 * 1. 扫描到期决策，严格核对同对象、对应报表新鲜度与合法覆盖日期、前后值后写入台账并置 `kb_synced = 0`；
 * 2. 回写 RAG 知识库，成功才置 `kb_synced = 1`；
 * 3. 重试所有执行模式（applied / dry_run / not_applied / unverified）中 `kb_synced = 0` 的未同步记录。
 */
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
  };

  const adsByUser = new Map<string, AdsReportMetrics30d | null>();
  const spByUser = new Map<string, SpSalesTrafficReport30d | null>();
  const touchedDecisionIds = new Set<string>();

  for (const decision of due) {
    touchedDecisionIds.add(decision.decisionId);
    if (!adsByUser.has(decision.workspaceUserId)) {
      const [adsEntry, spEntry] = await Promise.all([
        getAdsMetricsCacheEntry(decision.workspaceUserId),
        getSpSalesTrafficCacheEntry(decision.workspaceUserId),
      ]);
      adsByUser.set(decision.workspaceUserId, adsEntry?.metrics ?? null);
      spByUser.set(decision.workspaceUserId, spEntry?.data ?? null);
    }

    const evalRes = evaluateSingleDecision(
      decision,
      adsByUser.get(decision.workspaceUserId) ?? null,
      spByUser.get(decision.workspaceUserId) ?? null,
      now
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

    const synced = await syncDecisionRecordToKb({
      ...decision,
      outcomeStatus: evalRes.nextStatus,
      evalDueAt: evalRes.nextEvalDueAt,
      evaluatedAt: evalRes.evaluation?.evaluatedAt ?? now,
      outcome: evalRes.evaluation,
      outcomeVerdict: evalRes.evaluation?.verdict ?? null,
      outcomeSummary: evalRes.summary,
      kbSynced: false,
    });
    if (synced) report.kbSynced += 1;
  }

  // 重试全部执行模式下台账已落盘但知识库回写尚未成功（kb_synced = 0）的记录
  const unsynced = await listUnsyncedDecisionOutcomes(20);
  for (const item of unsynced) {
    if (touchedDecisionIds.has(item.decisionId)) continue;
    const ok = await syncDecisionRecordToKb(item);
    if (ok) report.kbRetrySynced += 1;
  }

  return report;
}
