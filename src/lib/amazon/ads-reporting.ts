import type {
  AdsReportMetrics30d,
  AsinAdMetric,
  PendingAdsReportJob,
} from '../db/ads-metrics-db';
import {
  ADS_REPORT_ENDPOINTS,
  checkAdsSearchTermsJobOnce,
  createAdsSearchTerms30dJob,
  downloadAndGunzipJson,
  extractDuplicateReportId,
  formatDateYmd,
  getAdsReportAuthHeaders,
} from './ads-search-terms-report';
import type { AmazonLiveConfig } from './types';

export { checkAdsSearchTermsJobOnce, createAdsSearchTerms30dJob };

interface SpAdvertisedProductRow {
  date?: string;
  campaignId?: string | number;
  advertisedAsin?: string;
  advertisedSku?: string;
  cost?: number | string;
  sales14d?: number | string;
  clicks?: number | string;
  impressions?: number | string;
}

function accumulateMetric(
  target: Record<string, AsinAdMetric>,
  key: string,
  spend: number,
  sales: number,
  clicks: number,
  impressions: number,
  inStable7d: boolean
) {
  const prev = target[key] ?? {
    spend: 0,
    sales: 0,
    clicks: 0,
    impressions: 0,
    spend7d: 0,
    sales7d: 0,
  };
  target[key] = {
    spend: Number((prev.spend + spend).toFixed(2)),
    sales: Number((prev.sales + sales).toFixed(2)),
    clicks: prev.clicks + clicks,
    impressions: prev.impressions + impressions,
    spend7d: Number(((prev.spend7d ?? 0) + (inStable7d ? spend : 0)).toFixed(2)),
    sales7d: Number(((prev.sales7d ?? 0) + (inStable7d ? sales : 0)).toFixed(2)),
  };
}

/** Step 1: 向 Amazon Ads Reporting v3 提交异步商品广告报表并立即返回 reportId */
export async function createAds30dReportJob(
  config: AmazonLiveConfig
): Promise<PendingAdsReportJob> {
  const authHeaders = await getAdsReportAuthHeaders(config);
  const endpoint = ADS_REPORT_ENDPOINTS[config.region];

  const end = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const start = new Date(end.getTime() - 29 * 24 * 60 * 60 * 1000);
  const startDate = formatDateYmd(start);
  const endDate = formatDateYmd(end);

  const createRes = await fetch(`${endpoint}/reporting/reports`, {
    method: 'POST',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/vnd.createasyncreportrequest.v3+json',
      Accept: 'application/vnd.createasyncreportrequest.v3+json',
    },
    body: JSON.stringify({
      name: `SellBino SP Advertised Product ${startDate}_${endDate}`,
      startDate,
      endDate,
      configuration: {
        adProduct: 'SPONSORED_PRODUCTS',
        groupBy: ['advertiser'],
        columns: [
          'date',
          'campaignId',
          'advertisedAsin',
          'advertisedSku',
          'cost',
          'sales14d',
          'clicks',
          'impressions',
        ],
        reportTypeId: 'spAdvertisedProduct',
        timeUnit: 'DAILY',
        format: 'GZIP_JSON',
      },
    }),
  });

  let reportId: string | null = null;
  if (createRes.status === 425) {
    reportId = extractDuplicateReportId(await createRes.text());
  } else if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`创建 Ads Reporting v3 报表失败 (${createRes.status}): ${errText.slice(0, 240)}`);
  } else {
    const createJson = (await createRes.json()) as { reportId?: string };
    reportId = createJson.reportId ?? null;
  }

  if (!reportId) {
    throw new Error('Amazon Ads Reporting API 未返回有效的 reportId');
  }

  return { reportId, startDate, endDate, createdAt: Date.now() };
}

/** Step 2: 单次无状态检查异步报表进度；COMPLETED 后下载解压并按 ASIN/SKU/Campaign 聚合 */
export async function checkAdsReportJobOnce(
  config: AmazonLiveConfig,
  job: PendingAdsReportJob
): Promise<
  | { status: 'syncing' }
  | { status: 'ready'; metrics: AdsReportMetrics30d }
  | { status: 'failed'; error: string }
> {
  const authHeaders = await getAdsReportAuthHeaders(config);
  const endpoint = ADS_REPORT_ENDPOINTS[config.region];

  const statusRes = await fetch(`${endpoint}/reporting/reports/${job.reportId}`, {
    method: 'GET',
    headers: {
      ...authHeaders,
      Accept: 'application/vnd.getasyncreportresponse.v3+json',
    },
  });

  if (!statusRes.ok) {
    const errText = await statusRes.text();
    return {
      status: 'failed',
      error: `查询 Ads 报表状态失败 (${statusRes.status}): ${errText.slice(0, 200)}`,
    };
  }

  const statusJson = (await statusRes.json()) as {
    status?: string;
    url?: string;
    failureReason?: string;
  };

  if (statusJson.status === 'FAILED') {
    return {
      status: 'failed',
      error: `Amazon Ads 报表生成失败：${statusJson.failureReason || '未知原因'}`,
    };
  }

  if (statusJson.status !== 'COMPLETED' || !statusJson.url) {
    return { status: 'syncing' };
  }

  let rows: SpAdvertisedProductRow[];
  try {
    rows = await downloadAndGunzipJson<SpAdvertisedProductRow[]>(statusJson.url);
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : '下载 Ads 报表失败' };
  }

  const byAsin: Record<string, AsinAdMetric> = {};
  const bySku: Record<string, AsinAdMetric> = {};
  const byCampaign: Record<string, AsinAdMetric> = {};
  const skuToAsin: Record<string, string> = {};
  let totalAdSpend30d = 0;
  let totalAdSales30d = 0;
  let totalClicks30d = 0;
  let totalImpressions30d = 0;
  let totalAdSpend7d = 0;
  let totalAdSales7d = 0;

  const endMs = new Date(`${job.endDate}T00:00:00Z`).getTime();
  const win7EndStr = formatDateYmd(new Date(endMs - 2 * 24 * 60 * 60 * 1000));
  const win7StartStr = formatDateYmd(new Date(endMs - 8 * 24 * 60 * 60 * 1000));
  let hasDailyDates = false;

  for (const row of rows) {
    const spend = Number(row.cost) || 0;
    const sales = Number(row.sales14d) || 0;
    const clicks = Number(row.clicks) || 0;
    const impressions = Number(row.impressions) || 0;
    const rowDate = row.date?.slice(0, 10) ?? '';
    const inStable7d = Boolean(rowDate && rowDate >= win7StartStr && rowDate <= win7EndStr);
    if (rowDate) hasDailyDates = true;

    totalAdSpend30d += spend;
    totalAdSales30d += sales;
    totalClicks30d += clicks;
    totalImpressions30d += impressions;
    if (inStable7d) {
      totalAdSpend7d += spend;
      totalAdSales7d += sales;
    }

    const asin = row.advertisedAsin?.trim();
    if (asin) accumulateMetric(byAsin, asin, spend, sales, clicks, impressions, inStable7d);

    const sku = row.advertisedSku?.trim();
    if (sku) {
      if (asin && !skuToAsin[sku]) skuToAsin[sku] = asin;
      accumulateMetric(bySku, sku, spend, sales, clicks, impressions, inStable7d);
    }

    const campaignId =
      row.campaignId !== undefined && row.campaignId !== null ? String(row.campaignId).trim() : '';
    if (campaignId) {
      accumulateMetric(byCampaign, campaignId, spend, sales, clicks, impressions, inStable7d);
    }
  }

  return {
    status: 'ready',
    metrics: {
      totalAdSpend30d: Number(totalAdSpend30d.toFixed(2)),
      totalAdSales30d: Number(totalAdSales30d.toFixed(2)),
      totalClicks30d,
      totalImpressions30d,
      ...(hasDailyDates
        ? {
            totalAdSpend7d: Number(totalAdSpend7d.toFixed(2)),
            totalAdSales7d: Number(totalAdSales7d.toFixed(2)),
            trend7dWindow: `${win7StartStr} ~ ${win7EndStr}`,
          }
        : {}),
      byAsin,
      bySku,
      byCampaign,
      skuToAsin,
      startDate: job.startDate,
      endDate: job.endDate,
      fetchedAt: Date.now(),
    },
  };
}
