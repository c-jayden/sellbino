import assert from 'node:assert/strict';
import { getAmazonConnector, runWithApprovalScope } from '../src/lib/amazon';
import { fetchSellerProfile } from '../src/lib/amazon/ads-profiles';
import { pollAdsSyncStatusForUser, readLiveConfig } from '../src/lib/amazon/ads-sync';
import {
  clearPendingAdsSync, loadPendingAdsSync, savePendingAdsSync,
} from '../src/hooks/harness/storage';
import {
  getAdsMetricsCacheEntry, getPendingAdsReportJob, saveCachedAdsMetrics30d, savePendingAdsReportJob,
} from '../src/lib/db/ads-metrics-db';
import { amazonReportScope, updateAmazonSettings } from '../src/lib/db/amazon-settings-db';
import {
  getAdsSearchTermsCacheEntry, getSpSalesTrafficCacheEntry, saveAdsSearchTermsCache, saveSpSalesTrafficCache,
} from '../src/lib/db/reports-cache-db';
import { consumeSuspendedRun, saveSuspendedRun } from '../src/lib/harness/suspend-store';
import {
  ensureUserSyncJob, listDueOrPendingSyncJobs, markSyncJobCompleted, markSyncJobFailed, markSyncJobPending,
} from '../src/lib/db/sync-jobs-db';

/** 只使用 eval:outcomes 的内存 D1，模拟站点变更及旧报表晚到。 */
export async function evalMarketplace(): Promise<void> {
  const userId = 'ws-marketplace-test';
  const current = await updateAmazonSettings(userId, {
    connectorMode: 'live', dryRun: false,
    adsClientId: 'test-ads', adsProfileId: 'profile-A', adsRefreshToken: 'fixture-a', adsVerified: true,
    spClientId: 'test-sp', spRefreshToken: 'fixture-sp', spVerified: true,
  });
  const old = await readLiveConfig(userId, 'user');
  const scope = amazonReportScope(old.liveConfig);
  const dueJobs = async () => (await listDueOrPendingSyncJobs()).filter((job) => job.userId === userId);
  await ensureUserSyncJob(userId, 'sp_sales_traffic_30d');
  await ensureUserSyncJob(userId, 'ads_search_terms_30d');
  const [sales, terms] = await dueJobs();
  await markSyncJobCompleted(sales);
  await markSyncJobPending(terms, 'old-terms', { scope });
  const pending = await dueJobs();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].pendingExternalId, 'old-terms');
  const period = { fetchedAt: Date.now(), startDate: '2026-10-01', endDate: '2026-10-30' };
  const metrics = {
    ...period, bySku: {}, byAsin: {}, totalAdSpend30d: 135, totalAdSales30d: 0,
    totalAdSpend7d: 10, totalAdSales7d: 0, totalClicks30d: 50, totalImpressions30d: 500,
  };
  await saveCachedAdsMetrics30d(userId, metrics);
  await savePendingAdsReportJob(userId, { ...period, reportId: 'old-report', createdAt: Date.now() });
  await saveSpSalesTrafficCache(userId, { ...period, byAsin: {}, storeTotalSales30d: 50, storeTotalUnits30d: 1 });
  await saveAdsSearchTermsCache(userId, {
    ...period, totalRows: 0, topConvertingTerms: [], wastedTerms: [], allTopSpendTerms: [],
  });
  const snapshot = {
    resumeToken: 'old-marketplace', workspaceUserId: userId, mode: 'llm' as const,
    stepIndex: 1, messages: [], pendingAssistantParts: [], completedToolResults: [], createdAt: Date.now(),
  };
  await saveSuspendedRun(snapshot);
  assert.equal((await getAdsMetricsCacheEntry(userId))?.metrics.totalAdSpend30d, 135);
  assert.equal((await getPendingAdsReportJob(userId))?.reportId, 'old-report');
  assert.ok(await getAdsSearchTermsCacheEntry(userId));
  assert.ok(await getSpSalesTrafficCacheEntry(userId));
  assert.equal((await pollAdsSyncStatusForUser(userId, scope)).reportScope, scope);

  const next = await updateAmazonSettings(userId, { region: 'EU', marketplaceId: 'site-B' });
  assert.equal(next.adsVerified, false);
  assert.equal(next.spVerified, false);
  assert.equal(next.adsProfileId, '');
  assert.equal(next.dryRun, true);
  // 旧轮询的完成、失败和创建回调均不能推迟新站调度。
  await markSyncJobCompleted(pending[0]);
  await markSyncJobFailed(pending[0], 'stale');
  await markSyncJobPending(pending[0], 'stale', { scope });
  const available = await dueJobs();
  assert.equal(available.length, 2);
  assert.ok(available.every((job) =>
    job.status === 'idle' && !job.pendingExternalId && !job.pendingMetaJson && !job.lastRunAt
  ));
  assert.ok(next.hasAdsRefreshToken && next.hasSpRefreshToken);
  assert.ok(!(await readLiveConfig(userId, 'user')).liveConfig.spRefreshToken);
  await assert.rejects(updateAmazonSettings(userId, { spVerified: true }, current.updatedAt));
  assert.equal(await getPendingAdsReportJob(userId), null);
  assert.equal(await getSpSalesTrafficCacheEntry(userId), null);
  assert.equal(await getAdsSearchTermsCacheEntry(userId), null);
  await saveCachedAdsMetrics30d(userId, metrics, scope);
  assert.equal(await getAdsMetricsCacheEntry(userId), null);
  assert.equal(await consumeSuspendedRun(snapshot.resumeToken, userId), undefined);
  await assert.rejects(runWithApprovalScope(old.approvalScope, () => getAmazonConnector(userId, 'user')));

  await updateAmazonSettings(userId, { adsVerified: true, adsProfileId: 'profile-B' });
  const newScope = amazonReportScope((await readLiveConfig(userId, 'user')).liveConfig);
  await savePendingAdsReportJob(userId, { ...period, reportId: 'new-report', createdAt: Date.now() });
  const summary = await (await getAmazonConnector(userId, 'user')).fetchStoreAdsSummary30d?.();
  assert.equal(summary?.status, 'syncing');
  assert.equal(summary?.reportScope, newScope);
  await saveCachedAdsMetrics30d(userId, metrics);
  assert.deepEqual(await pollAdsSyncStatusForUser(userId, scope), { status: 'idle' });
  assert.equal((await pollAdsSyncStatusForUser(userId, newScope)).status, 'ready');
  const memory = new Map<string, string>();
  const localStorage = {
    setItem: (key: string, value: string) => memory.set(key, value),
    getItem: (key: string) => memory.get(key),
    removeItem: (key: string) => memory.delete(key),
  };
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } });
    const previous = { sessionId: 'session-a', reportScope: scope, createdAt: Date.now() };
    const fresh = { ...previous, sessionId: 'session-b', reportScope: newScope };
    savePendingAdsSync(userId, previous);
    assert.deepEqual(loadPendingAdsSync(userId), previous);
    savePendingAdsSync(userId, fresh);
    clearPendingAdsSync(userId, previous);
    assert.deepEqual(loadPendingAdsSync(userId), fresh);
    clearPendingAdsSync(userId, fresh);
    assert.equal(loadPendingAdsSync(userId), null);
    localStorage.setItem(`sellbino_pending_ads_sync_session_v1_${userId}`,
      JSON.stringify({ sessionId: 'legacy', createdAt: Date.now() }));
    assert.equal(loadPendingAdsSync(userId), null);
    assert.equal(memory.size, 0);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
  await saveSuspendedRun({ ...snapshot, resumeToken: 'dry-run-only' });
  await updateAmazonSettings(userId, { dryRun: false });
  assert.equal(await consumeSuspendedRun('dry-run-only', userId), undefined);
  await updateAmazonSettings(userId, { adsVerified: true, adsProfileId: 'profile-C' });
  assert.equal(await getAdsMetricsCacheEntry(userId), null);

  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json([
      { profileId: 'wrong', accountInfo: { marketplaceStringId: 'site-A', type: 'seller' } },
      { profileId: 'other', accountInfo: { marketplaceStringId: 'site-B', type: 'vendor' } },
    ]);
    await assert.rejects(fetchSellerProfile('EU', 'site-B', 'test-client', 'test-access'));
    assert.equal((await fetchSellerProfile('NA', 'site-A', 'test-client', 'test-access')).profileId, 'wrong');
  } finally {
    globalThis.fetch = original;
  }
  console.log('✅ 站点、授权、缓存及演练审批隔离通过');
}
