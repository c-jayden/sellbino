import type { AmazonSkuRecord } from '../harness/store';
import {
  type AdsReportMetrics30d,
  clearPendingAdsReportJob,
  getCachedAdsMetrics30d,
  getPendingAdsReportJob,
  saveCachedAdsMetrics30d,
  savePendingAdsReportJob,
} from '../db/ads-metrics-db';
import { getEffectiveAmazonSettings } from '../db/amazon-settings-db';
import type { UserRole } from '../db/auth-db';
import { ensureUserSyncJob } from '../db/sync-jobs-db';
import { checkAdsReportJobOnce, createAds30dReportJob } from './ads-reporting';
import type { AmazonLiveConfig } from './types';

/**
 * Amazon 实时配置加载 + 进程内并发去重缓存 + 后台 Ads 30 天归因报表异步轮询器
 */

export async function readLiveConfig(userId?: string, role?: UserRole): Promise<{
  mode: 'mock' | 'live';
  liveConfig: AmazonLiveConfig;
}> {
  const s = await getEffectiveAmazonSettings(userId, role);
  return {
    mode: s.connectorMode,
    liveConfig: {
      region: s.region,
      marketplaceId: s.marketplaceId,
      dryRun: s.dryRun,
      spClientId: s.spClientId,
      spClientSecret: s.spClientSecret,
      spRefreshToken: s.spRefreshToken,
      adsClientId: s.adsClientId,
      adsClientSecret: s.adsClientSecret,
      adsRefreshToken: s.adsRefreshToken,
      adsProfileId: s.adsProfileId,
    },
  };
}

export interface AdsSyncRuntimeState {
  status: 'idle' | 'syncing' | 'ready' | 'error';
  startedAt?: number;
  error?: string;
}

const globalForCache = globalThis as unknown as {
  sellbinoLiveSkuCacheMap?: Map<string, { data: AmazonSkuRecord[]; expiresAt: number }>;
  sellbinoLiveSkuInFlightMap?: Map<string, Promise<AmazonSkuRecord[]>>;
  sellbinoAdsSyncStateMap?: Map<string, AdsSyncRuntimeState>;
};

export function getAmazonCacheMaps() {
  if (!globalForCache.sellbinoLiveSkuCacheMap) {
    globalForCache.sellbinoLiveSkuCacheMap = new Map();
  }
  if (!globalForCache.sellbinoLiveSkuInFlightMap) {
    globalForCache.sellbinoLiveSkuInFlightMap = new Map();
  }
  if (!globalForCache.sellbinoAdsSyncStateMap) {
    globalForCache.sellbinoAdsSyncStateMap = new Map();
  }
  return {
    cacheMap: globalForCache.sellbinoLiveSkuCacheMap,
    inFlightMap: globalForCache.sellbinoLiveSkuInFlightMap,
    adsSyncStateMap: globalForCache.sellbinoAdsSyncStateMap,
  };
}

/** 非阻塞触发后台 Amazon Ads 30 天归因报表任务（reportId 持久化至 D1，不怕重启/长排队） */
export async function triggerBackgroundAdsSync(
  userId: string,
  config: AmazonLiveConfig
): Promise<'ready' | 'syncing' | 'not_configured'> {
  if (!config.adsRefreshToken || !config.adsProfileId) {
    return 'not_configured';
  }
  await ensureUserSyncJob(userId, 'ads_report_30d');
  if (await getCachedAdsMetrics30d(userId)) return 'ready';
  if (await getPendingAdsReportJob(userId)) return 'syncing';

  const { adsSyncStateMap } = getAmazonCacheMaps();
  if (adsSyncStateMap.get(userId)?.status === 'syncing') {
    return 'syncing';
  }

  adsSyncStateMap.set(userId, { status: 'syncing', startedAt: Date.now() });

  void createAds30dReportJob(config)
    .then(async (job) => {
      await savePendingAdsReportJob(userId, job);
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[SellBino] 创建 Ads 报表任务失败:', msg);
      adsSyncStateMap.set(userId, { status: 'error', error: msg });
    });

  return 'syncing';
}

const lastAdsPollAtMap = new Map<string, number>();

/** 无状态检查当前用户的 Ads 报表同步状态（带 10 秒节流，完成后自动落库并清除 SKU 缓存） */
export async function pollAdsSyncStatusForUser(userId: string): Promise<{
  status: 'idle' | 'syncing' | 'ready' | 'error';
  error?: string;
  summary?: {
    totalAdSpend30d: number;
    totalAdSales30d: number;
    blendedAcos: number;
    startDate: string;
    endDate: string;
    fetchedAt: number;
  };
}> {
  const formatSummary = (cached: AdsReportMetrics30d) => ({
    totalAdSpend30d: cached.totalAdSpend30d,
    totalAdSales30d: cached.totalAdSales30d,
    blendedAcos:
      cached.totalAdSales30d > 0
        ? Number(((cached.totalAdSpend30d / cached.totalAdSales30d) * 100).toFixed(1))
        : 0,
    startDate: cached.startDate,
    endDate: cached.endDate,
    fetchedAt: cached.fetchedAt,
  });

  const cached = await getCachedAdsMetrics30d(userId);
  if (cached) {
    return { status: 'ready', summary: formatSummary(cached) };
  }

  const pendingJob = await getPendingAdsReportJob(userId);
  const { cacheMap, adsSyncStateMap } = getAmazonCacheMaps();

  if (!pendingJob) {
    const mem = adsSyncStateMap.get(userId);
    if (!mem) return { status: 'idle' };
    return { status: mem.status, error: mem.error };
  }

  // 节流：每 10 秒最多向亚马逊查一次报表状态
  const now = Date.now();
  const lastPoll = lastAdsPollAtMap.get(userId) ?? 0;
  if (now - lastPoll < 10_000) {
    return { status: 'syncing' };
  }
  lastAdsPollAtMap.set(userId, now);

  try {
    const { liveConfig } = await readLiveConfig(userId, 'user');
    const result = await checkAdsReportJobOnce(liveConfig, pendingJob);
    if (result.status === 'ready') {
      await saveCachedAdsMetrics30d(userId, result.metrics);
      cacheMap.delete(userId);
      adsSyncStateMap.set(userId, { status: 'ready' });
      return { status: 'ready', summary: formatSummary(result.metrics) };
    }
    if (result.status === 'failed') {
      await clearPendingAdsReportJob(userId);
      adsSyncStateMap.set(userId, { status: 'error', error: result.error });
      return { status: 'error', error: result.error };
    }
    return { status: 'syncing' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { status: 'syncing', error: msg };
  }
}
