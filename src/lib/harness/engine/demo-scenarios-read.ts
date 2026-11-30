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
    title: 'Step 1/1 · 读取近 30 天广告搜索词报表并聚合烧钱无效词',
    content: '调用 analyze_search_terms 从 SWR 缓存读取近 30 天 Search Term Report，识别高花费 0 出单词与高转化核心词。',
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
    `### 近 30 天广告搜索词诊断结论\n\n` +
    `- **高花费 0 出单烧钱词（建议精准否定）**：\`gaming mouse wireless rgb\`（花费 **$86.40** / 48 点击 / 0 单）与 \`cheap usb mouse\`（花费 **$54.20** / 36 点击 / 0 单），合计浪费 **$140.60** 预算，可直接点击上方卡片右上角「复制否定词」批量添加至否定列表。\n` +
    `- **高转化核心词（建议单独扩量）**：\`ergonomic vertical mouse silent\` 带来 **$680.00** 归因销售额（17 单，ACOS 仅 **17.7%**），建议单独拆分精准匹配广告组重点投放。`;

  emit({ type: 'text_delta', delta: msg });
  emit({
    type: 'run_completed',
    finalMessage: msg,
    totalTokens: total,
    followups: [
      '帮我查一下目前全部在途货件的入仓进度',
      '帮我做今天的店铺早检',
      '请帮我生成一个交互式的广告调价利润模拟器',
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
    title: 'Step 1/1 · 并行拉取 SP-API 在途货件明细与 v2024 预计送达时间窗',
    content: '调用 check_inbound_shipments 获取全部活跃 FBA 货件的物流节点、目的仓、预计送达日期及 SKU 接收进度。',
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
    `### FBA 在途货件入仓跟进摘要\n\n` +
    `- **\`FBA18MOCK001\`（目的仓 ONT8 · 正在拆箱接收上架）**：\`SB-ERG-MOUSE-01\` 已接收 **240 / 600 件**（40%），预计 \`11/25~11/29\` 完成全部入仓，断货风险可控。\n` +
    `- **\`FBA18MOCK002\`（目的仓 LAX9 · 运输中）**：\`SB-DESK-MAT-03\` 在途 **300 件**，预计送达时间窗 \`12/05~12/11\`。\n` +
    `- **特别提醒**：当前高危断货 SKU \`SB-USB-HUB-02\` **无任何在途货件**，建议立即安排空运补货并控制广告预算。`;

  emit({ type: 'text_delta', delta: msg });
  emit({
    type: 'run_completed',
    finalMessage: msg,
    totalTokens: total,
    followups: [
      '帮我分析一下近 30 天哪些广告搜索词在烧钱不出单',
      '帮我做今天的店铺早检',
      '帮我调研竞品高频词根并生成原创 Listing 优化提案',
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
      const msg = `🛡️ **Harness 安全护栏已介入熔断**\n\n${loopCheck.reason}`;
      emit({ type: 'text_delta', delta: msg });
      emit({
        type: 'run_completed',
        finalMessage: msg,
        totalTokens: guardrails.getStats().totalTokens,
        followups: ['帮我做今天的店铺早检', '帮我生成一个交互式的广告调价利润模拟器'],
      });
      return;
    }
    emit({
      type: 'thought',
      stepIndex: i,
      title: `第 ${i} 次尝试拉取相同指标（模拟模型未收敛）`,
      content: '正在以完全相同的参数调用 diagnose_store_metrics...',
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
    title: 'Step 1/1 · 批量拉取在投广告活动与商品 ASIN/SKU 映射',
    content: '一次批量调用 list_ad_campaigns 与 list_campaign_product_ads，杜绝 N+1 逐条循环查询。',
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

  const msg = `### 在投广告活动与商品映射排查\n\n| 广告活动 | 活动 ID | 关联 SKU | ASIN | 状态 |\n| --- | --- | --- | --- | --- |\n${rows}\n\n建议优先复核高预算活动的 ACOS 表现，对临近断货的 SKU 及时控量。`;
  emit({ type: 'text_delta', delta: msg });
  emit({
    type: 'run_completed',
    finalMessage: msg,
    totalTokens: total,
    followups: [
      '帮我做今天的店铺早检并生成批量调价与暂停审批提案',
      '帮我生成一个交互式的广告调价利润模拟器',
      '帮我调研竞品词根并优化 Listing',
    ],
  });
}
