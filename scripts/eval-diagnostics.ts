import assert from 'node:assert/strict';
import { getAmazonConnector } from '../src/lib/amazon';
import { adCostPercent, formatAcos } from '../src/lib/amazon/ad-metrics';
import { pollAdsSyncStatusForUser } from '../src/lib/amazon/ads-sync';
import { runWithRequestUser } from '../src/lib/auth/session';
import { saveCachedAdsMetrics30d } from '../src/lib/db/ads-metrics-db';
import { updateAmazonSettings } from '../src/lib/db/amazon-settings-db';
import type { AuthUser } from '../src/lib/db/auth-db';
import { getEffectivePatrolConfig } from '../src/lib/db/patrol-db';
import { saveAdsSearchTermsCache, saveSpSalesTrafficCache } from '../src/lib/db/reports-cache-db';
import { buildApprovalHistoryDiffItems, buildWorkspaceMemoryBrief } from '../src/lib/harness/engine/memory-injector';
import { diagnoseStoreMetricsTool } from '../src/lib/harness/tools/diagnose-metrics';
import { recordApprovalDecisionOutcome } from '../src/lib/outcomes/outcome-evaluator';
import { runProactivePatrolForUser } from '../src/lib/patrol/patrol-runner';
import { scanStoreAnomalies } from '../src/lib/patrol/rule-scanner';

function owner(id: string): AuthUser {
  return {
    id, workspaceUserId: id, role: 'user', username: id, displayName: id, isOwner: true,
    parentUserId: null, canApproveActions: true, mustChangePassword: false,
  };
}

/** 使用现有验收脚本的内存 D1，模拟 SP、Ads 回包，绝不连接真实店铺。 */
export async function evalDiagnostics() {
  const user = owner('diag-main');
  const settings = {
    connectorMode: 'live', dryRun: true, region: 'NA', marketplaceId: 'test-market',
    spVerified: true, spClientId: 'diag-sp', spClientSecret: 'mock', spRefreshToken: 'mock',
    adsVerified: true, adsClientId: 'diag-ads', adsClientSecret: 'mock', adsRefreshToken: 'mock',
    adsProfileId: 'diag-profile',
  } as const;
  const dates = { startDate: '2026-11-01', endDate: '2026-11-30', fetchedAt: Date.now() };
  const fixture = (sellerSku: string, qty: number) => ({
    sellerSku, asin: sellerSku, inventoryDetails: { fulfillableQuantity: qty },
  });
  let stock = [fixture('OUT', 0), fixture('WASTE', 100), fixture('SHARED', 90), fixture('ONLY', 20)];
  const original = globalThis.fetch;
  let salesQueries = 0;
  globalThis.fetch = async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/token')) return Response.json({ access_token: 'mock' });
    if (path.endsWith('/summaries')) return Response.json({ payload: { inventorySummaries: stock } });
    if (path.endsWith('/orderMetrics')) {
      salesQueries++;
      return Response.json({ payload: [{ unitCount: 1, totalSales: { amount: 30 } }] });
    }
    if (path.endsWith('/campaigns/list')) return Response.json({ campaigns: [
      { campaignId: 'wrong', name: 'WASTE', state: 'ENABLED' },
      { campaignId: 'single', name: 'Single', state: 'ENABLED' },
    ] });
    if (path.endsWith('/productAds/list')) return Response.json({ productAds: [
      { sku: 'WASTE', campaignId: 'a' }, { sku: 'WASTE', campaignId: 'b' },
      { sku: 'SHARED', campaignId: 'b' }, { sku: 'ONLY', campaignId: 'single' },
    ] });
    throw new Error('Unexpected offline diagnostic request: ' + path);
  };
  try {
    await updateAmazonSettings(user.id, settings);
    await saveSpSalesTrafficCache(user.id, {
      ...dates, storeTotalSales30d: 2700, storeTotalUnits30d: 90,
      byAsin: { OUT: { asin: 'OUT', units30d: 90, sales30d: 2700, sessions30d: 200, conversionRate: 45 } },
    });
    await saveCachedAdsMetrics30d(user.id, {
      ...dates, totalAdSpend30d: 135, totalAdSales30d: 0, totalClicks30d: 48, totalImpressions30d: 100,
      totalAdSpend7d: 70, totalAdSales7d: 0, byAsin: {},
      bySku: { WASTE: { spend: 135, sales: 0, clicks: 48, impressions: 100, spend7d: 70, sales7d: 0 } },
      byCampaign: { wrong: { spend: 0, sales: 0, clicks: 0, impressions: 0 } },
    });
    const connector = await getAmazonConnector(user.id, user.role);
    const records = await connector.fetchSkuRecords();
    assert.equal(records.find((s) => s.sku === 'ONLY')?.campaignId, 'single');
    for (const sku of ['WASTE', 'SHARED']) {
      assert.equal(records.find((s) => s.sku === sku)?.campaignId, '');
    }
    const { rules } = await getEffectivePatrolConfig(user.id);
    const scan = await scanStoreAnomalies({ userId: user.id, role: user.role, rules });
    assert.ok(scan.anomalies.some((a) => a.category === 'inventory' && a.sku === 'OUT'));
    const waste = scan.anomalies.find((a) => a.category === 'acos' && a.sku === 'WASTE');
    assert.ok(waste && !waste.campaignId && waste.detail.includes('SKU WASTE'));
    assert.ok(scan.coverageNotes.some((note) => note.includes('搜索词')));
    const metrics = await runWithRequestUser(user, () => diagnoseStoreMetricsTool.execute({})) as {
      summary: { blendedAcos: number | null; blendedAcos7d: number | null };
      items: Array<{ sku: string; acos: number | null; acos7d: number | null }>;
    };
    assert.equal(metrics.summary.blendedAcos, null);
    assert.equal(metrics.summary.blendedAcos7d, null);
    const item = metrics.items.find((row) => row.sku === 'WASTE');
    assert.equal(item?.acos, null);
    assert.equal(item?.acos7d, null);
    assert.equal((await pollAdsSyncStatusForUser(user.id)).summary?.blendedAcos, null);
    assert.equal(formatAcos(null, 135, 0), '无归因销售');
    assert.equal(formatAcos(null, 0, 0), '无花费');
    assert.equal(formatAcos(null), '—');
    assert.equal(formatAcos(adCostPercent(20, 1), 20, 1), '2000%');

    const cold = owner('diag-cold');
    await updateAmazonSettings(cold.id, { ...settings, adsVerified: false });
    stock = Array.from({ length: 10 }, (_, i) => fixture('LIVE-' + i, 80 - i));
    salesQueries = 0;
    const partial = await runProactivePatrolForUser({ user: cold, trigger: 'cron' });
    assert.equal(partial.run.status, 'incomplete');
    assert.match(partial.run.summary, /8\/10/);
    assert.equal(salesQueries, 8);
    const empty = owner('diag-empty');
    await updateAmazonSettings(empty.id, { ...settings, adsVerified: false });
    stock = [];
    assert.equal((await runProactivePatrolForUser({ user: empty, trigger: 'cron' })).run.status, 'incomplete');

    await saveAdsSearchTermsCache(user.id, {
      ...dates, totalRows: 0, wastedTerms: [], topConvertingTerms: [], allTopSpendTerms: [],
    });
    const covered = await scanStoreAnomalies({ userId: user.id, role: user.role, rules });
    assert.deepEqual(covered.coverageNotes, []);

    // 同工作区不同站点经常共用 SKU。旧站决策不得出现在新站早报和审批冷却提示中。
    const args = { sku: 'OUT' };
    const history = () => buildApprovalHistoryDiffItems(user.id, 'propose_listing_update', args);
    await recordApprovalDecisionOutcome({
      workspaceUserId: user.id, actorUserId: user.id, callId: 'diag-history',
      toolName: 'propose_listing_update', args,
      result: { status: 'PATCHED_TO_SP_API', connectorMode: 'live', dryRun: false, applied: true, asin: 'OUT' },
    });
    assert.ok((await buildWorkspaceMemoryBrief(user.id)).includes('OUT'));
    assert.ok((await history()).some((row) => row.field.includes('冷却期')));
    await updateAmazonSettings(user.id, { ...settings, region: 'EU', marketplaceId: 'another-market' });
    assert.equal(await buildWorkspaceMemoryBrief(user.id), '');
    assert.deepEqual(await history(), []);
    await updateAmazonSettings(user.id, settings);
    assert.ok((await history()).some((row) => row.field.includes('冷却期')));
    console.log('✅ 店铺诊断通过：零库存、广告归属、ACOS 零归因、巡检覆盖范围与跨站决策隔离');
  } finally {
    globalThis.fetch = original;
  }
}
