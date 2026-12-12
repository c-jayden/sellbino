import assert from 'node:assert/strict';
import { getAmazonConnector } from '../src/lib/amazon';
import { adCostPercent, formatAcos } from '../src/lib/amazon/ad-metrics';
import { pollAdsSyncStatusForUser } from '../src/lib/amazon/ads-sync';
import { runWithRequestUser } from '../src/lib/auth/session';
import { saveCachedAdsMetrics30d, savePendingAdsReportJob } from '../src/lib/db/ads-metrics-db';
import { updateAmazonSettings } from '../src/lib/db/amazon-settings-db';
import type { AuthUser } from '../src/lib/db/auth-db';
import { saveModelRegistry } from '../src/lib/db/models-db';
import { listSessionsFromDb } from '../src/lib/db/sessions-db';
import { getEffectivePatrolConfig, updatePatrolConfig } from '../src/lib/db/patrol-db';
import { saveAdsSearchTermsCache, saveSpSalesTrafficCache } from '../src/lib/db/reports-cache-db';
import { buildApprovalHistoryDiffItems, buildWorkspaceMemoryBrief } from '../src/lib/harness/engine/memory-injector';
import { diagnoseStoreMetricsTool } from '../src/lib/harness/tools/diagnose-metrics';
import { recordApprovalDecisionOutcome } from '../src/lib/outcomes/outcome-evaluator';
import { runProactivePatrolForUser } from '../src/lib/patrol/patrol-runner';
import { buildPatrolPrompt } from '../src/lib/patrol/patrol-briefing';
import { listKnowledgeDocuments } from '../src/lib/rag/kb-repo';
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
  let failModel = false;
  let webhookCalls = 0;
  let modelName = '';
  let toolNames: string[] = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(url instanceof Request ? url.url : String(url)).pathname;
    if (path === '/test-webhook') {
      webhookCalls++;
      return failModel ? new Response('no receipt') : Response.json({ errcode: 0 });
    }
    if (path === '/v1/responses') {
      const body = JSON.parse(String(init?.body));
      modelName = body.model;
      toolNames = body.tools.map((tool: { name: string }) => tool.name);
      if (failModel) return Response.json({ error: { message: 'fixture-only-error' } }, { status: 400 });
      return Response.json({
        id: 'response-test', model: body.model,
        output: [{ type: 'message', id: 'message-test', role: 'assistant', content: [
          { type: 'output_text', text: '请先核对 OUT 的补货计划。', annotations: [] },
        ] }],
        usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
      });
    }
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
    const salesReport = {
      ...dates, storeTotalSales30d: 2700, storeTotalUnits30d: 90,
      byAsin: { OUT: { asin: 'OUT', units30d: 90, sales30d: 2700, sessions30d: 200, conversionRate: 45 } },
    };
    await saveSpSalesTrafficCache(user.id, salesReport);
    const adReport = {
      ...dates, totalAdSpend30d: 135, totalAdSales30d: 0, totalClicks30d: 48, totalImpressions30d: 100,
      totalAdSpend7d: 70, totalAdSales7d: 0, byAsin: {},
      bySku: { WASTE: { spend: 135, sales: 0, clicks: 48, impressions: 100, spend7d: 70, sales7d: 0 } },
      byCampaign: { wrong: { spend: 0, sales: 0, clicks: 0, impressions: 0 } },
    };
    await saveCachedAdsMetrics30d(user.id, adReport);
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

    // 三份已过期的报表均含明显异常。过期数据不能触发今日预警或推送。
    const stale = owner('diag-stale');
    const fetchedAt = Date.now() - 7 * 3600_000;
    await updateAmazonSettings(stale.id, settings);
    await saveSpSalesTrafficCache(stale.id, { ...salesReport, fetchedAt });
    await saveCachedAdsMetrics30d(stale.id, { ...adReport, fetchedAt });
    await savePendingAdsReportJob(stale.id, { ...dates, createdAt: Date.now(), reportId: 'pending' });
    const term = {
      campaignId: 'test-id', campaignName: 'first\nsecond', searchTerm: 'office supplies',
      impressions: 1000, clicks: 48, orders: 0, sales: 0, spend: 70, acos: null,
    };
    const searchReport = {
      ...dates, totalRows: 1, wastedTerms: [term], topConvertingTerms: [], allTopSpendTerms: [],
    };
    await saveAdsSearchTermsCache(stale.id, { ...searchReport, fetchedAt });
    const expired = await runProactivePatrolForUser({ user: stale, trigger: 'cron' });
    assert.equal(expired.run.status, 'incomplete');
    assert.equal(expired.run.anomalyCount, 0);
    assert.equal(expired.sessionId, null);
    for (const kind of ['销量', '广告', '搜索词']) assert.ok(expired.run.summary.includes(kind + '报表已过期'));

    await saveAdsSearchTermsCache(stale.id, searchReport);
    const partialFresh = await scanStoreAnomalies({ userId: stale.id, role: stale.role, rules });
    assert.deepEqual(partialFresh.anomalies.map((a) => a.category), ['wasted_search_term']);
    assert.doesNotMatch(partialFresh.anomalies[0].detail, /\$/);

    await saveAdsSearchTermsCache(user.id, searchReport);
    const prompt = buildPatrolPrompt(await scanStoreAnomalies({ userId: user.id, role: user.role, rules }));
    const evidence = JSON.parse(prompt.split('\n').at(-1)!);
    assert.equal(evidence.connectorMode, 'live');
    assert.ok(evidence.anomalies.some((a: { detail: string }) => a.detail.includes(term.campaignName)));

    // 手动 / 定时共用执行入口。模拟告警不可被写入真实店铺台账或发往已配置群。
    const mock = owner('diag-mock');
    const webhookUrl = 'https://patrol.invalid/test-webhook';
    await updatePatrolConfig(mock.id, { webhookUrl });
    const simulated = await runProactivePatrolForUser({ user: mock, trigger: 'manual', forceBriefing: true });
    assert.ok(simulated.sessionId);
    assert.match(simulated.run.summary, /模拟数据.*规则报告/);
    assert.equal(webhookCalls, 0);
    assert.equal((await listKnowledgeDocuments(mock.id, 'patrol')).length, 0);
    assert.equal((await listSessionsFromDb(mock.id))[0].pendingApprovalBatch, null);

    // 使用本地替身承接 Responses 与群通知请求，仅允许巡检查询，不允许发起审批。
    await updatePatrolConfig(user.id, { webhookUrl });
    await saveModelRegistry(user.id, {
      defaultModelId: 'selected',
      models: ['first', 'selected'].map((id) => ({
        id, label: id, modelName: id, mode: 'llm', apiKey: 'fixture',
        baseUrl: 'https://patrol.invalid/v1', maxSteps: 4, tokenBudget: 10000,
      })),
    });
    const live = await runProactivePatrolForUser({ user, trigger: 'cron' });
    assert.match(live.run.summary, /诊断早报/);
    assert.equal(modelName, 'selected');
    assert.ok(toolNames.includes('diagnose_store_metrics'));
    assert.ok(!toolNames.some((name) => /mutate_|propose_|add_negative|rename_|render_/.test(name)));
    const report = (await listSessionsFromDb(user.id)).find((s) => s.id === live.sessionId)!;
    assert.equal(report.pendingApprovalBatch, null);
    assert.match(JSON.stringify(report.messages), /OUT 的补货计划/);
    assert.equal(live.run.webhookSent, true);
    assert.equal((await listKnowledgeDocuments(user.id, 'patrol')).length, 1);

    failModel = true;
    const degraded = await runProactivePatrolForUser({ user, trigger: 'manual' });
    assert.match(degraded.run.summary, /规则报告.*未确认送达/);
    assert.equal(degraded.run.webhookSent, false);
    assert.equal(webhookCalls, 2);
    const saved = (await listSessionsFromDb(user.id)).find((s) => s.id === degraded.sessionId)!;
    assert.match(JSON.stringify(saved.messages), /模型分析未完成.*OUT/);
    assert.doesNotMatch(JSON.stringify(saved), /fixture-only-error/);
    assert.equal((await listKnowledgeDocuments(user.id, 'patrol')).length, 1);
    console.log('✅ 巡检通过：过期数据、模拟隔离、只读模型工具、规则降级与通知回执');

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
