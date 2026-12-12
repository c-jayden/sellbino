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
import { negativeKeywordEvidence } from '../src/lib/harness/tools/add-negative-keywords';
import { estimateHistoryTokens, estimateMessageTokens, fitModelMessages } from '../src/lib/harness/engine/context-manager';
import { runAgentHarness } from '../src/lib/harness/engine';
import { compactToolResultForLlm } from '../src/lib/harness/engine/tool-compactors';
import { HarnessGuardrails } from '../src/lib/harness/guardrails';
import { runDemoHarnessLoop } from '../src/lib/harness/engine/demo-runner';
import { handleApprovalBatchResume } from '../src/lib/harness/engine/approval-handler';
import { runWithRequestUser } from '../src/lib/auth/session';
import { campaignImpact } from '../src/lib/harness/campaign-diff';
import { queryAllSkuMetrics } from '../src/lib/harness/store';
import { evalDiagnostics } from './eval-diagnostics';
import { evaluateAdsReceipts } from './eval-ads-receipts';
import { evalMarketplace } from './eval-marketplace';
import fs from 'node:fs';
import path from 'node:path';
import type { D1Database } from '@cloudflare/workers-types';
import { mutateAdsCampaign } from '../src/lib/amazon/ads-api';
import { createCampaignNegativeKeywords } from '../src/lib/amazon/ads-negatives';
import { patchSpListingItem } from '../src/lib/amazon/sp-api';
import { saveCachedAdsMetrics30d } from '../src/lib/db/ads-metrics-db';
import { updateAmazonSettings } from '../src/lib/db/amazon-settings-db';
import { getKnowledgeStats, listKnowledgeDocuments } from '../src/lib/rag/kb-repo';
import { knowledgeScope, listChunksNeedingEmbedding, searchVectorCandidates } from '../src/lib/rag/kb-search-repo';
import {
  claimApprovalCallExecution,
  extractApprovalTargetKey,
  finalizeApprovalCallExecution,
  listApprovalExecutionsByToken,
} from '../src/lib/db/approval-executions-db';
import { setTestD1Override } from '../src/lib/db/d1';
import { listUnsyncedDecisionOutcomes } from '../src/lib/db/decision-outcomes-db';
import {
  getWorkspaceFeedbackSummary,
  listSessionFeedback,
  upsertDiagnosticFeedback,
} from '../src/lib/db/feedback-db';
import { updatePatrolConfig } from '../src/lib/db/patrol-db';
import { saveSpSalesTrafficCache } from '../src/lib/db/reports-cache-db';
import { listSessionsFromDb } from '../src/lib/db/sessions-db';
import { buildValidatedExecutionArgs } from '../src/lib/harness/engine/approval-helpers';
import {
  buildApprovalHistoryDiffItems,
  buildWorkspaceMemoryBrief,
} from '../src/lib/harness/engine/memory-injector';
import type { ApprovalDecisionItem, HarnessRequestPayload, HarnessStreamEvent, PendingApprovalBatch } from '../src/lib/harness/protocol';
import { consumeSuspendedRun, saveSuspendedRun } from '../src/lib/harness/suspend-store';
import {
  classifyToolExecutionResult,
  recordApprovalDecisionOutcome,
  runScheduledOutcomeEvaluationTick,
} from '../src/lib/outcomes/outcome-evaluator';
import {
  hybridSearchKnowledge,
  ingestApprovalDecisionToKb,
  ingestManualDocumentToKb,
  ingestPatrolReportToKb,
  syncDiagnosticFeedbackToKb,
  syncCustomSopInKb,
} from '../src/lib/rag/service';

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

/** 用内存快照走真实恢复流程，但工具只连接默认的模拟店铺，且推理步数已用完。 */
/** 通过真实 AI SDK + 离线 Responses 回包，验证最终发出的消息和工具白名单。 */
async function evalAgentBoundaries() {
  const user = {
    id: 'agent-fixture', workspaceUserId: 'agent-fixture', role: 'user' as const,
    username: 'offline', displayName: 'offline', isOwner: true, parentUserId: null,
    canApproveActions: true, mustChangePassword: false,
  };
  const config = {
    mode: 'llm' as const, model: 'offline', apiKey: 'offline',
    baseUrl: 'https://offline.invalid/v1', tokenBudget: 60_000, maxSteps: 5,
  };
  const originalFetch = globalThis.fetch;
  const requests: Array<{ max_output_tokens: number; input: Array<{ role?: string }>; tools: { name: string }[] }> = [];
  let replies: (unknown[] | 'context_error')[] = [];
  let tokens: number | number[] = 100;
  const text = (value: string) => ({
    type: 'message', id: 'msg_fixture', role: 'assistant',
    content: [{ type: 'output_text', text: value, annotations: [] }],
  });
  const call = (name: string, args: object, key = 'call_1') => ({
    type: 'function_call', id: 'fc_' + key, call_id: key, name, arguments: JSON.stringify(args),
  });
  const bid = call('mutate_ad_campaign', {
    campaignId: 'CMP-SP-8801', action: 'adjust_budget_bid', newBid: 1.6, reason: '测试提案',
  });
  const execute = async (response: typeof replies, approve = true, extra: Partial<HarnessRequestPayload> = {}) => {
    const events: HarnessStreamEvent[] = [];
    replies = [...response];
    requests.length = 0;
    await runWithRequestUser({ ...user, isOwner: approve, canApproveActions: approve }, () =>
      runAgentHarness({ config, history: [], prompt: '请先检查经营数据', ...extra }, e => events.push(e))
    );
    return events;
  };
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://offline.invalid/v1/responses');
    requests.push(JSON.parse(String(init?.body)));
    const output = replies.shift();
    const used = Array.isArray(tokens) ? tokens[requests.length - 1] : tokens;
    assert.ok(output, '不应额外请求模型');
    if (output === 'context_error') {
      return Response.json({ error: { type: 'invalid_request_error', code: 'context_length_exceeded', message: 'context length' } }, { status: 400 });
    }
    return Response.json({
      id: 'resp_test', model: 'offline', status: 'completed', output,
      usage: { input_tokens: used - 20, output_tokens: 20, total_tokens: used },
    });
  };
  try {
    await updateAmazonSettings(user.id, { customSop: '店铺规则样例：以仓储日期为准' });
    const read = await execute([
      [call('analyze_search_terms', {})], [text('请核对投放范围。<followups>["查在途货件","/new","查在途货件"]</followups>')],
    ], false);
    assert.ok(read.some(e => e.type === 'run_completed' && e.finalMessage === '请核对投放范围。' &&
      e.followups?.length === 1 && e.followups[0] === '查在途货件'), JSON.stringify(read.at(-1)));
    assert.equal(requests.length, 2);
    assert.ok(!requests[0].tools.some(t => t.name === 'add_negative_keywords'));
    assert.doesNotMatch(JSON.stringify(requests[0].input.filter(m => m.role === 'system' || m.role === 'developer')), /店铺规则样例/);
    assert.match(JSON.stringify(requests[0].input), /店铺规则样例/);
    assert.match(JSON.stringify(requests[1].input), /CMP-SP-8801/);
    // 复现短会话 + 大报表 + 广告同步通知：避免每一步重新携带已汇总的整批明细。
    const longName = '同一活动的名称'.repeat(10);
    const mappings = Array.from({ length: 200 }, (_, n) => ({
      campaignId: String(Math.floor(n / 8)), campaignName: longName, campaignStatus: 'enabled',
      sku: 'ITEM-' + n, asin: 'PRODUCT-' + n, state: n === 199 ? 'ARCHIVED' : 'ENABLED',
    }));
    const result = { connectorMode: 'live', count: 210, mappings };
    const compact = JSON.parse(compactToolResultForLlm('list_campaign_product_ads', result));
    assert.equal(compact.truncated, true);
    assert.equal(compact.campaigns.length, 25);
    assert.deepEqual(compact.campaigns[24].products.at(-1), ['ITEM-199', 'PRODUCT-199', 'ARCHIVED']);
    const prior: HarnessRequestPayload['history'] = [
      { id: 'u', role: 'user', createdAt: 1, content: '做早检' },
      { id: 'a', role: 'assistant', createdAt: 2, content: '已检查广告覆盖范围', toolCalls: [
        { callId: 'old', toolName: 'list_campaign_product_ads', status: 'completed',
          riskLevel: 'safe_read', args: {}, result },
        { callId: 'ship', toolName: 'check_inbound_shipments', status: 'completed',
          riskLevel: 'safe_read', args: {}, result: { shipmentCount: 1, shipments: [{
            shipmentId: 'ABC', items: mappings.map(({ sku }) => ({ sku, quantityReceived: 0, quantityShipped: 1 })),
          }] } },
      ] },
      { id: 'notification', role: 'assistant', createdAt: 3, content: '新报表已就绪' },
    ];
    const replay = await execute([[call('check_inventory_risk', {})], [text('汇总完成')]], true, { history: prior });
    assert.equal(requests.length, 2);
    for (const request of requests) {
      const input = JSON.stringify(request.input);
      assert.match(input, /已检查广告覆盖范围/);
      assert.match(input, /新报表已就绪/);
      assert.doesNotMatch(input, /PRODUCT-199/);
    }
    assert.ok(replay.some(e => e.type === 'run_completed'));
    await execute([[text('续跑完成')]], true, { history: [prior[0], { ...prior[1], interrupted: true }] });
    assert.match(JSON.stringify(requests[0].input), /PRODUCT-199/);
    assert.equal(mappings.length, 200);
    assert.ok(estimateHistoryTokens(prior) < 1000, '已总结的历史不应重放大报表');
    const rawMappings = JSON.stringify(result);
    const current = [
      { role: 'user' as const, content: '本轮问题' },
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolName: 'list_campaign_product_ads', toolCallId: 'a', input: {} }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolName: 'list_campaign_product_ads', toolCallId: 'a',
        output: { type: 'text' as const, value: rawMappings } }] },
    ];
    const fitted = fitModelMessages(current, 1800);
    assert.ok(estimateMessageTokens(fitted) <= 1800);
    assert.deepEqual(fitted.slice(0, 2), current.slice(0, 2));
    const part = fitted[2].role === 'tool' && fitted[2].content[0];
    assert.ok(part && part.type === 'tool-result' && part.toolCallId === 'a' && part.output.type === 'text');
    const excerpt = JSON.parse(part.output.value);
    assert.ok(excerpt.truncated && excerpt.count === 210 && excerpt.mappings.length > 0);
    assert.ok(rawMappings.includes('PRODUCT-199'), '截取模型输入不能删掉原始卡片的末尾 SKU');
    const retry = await execute([[call('check_inventory_risk', {})], 'context_error', [text('已按库存结果汇总')]]);
    assert.equal(requests.length, 3);
    assert.equal(retry.filter(e => e.type === 'tool_start').length, 1, '缩窗不能重放已结束的工具');
    assert.ok(retry.some(e => e.type === 'run_completed'));
    assert.ok(requests[2].max_output_tokens < requests[1].max_output_tokens);
    const rejectedWindow = await execute(['context_error', 'context_error']);
    assert.equal(requests.length, 2);
    assert.ok(rejectedWindow.some(e => e.type === 'guardrail_triggered' && e.code === 'CONTEXT_WINDOW'));
    const denied = await execute([[bid]], false);
    assert.ok(denied.some(e => e.type === 'error'));
    assert.ok(!denied.some(e => e.type === 'approvals_required' || e.type === 'tool_start'));
    const dup = await execute([[call('check_inventory_risk', {}), bid]]);
    assert.ok(dup.some(e => e.type === 'error') && !dup.some(e => e.type === 'tool_start' || e.type === 'approvals_required'));
    const negative = call('add_negative_keywords', {
      campaignId: 'CMP-SP-8801', keywords: ['gaming mouse wireless rgb'], reason: '测试同一活动的否词依据',
    }, 'call_negative');
    const withoutReport = await execute([[negative], [text('先核对搜索词。')]]);
    assert.ok(!withoutReport.some(e => e.type === 'approvals_required'));
    assert.match(JSON.stringify(requests[1].input), /NOT_SUBMITTED/);
    const withReport = await execute([[call('analyze_search_terms', {})], [negative]]);
    assert.ok(withReport.some(e => e.type === 'approvals_required'));
    const termArgs = { campaignId: 'A', keywords: ['sample'], matchType: 'NEGATIVE_EXACT' };
    const sample = { campaignId: 'A', campaignName: 'sample', searchTerm: 'sample', spend: 24, sales: 0, clicks: 20, impressions: 200, orders: 0, acos: null };
    const reportRow = { status: 'ready', wastedSpendTop15: [sample] };
    assert.equal(negativeKeywordEvidence(termArgs, [reportRow]), undefined);
    assert.ok(negativeKeywordEvidence(termArgs, [{ ...reportRow, isStale: true }]));
    assert.ok(negativeKeywordEvidence({ ...termArgs, campaignId: 'B' }, [reportRow]));
    assert.ok(negativeKeywordEvidence(termArgs, [reportRow, { status: 'ready', topConvertingTop15: [{ ...sample, orders: 1 }] }]));
    const pending = await execute([[text('已经修改成功'), bid]], true, { prompt: '请提交调整竞价的审批' });
    assert.ok(pending.some(e => e.type === 'approvals_required' && e.batch.executionMode === 'mock'));
    assert.ok(!pending.some(e => e.type === 'text_delta' && e.delta.includes('修改成功')));
    const empty = await execute([[text('<followups>[]</followups>')]]);
    assert.ok(empty.some(e => e.type === 'error') && !empty.some(e => e.type === 'run_completed'));
    const unsupported = await execute([], true, { config: { ...config, mode: 'demo' }, prompt: '你好' });
    assert.ok(unsupported.some(e => e.type === 'run_completed' && e.finalMessage.includes('预设场景')));
    assert.ok(!unsupported.some(e => e.type === 'approvals_required'));
    const report = { artifactId: 'test', code: '<html><body>old</body></html>', title: '销量看板', errorMessage: 'invalid value', healAttempts: 1 };
    const repair = await execute([[text('修复失败')]], true, { prompt: undefined, sandboxErrorReport: report });
    assert.ok(repair.some(e => e.type === 'error') && !repair.some(e => e.type === 'sandbox_artifact'));
    const ok = await execute([[text('<html><body>new</body></html>')]], true, { prompt: undefined, sandboxErrorReport: report });
    assert.ok(ok.some(e => e.type === 'sandbox_artifact' && e.artifact.title === report.title));
    const limited = await execute([], true, { prompt: undefined, sandboxErrorReport: { ...report, healAttempts: 3 } });
    assert.ok(limited.some(e => e.type === 'error') && !requests.length);

    // 剩余预算跨过旧 85% 触发点时，停用工具，预留最后一次汇总请求的输入与输出。
    tokens = [49_000, 4_200];
    const finalOnly = await execute([[call('check_inventory_risk', {})], [text('已根据库存数据汇总。')]]);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].tools?.length ?? 0, 0);
    assert.ok(requests[1].max_output_tokens > 0 && requests[1].max_output_tokens < 11_000);
    assert.ok(finalOnly.some(e => e.type === 'run_completed' && e.totalTokens === 53_200));

    // 两批共六个只读查询，最后一步只汇总，不因工具定义的开销跳过第六个查询。
    tokens = [21_500, 27_500, 7_200];
    const run = await execute([
      ['diagnose_store_metrics', 'check_inventory_risk', 'check_inbound_shipments', 'analyze_search_terms', 'list_ad_campaigns']
        .map((name, i) => call(name, {}, 'diag_' + i)),
      [call('list_campaign_product_ads', {}, 'mapping')],
      [text('早检汇总完成')],
    ], true, { history: prior });
    assert.equal(run.filter(e => e.type === 'tool_start').length, 6);
    assert.equal(requests[2].tools?.length ?? 0, 0);
    assert.ok(run.some(e => e.type === 'run_completed' && e.totalTokens === 56_200));

    // 小窗口 + 充足预算：历史摘要也计费，摘要后继续查询并保留本轮问题。
    tokens = [800, 5100, 4200];
    const largeHistory = [
      { id: 'old-q', createdAt: 1, role: 'user' as const, content: '历史提问' },
      { id: 'old-a', createdAt: 2, role: 'assistant' as const, content: '旧的分析'.repeat(1700) },
    ];
    const continued = await execute([[text('前序任务摘要')], [call('check_inventory_risk', {})], [text('查到库存了。')]], true, {
      history: largeHistory, config: { ...config, contextWindow: 9000 },
    });
    assert.equal(requests.length, 3);
    assert.match(JSON.stringify(requests[1].input), /前序任务摘要/);
    assert.match(JSON.stringify(requests[2].input), /请先检查经营数据/);
    assert.ok(continued.some(e => e.type === 'context_compacted' && e.beforeTokens > e.afterTokens));
    assert.ok(continued.some(e => e.type === 'run_completed' && e.totalTokens === 10_100));

    // 超限后绝不重置累计用量，也不自动发第二轮收费调用。
    tokens = 65_635;
    const spent = await execute([[bid]]);
    assert.equal(requests.length, 1);
    assert.ok(spent.some(e => e.type === 'guardrail_triggered' && e.code === 'TOKEN_BUDGET'));
    assert.ok(!spent.some(e => e.type === 'approvals_required'));
    const noRoom = await execute([], true, { config: { ...config, contextWindow: 600 } });
    assert.equal(requests.length, 0);
    assert.ok(noRoom.some(e => e.type === 'guardrail_triggered' && e.code === 'CONTEXT_WINDOW'));
    const noBudget = await execute([], true, { config: { ...config, tokenBudget: 600 } });
    assert.equal(requests.length, 0);
    assert.ok(noBudget.some(e => e.type === 'guardrail_triggered' && e.code === 'TOKEN_BUDGET'));
    const restored = new HarnessGuardrails({ tokenBudget: 200_000, maxSteps: 12 });
    restored.restoreProgress({ tokenBudget: 60_000, maxSteps: 5, totalTokens: 49_000, stepIndex: 3 });
    assert.equal(restored.remainingTokens, 11_000);
    assert.equal(restored.getStats().maxSteps, 5);
    const term = JSON.parse(compactToolResultForLlm('analyze_search_terms', {
      status: 'ready', connectorMode: 'live', isStale: true, wastedSpendTop15: [
        { campaignId: 'abc', campaignName: 'sample', searchTerm: 'example', orders: 1, sales: 0, clicks: 25 },
      ],
    }));
    assert.deepEqual([term.isStale, term.wasted[0].campaignId, term.wasted[0].orders], [true, 'abc', 1]);
    const diag = JSON.parse(compactToolResultForLlm('diagnose_store_metrics', {
      adsStale: true, items: [{ sku: 'A', asin: 'B', totalUnits30d: 0, daysOfSupply: 999, adSpend30d: 0 }],
    }));
    assert.deepEqual([diag.currency, diag.items[0].dos, diag.items[0].adSp, diag.items[0].asin], [undefined, undefined, 0, 'B']);
    console.log('✅ 主提示词、工具权限、审批前状态、空响应、沙盒修复与预算边界通过');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function evalApprovalPreflight() {
  const workspaceUserId = 'ws-approval-preflight';
  const resumeToken = 'res-approval-preflight';
  const proposed = [
    {
      callId: 'preflight-bid', toolName: 'mutate_ad_campaign',
      args: { campaignId: 'CMP-SP-8801', action: 'adjust_budget_bid', newBid: 1.2, reason: '核对竞价' },
    },
    {
      callId: 'preflight-negative', toolName: 'add_negative_keywords',
      args: { campaignId: 'CMP-SP-8801', keywords: ['test a', 'test b'], reason: '核对搜索词' },
    },
  ];
  const offer = async (token: string, items = proposed) => saveSuspendedRun({
    workspaceUserId, resumeToken: token, mode: 'llm', stepIndex: 1, totalTokens: 260, messages: [],
    pendingApprovals: items.map((item) => ({
      ...item, targetKey: extractApprovalTargetKey(item.toolName, item.args),
    })),
    pendingAssistantParts: items.map((item) => ({
      type: 'tool-call', toolCallId: item.callId, toolName: item.toolName, input: item.args,
    })),
    completedToolResults: [], createdAt: Date.now(),
  });
  await offer(resumeToken);
  const submit = async (decisions: ApprovalDecisionItem[], canApproveActions = true, token = resumeToken, maxSteps = 1) => {
    const events: HarnessStreamEvent[] = [];
    const config = { mode: 'llm' as const, apiKey: 'offline', baseUrl: 'https://offline.invalid/v1', maxSteps, tokenBudget: 12_000 };
    await runWithRequestUser({
      id: 'actor-preflight', workspaceUserId, role: 'user', isOwner: false, username: 'offline',
      displayName: 'offline', parentUserId: workspaceUserId, canApproveActions, mustChangePassword: false,
    }, () => handleApprovalBatchResume(
      { config, history: [], approvalBatch: { resumeToken: token, decisions } },
      new HarnessGuardrails(config), (event) => events.push(event)
    ));
    return events;
  };
  const [bid, negative] = proposed.map(({ callId, toolName }) => ({ callId, toolName, approved: true }));
  const rejected = [bid, negative].map((d) => ({ ...d, approved: false }));
  const valid = [{ ...bid, modifiedArgs: { newBid: 1.45 } }, { ...negative, modifiedArgs: { keywords: ['test b'] } }];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('审批边界检查不能请求外部服务'); };
  try {
    assert.equal((await submit(rejected, false))[0]?.type, 'error', '只读用户也不能代替他人拒绝整批');
    assert.equal((await submit([{ ...bid, toolName: 'search_knowledge' }], true, 'demo-batch'))[0]?.type, 'error');
    for (const decisions of [
      [bid], [bid, bid], [bid, { ...negative, approved: 'false' as unknown as boolean }],
      [bid, { ...negative, modifiedArgs: { keywords: [] } }],
      [bid, { ...negative, modifiedArgs: { keywords: ['not-in-proposal'] } }],
      [{ ...bid, modifiedArgs: { campaignId: 'other' } }, negative],
      [{ ...bid, modifiedArgs: { newDailyBudget: 30 } }, negative],
      [{ ...bid, modifiedArgs: { newBid: 12.5 } }, negative],
    ]) {
      const events = await submit(decisions);
      assert.equal(events[0]?.type, 'error');
      assert.equal(events.some((e) => e.type === 'tool_start'), false);
    }
    assert.deepEqual(await listApprovalExecutionsByToken(workspaceUserId, resumeToken), []);
    const parallel = (await Promise.all([submit(valid), submit(valid)])).flat();
    assert.equal(parallel.filter((e) => e.type === 'tool_result').length, 2, '并发提交每条只执行一次');
    const executions = await listApprovalExecutionsByToken(workspaceUserId, resumeToken);
    assert.equal(executions.find((e) => e.callId === bid.callId)?.args.newBid, 1.45);
    assert.deepEqual(executions.find((e) => e.callId === negative.callId)?.args.keywords, ['test b']);
    assert.ok(parallel.some((e) => e.type === 'run_completed' && e.finalMessage.includes('仅演练校验') && e.totalTokens === 260));
    const replay = await submit(valid);
    assert.ok(replay.some((e) => e.type === 'run_completed' && e.finalMessage.includes('幂等防重')));
    const collisionToken = 'res-other-batch';
    await offer(collisionToken);
    const collision = await submit(valid, true, collisionToken);
    assert.ok(collision.some((e) => e.type === 'run_completed' && e.finalMessage.includes('调用编号冲突')));
    assert.equal(collision.some((e) => e.type === 'tool_start'), false);

    // 回执已产生后，即使模型不可用也要报告执行事实，不应提示用户重新提交变更。
    const fallbackToken = 'res-summary-failed';
    await offer(fallbackToken, [{ ...proposed[0], callId: 'preflight-summary' }]);
    let summaryPrompt = '';
    globalThis.fetch = async (_, init) => {
      summaryPrompt = String(init?.body);
      return Response.json({ error: { message: 'offline' } }, { status: 400 });
    };
    const fallback = await submit([{ ...valid[0], callId: 'preflight-summary' }], true, fallbackToken, 3);
    assert.match(summaryPrompt, /1\.45/, '汇总应使用已批准值');
    assert.equal(fallback.filter((e) => e.type === 'run_completed').length, 1);
    assert.ok(fallback.some((e) => e.type === 'run_completed' && e.finalMessage.includes('仅演练校验')));
    assert.ok(!fallback.some((e) => e.type === 'error'));
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log('✅ 审批预检、无效提交保留断点、并发单次消费和跨批回执隔离通过');
}

async function evalKnowledgeScope(db: D1Database) {
  const userId = 'ws-eval-scope';
  const reportScope = await knowledgeScope(userId);
  await syncCustomSopInKb({ userId, customSop: '工作区共同使用的进货规则' });
  await ingestPatrolReportToKb({
    userId, reportScope, runId: 'scope-check', dateLabel: '2026-12-01', anomalies: [],
    reportMarkdown: 'SKU-010 低库存，报表待核对',
  });
  const result = { status: 'DRY_RUN_VALIDATED', dryRun: true };
  const args = { action: 'pause', campaignId: 'CAMP-123' };
  const action = { callId: 'scope-approval', toolName: 'mutate_ad_campaign', args, result };
  await recordApprovalDecisionOutcome({ ...action, workspaceUserId: userId, actorUserId: userId });
  await ingestApprovalDecisionToKb({ ...action, userId });
  const search = (skuFilter?: string) =>
    hybridSearchKnowledge({ userId, query: 'SKU-010 库存 CAMP-123', skuFilter });
  assert.equal((await search('SKU-01')).hits.length, 0, '精确筛选不能误召回同前缀 SKU');
  assert.ok((await search('sku-010')).hits.length > 0);
  assert.ok((await search()).hits.some((hit) => hit.docType === 'approval'));
  assert.equal((await getKnowledgeStats(userId)).totalDocs, 3);
  await ingestManualDocumentToKb({
    userId, docType: 'approval', sourceRef: 'approval:scope-approval',
    title: 'CAMP-123 手动记录', content: 'CAMP-123 用户备注',
  });
  const approvals = await listKnowledgeDocuments(userId, 'approval');
  assert.equal(approvals.length, 2, '手工来源键不能覆写审批归档');
  assert.ok(approvals.some((doc) => doc.title.startsWith('[人工录入·非执行回执]')));
  assert.ok(approvals.some((doc) => doc.title.startsWith('[演练未生效]')));
  await db.prepare("UPDATE kb_chunks SET embedding_json = '[1,0]', embedding_model = 'sim', embedding_dim = 2 WHERE user_id = ?")
    .bind(userId).run();
  const byVector = async () => searchVectorCandidates({
    userId, reportScope: await knowledgeScope(userId), queryVector: [1, 0], embeddingDim: 2, embeddingModel: 'sim',
  });
  assert.ok((await byVector()).some((row) => row.chunk.docType === 'approval'));
  await updateAmazonSettings(userId, { region: 'EU', marketplaceId: 'another-market' });
  assert.equal((await search()).hits.length, 0, '切站后不召回旧审批或巡检');
  assert.ok((await byVector()).every((row) => row.chunk.docType === 'sop'));
  assert.deepEqual((await listKnowledgeDocuments(userId)).map((doc) => doc.docType), ['sop']);
  assert.equal((await getKnowledgeStats(userId)).totalDocs, 1);
  const pending = await listChunksNeedingEmbedding(userId, 'new-model');
  assert.ok(pending.length && pending.every((row) => row.content.includes('进货规则')));
  console.log('✅ RAG 精确 SKU、跨站审批/巡检隔离、通用 SOP 保留与向量补算通过');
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
    afterSearch.hits[0].title.includes('[已生效·后窗观察]'),
    `RAG 文档应原地更新为 [已生效·后窗观察]，实际为：${afterSearch.hits[0].title}`
  );
  assert.ok(afterSearch.hits[0].snippet.includes('指标向好'));
  assert.ok(afterSearch.hits[0].snippet.includes('30 日滚动窗口'));
  console.log('✅ 场景 2 通过：Listing (SKU->ASIN) 审批入待观察 → 缺 endDate 拒判 → 新鲜报表写入 [已生效·后窗观察]（含 30 日窗口混杂提示）');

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
  assert.ok(campSearch.hits[0]?.title.includes('[已生效·后窗观察]'));
  assert.ok(campSearch.hits[0]?.snippet.includes('同广告活动口径'));
  console.log('✅ 场景 3 通过：广告活动变更按 byCampaign[campaignId] 完成 T+10 后窗观察并写回 RAG');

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
  await evalAgentBoundaries();
  await evalApprovalPreflight();
  console.log('✅ 场景 4 通过：旧快照拒绝、跨工作区拦截、断点原子单次消费、callId 原子防重全部通过');

  // =========================================================================
  // 5. Ads v3 HTTP 207 部分成功 / 全失败 + SP-API Listing INVALID / ACCEPTED 状态保真
  // =========================================================================
  const origFetch5 = globalThis.fetch;
  try {
    // 5a. Ads v3: 请求 3 个广告组，返回 1 成功 + 2 失败 → PARTIALLY_APPLIED（updatedAdGroupCount = 1，而非 3）
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/auth/o2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-partial', expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.includes('/sp/adGroups/list')) {
        return new Response(
          JSON.stringify({ adGroups: [{ adGroupId: 'ag-1' }, { adGroupId: 'ag-2' }, { adGroupId: 'ag-3' }] }),
          { status: 200 }
        );
      }
      if (url.includes('/sp/adGroups')) {
        return new Response(
          JSON.stringify({
            adGroups: {
              success: [{ index: 0, adGroupId: 'ag-1' }],
              error: [
                { index: 1, adGroupId: 'ag-2', errors: [{ errorType: 'BID_OUT_OF_RANGE', message: 'Bid too low' }] },
                { index: 2, adGroupId: 'ag-3', errors: [{ errorType: 'ENTITY_STATE_ERROR', message: 'Archived' }] },
              ],
            },
          }),
          { status: 207 }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const partialRes = await mutateAdsCampaign(
      {
        region: 'NA',
        marketplaceId: 'ATVPDKIKX0DER',
        dryRun: false,
        adsClientId: 'cid-partial',
        adsClientSecret: 'sec',
        adsRefreshToken: 'ref',
        adsProfileId: 'prof-1',
      },
      { campaignId: 'CAMP-PARTIAL-1', newBid: 0.45 }
    );
    assert.equal(partialRes.applied, true);
    assert.equal(partialRes.status, 'PARTIALLY_APPLIED');
    assert.equal(partialRes.requestedTargetCount, 3);
    assert.equal(partialRes.succeededTargetCount, 1);
    assert.equal(partialRes.failedTargetCount, 2);
    assert.equal(partialRes.updatedAdGroupCount, 1);
    assert.equal(partialRes.failedTargets.length, 2);
    const partialCls = classifyToolExecutionResult('mutate_ad_campaign', {
      ...partialRes,
      connectorMode: 'live',
    });
    assert.equal(partialCls.executionMode, 'applied');
    assert.equal(partialCls.executionStatus, 'PARTIALLY_APPLIED');

    // 5b. Ads v3: 2 个广告组全部失败 → FAILED_UPSTREAM → not_applied（不进入复盘队列）
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/auth/o2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-fail', expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.includes('/sp/adGroups/list')) {
        return new Response(
          JSON.stringify({ adGroups: [{ adGroupId: 'ag-x1' }, { adGroupId: 'ag-x2' }] }),
          { status: 200 }
        );
      }
      if (url.includes('/sp/adGroups')) {
        return new Response(
          JSON.stringify({
            adGroups: {
              success: [],
              error: [
                { index: 0, adGroupId: 'ag-x1', errors: [{ errorType: 'INVALID_BID', message: 'Invalid bid' }] },
                { index: 1, adGroupId: 'ag-x2', errors: [{ errorType: 'INVALID_BID', message: 'Invalid bid' }] },
              ],
            },
          }),
          { status: 207 }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const failedRes = await mutateAdsCampaign(
      {
        region: 'NA',
        marketplaceId: 'ATVPDKIKX0DER',
        dryRun: false,
        adsClientId: 'cid-fail',
        adsClientSecret: 'sec',
        adsRefreshToken: 'ref',
        adsProfileId: 'prof-1',
      },
      { campaignId: 'CAMP-FAIL-ALL', newBid: 0.01 }
    );
    assert.equal(failedRes.applied, false);
    assert.equal(failedRes.status, 'FAILED_UPSTREAM');
    assert.equal(failedRes.updatedAdGroupCount, 0);
    const failedCls = classifyToolExecutionResult('mutate_ad_campaign', {
      ...failedRes,
      connectorMode: 'live',
    });
    assert.equal(failedCls.executionMode, 'not_applied');

    // 5c. SP-API Listing PATCH 返回 status: INVALID → applied: false → REJECTED_BY_SP_API → not_applied
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/o2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-sp', expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.includes('/sellers/v1/account')) {
        return new Response(JSON.stringify({ payload: { sellingPartnerId: 'SELLER123' } }), {
          status: 200,
        });
      }
      if (url.includes('/listings/2021-08-01/items/') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ summaries: [{ productType: 'HOME' }] }), {
          status: 200,
        });
      }
      if (url.includes('/listings/2021-08-01/items/') && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            submissionId: 'sub-invalid-01',
            status: 'INVALID',
            issues: [{ code: '90220', severity: 'ERROR', message: 'Title contains restricted attribute' }],
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected SP URL: ${url}`);
    }) as typeof fetch;

    const rejectedListing = await patchSpListingItem(
      {
        region: 'NA',
        marketplaceId: 'ATVPDKIKX0DER',
        dryRun: false,
        spClientId: 'sp-cid-1',
        spClientSecret: 'sec',
        spRefreshToken: 'ref',
      },
      { sku: 'SKU-REJECT-01', newTitle: 'Test Title', bulletPoints: ['A', 'B', 'C'] }
    );
    assert.equal(rejectedListing.applied, false);
    assert.equal(rejectedListing.upstreamStatus, 'INVALID');
    assert.equal(rejectedListing.issues?.length, 1);

    const rejectedCls = classifyToolExecutionResult('propose_listing_update', {
      ...rejectedListing,
      status: 'REJECTED_BY_SP_API',
      connectorMode: 'live',
    });
    assert.equal(rejectedCls.executionMode, 'not_applied');
    assert.equal(rejectedCls.executionStatus, 'REJECTED_BY_SP_API');

    const acceptedCls = classifyToolExecutionResult('propose_listing_update', {
      dryRun: false,
      applied: true,
      status: 'ACCEPTED_BY_SP_API',
      connectorMode: 'live',
      submissionId: 'sub-acc-01',
    });
    assert.equal(acceptedCls.executionMode, 'applied');
    assert.equal(acceptedCls.executionStatus, 'ACCEPTED_BY_SP_API');
  } finally {
    globalThis.fetch = origFetch5;
  }
  console.log('✅ 场景 5 通过：Ads v3 HTTP 207 部分成功/全失败 与 SP-API Listing INVALID/ACCEPTED 状态保真全部通过');

  // =========================================================================
  // 6. 运营试点诊断反馈闭环（幂等更新 + 会话回显 + 工作区聚合）
  // =========================================================================
  await upsertDiagnosticFeedback({
    workspaceUserId,
    actorUserId,
    sessionId: 'sess-pilot-1',
    messageId: 'msg-1',
    rating: 'helpful',
    messageExcerpt: '全店 ACOS 异常排查完成，CAMP-ADS-99 烧钱词已定位',
  });
  await upsertDiagnosticFeedback({
    workspaceUserId,
    actorUserId,
    sessionId: 'sess-pilot-1',
    messageId: 'msg-2',
    rating: 'false_positive',
    note: '这个 SKU 刚补货入仓，属于新品起量期不算异常',
    messageExcerpt: '建议降低 SKU-NEW-02 预算',
  });
  // 同一条消息更新评级应幂等覆盖而非重复计数
  await upsertDiagnosticFeedback({
    workspaceUserId,
    actorUserId,
    sessionId: 'sess-pilot-1',
    messageId: 'msg-2',
    rating: 'needs_edit',
    note: '需要补充新品期条件再判断',
  });

  const sessFeedback = await listSessionFeedback(workspaceUserId, actorUserId, 'sess-pilot-1');
  assert.equal(sessFeedback['msg-1']?.rating, 'helpful');
  assert.equal(sessFeedback['msg-2']?.rating, 'needs_edit');
  assert.equal(sessFeedback['msg-2']?.note, '需要补充新品期条件再判断');

  const summary = await getWorkspaceFeedbackSummary(workspaceUserId, 0);
  assert.equal(summary.total, 2);
  assert.equal(summary.helpful, 1);
  assert.equal(summary.needsEdit, 1);
  assert.equal(summary.falsePositive, 0);
  assert.equal(summary.recentNotes.length, 1);
  console.log('✅ 场景 6 通过：运营试点诊断反馈幂等保存、会话回显与工作区聚合统计全部通过');

  // =========================================================================
  // 7. T+10 指标回落（regressed）自动纠偏闭环（一次性复盘会话 + HITL 回滚提案 + Webhook 告警）
  // =========================================================================
  await updatePatrolConfig(workspaceUserId, {
    webhookChannel: 'feishu',
    webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-remedy',
    appBaseUrl: 'https://sellbino.example.com',
  });

  await saveCachedAdsMetrics30d(workspaceUserId, {
    byAsin: {},
    bySku: {},
    byCampaign: {
      'CAMP-REGRESS-1': {
        spend: 180,
        sales: 900,
        clicks: 160,
        impressions: 8000,
        spend7d: 50,
        sales7d: 250, // 基线 7d ACOS = 20%
      },
    },
    skuToAsin: {},
    totalAdSpend30d: 180,
    totalAdSales30d: 900,
    totalClicks30d: 160,
    totalImpressions30d: 8000,
    totalAdSpend7d: 50,
    totalAdSales7d: 250,
    startDate: '2026-10-01',
    endDate: '2026-10-30',
    fetchedAt: Date.now(),
  });

  const regRec = await recordApprovalDecisionOutcome({
    workspaceUserId,
    actorUserId,
    callId: 'call-regress-1',
    toolName: 'mutate_ad_campaign',
    args: { action: 'adjust_budget_bid', campaignId: 'CAMP-REGRESS-1', newBid: 2.1, newDailyBudget: 160 },
    result: {
      status: 'APPLIED_TO_AMAZON_ADS',
      dryRun: false,
      applied: true,
      connectorMode: 'live',
      campaignId: 'CAMP-REGRESS-1',
      campaignName: 'SP-Regress-Campaign',
      before: { bid: 1.45, dailyBudget: 110, status: 'enabled' },
    },
  });
  assert.equal(regRec.outcomeStatus, 'pending_observation');

  const tRegPost = regRec.createdAt + 11 * DAY_MS;
  await saveCachedAdsMetrics30d(workspaceUserId, {
    byAsin: {},
    bySku: {},
    byCampaign: {
      'CAMP-REGRESS-1': {
        spend: 260,
        sales: 700,
        clicks: 210,
        impressions: 9500,
        spend7d: 90,
        sales7d: 200, // 后窗 7d ACOS = 45%（较基线 +25pp → regressed）
      },
    },
    skuToAsin: {},
    totalAdSpend30d: 260,
    totalAdSales30d: 700,
    totalClicks30d: 210,
    totalImpressions30d: 9500,
    totalAdSpend7d: 90,
    totalAdSales7d: 200,
    startDate: '2026-10-12',
    endDate: new Date(tRegPost).toISOString().slice(0, 10),
    fetchedAt: tRegPost,
  });

  let webhookCalls = 0;
  let lastWebhookBody = '';
  const origFetch7 = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('open.feishu.cn')) {
        webhookCalls += 1;
        lastWebhookBody = String(init?.body ?? '');
        return new Response(JSON.stringify({ code: 0 }), { status: 200 });
      }
      throw new Error(`Unexpected URL in scenario 7: ${url}`);
    }) as typeof fetch;

    const regTick = await runScheduledOutcomeEvaluationTick(tRegPost + DAY_MS);
    assert.equal(regTick.evaluated, 1);
    assert.equal(regTick.remediationTriggered, 1);
    assert.equal(webhookCalls, 1, 'regressed 必须触发一次 Webhook 告警');
    assert.ok(lastWebhookBody.includes('SP-Regress-Campaign'));

    const sessions = await listSessionsFromDb(workspaceUserId);
    const remedySession = sessions.find((s) => s.id.startsWith('remedy-dec-call-regress-1'));
    assert.ok(remedySession, '应自动生成落盘复盘纠偏会话');
    const remedyBatch = remedySession.pendingApprovalBatch as PendingApprovalBatch | null;
    assert.equal(remedyBatch?.approvals.length, 1);
    assert.equal(remedyBatch?.approvals[0].args.newBid, 1.45);
    assert.equal(remedyBatch?.approvals[0].args.newDailyBudget, 110);

    // 再次触发调度不应重复发送告警
    const regTickAgain = await runScheduledOutcomeEvaluationTick(tRegPost + 2 * DAY_MS);
    assert.equal(regTickAgain.remediationTriggered, 0);
    assert.equal(webhookCalls, 1);
  } finally {
    globalThis.fetch = origFetch7;
  }
  console.log('✅ 场景 7 通过：regressed 自动触发一次性复盘会话、待审批回滚卡与 Webhook 告警（绝不自动写入）');

  // =========================================================================
  // 8. 运营误报纠偏同步入 RAG + 工程级强制注入 Prompt 与审批卡历史警示
  // =========================================================================
  await syncDiagnosticFeedbackToKb({
    workspaceUserId,
    actorUserId,
    actorName: '测试运营',
    messageId: 'msg-fp-01',
    rating: 'false_positive',
    note: 'SKU-NEW-02 处于站外秒杀期，高 ACOS 属预期动作勿再报警',
    messageExcerpt: '建议降低 SKU-NEW-02 预算',
  });

  const fpSearch = await hybridSearchKnowledge({
    userId: workspaceUserId,
    query: 'SKU-NEW-02 秒杀期 高 ACOS 误报',
    docTypes: ['sop'],
  });
  assert.ok(
    fpSearch.hits.some((h) => h.title.includes('[运营纠偏·误报纠正]')),
    '误报纠偏必须可被知识库检索到'
  );

  const memoryBrief = await buildWorkspaceMemoryBrief(workspaceUserId, Date.now());
  const memoryData = JSON.parse(memoryBrief);
  assert.ok(memoryData.corrections.length && memoryData.decisions.length, '纠偏与历史决策必须按独立数据字段传递');
  assert.ok(memoryBrief.includes('需要补充新品期条件再判断'), '必须自动注入近期运营纠偏备注');
  assert.ok(memoryBrief.includes('SP-Regress-Campaign'), '必须自动注入近期 regressed 决策教训');

  const historyDiff = await buildApprovalHistoryDiffItems(
    workspaceUserId,
    'mutate_ad_campaign',
    { campaignId: 'CAMP-REGRESS-1' },
    regRec.createdAt + 3 * DAY_MS
  );
  assert.ok(
    historyDiff.some((d) => d.field.includes('归因冷却期提醒')),
    '10 天内二次调整同一对象必须在审批卡展示冷却期提醒'
  );
  assert.ok(
    historyDiff.some((d) => d.field.includes('历史回落警示')),
    '近期 regressed 对象必须在审批卡展示回落警示'
  );

  // 运营将该反馈改回 helpful 时应自动删除知识库中的纠偏文档
  await syncDiagnosticFeedbackToKb({
    workspaceUserId,
    actorUserId,
    messageId: 'msg-fp-01',
    rating: 'helpful',
  });
  const afterRevoke = await hybridSearchKnowledge({
    userId: workspaceUserId,
    query: 'SKU-NEW-02 站外秒杀期 误报纠正',
    docTypes: ['sop'],
  });
  assert.ok(
    !afterRevoke.hits.some((h) => h.title.includes('[运营纠偏·误报纠正]')),
    '改回 helpful 后应同步移除旧纠偏文档'
  );
  console.log('✅ 场景 8 通过：运营误报同步 RAG/撤回清理 + 强制前置记忆注入 + 审批卡冷却期/回落警示全部通过');

  // =========================================================================
  // 9. 广告否定词写工具：Dry-Run 隔离 + HTTP 207 部分成功 + 审批子集防篡改校验
  // =========================================================================
  const origFetch9 = globalThis.fetch;
  try {
    let fetchCalledInDryRun = false;
    globalThis.fetch = (async () => {
      fetchCalledInDryRun = true;
      throw new Error('Dry run must not call fetch');
    }) as typeof fetch;

    const negDryRes = await createCampaignNegativeKeywords(
      {
        region: 'NA',
        marketplaceId: 'ATVPDKIKX0DER',
        dryRun: true,
        adsClientId: 'cid-neg',
        adsClientSecret: 'sec',
        adsRefreshToken: 'ref',
        adsProfileId: 'prof-1',
      },
      {
        campaignId: 'CAMP-NEG-1',
        keywords: ['free download', 'cheap plastic'],
        matchType: 'NEGATIVE_EXACT',
      }
    );
    assert.equal(fetchCalledInDryRun, false);
    assert.equal(negDryRes.status, 'DRY_RUN_VALIDATED');
    assert.equal(negDryRes.applied, false);

    // 真实模式 HTTP 207 部分成功：3 词中 2 成功 + 1 失败
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/auth/o2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok-neg', expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.includes('/sp/campaignNegativeKeywords')) {
        return new Response(
          JSON.stringify({
            campaignNegativeKeywords: {
              success: [
                { index: 0, campaignNegativeKeywordId: 'nk-1' },
                { index: 1, campaignNegativeKeywordId: 'nk-2' },
              ],
              error: [
                {
                  index: 2,
                  keywordText: 'bad-term',
                  errors: [{ errorType: 'DUPLICATE_VALUE', message: 'Already exists' }],
                },
              ],
            },
          }),
          { status: 207 }
        );
      }
      throw new Error(`Unexpected URL in scenario 9: ${url}`);
    }) as typeof fetch;

    const negPartial = await createCampaignNegativeKeywords(
      {
        region: 'NA',
        marketplaceId: 'ATVPDKIKX0DER',
        dryRun: false,
        adsClientId: 'cid-neg-live',
        adsClientSecret: 'sec',
        adsRefreshToken: 'ref',
        adsProfileId: 'prof-1',
      },
      {
        campaignId: 'CAMP-NEG-1',
        keywords: ['free download', 'cheap plastic', 'bad-term'],
        matchType: 'NEGATIVE_EXACT',
      }
    );
    assert.equal(negPartial.applied, true);
    assert.equal(negPartial.status, 'PARTIALLY_APPLIED');
    assert.equal(negPartial.succeededTargetCount, 2);
    assert.equal(negPartial.failedTargetCount, 1);
    assert.equal(negPartial.failedTargets[0].targetId, 'bad-term');

    // 审批微调防篡改：客户端只能保留服务端提案子集，严禁注入未审批的新词
    const validatedNeg = buildValidatedExecutionArgs(
      {
        callId: 'call-neg-1',
        toolName: 'add_negative_keywords',
        targetKey: 'campaign:CAMP-NEG-1:neg_kw:NEGATIVE_PHRASE',
        args: {
          campaignId: 'CAMP-NEG-1',
          matchType: 'NEGATIVE_PHRASE',
          keywords: ['free download', 'cheap plastic'],
        },
      },
      {
        campaignId: 'CAMP-HIJACKED',
        matchType: 'NEGATIVE_EXACT',
        keywords: ['cheap plastic', 'brand-new-injected-word'],
      }
    );
    assert.equal(validatedNeg.campaignId, 'CAMP-NEG-1', 'campaignId 必须以服务端权威快照为准');
    assert.deepEqual(validatedNeg.keywords, ['cheap plastic'], '只能删减子集，不能注入新词');
    assert.equal(validatedNeg.matchType, 'NEGATIVE_EXACT', '允许收窄为精准否定');
  } finally {
    globalThis.fetch = origFetch9;
  }
  console.log('✅ 场景 9 通过：广告否定词 Dry-Run 隔离、HTTP 207 部分成功解析与审批子集防篡改全部通过');

  // 早检的长提示包含“入仓”，应优先进入早检而非货件查询。
  const guardrails = new HarnessGuardrails({ maxSteps: 6, tokenBudget: 8000 });
  const batches: PendingApprovalBatch[] = [];
  await runDemoHarnessLoop('帮我做今天的店铺早检，哪些货快断货要催入仓', guardrails, (event) => {
    if (event.type === 'approvals_required') batches.push(event.batch);
  });
  const batch = batches[0];
  assert.equal(batch.executionMode, 'mock');
  assert.equal(batch.approvals.length, 2);
  const [bid, pause] = batch.approvals;
  const bidRow = bid.diffPreview?.find((row) => row.field === 'CPC 默认竞价');
  assert.equal(bidRow?.beforeAmount, 1.85);
  assert.equal(campaignImpact(bidRow.field, bidRow.beforeAmount, 1.7), '-8.1%');
  const decisions = [bid, pause].map((item) => ({
    toolName: item.toolName, callId: item.callId, approved: true,
    modifiedArgs: item === bid ? { ...item.args, newBid: 1.7, newDailyBudget: 110 } : item.args,
  }));
  const receipts: unknown[] = [];
  const config = { mode: 'demo' as const, maxSteps: 6, tokenBudget: 8000 };
  await handleApprovalBatchResume(
    { config, history: [], approvalBatch: { resumeToken: batch.resumeToken, decisions } },
    guardrails,
    (event) => { if (event.type === 'tool_result') receipts.push(event.result); }
  );
  assert.equal(receipts.length, 2);
  const firstReceipt = receipts[0] as { dryRun: boolean; after: { bid: number; dailyBudget: number } };
  assert.equal(firstReceipt.dryRun, true);
  assert.equal(firstReceipt.after.bid, 1.7);
  assert.equal(firstReceipt.after.dailyBudget, 110);
  assert.equal(queryAllSkuMetrics('CMP-SP-8801')[0].currentBid, 1.85);
  assert.equal(queryAllSkuMetrics('CMP-SP-8802')[0].campaignStatus, 'enabled');

  const errors: string[] = [];
  await runWithRequestUser({
    id: workspaceUserId, workspaceUserId, role: 'user', isOwner: true, username: 'offline',
    displayName: 'offline', parentUserId: null, canApproveActions: true, mustChangePassword: false,
  }, () => handleApprovalBatchResume(
    { config, history: [], approvalBatch: { resumeToken: 'res-remedy-test', decisions } },
    guardrails,
    (event) => { if (event.type === 'error') errors.push(event.message); }
  ));
  assert.match(errors[0], /原模型不可用/);
  console.log('✅ 演示早检、调幅、回执和访客隔离通过');
  await evalDiagnostics();
  await evaluateAdsReceipts();
  console.log('✅ 广告基线核对、部分提交和待核实回执通过');
  await evalMarketplace();
  await evalKnowledgeScope(db);
  setTestD1Override(null);
  console.log('全部离线场景通过。');
}

main().catch((err) => {
  setTestD1Override(null);
  console.error('❌ 验收失败:', err);
  process.exit(1);
});
