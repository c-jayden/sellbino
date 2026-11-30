import zlib from 'node:zlib';
import type { PendingAdsReportJob } from '../db/ads-metrics-db';
import type { AdsSearchTermsReport30d, SearchTermRow } from '../db/reports-cache-db';
import { getLwaAccessToken } from './lwa-auth';
import type { AmazonLiveConfig, AmazonRegion } from './types';

export const ADS_REPORT_ENDPOINTS: Record<AmazonRegion, string> = {
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
};

export function formatDateYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function extractDuplicateReportId(rawText: string): string | null {
  const uuidMatch = rawText.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
  );
  return uuidMatch?.[0] ?? null;
}

export async function getAdsReportAuthHeaders(
  config: AmazonLiveConfig
): Promise<Record<string, string>> {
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

export async function downloadAndGunzipJson<T>(url: string): Promise<T> {
  const dlRes = await fetch(url);
  if (!dlRes.ok) {
    throw new Error(`下载 Ads 报表文件失败 (${dlRes.status})`);
  }
  const rawBuf = Buffer.from(await dlRes.arrayBuffer());
  const jsonText =
    rawBuf[0] === 0x1f && rawBuf[1] === 0x8b
      ? zlib.gunzipSync(rawBuf).toString('utf-8')
      : rawBuf.toString('utf-8');
  return JSON.parse(jsonText) as T;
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

/** 提交近 30 天广告搜索词报表（spSearchTerm） */
export async function createAdsSearchTerms30dJob(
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
    reportId = extractDuplicateReportId(await createRes.text());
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

  return { reportId, startDate, endDate, createdAt: Date.now() };
}

/** 单次无状态检查搜索词报表状态，完成后提炼烧钱无效词与高转化词 */
export async function checkAdsSearchTermsJobOnce(
  config: AmazonLiveConfig,
  job: PendingAdsReportJob
): Promise<
  | { status: 'syncing' }
  | { status: 'ready'; report: AdsSearchTermsReport30d }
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

  let rawRows: SpSearchTermApiRow[];
  try {
    rawRows = await downloadAndGunzipJson<SpSearchTermApiRow[]>(statusJson.url);
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : '下载搜索词报表失败' };
  }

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

  return {
    status: 'ready',
    report: {
      startDate: job.startDate,
      endDate: job.endDate,
      totalRows: rows.length,
      wastedTerms: rows
        .filter((r) => r.spend > 0 && r.sales === 0)
        .sort((a, b) => b.spend - a.spend)
        .slice(0, 100),
      topConvertingTerms: rows
        .filter((r) => r.sales > 0)
        .sort((a, b) => b.sales - a.sales)
        .slice(0, 100),
      allTopSpendTerms: [...rows].sort((a, b) => b.spend - a.spend).slice(0, 300),
      fetchedAt: Date.now(),
    },
  };
}
