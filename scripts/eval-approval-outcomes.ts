/**
 * SellBino HITL 审批幂等 + 空广告组未执行 + 决策归因效果飞轮 端到端离线验证脚本
 *
 * 使用 Node 原生 `node:sqlite` 内存库加载全部真实 D1 迁移（0001~0005），零外部网络依赖，验证：
 * 1. 空 ENABLED 广告组调价 → 不发 PUT、返回 NO_ELIGIBLE_AD_GROUPS、分类为 not_applied、不进复盘、RAG 检索为 [未执行]
 * 2. 有 SKU -> ASIN 映射的 Listing 真实变更 → 进入 pending_observation → 缺 endDate 拒判 → 新鲜报表后自动评估为 improved → RAG 原地更新可检索
 * 3. 广告活动变更按 byCampaign[campaignId] 同口径基线与 T+10 归因验证
 * 4. 断点消费工作区隔离 + 旧快照拒绝 + callId 原子防重 + 非 applied 记录 KB 失败重试
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { D1Database } from '@cloudflare/workers-types';
import { mutateAdsCampaign } from '../src/lib/amazon/ads-api';
import { saveCachedAdsMetrics30d } from '../src/lib/db/ads-metrics-db';
import {
  claimApprovalCallExecution,
  finalizeApprovalCallExecution,
} from '../src/lib/db/approval-executions-db';
import { setTestD1Override } from '../src/lib/db/d1';
import { listUnsyncedDecisionOutcomes } from '../src/lib/db/decision-outcomes-db';
import { saveSpSalesTrafficCache } from '../src/lib/db/reports-cache-db';
import { consumeSuspendedRun, saveSuspendedRun } from '../src/lib/harness/suspend-store';
import {
  classifyToolExecutionResult,
  recordApprovalDecisionOutcome,
  runScheduledOutcomeEvaluationTick,
} from '../src/lib/outcomes/outcome-evaluator';
import { hybridSearchKnowledge, ingestApprovalDecisionToKb } from '../src/lib/rag/service';

interface NodeSqliteStmt {
  run(...params: unknown[]): { changes?: number };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

interface NodeSqliteDb {
  exec(sql: string): void;
  prepare(sql: string): NodeSqliteStmt;
}

async function createInMemoryD1(): Promise<D1Database> {
  const modName = 'node:sqlite';
  const mod = (await import(modName)) as { DatabaseSync: new (p: string) => NodeSqliteDb };
  const sqlite = new mod.DatabaseSync(':memory:');

  const migrationsDir = path.resolve(process.cwd(), 'migrations');
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf-8'));
  }

  const wrapPrepared = (sql: string, bound: unknown[] = []) => {
    const stmt = sqlite.prepare(sql);
    return {
      bind(...params: unknown[]) {
        return wrapPrepared(sql, params);
      },
      async first<T = unknown>() {
        const row = stmt.get(...bound);
        return (row ?? null) as T | null;
      },
      async all<T = unknown>() {
        const results = stmt.all(...bound) as T[];
        return { results, success: true, meta: {} };
      },
      async run() {
        const info = stmt.run(...bound);
        return { success: true, meta: { changes: Number(info?.changes ?? 0) } };
      },
    };
  };

  return {
    prepare(sql: string) {
      return wrapPrepared(sql);
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  } as unknown as D1Database;
}

async function main() {
  const db = await createInMemoryD1();
  setTestD1Override(db);
  const workspaceUserId = 'ws-eval-001';
  const actorUserId = 'usr-eval-001';
  const DAY_MS = 24 * 60 * 60 * 1000;

  // =========================================================================
  // 1. 空广告组调价 → 产生 NO_ELIGIBLE_AD_GROUPS，绝不误记为 APPLIED_TO_AMAZON_ADS
  // =========================================================================
  const origFetch = globalThis.fetch;
  let putCalled = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/auth/o2/token')) {
      return new Response(JSON.stringify({ access_token: 'mock-lwa-token', expires_in: 3600 }), {
        status: 200,
      });
    }
    if (url.includes('/sp/adGroups/list')) {
      return new Response(JSON.stringify({ adGroups: [] }), { status: 200 });
    }
    if (url.includes('/sp/adGroups') && init?.method === 'PUT') {
      putCalled = true;
      return new Response(JSON.stringify({}), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }) as typeof fetch;

  try {
    const emptyAdGroupRes = await mutateAdsCampaign(
      {
        region: 'NA',
        marketplaceId: 'ATVPDKIKX0DER',
        dryRun: false,
        adsClientId: 'cid',
        adsClientSecret: 'csec',
        adsRefreshToken: 'rtok',
        adsProfileId: 'prof-1',
      },
      { campaignId: 'CAMP-EMPTY-01', newBid: 1.15 }
    );

    assert.equal(putCalled, false, '空广告组场景绝不应发出 PUT /sp/adGroups');
    assert.equal(emptyAdGroupRes.applied, false);
    assert.equal(emptyAdGroupRes.status, 'NO_ELIGIBLE_AD_GROUPS');

    const cls = classifyToolExecutionResult('mutate_ad_campaign', {
      ...emptyAdGroupRes,
      connectorMode: 'live',
    });
    assert.equal(cls.executionMode, 'not_applied');
    assert.equal(cls.isNotApplied, true);

    const noOpDecision = await recordApprovalDecisionOutcome({
      workspaceUserId,
      actorUserId,
      callId: 'call-noop-01',
      toolName: 'mutate_ad_campaign',
      args: { action: 'adjust_budget_bid', campaignId: 'CAMP-EMPTY-01', newBid: 1.15 },
      result: { ...emptyAdGroupRes, connectorMode: 'live' },
    });
    assert.equal(noOpDecision.executionMode, 'not_applied');
    assert.equal(noOpDecision.outcomeStatus, 'not_applicable');
    assert.equal(noOpDecision.evalDueAt, null);

    // 验证 not_applied 记录在未写 KB 时会被 listUnsyncedDecisionOutcomes 捞起并通过定时任务自动补写
    const unsyncedBefore = await listUnsyncedDecisionOutcomes(20);
    assert.ok(
      unsyncedBefore.some((d) => d.callId === 'call-noop-01'),
      'not_applied 未同步记录也必须纳入 KB 重试范围'
    );
    const retryTick = await runScheduledOutcomeEvaluationTick(Date.now());
    assert.equal(retryTick.kbRetrySynced, 1);

    const searchNoOp = await hybridSearchKnowledge({
      userId: workspaceUserId,
      query: 'CAMP-EMPTY-01 调价',
      docTypes: ['approval'],
    });
    assert.ok(searchNoOp.hits.length > 0, '应能检索到空广告组未执行记录');
    assert.ok(
      searchNoOp.hits[0].title.includes('[未执行]'),
      `标题应显式标注 [未执行]，实际为：${searchNoOp.hits[0].title}`
    );
    console.log('✅ 场景 1 通过：空广告组调价产生 NO_ELIGIBLE_AD_GROUPS、未发 PUT、自动补写 RAG 为 [未执行]');
  } finally {
    globalThis.fetch = origFetch;
  }

  // =========================================================================
  // 2. Listing 变更（SKU -> ASIN 自动解析）→ 待观察 → 缺 endDate 拒判 → 新鲜报表评估 → 新会话检索更新后结论
  // =========================================================================
  const t0 = Date.now();
  const baseDateStr = new Date(t0).toISOString().slice(0, 10);
  await saveCachedAdsMetrics30d(workspaceUserId, {
    totalAdSpend30d: 1000,
    totalAdSales30d: 3500,
    totalClicks30d: 500,
    totalImpressions30d: 20000,
    totalAdSpend7d: 220,
    totalAdSales7d: 880,
    byAsin: { B0KRAFT001: { spend: 300, sales: 1200, clicks: 150, impressions: 6000, spend7d: 70, sales7d: 280 } },
    bySku: { 'SKU-KRAFT-01': { spend: 300, sales: 1200, clicks: 150, impressions: 6000, spend7d: 70, sales7d: 280 } },
    byCampaign: { 'CAMP-ADS-99': { spend: 400, sales: 800, clicks: 180, impressions: 9000, spend7d: 100, sales7d: 200 } },
    skuToAsin: { 'SKU-KRAFT-01': 'B0KRAFT001' },
    startDate: '2026-10-01',
    endDate: baseDateStr,
    fetchedAt: t0,
  });

  await saveSpSalesTrafficCache(workspaceUserId, {
    startDate: '2026-10-01',
    endDate: baseDateStr,
    storeTotalSales30d: 9000,
    storeTotalUnits30d: 300,
    byAsin: {
      B0KRAFT001: {
        asin: 'B0KRAFT001',
        units30d: 40,
        sales30d: 1200,
        sessions30d: 500,
        conversionRate: 8.0,
      },
    },
    fetchedAt: t0,
  });

  const listingDecision = await recordApprovalDecisionOutcome({
    workspaceUserId,
    actorUserId,
    callId: 'call-listing-01',
    toolName: 'propose_listing_update',
    args: { sku: 'SKU-KRAFT-01', newTitle: 'Kraft Spiral Notebook 8.5x11 Hardcover' },
    result: {
      sku: 'SKU-KRAFT-01',
      dryRun: false,
      connectorMode: 'live',
      status: 'PATCHED_TO_SP_API',
    },
  });
  assert.equal(listingDecision.asin, 'B0KRAFT001', '应自动解析 SKU -> ASIN');
  assert.equal(listingDecision.baseline?.metricScope, 'sku');
  assert.equal(listingDecision.outcomeStatus, 'pending_observation');
  assert.ok(listingDecision.evalDueAt && listingDecision.evalDueAt > t0);

  await ingestApprovalDecisionToKb({
    userId: workspaceUserId,
    decisionId: listingDecision.decisionId,
    callId: listingDecision.callId,
    toolName: listingDecision.toolName,
    args: listingDecision.args,
    result: { status: 'PATCHED_TO_SP_API', dryRun: false, asin: 'B0KRAFT001' },
    executionMode: 'applied',
    executionStatus: 'PATCHED_TO_SP_API',
    baseline: listingDecision.baseline,
    outcomeStatus: 'pending_observation',
    outcomeSummary: listingDecision.outcomeSummary ?? undefined,
    evalDueAt: listingDecision.evalDueAt,
    createdAt: listingDecision.createdAt,
  });

  const beforeSearch = await hybridSearchKnowledge({
    userId: workspaceUserId,
    query: 'SKU-KRAFT-01 Listing 变更效果',
    docTypes: ['approval'],
    skuFilter: 'SKU-KRAFT-01',
  });
  assert.ok(beforeSearch.hits[0]?.title.includes('[已生效·待观察]'));

  // 2a. 缺少合法 endDate 的新抓取报表必须拒判，继续保留 pending_observation
  const t11 = t0 + 11 * DAY_MS;
  await saveSpSalesTrafficCache(workspaceUserId, {
    startDate: '2026-10-12',
    endDate: '',
    storeTotalSales30d: 12000,
    storeTotalUnits30d: 400,
    byAsin: {
      B0KRAFT001: { asin: 'B0KRAFT001', units30d: 62, sales30d: 1860, sessions30d: 550, conversionRate: 11.2 },
    },
    fetchedAt: t11,
  });
  const badEndDateTick = await runScheduledOutcomeEvaluationTick(t11);
  assert.equal(badEndDateTick.evaluated, 0, '缺少 endDate 时不应误判为已验证');
  assert.equal(badEndDateTick.deferred, 1);

  // 2b. 写入覆盖 T+10 的合法报表，再次触发评估 → 应判定正向改善并原地更新 RAG
  const postEndDateStr = new Date(t0 + 10 * DAY_MS).toISOString().slice(0, 10);
  await saveSpSalesTrafficCache(workspaceUserId, {
    startDate: '2026-10-12',
    endDate: postEndDateStr,
    storeTotalSales30d: 12000,
    storeTotalUnits30d: 400,
    byAsin: {
      B0KRAFT001: { asin: 'B0KRAFT001', units30d: 62, sales30d: 1860, sessions30d: 550, conversionRate: 11.2 },
    },
    fetchedAt: t11,
  });
  // 注意上一步 deferred 把 eval_due_at 推后了 1 天，所以传 t11 + 2 DAY_MS 触发到期
  const evalTick = await runScheduledOutcomeEvaluationTick(t11 + 2 * DAY_MS);
  assert.equal(evalTick.evaluated, 1);
  assert.equal(evalTick.kbSynced, 1);

  const afterSearch = await hybridSearchKnowledge({
    userId: workspaceUserId,
    query: 'SKU-KRAFT-01 B0KRAFT001 Listing 效果验证',
    docTypes: ['approval'],
    skuFilter: 'SKU-KRAFT-01',
  });
  assert.ok(afterSearch.hits.length > 0);
  assert.ok(
    afterSearch.hits[0].title.includes('[已生效·效果已验证]'),
    `RAG 文档应原地更新为 [已生效·效果已验证]，实际为：${afterSearch.hits[0].title}`
  );
  assert.ok(afterSearch.hits[0].snippet.includes('正向改善'));
  console.log('✅ 场景 2 通过：Listing (SKU->ASIN) 审批入待观察 → 缺 endDate 拒判 → 新鲜报表验证正向改善 → RAG 原地更新可检索');

  // =========================================================================
  // 3. 广告活动变更按 byCampaign[campaignId] 同口径基线与 T+10 归因验证
  // =========================================================================
  const adDecision = await recordApprovalDecisionOutcome({
    workspaceUserId,
    actorUserId,
    callId: 'call-camp-99',
    toolName: 'mutate_ad_campaign',
    args: { action: 'adjust_budget_bid', campaignId: 'CAMP-ADS-99', newBid: 0.85 },
    result: {
      campaignId: 'CAMP-ADS-99',
      sku: '',
      dryRun: false,
      applied: true,
      connectorMode: 'live',
      status: 'APPLIED_TO_AMAZON_ADS',
    },
  });
  assert.equal(adDecision.baseline?.metricScope, 'campaign');
  assert.equal(adDecision.outcomeStatus, 'pending_observation');

  await saveCachedAdsMetrics30d(workspaceUserId, {
    totalAdSpend30d: 950,
    totalAdSales30d: 4000,
    totalClicks30d: 510,
    totalImpressions30d: 21000,
    totalAdSpend7d: 210,
    totalAdSales7d: 960,
    byAsin: {},
    bySku: {},
    byCampaign: { 'CAMP-ADS-99': { spend: 360, sales: 1200, clicks: 190, impressions: 9500, spend7d: 90, sales7d: 300 } },
    skuToAsin: { 'SKU-KRAFT-01': 'B0KRAFT001' },
    startDate: '2026-10-12',
    endDate: postEndDateStr,
    fetchedAt: t11,
  });

  const campTick = await runScheduledOutcomeEvaluationTick(t11 + 2 * DAY_MS);
  assert.equal(campTick.evaluated, 1);
  const campSearch = await hybridSearchKnowledge({
    userId: workspaceUserId,
    query: 'CAMP-ADS-99 调价效果',
    docTypes: ['approval'],
  });
  assert.ok(campSearch.hits[0]?.title.includes('[已生效·效果已验证]'));
  assert.ok(campSearch.hits[0]?.snippet.includes('同广告活动口径'));
  console.log('✅ 场景 3 通过：广告活动变更按 byCampaign[campaignId] 完成 T+10 同口径验证并写回 RAG');

  // =========================================================================
  // 4. 工作区快照隔离 + 拒绝旧快照 + callId 原子防重
  // =========================================================================
  await saveSuspendedRun({
    resumeToken: 'res-legacy-no-ws',
    mode: 'llm',
    stepIndex: 1,
    messages: [],
    pendingAssistantParts: [],
    completedToolResults: [],
    createdAt: Date.now(),
  });
  assert.equal(
    await consumeSuspendedRun('res-legacy-no-ws', workspaceUserId),
    undefined,
    '缺少 workspaceUserId 的旧快照必须拒绝消费'
  );

  await saveSuspendedRun({
    resumeToken: 'res-valid-ws',
    workspaceUserId,
    mode: 'llm',
    stepIndex: 1,
    messages: [],
    pendingAssistantParts: [],
    completedToolResults: [],
    createdAt: Date.now(),
  });
  assert.equal(
    await consumeSuspendedRun('res-valid-ws', 'other-workspace'),
    undefined,
    '跨工作区绝不可消费他人快照'
  );
  const consumedOnce = await consumeSuspendedRun('res-valid-ws', workspaceUserId);
  assert.ok(consumedOnce, '合法工作区首次消费应成功');
  assert.equal(
    await consumeSuspendedRun('res-valid-ws', workspaceUserId),
    undefined,
    '同一快照第二次消费必须为空'
  );

  const claim1 = await claimApprovalCallExecution({
    callId: 'call-idempotent-1',
    resumeToken: 'res-valid-ws',
    workspaceUserId,
    actorUserId,
    toolName: 'mutate_ad_campaign',
    targetKey: 'campaign:CAMP-ADS-99:adjust_budget_bid',
    decision: 'approved',
    args: { action: 'adjust_budget_bid', campaignId: 'CAMP-ADS-99', newBid: 0.85 },
  });
  assert.equal(claim1.claimed, true);
  await finalizeApprovalCallExecution({
    callId: 'call-idempotent-1',
    workspaceUserId,
    executionMode: 'applied',
    executionStatus: 'APPLIED_TO_AMAZON_ADS',
    result: { status: 'APPLIED_TO_AMAZON_ADS', dryRun: false, applied: true },
  });

  const claim2 = await claimApprovalCallExecution({
    callId: 'call-idempotent-1',
    resumeToken: 'res-valid-ws',
    workspaceUserId,
    actorUserId,
    toolName: 'mutate_ad_campaign',
    targetKey: 'campaign:CAMP-ADS-99:adjust_budget_bid',
    decision: 'approved',
    args: { action: 'adjust_budget_bid', campaignId: 'CAMP-ADS-99', newBid: 0.85 },
  });
  assert.equal(claim2.claimed, false);
  assert.equal(claim2.existing?.executionStatus, 'APPLIED_TO_AMAZON_ADS');
  console.log('✅ 场景 4 通过：旧快照拒绝、跨工作区拦截、断点原子单次消费、callId 原子防重全部通过');

  setTestD1Override(null);
  console.log('\n🎉 全部 4 大端到端审批安全与归因飞轮验收场景 100% 通过！');
}

main().catch((err) => {
  setTestD1Override(null);
  console.error('❌ 验收失败:', err);
  process.exit(1);
});
