import { amazonReportKey } from './amazon-settings-db';
import { getD1 } from './d1';

/**
 * 服务端 Cloudflare D1 亚马逊广告 30 天归因报表缓存 & 持久化异步任务队列（按工作区、站点与授权隔离）
 */

export interface AsinAdMetric {
  spend: number;
  sales: number;
  clicks: number;
  impressions: number;
  /** 近 7 天稳定窗口（T-9 ~ T-3，避开近 2 天归因延迟）广告花费 */
  spend7d?: number;
  /** 近 7 天稳定窗口广告归因销售额 */
  sales7d?: number;
}

export interface AdsReportMetrics30d {
  totalAdSpend30d: number;
  totalAdSales30d: number;
  totalClicks30d: number;
  totalImpressions30d: number;
  totalAdSpend7d?: number;
  totalAdSales7d?: number;
  trend7dWindow?: string;
  byAsin: Record<string, AsinAdMetric>;
  bySku: Record<string, AsinAdMetric>;
  /** 按 campaignId 聚合的同口径 7d/30d 广告指标（供广告活动级决策效果归因直接匹配） */
  byCampaign?: Record<string, AsinAdMetric>;
  /** 从广告商品报表提取的已核实 SKU -> ASIN 映射（供 Listing 变更关联 SP-API 销售报表） */
  skuToAsin?: Record<string, string>;
  startDate: string;
  endDate: string;
  fetchedAt: number;
}

export interface PendingAdsReportJob {
  reportId: string;
  startDate: string;
  endDate: string;
  createdAt: number;
}

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 小时
const PENDING_TTL_MS = 45 * 60 * 1000; // 单个异步报表最多追踪 45 分钟

export async function getAdsMetricsCacheEntry(
  userId: string,
  scope?: string
): Promise<{ metrics: AdsReportMetrics30d; isStale: boolean } | null> {
  try {
    const db = await getD1();
    const cacheKey = await amazonReportKey(userId, scope);
    const row = await db
      .prepare('SELECT payload_json, fetched_at FROM user_ads_metrics_cache WHERE user_id = ?')
      .bind(cacheKey)
      .first<{ payload_json?: string; fetched_at?: number }>();

    if (!row?.payload_json || !row.fetched_at) return null;
    return {
      metrics: JSON.parse(row.payload_json) as AdsReportMetrics30d,
      isStale: Date.now() - row.fetched_at > CACHE_TTL_MS,
    };
  } catch {
    return null;
  }
}

export async function getCachedAdsMetrics30d(userId: string, scope?: string): Promise<AdsReportMetrics30d | null> {
  const entry = await getAdsMetricsCacheEntry(userId, scope);
  if (!entry || entry.isStale) return null;
  return entry.metrics;
}

export async function saveCachedAdsMetrics30d(
  userId: string,
  metrics: AdsReportMetrics30d,
  scope?: string
): Promise<void> {
  const db = await getD1();
  const cacheKey = await amazonReportKey(userId, scope);
  await db
    .prepare(
      `INSERT INTO user_ads_metrics_cache (user_id, payload_json, fetched_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         payload_json = excluded.payload_json,
         fetched_at = excluded.fetched_at`
    )
    .bind(cacheKey, JSON.stringify(metrics), metrics.fetchedAt)
    .run();
  await db.prepare('DELETE FROM user_ads_pending_reports WHERE user_id = ?').bind(cacheKey).run();
}

export async function getPendingAdsReportJob(userId: string, scope?: string): Promise<PendingAdsReportJob | null> {
  try {
    const db = await getD1();
    const cacheKey = await amazonReportKey(userId, scope);
    const row = await db
      .prepare(
        'SELECT report_id, start_date, end_date, created_at FROM user_ads_pending_reports WHERE user_id = ?'
      )
      .bind(cacheKey)
      .first<{ report_id: string; start_date: string; end_date: string; created_at: number }>();

    if (!row) return null;
    if (Date.now() - row.created_at > PENDING_TTL_MS) {
      await db.prepare('DELETE FROM user_ads_pending_reports WHERE user_id = ?').bind(cacheKey).run();
      return null;
    }
    return {
      reportId: row.report_id,
      startDate: row.start_date,
      endDate: row.end_date,
      createdAt: row.created_at,
    };
  } catch {
    return null;
  }
}

export async function savePendingAdsReportJob(
  userId: string,
  job: PendingAdsReportJob,
  scope?: string
): Promise<void> {
  const db = await getD1();
  const cacheKey = await amazonReportKey(userId, scope);
  await db
    .prepare(
      `INSERT INTO user_ads_pending_reports (user_id, report_id, start_date, end_date, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         report_id = excluded.report_id,
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         created_at = excluded.created_at`
    )
    .bind(cacheKey, job.reportId, job.startDate, job.endDate, job.createdAt)
    .run();
}

export async function clearPendingAdsReportJob(userId: string, scope?: string): Promise<void> {
  const db = await getD1();
  const cacheKey = await amazonReportKey(userId, scope);
  await db.prepare('DELETE FROM user_ads_pending_reports WHERE user_id = ?').bind(cacheKey).run();
}
