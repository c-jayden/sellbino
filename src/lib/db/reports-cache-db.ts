import { amazonReportKey } from './amazon-settings-db';
import { getD1 } from './d1';

/**
 * 服务端 Cloudflare D1 通用报表 SWR 缓存仓库（按工作区、站点与授权隔离，6 小时新鲜期 + 过期可降级复用）
 */

export interface AsinSalesTrafficMetric {
  asin: string;
  units30d: number;
  sales30d: number;
  sessions30d: number;
  conversionRate: number; // % (0~100)
  buyBoxPct?: number;
}

export interface SpSalesTrafficReport30d {
  startDate: string;
  endDate: string;
  storeTotalSales30d: number;
  storeTotalUnits30d: number;
  byAsin: Record<string, AsinSalesTrafficMetric>;
  fetchedAt: number;
}

export interface SearchTermRow {
  campaignId: string;
  campaignName: string;
  searchTerm: string;
  spend: number;
  sales: number;
  clicks: number;
  impressions: number;
  orders: number;
  acos: number | null;
}

export interface AdsSearchTermsReport30d {
  startDate: string;
  endDate: string;
  totalRows: number;
  wastedTerms: SearchTermRow[];
  topConvertingTerms: SearchTermRow[];
  allTopSpendTerms: SearchTermRow[];
  fetchedAt: number;
}

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 小时

async function getCacheEntry<T>(cacheKey: string): Promise<{ data: T; isStale: boolean } | null> {
  try {
    const db = await getD1();
    const row = await db
      .prepare('SELECT payload_json, fetched_at FROM user_reports_cache WHERE cache_key = ?')
      .bind(cacheKey)
      .first<{ payload_json?: string; fetched_at?: number }>();

    if (!row?.payload_json || !row.fetched_at) return null;
    return {
      data: JSON.parse(row.payload_json) as T,
      isStale: Date.now() - row.fetched_at > CACHE_TTL_MS,
    };
  } catch {
    return null;
  }
}

async function saveCacheEntry(cacheKey: string, data: unknown, fetchedAt: number): Promise<void> {
  const db = await getD1();
  await db
    .prepare(
      `INSERT INTO user_reports_cache (cache_key, payload_json, fetched_at)
       VALUES (?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         fetched_at = excluded.fetched_at`
    )
    .bind(cacheKey, JSON.stringify(data), fetchedAt)
    .run();
}

export async function getSpSalesTrafficCacheEntry(userId: string, scope?: string) {
  return getCacheEntry<SpSalesTrafficReport30d>(`${await amazonReportKey(userId, scope)}:sp_sales_traffic_30d`);
}

export async function saveSpSalesTrafficCache(userId: string, report: SpSalesTrafficReport30d, scope?: string) {
  return saveCacheEntry(`${await amazonReportKey(userId, scope)}:sp_sales_traffic_30d`, report, report.fetchedAt);
}

export async function getAdsSearchTermsCacheEntry(userId: string, scope?: string) {
  return getCacheEntry<AdsSearchTermsReport30d>(`${await amazonReportKey(userId, scope)}:ads_search_terms_30d`);
}

export async function saveAdsSearchTermsCache(userId: string, report: AdsSearchTermsReport30d, scope?: string) {
  return saveCacheEntry(`${await amazonReportKey(userId, scope)}:ads_search_terms_30d`, report, report.fetchedAt);
}
