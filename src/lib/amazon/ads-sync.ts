import type { SkuSnapshot } from './types';
import { adCostPercent } from './ad-metrics';
import {
  type AdsReportMetrics30d,
  clearPendingAdsReportJob,
  getCachedAdsMetrics30d,
  getPendingAdsReportJob,
  saveCachedAdsMetrics30d,
  savePendingAdsReportJob,
} from '../db/ads-metrics-db';
import { amazonApprovalScope, amazonReportScope, getEffectiveAmazonSettings, verifiedAmazonConfig } from '../db/amazon-settings-db';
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
  approvalScope: string;
}> {
  const s = await getEffectiveAmazonSettings(userId, role);
  return {
    mode: s.connectorMode,
    liveConfig: verifiedAmazonConfig(s),
    approvalScope: amazonApprovalScope(s),
  };
}

export interface AdsSyncRuntimeState {
  status: 'idle' | 'syncing' | 'ready' | 'error';
  startedAt?: number;
  error?: string;
}

const globalForCache = globalThis as unknown as {
  sellbinoLiveSkuCacheMap?: Map<string, { data: SkuSnapshot; expiresAt: number }>;
  sellbinoLiveSkuInFlightMap?: Map<string, Promise<SkuSnapshot>>;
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
  const scope = amazonReportScope(config);
  const key = `${userId}:${scope}`;
  await ensureUserSyncJob(userId, 'ads_report_30d');
  if (await getCachedAdsMetrics30d(userId, scope)) return 'ready';
  if (await getPendingAdsReportJob(userId, scope)) return 'syncing';

  const { adsSyncStateMap } = getAmazonCacheMaps();
  if (adsSyncStateMap.get(key)?.status === 'syncing') {
    return 'syncing';
  }

  adsSyncStateMap.set(key, { status: 'syncing', startedAt: Date.now() });

  void createAds30dReportJob(config)
    .then(async (job) => {
      await savePendingAdsReportJob(userId, job, scope);
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[SellBino] 创建 Ads 报表任务失败:', msg);
      adsSyncStateMap.set(key, { status: 'error', error: msg });
    });

  return 'syncing';
}

const lastAdsPollAtMap = new Map<string, number>();

/** 无状态检查当前用户的 Ads 报表同步状态（带 10 秒节流，完成后自动落库并清除 SKU 缓存） */
export async function pollAdsSyncStatusForUser(userId: string, expectedScope?: string): Promise<{
  reportScope?: string;
  status: 'idle' | 'syncing' | 'ready' | 'error';
  error?: string;
  summary?: {
    totalAdSpend30d: number;
    totalAdSales30d: number;
    blendedAcos: number | null;
    startDate: string;
    endDate: string;
    fetchedAt: number;
  };
}> {
  const formatSummary = (cached: AdsReportMetrics30d) => ({
    totalAdSpend30d: cached.totalAdSpend30d,
    totalAdSales30d: cached.totalAdSales30d,
    blendedAcos: adCostPercent(cached.totalAdSpend30d, cached.totalAdSales30d),
    startDate: cached.startDate,
    endDate: cached.endDate,
    fetchedAt: cached.fetchedAt,
  });

  const { liveConfig, mode } = await readLiveConfig(userId, 'user');
  if (mode !== 'live' || !liveConfig.adsRefreshToken || !liveConfig.adsProfileId) return { status: 'idle' };
  const scope = amazonReportScope(liveConfig);
  if (expectedScope !== undefined && expectedScope !== scope) return { status: 'idle' };
  const key = `${userId}:${scope}`;
  const cached = await getCachedAdsMetrics30d(userId, scope);
  if (cached) {
    return { reportScope: scope, status: 'ready', summary: formatSummary(cached) };
  }

  const pendingJob = await getPendingAdsReportJob(userId, scope);
  const { cacheMap, adsSyncStateMap } = getAmazonCacheMaps();

  if (!pendingJob) {
    const mem = adsSyncStateMap.get(key);
    if (!mem) return { reportScope: scope, status: 'idle' };
    return { reportScope: scope, status: mem.status, error: mem.error };
  }

  // 节流：每 10 秒最多向亚马逊查一次报表状态
  const now = Date.now();
  const lastPoll = lastAdsPollAtMap.get(key) ?? 0;
  if (now - lastPoll < 10_000) {
    return { reportScope: scope, status: 'syncing' };
  }
  lastAdsPollAtMap.set(key, now);

  try {
    const result = await checkAdsReportJobOnce(liveConfig, pendingJob);
    if (result.status === 'ready') {
      await saveCachedAdsMetrics30d(userId, result.metrics, scope);
      cacheMap.delete(key);
      adsSyncStateMap.set(key, { status: 'ready' });
      return { reportScope: scope, status: 'ready', summary: formatSummary(result.metrics) };
    }
    if (result.status === 'failed') {
      await clearPendingAdsReportJob(userId, scope);
      adsSyncStateMap.set(key, { status: 'error', error: result.error });
      return { reportScope: scope, status: 'error', error: result.error };
    }
    return { reportScope: scope, status: 'syncing' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { reportScope: scope, status: 'syncing', error: msg };
  }
}
