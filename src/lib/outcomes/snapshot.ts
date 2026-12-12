import type { AdsReportMetrics30d, AsinAdMetric } from '@/lib/db/ads-metrics-db';
import type { DecisionMetricSnapshot } from '@/lib/db/decision-outcomes-db';
import type { SpSalesTrafficReport30d } from '@/lib/db/reports-cache-db';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MIN_POST_REPORT_LAG_MS = 7 * DAY_MS;

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function calcAcos(spend?: number, sales?: number): number | null {
  if (spend === undefined || sales === undefined) return null;
  if (spend <= 0) return 0;
  if (sales <= 0) return null;
  return round2((spend / sales) * 100);
}

export function pctDelta(before?: number, after?: number): number | null {
  if (before === undefined || after === undefined || before <= 0) return null;
  return round2(((after - before) / before) * 100);
}

function parseReportEndUtcMs(dateStr?: string): number | null {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const ms = Date.parse(`${dateStr}T23:59:59Z`);
  return Number.isFinite(ms) ? ms : null;
}

/** 按大小写不敏感方式从 Ads 报表缓存中反查 SKU 对应的 ASIN，供 Listing 决策对齐销售流量报表 */
export function resolveAsinFromAdsCache(
  ads: AdsReportMetrics30d | null,
  sku?: string | null
): string | null {
  if (!ads?.skuToAsin || !sku?.trim()) return null;
  const key = sku.trim();
  const direct = ads.skuToAsin[key] ?? ads.skuToAsin[key.toUpperCase()];
  if (direct) return direct;
  const found = Object.entries(ads.skuToAsin).find(
    ([k]) => k.toLowerCase() === key.toLowerCase()
  );
  return found?.[1] ?? null;
}

/** 严格按 campaignId → SKU → ASIN 顺序精确匹配单对象广告指标，匹配不到直接返回 unmatched 绝不降级全店 */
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

/** 严格按同对象（campaignId 或已核实 SKU/ASIN）采集指标快照，绝不用全店汇总顶替 */
export function buildStrictObjectSnapshot(params: {
  toolName: string;
  ads: AdsReportMetrics30d | null;
  sp: SpSalesTrafficReport30d | null;
  campaignId?: string | null;
  sku?: string | null;
  asin?: string | null;
  beforeMeta?: { bid?: number; dailyBudget?: number; status?: string; adGroupIds?: string[] };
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
    beforeAdGroupIds: beforeMeta?.adGroupIds,
    beforeDailyBudget: beforeMeta?.dailyBudget,
    beforeStatus: beforeMeta?.status,
    storeContext,
  };
}

/** 严格校验对应报表的抓取时间 AND 有效覆盖结束日期（endDate 缺失或非法时一律视为证据不足、不放行） */
export function isPrimaryReportFreshAfterDecision(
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
