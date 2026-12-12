import type { HarnessGuardrails } from '../guardrails';
import { executeToolViaGateway } from '../tools';
import { type EmitFn, sleep } from './types';

/** 只读诊断与护栏演示剧本集合（从 demo-runner 拆出，提升可读性） */

/** 场景：广告搜索词诊断（烧钱 0 出单否定词 + 高转化出单词） */
export async function runSearchTermsDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
  const check = guardrails.beforeStep();
  if (!check.allowed) {
    emit({ type: 'guardrail_triggered', code: check.code!, reason: check.reason! });
    return;
  }

  emit({
    type: 'thought',
    stepIndex: 1,
    title: '分析广告搜索词',
    content: '从 30 天报表中筛选花费高却未出单的词，以及转化表现好的词。',
  });
  await sleep(300);

  const callId = `call-st-${Date.now()}`;
  emit({
    type: 'tool_start',
    stepIndex: 1,
    call: {
      callId,
      toolName: 'analyze_search_terms',
      riskLevel: 'safe_read',
      args: {},
      status: 'pending',
      uiComponent: 'search_terms_analysis',
    },
  });
  const { result, durationMs, uiComponent } = await executeToolViaGateway('analyze_search_terms', {});
  const total = guardrails.recordTokens(280);
  emit({ type: 'token_usage', tokens: 280, totalTokens: total });
  emit({ type: 'tool_result', stepIndex: 1, callId, result, durationMs, uiComponent });

  const msg =
    `**两个搜索词合计花费 $140.60，未带来订单。** 先核对搜索意图，再决定是否加入精准否定词列表。点击“复制否定词”仅复制词表。\n\n` +
    `**值得单独测试** · \`ergonomic vertical mouse silent\` 带来 17 单，归因销售额 $680.00，ACOS 为 17.7%。`;

  emit({ type: 'text_delta', delta: msg });
  emit({
    type: 'run_completed',
    finalMessage: msg,
    totalTokens: total,
    followups: [
      '查看在途货件',
      '运行店铺早检',
      '打开调价利润模拟器',
    ],
  });
}

/** 场景：FBA 在途货件物流节点与入仓接收进度 */
export async function runInboundShipmentsDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
  const check = guardrails.beforeStep();
  if (!check.allowed) {
    emit({ type: 'guardrail_triggered', code: check.code!, reason: check.reason! });
    return;
  }

  emit({
    type: 'thought',
    stepIndex: 1,
    title: '核对在途货件',
    content: '查看 FBA 货件的当前状态、目的仓、预计送达日期和接收进度。',
  });
  await sleep(320);

  const callId = `call-inb-${Date.now()}`;
  emit({
    type: 'tool_start',
    stepIndex: 1,
    call: {
      callId,
      toolName: 'check_inbound_shipments',
      riskLevel: 'safe_read',
      args: {},
      status: 'pending',
      uiComponent: 'inbound_shipments',
    },
  });
  const { result, durationMs, uiComponent } = await executeToolViaGateway('check_inbound_shipments', {});
  const total = guardrails.recordTokens(260);
  emit({ type: 'token_usage', tokens: 260, totalTokens: total });
  emit({ type: 'tool_result', stepIndex: 1, callId, result, durationMs, uiComponent });

  const msg =
    `**优先核对扩展坞的补货计划。** \`SB-USB-HUB-02\` 有断货风险，但未查到在途货件。\n\n` +
    `鼠标已接收 240 / 600 件（40%），另有 300 件桌垫正在运往 LAX9。`;

  emit({ type: 'text_delta', delta: msg });
  emit({
    type: 'run_completed',
    finalMessage: msg,
    totalTokens: total,
    followups: [
      '排查高花费零出单的搜索词',
      '运行店铺早检',
      '优化 Listing 标题和卖点',
    ],
  });
}

/** 场景：死循环护栏熔断演示 */
export async function runLoopGuardrailDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
  for (let i = 1; i <= 4; i++) {
    const stepCheck = guardrails.beforeStep();
    if (!stepCheck.allowed) {
      emit({ type: 'guardrail_triggered', code: stepCheck.code!, reason: stepCheck.reason! });
      return;
    }
    const loopCheck = guardrails.beforeToolCall('diagnose_store_metrics', {
      skuFilter: 'SB-ERG-MOUSE-01',
    });
    if (!loopCheck.allowed) {
      emit({ type: 'guardrail_triggered', code: loopCheck.code!, reason: loopCheck.reason! });
      const msg = `**已停止重复调用**\n\n${loopCheck.reason}`;
      emit({ type: 'text_delta', delta: msg });
      emit({
        type: 'run_completed',
        finalMessage: msg,
        totalTokens: guardrails.getStats().totalTokens,
        followups: ['运行店铺早检', '打开调价利润模拟器'],
      });
      return;
    }
    emit({
      type: 'thought',
      stepIndex: i,
      title: `第 ${i} 次读取相同指标`,
      content: '使用相同参数再次调用店铺经营诊断工具。',
    });
    const callId = `loop-${i}-${Date.now()}`;
    emit({
      type: 'tool_start',
      stepIndex: i,
      call: {
        callId,
        toolName: 'diagnose_store_metrics',
        riskLevel: 'safe_read',
        args: { skuFilter: 'SB-ERG-MOUSE-01' },
        status: 'pending',
        uiComponent: 'metrics_dashboard',
      },
    });
    await sleep(280);
    const { result, durationMs, uiComponent } = await executeToolViaGateway('diagnose_store_metrics', {
      skuFilter: 'SB-ERG-MOUSE-01',
    });
    emit({ type: 'tool_result', stepIndex: i, callId, result, durationMs, uiComponent });
    const total = guardrails.recordTokens(190);
    emit({ type: 'token_usage', tokens: 190, totalTokens: total });
  }
}

/** 场景：广告活动与商品映射排查 */
export async function runAdProductMappingDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
  const check = guardrails.beforeStep();
  if (!check.allowed) {
    emit({ type: 'guardrail_triggered', code: check.code!, reason: check.reason! });
    return;
  }

  emit({
    type: 'thought',
    stepIndex: 1,
    title: '核对广告关联的商品',
    content: '同时查询在投广告活动和投放商品，核对活动对应的 SKU 与 ASIN。',
  });
  await sleep(280);

  const callId1 = `call-camps-${Date.now()}`;
  const callId2 = `call-pads-${Date.now() + 1}`;
  emit({
    type: 'tool_start',
    stepIndex: 1,
    call: {
      callId: callId1,
      toolName: 'list_ad_campaigns',
      riskLevel: 'safe_read',
      args: { onlyEnabled: true },
      status: 'pending',
    },
  });
  emit({
    type: 'tool_start',
    stepIndex: 1,
    call: {
      callId: callId2,
      toolName: 'list_campaign_product_ads',
      riskLevel: 'safe_read',
      args: {},
      status: 'pending',
    },
  });

  const [r1, r2] = await Promise.all([
    executeToolViaGateway('list_ad_campaigns', { onlyEnabled: true }),
    executeToolViaGateway('list_campaign_product_ads', {}),
  ]);
  const total = guardrails.recordTokens(310);
  emit({ type: 'token_usage', tokens: 310, totalTokens: total });
  emit({ type: 'tool_result', stepIndex: 1, callId: callId1, result: r1.result, durationMs: r1.durationMs });
  emit({ type: 'tool_result', stepIndex: 1, callId: callId2, result: r2.result, durationMs: r2.durationMs });

  const mappings = (
    r2.result as {
      mappings: Array<{
        campaignName: string;
        campaignId: string;
        sku: string;
        asin: string;
        state: string;
      }>;
    }
  ).mappings;
  const rows = mappings
    .map((m) => `| ${m.campaignName} | \`${m.campaignId}\` | \`${m.sku}\` | \`${m.asin}\` | ${m.state} |`)
    .join('\n');

  const msg = `### 在投广告与关联商品\n\n| 广告活动 | 活动 ID | 关联 SKU | ASIN | 状态 |\n| --- | --- | --- | --- | --- |\n${rows}\n\n先核对高预算活动的 ACOS，再检查对应商品是否有足够库存。`;
  emit({ type: 'text_delta', delta: msg });
  emit({
    type: 'run_completed',
    finalMessage: msg,
    totalTokens: total,
    followups: [
      '运行店铺早检',
      '打开调价利润模拟器',
      '优化 Listing 标题和卖点',
    ],
  });
}
