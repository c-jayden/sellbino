import zlib from 'node:zlib';
import {
  AdsReportMetrics30d,
  AsinAdMetric,
  PendingAdsReportJob,
} from '../db/ads-metrics-db';
import {
  AdsSearchTermsReport30d,
  SearchTermRow,
} from '../db/reports-cache-db';
import { getLwaAccessToken } from './lwa-auth';
import { AmazonLiveConfig, AmazonRegion } from './types';

const ADS_ENDPOINTS: Record<AmazonRegion, string> = {
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
};

function formatDateYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function extractDuplicateReportId(rawText: string): string | null {
  const uuidMatch = rawText.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
  );
  return uuidMatch?.[0] ?? null;
}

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

async function getAdsAuthHeaders(config: AmazonLiveConfig): Promise<Record<string, string>> {
  if (
    !config.adsClientId ||
    !config.adsClientSecret ||
    !config.adsRefreshToken ||
    !config.adsProfileId
  ) {
    throw new Error('未配置完整的 Ads Client ID / Secret / Refresh Token / Profile ID');
  }

  const accessToken = await getLwaAccessToken({
    cacheKey: `ads:${config.adsClientId}`,
    clientId: config.adsClientId,
    clientSecret: config.adsClientSecret,
    refreshToken: config.adsRefreshToken,
  });

  return {
    Authorization: `Bearer ${accessToken}`,
    'Amazon-Advertising-API-ClientId': config.adsClientId,
    'Amazon-Advertising-API-Scope': config.adsProfileId,
  };
}

/** Step 1: 向 Amazon Ads Reporting v3 提交异步报表任务并立即返回 reportId（不阻塞等待） */
export async function createAds30dReportJob(
  config: AmazonLiveConfig
): Promise<PendingAdsReportJob> {
  const authHeaders = await getAdsAuthHeaders(config);
  const endpoint = ADS_ENDPOINTS[config.region];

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
    const errText = await createRes.text();
    reportId = extractDuplicateReportId(errText);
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

  return {
    reportId,
    startDate,
    endDate,
    createdAt: Date.now(),
  };
}

/** Step 2: 单次无状态检查异步报表进度；若 COMPLETED 则自动下载解压并汇总 */
export async function checkAdsReportJobOnce(
  config: AmazonLiveConfig,
  job: PendingAdsReportJob
): Promise<
  | { status: 'syncing' }
  | { status: 'ready'; metrics: AdsReportMetrics30d }
  | { status: 'failed'; error: string }
> {
  const authHeaders = await getAdsAuthHeaders(config);
  const endpoint = ADS_ENDPOINTS[config.region];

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

  // 下载 S3 预签名 GZIP_JSON 并解压汇总（严禁给 S3 传 Amazon Auth 头）
  const dlRes = await fetch(statusJson.url);
  if (!dlRes.ok) {
    return { status: 'failed', error: `下载 Ads 报表文件失败 (${dlRes.status})` };
  }
  const rawBuf = Buffer.from(await dlRes.arrayBuffer());
  const jsonText =
    rawBuf[0] === 0x1f && rawBuf[1] === 0x8b
      ? zlib.gunzipSync(rawBuf).toString('utf-8')
      : rawBuf.toString('utf-8');

  const rows = JSON.parse(jsonText) as SpAdvertisedProductRow[];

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

  // 计算近 7 天稳定归因窗口：endDate 往前推 2 天起算（T-9 ~ T-3），规避 48~72h 归因延迟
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
    if (asin) {
      const prev = byAsin[asin] ?? {
        spend: 0,
        sales: 0,
        clicks: 0,
        impressions: 0,
        spend7d: 0,
        sales7d: 0,
      };
      byAsin[asin] = {
        spend: Number((prev.spend + spend).toFixed(2)),
        sales: Number((prev.sales + sales).toFixed(2)),
        clicks: prev.clicks + clicks,
        impressions: prev.impressions + impressions,
        spend7d: Number(((prev.spend7d ?? 0) + (inStable7d ? spend : 0)).toFixed(2)),
        sales7d: Number(((prev.sales7d ?? 0) + (inStable7d ? sales : 0)).toFixed(2)),
      };
    }

    const sku = row.advertisedSku?.trim();
    if (sku) {
      if (asin && !skuToAsin[sku]) {
        skuToAsin[sku] = asin;
      }
      const prev = bySku[sku] ?? {
        spend: 0,
        sales: 0,
        clicks: 0,
        impressions: 0,
        spend7d: 0,
        sales7d: 0,
      };
      bySku[sku] = {
        spend: Number((prev.spend + spend).toFixed(2)),
        sales: Number((prev.sales + sales).toFixed(2)),
        clicks: prev.clicks + clicks,
        impressions: prev.impressions + impressions,
        spend7d: Number(((prev.spend7d ?? 0) + (inStable7d ? spend : 0)).toFixed(2)),
        sales7d: Number(((prev.sales7d ?? 0) + (inStable7d ? sales : 0)).toFixed(2)),
      };
    }

    const campaignId =
      row.campaignId !== undefined && row.campaignId !== null ? String(row.campaignId).trim() : '';
    if (campaignId) {
      const prev = byCampaign[campaignId] ?? {
        spend: 0,
        sales: 0,
        clicks: 0,
        impressions: 0,
        spend7d: 0,
        sales7d: 0,
      };
      byCampaign[campaignId] = {
        spend: Number((prev.spend + spend).toFixed(2)),
        sales: Number((prev.sales + sales).toFixed(2)),
        clicks: prev.clicks + clicks,
        impressions: prev.impressions + impressions,
        spend7d: Number(((prev.spend7d ?? 0) + (inStable7d ? spend : 0)).toFixed(2)),
        sales7d: Number(((prev.sales7d ?? 0) + (inStable7d ? sales : 0)).toFixed(2)),
      };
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

interface SpSearchTermApiRow {
  campaignId?: string | number;
  campaignName?: string;
  searchTerm?: string;
  cost?: number | string;
  sales14d?: number | string;
  clicks?: number | string;
  impressions?: number | string;
  purchases14d?: number | string;
}

/** Step 1 (Search Terms): 提交近 30 天广告搜索词报表（spSearchTerm），定位烧钱无效词与高转化出单词 */
export async function createAdsSearchTerms30dJob(
  config: AmazonLiveConfig
): Promise<PendingAdsReportJob> {
  const authHeaders = await getAdsAuthHeaders(config);
  const endpoint = ADS_ENDPOINTS[config.region];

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
      name: `SellBino SP Search Terms ${startDate}_${endDate}`,
      startDate,
      endDate,
      configuration: {
        adProduct: 'SPONSORED_PRODUCTS',
        groupBy: ['searchTerm'],
        columns: [
          'campaignId',
          'campaignName',
          'searchTerm',
          'cost',
          'sales14d',
          'clicks',
          'impressions',
          'purchases14d',
        ],
        reportTypeId: 'spSearchTerm',
        timeUnit: 'SUMMARY',
        format: 'GZIP_JSON',
      },
    }),
  });

  let reportId: string | null = null;
  if (createRes.status === 425) {
    const errText = await createRes.text();
    reportId = extractDuplicateReportId(errText);
  } else if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`创建 Ads 搜索词报表失败 (${createRes.status}): ${errText.slice(0, 240)}`);
  } else {
    const createJson = (await createRes.json()) as { reportId?: string };
    reportId = createJson.reportId ?? null;
  }

  if (!reportId) {
    throw new Error('Amazon Ads 搜索词报表未返回有效的 reportId');
  }

  return {
    reportId,
    startDate,
    endDate,
    createdAt: Date.now(),
  };
}

/** Step 2 (Search Terms): 单次无状态检查搜索词报表状态，完成后提炼烧钱无效词 Top30 与高转化词 Top30 */
export async function checkAdsSearchTermsJobOnce(
  config: AmazonLiveConfig,
  job: PendingAdsReportJob
): Promise<
  | { status: 'syncing' }
  | { status: 'ready'; report: AdsSearchTermsReport30d }
  | { status: 'failed'; error: string }
> {
  const authHeaders = await getAdsAuthHeaders(config);
  const endpoint = ADS_ENDPOINTS[config.region];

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
      error: `查询 Ads 搜索词报表状态失败 (${statusRes.status}): ${errText.slice(0, 200)}`,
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
      error: `Amazon Ads 搜索词报表生成失败：${statusJson.failureReason || '未知原因'}`,
    };
  }

  if (statusJson.status !== 'COMPLETED' || !statusJson.url) {
    return { status: 'syncing' };
  }

  const dlRes = await fetch(statusJson.url);
  if (!dlRes.ok) {
    return { status: 'failed', error: `下载搜索词报表失败 (${dlRes.status})` };
  }
  const rawBuf = Buffer.from(await dlRes.arrayBuffer());
  const jsonText =
    rawBuf[0] === 0x1f && rawBuf[1] === 0x8b
      ? zlib.gunzipSync(rawBuf).toString('utf-8')
      : rawBuf.toString('utf-8');

  const rawRows = JSON.parse(jsonText) as SpSearchTermApiRow[];
  // 按 (campaignId + searchTerm) 聚合：同一活动下不同匹配方式/投放词触发同一搜索词时合并统计，避免重复行
  const mergedMap = new Map<string, SearchTermRow>();
  for (const r of rawRows) {
    const campaignId = String(r.campaignId ?? '').trim();
    const campaignName = String(r.campaignName ?? '').trim();
    const searchTerm = String(r.searchTerm ?? '').trim();
    if (!searchTerm) continue;

    const spend = Number(r.cost) || 0;
    const sales = Number(r.sales14d) || 0;
    const clicks = Number(r.clicks) || 0;
    const impressions = Number(r.impressions) || 0;
    const orders = Number(r.purchases14d) || 0;
    if (spend === 0 && sales === 0) continue;

    const key = `${campaignId}::${searchTerm.toLowerCase()}`;
    const prev = mergedMap.get(key);
    if (prev) {
      prev.spend = Number((prev.spend + spend).toFixed(2));
      prev.sales = Number((prev.sales + sales).toFixed(2));
      prev.clicks += clicks;
      prev.impressions += impressions;
      prev.orders += orders;
      prev.acos = prev.sales > 0 ? Number(((prev.spend / prev.sales) * 100).toFixed(1)) : null;
    } else {
      mergedMap.set(key, {
        campaignId,
        campaignName,
        searchTerm,
        spend: Number(spend.toFixed(2)),
        sales: Number(sales.toFixed(2)),
        clicks,
        impressions,
        orders,
        acos: sales > 0 ? Number(((spend / sales) * 100).toFixed(1)) : null,
      });
    }
  }
  const rows = Array.from(mergedMap.values());

  const wastedTerms = rows
    .filter((r) => r.spend > 0 && r.sales === 0)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 100);

  const topConvertingTerms = rows
    .filter((r) => r.sales > 0)
    .sort((a, b) => b.sales - a.sales)
    .slice(0, 100);

  const allTopSpendTerms = [...rows]
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 300);

  return {
    status: 'ready',
    report: {
      startDate: job.startDate,
      endDate: job.endDate,
      totalRows: rows.length,
      wastedTerms,
      topConvertingTerms,
      allTopSpendTerms,
      fetchedAt: Date.now(),
    },
  };
}
