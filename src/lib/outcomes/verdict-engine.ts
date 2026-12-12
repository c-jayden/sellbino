import type { AdsReportMetrics30d } from '@/lib/db/ads-metrics-db';
import type {
  DecisionOutcomeEvaluation,
  DecisionOutcomeRecord,
  DecisionOutcomeVerdict,
} from '@/lib/db/decision-outcomes-db';
import type { SpSalesTrafficReport30d } from '@/lib/db/reports-cache-db';
import {
  buildStrictObjectSnapshot,
  DAY_MS,
  isPrimaryReportFreshAfterDecision,
  pctDelta,
  round2,
} from './snapshot';

const RECHECK_INTERVAL_MS = 7 * DAY_MS;
const MAX_OBSERVATION_AGE_MS = 30 * DAY_MS;

export interface SingleDecisionEvalResult {
  ready: boolean;
  nextStatus: 'pending_observation' | 'insufficient_sample' | 'uncomparable' | 'evaluated';
  nextEvalDueAt: number | null;
  evaluation: DecisionOutcomeEvaluation | null;
  summary: string;
}

/** 纯函数：对单条已生效决策执行报表新鲜度、同对象口径、前后差值与样本量核验，输出后窗观察结论 */
export function evaluateSingleDecision(
  decision: DecisionOutcomeRecord,
  ads: AdsReportMetrics30d | null,
  sp: SpSalesTrafficReport30d | null,
  now: number,
  reportScope?: string
): SingleDecisionEvalResult {
  if (reportScope && decision.baseline?.reportScope !== reportScope) {
    return {
      ready: true,
      nextStatus: 'uncomparable',
      nextEvalDueAt: null,
      evaluation: null,
      summary: '无法比较：站点或授权已变更，或旧基线未记录站点，已停止本次自动评估。',
    };
  }
  const isListing = decision.toolName === 'propose_listing_update';
  const primaryReport = isListing ? sp : ads;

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
  const deltas = {
    spend7dDeltaPct,
    sales7dDeltaPct,
    acos7dDeltaPctPts,
    conversionRateDeltaPctPts,
    units30dDeltaPct,
  };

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
        deltas,
        sampleSufficient: false,
        verdict: 'uncomparable',
        summary,
      },
      summary,
    };
  }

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
        deltas,
        sampleSufficient: false,
        verdict: 'insufficient_sample',
        summary,
      },
      summary,
    };
  }

  let verdict: DecisionOutcomeVerdict = 'neutral';
  if (isListing) {
    if ((conversionRateDeltaPctPts ?? 0) >= 1.0 || (units30dDeltaPct ?? 0) >= 10) {
      verdict = 'improved';
    } else if ((conversionRateDeltaPctPts ?? 0) <= -1.0 || (units30dDeltaPct ?? 0) <= -10) {
      verdict = 'regressed';
    }
  } else if (isPause) {
    if ((spend7dDeltaPct ?? 0) <= -30) verdict = 'improved';
  } else if (acos7dDeltaPctPts !== null) {
    if (acos7dDeltaPctPts <= -3 && (sales7dDeltaPct ?? 0) >= -20) verdict = 'improved';
    else if (acos7dDeltaPctPts >= 3 || (sales7dDeltaPct ?? 0) <= -30) verdict = 'regressed';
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
      deltas,
      sampleSufficient: true,
      verdict,
      summary,
    },
    summary,
  };
}
