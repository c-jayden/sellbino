import { getCurrentRequestUser } from '@/lib/auth/session';
import { HarnessGuardrails } from '../guardrails';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import { buildBuggySimulatorCode } from './demo-templates';
import { EmitFn, sleep } from './types';

/**
 * 内置 Demo 确定性多步 Harness 演示器（免 API Key 100% 完整体验 4 大场景 + 熔断护栏）
 */
export async function runDemoHarnessLoop(
  prompt: string,
  guardrails: HarnessGuardrails,
  emit: EmitFn,
  abortSignal?: AbortSignal
) {
  if (abortSignal?.aborted) return;
  const lower = prompt.toLowerCase();

  if (lower.includes('熔断') || lower.includes('死循环') || lower.includes('guardrail')) {
    return runLoopGuardrailDemo(guardrails, emit);
  }
  if (lower.includes('沙盒') || lower.includes('模拟器') || lower.includes('推演') || lower.includes('sandbox')) {
    return runSandboxSelfHealDemo(guardrails, emit);
  }
  if (lower.includes('搜索词') || lower.includes('否定词') || lower.includes('烧钱') || lower.includes('不出单') || lower.includes('search term')) {
    return runSearchTermsDemo(guardrails, emit);
  }
  if (lower.includes('货件') || lower.includes('入仓') || lower.includes('在途') || lower.includes('物流')) {
    return runInboundShipmentsDemo(guardrails, emit);
  }
  if (lower.includes('listing') || lower.includes('竞品') || lower.includes('词根') || lower.includes('标题')) {
    return runListingOptimizationDemo(guardrails, emit);
  }
  if (lower.includes('绑定') || lower.includes('针对') || lower.includes('投放中') || lower.includes('广告活动')) {
    return runAdProductMappingDemo(guardrails, emit);
  }
  return runStoreDiagnosisHitlDemo(guardrails, emit);
}

/** 场景 6：广告搜索词诊断（烧钱 0 出单否定词 + 高转化出单词） */
async function runSearchTermsDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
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

/** 场景 7：FBA 在途货件物流节点与入仓接收进度 */
async function runInboundShipmentsDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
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

/** 场景 1：死循环护栏熔断演示 */
async function runLoopGuardrailDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
  for (let i = 1; i <= 4; i++) {
    const stepCheck = guardrails.beforeStep();
    if (!stepCheck.allowed) {
      emit({ type: 'guardrail_triggered', code: stepCheck.code!, reason: stepCheck.reason! });
      return;
    }
    const loopCheck = guardrails.beforeToolCall('diagnose_store_metrics', { skuFilter: 'SB-ERG-MOUSE-01' });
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

/** 场景 2：隔离沙盒 + 报错自愈闭环 */
async function runSandboxSelfHealDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
  const check = guardrails.beforeStep();
  if (!check.allowed) {
    emit({ type: 'guardrail_triggered', code: check.code!, reason: check.reason! });
    return;
  }

  emit({
    type: 'thought',
    stepIndex: 1,
    title: '规划生成交互式 ACOS 调价利润模拟器',
    content: '准备生成遵循 SellBino 主题 Token 的交互式沙盒组件（v1 含刻意埋入的运行时异常，用于演示 Self-Healing 自动修复闭环）。',
  });
  await sleep(320);

  const buggyCode = buildBuggySimulatorCode();
  const callId = `sbx-${Date.now()}`;
  emit({
    type: 'tool_start',
    stepIndex: 1,
    call: {
      callId,
      toolName: 'render_custom_dashboard',
      riskLevel: 'safe_read',
      args: { title: '广告调价利润模拟器 (v1)' },
      status: 'pending',
      uiComponent: 'sandbox_artifact',
    },
  });
  const { result, durationMs, uiComponent } = await executeToolViaGateway('render_custom_dashboard', {
    title: '广告调价利润模拟器 (v1)',
    code: buggyCode,
  });
  const total = guardrails.recordTokens(340);
  emit({ type: 'token_usage', tokens: 340, totalTokens: total });
  emit({ type: 'tool_result', stepIndex: 1, callId, result, durationMs, uiComponent });

  emit({
    type: 'sandbox_artifact',
    artifact: {
      id: `art-${Date.now()}`,
      title: '广告调价利润模拟器',
      code: buggyCode,
      version: 1,
      lastError: null,
      healAttempts: 0,
    },
  });

  const msg = `已将 **v1 版广告调价利润模拟器** 推送至右侧隔离沙盒运行。若探针捕获到运行时异常，Harness 将自动触发 **Self-Healing 自愈修复**。`;
  emit({ type: 'text_delta', delta: msg });
  emit({
    type: 'run_completed',
    finalMessage: msg,
    totalTokens: total,
    followups: [
      '帮我做今天的店铺早检',
      '帮我调研竞品高频词根并生成原创 Listing 优化提案',
    ],
  });
}

/** 场景 3：竞品词根调研 + 防侵权护栏 + 原创 Listing HITL 审批 */
async function runListingOptimizationDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
  const check1 = guardrails.beforeStep();
  if (!check1.allowed) {
    emit({ type: 'guardrail_triggered', code: check1.code!, reason: check1.reason! });
    return;
  }

  emit({
    type: 'thought',
    stepIndex: 1,
    title: 'Step 1/2 · 检索类目竞品词根并提取防侵权商标黑名单',
    content: '调用 research_competitor_keywords 提取通用高频词根，并将竞品品牌加入禁用黑名单，确保 100% 原创不侵权。',
  });
  await sleep(300);

  const callId1 = `call-comp-${Date.now()}`;
  emit({
    type: 'tool_start',
    stepIndex: 1,
    call: {
      callId: callId1,
      toolName: 'research_competitor_keywords',
      riskLevel: 'safe_read',
      args: { keywords: 'ergonomic wireless mouse', ownBrand: 'SellBino' },
      status: 'pending',
    },
  });
  const res1 = await executeToolViaGateway('research_competitor_keywords', {
    keywords: 'ergonomic wireless mouse',
    ownBrand: 'SellBino',
  });
  const t1 = guardrails.recordTokens(280);
  emit({ type: 'token_usage', tokens: 280, totalTokens: t1 });
  emit({ type: 'tool_result', stepIndex: 1, callId: callId1, result: res1.result, durationMs: res1.durationMs });

  const check2 = guardrails.beforeStep();
  if (!check2.allowed) {
    emit({ type: 'guardrail_triggered', code: check2.code!, reason: check2.reason! });
    return;
  }

  emit({
    type: 'thought',
    stepIndex: 2,
    title: 'Step 2/2 · 原创撰写 Listing 并通过合规护栏提交 HITL 审批',
    content: '已规避竞品品牌 ErgoPro、DeskLuxe 及亚马逊违禁词，标题控制在 136/200 字符内，触发 HITL 挂起审批。',
  });
  await sleep(300);

  const proposedListingArgs = {
    sku: 'SB-ERG-MOUSE-01',
    currentTitle:
      'SellBino Wireless Ergonomic Mouse | Silent Click Optical Vertical Mouse for Laptop PC',
    newTitle:
      'SellBino Ergonomic Wireless Vertical Mouse, Silent Click Rechargeable Optical Mouse with Adjustable DPI for Laptop, Mac, Home & Office',
    bulletPoints: [
      'NATURAL WRIST POSTURE: 57-degree sculpted vertical angle reduces forearm strain during long office work sessions.',
      'WHISPER-QUIET CLICKS: Silent micro-switches cut click noise by over 90%, ideal for shared workspaces and late-night focus.',
      'MULTI-STAGE PRECISION DPI: Instant switching across 1000 / 1600 / 2400 DPI with smooth tracking on most desk surfaces.',
    ],
    blockedBrands: ['ErgoPro', 'DeskLuxe'],
    rationale: '前置核心大词 Ergonomic Wireless Vertical Mouse / Silent Click / Rechargeable，剔除竖线杂乱符号，避开竞品商标且严格满足 200 字符上限。',
  };

  const canApproveActions = getCurrentRequestUser()?.canApproveActions !== false;
  if (!canApproveActions) {
    const finalMsg = `已完成类目竞品词根调研，并自动过滤竞品商标词（\`ErgoPro\`、\`DeskLuxe\`）。以下为 100% 原创优化建议（已通过 200 字符上限与防侵权校验）：\n\n- **建议新标题**：\`${proposedListingArgs.newTitle}\`\n- **核心卖点（Bullet Points）**：\n${proposedListingArgs.bulletPoints.map((b, i) => `  ${i + 1}. ${b}`).join('\n')}\n\n> 当前账号为**仅查看**权限，不触发 Listing 修改审批；如需发布上述文案，请联系主账号执行或开通审批权限。`;
    emit({ type: 'text_delta', delta: finalMsg });
    emit({
      type: 'run_completed',
      finalMessage: finalMsg,
      totalTokens: guardrails.getStats().totalTokens,
      followups: [
        '再帮我提取 5 个适合放进后台 Search Terms 的长尾词',
        '帮我分析近 30 天广告搜索词，找出烧钱 0 出单的否定词',
      ],
    });
    return;
  }

  const preview = TOOL_REGISTRY.propose_listing_update.buildApprovalPreview!(proposedListingArgs);
  emit({
    type: 'approvals_required',
    stepIndex: 2,
    batch: {
      resumeToken: `demo-listing-${Date.now()}`,
      approvals: [
        {
          callId: `call-listing-${Date.now()}`,
          toolName: 'propose_listing_update',
          title: preview.title,
          description: preview.description,
          args: proposedListingArgs,
          diffPreview: preview.diffPreview,
        },
      ],
    },
  });

  emit({
    type: 'text_delta',
    delta: `已完成类目竞品词根调研，并自动过滤竞品商标词（\`ErgoPro\`、\`DeskLuxe\`）。原创优化文案已通过 **200 字符上限 + 违禁词 + 防侵权** 三重确定性护栏校验，请在下方审批卡片中点击「批准」并微调标题后提交。`,
  });
}

/** 场景 4：广告活动与商品映射排查 */
async function runAdProductMappingDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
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
    call: { callId: callId1, toolName: 'list_ad_campaigns', riskLevel: 'safe_read', args: { onlyEnabled: true }, status: 'pending' },
  });
  emit({
    type: 'tool_start',
    stepIndex: 1,
    call: { callId: callId2, toolName: 'list_campaign_product_ads', riskLevel: 'safe_read', args: {}, status: 'pending' },
  });

  const [r1, r2] = await Promise.all([
    executeToolViaGateway('list_ad_campaigns', { onlyEnabled: true }),
    executeToolViaGateway('list_campaign_product_ads', {}),
  ]);
  const total = guardrails.recordTokens(310);
  emit({ type: 'token_usage', tokens: 310, totalTokens: total });
  emit({ type: 'tool_result', stepIndex: 1, callId: callId1, result: r1.result, durationMs: r1.durationMs });
  emit({ type: 'tool_result', stepIndex: 1, callId: callId2, result: r2.result, durationMs: r2.durationMs });

  const mappings = (r2.result as { mappings: Array<{ campaignName: string; campaignId: string; sku: string; asin: string; state: string }> }).mappings;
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

/** 场景 5（默认）：全店早检 + Generative UI 大盘 + 批量 HITL 审批 */
async function runStoreDiagnosisHitlDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
  const steps = [
    {
      stepIndex: 1,
      title: 'Step 1/3 · 调度确定性工具拉取店铺全量指标',
      content: '先通过 safe_read 工具由程序精确计算 ACOS、TACOS、ROAS 与毛利率。',
      toolName: 'diagnose_store_metrics',
      args: {},
      uiComponent: 'metrics_dashboard' as const,
      tokens: 320,
    },
    {
      stepIndex: 2,
      title: 'Step 2/3 · 交叉核验 FBA 库存周转天数',
      content: '检查全店是否存在高转化但即将断货的 SKU，防止盲目扩量导致断货降权。',
      toolName: 'check_inventory_risk',
      args: { warningThresholdDays: 14 },
      uiComponent: 'inventory_alert' as const,
      tokens: 260,
    },
  ];

  for (const s of steps) {
    const check = guardrails.beforeStep();
    if (!check.allowed) {
      emit({ type: 'guardrail_triggered', code: check.code!, reason: check.reason! });
      return;
    }
    emit({ type: 'thought', stepIndex: s.stepIndex, title: s.title, content: s.content });
    await sleep(280);
    const callId = `call-${s.toolName}-${Date.now()}`;
    emit({
      type: 'tool_start',
      stepIndex: s.stepIndex,
      call: {
        callId,
        toolName: s.toolName,
        riskLevel: 'safe_read',
        args: s.args,
        status: 'pending',
        uiComponent: s.uiComponent,
      },
    });
    await sleep(280);
    const res = await executeToolViaGateway(s.toolName, s.args);
    const total = guardrails.recordTokens(s.tokens);
    emit({ type: 'token_usage', tokens: s.tokens, totalTokens: total });
    emit({ type: 'tool_result', stepIndex: s.stepIndex, callId, result: res.result, durationMs: res.durationMs, uiComponent: res.uiComponent });
  }

  const check3 = guardrails.beforeStep();
  if (!check3.allowed) {
    emit({ type: 'guardrail_triggered', code: check3.code!, reason: check3.reason! });
    return;
  }

  const proposedBidArgs = {
    action: 'adjust_budget_bid' as const,
    campaignId: 'CMP-SP-8801',
    newBid: 1.35,
    newDailyBudget: 95,
    reason: '无线人体工学鼠标（SB-ERG-MOUSE-01）当前 ACOS 44.0% 远超目标 25%，建议下调 CPC 竞价 27% 并收紧日预算。',
  };

  const proposedPauseArgs = {
    action: 'pause' as const,
    campaignId: 'CMP-SP-8802',
    reason: '11合1 雷电4 扩展坞（SB-USB-HUB-02）FBA 仅剩 86 件（8.3 天可售）且无在途库存，建议紧急暂停广告防止断货降权。',
  };

  const canApproveActions = getCurrentRequestUser()?.canApproveActions !== false;
  if (!canApproveActions) {
    const finalMsg = `### 已完成全店早检与风险优先级排序\n\n1. **【P0 广告止血】** \`SB-ERG-MOUSE-01\` ACOS 高达 **44.0%**（目标 25%），建议下调 CPC 竞价（\`$1.85 → $1.35\`）并将每日预算从 \`$120\` 收紧至 \`$95\`。\n2. **【P0 断货保护】** \`SB-USB-HUB-02\` 仅剩 **8.3 天可售** 且无在途库存，建议紧急暂停广告（\`CMP-SP-8802\`）防止断货降权。\n\n> 当前账号为**仅查看**权限，仅输出诊断与参数建议，不触发高危审批动作；如需执行上述变更，请联系主账号处理或开通审批权限。`;
    emit({ type: 'text_delta', delta: finalMsg });
    emit({
      type: 'run_completed',
      finalMessage: finalMsg,
      totalTokens: guardrails.getStats().totalTokens,
      followups: [
        '帮我分析近 30 天广告搜索词，找出烧钱 0 出单的否定词',
        '查看在途货件入仓进度与预计送达窗',
        '帮我生成一个交互式广告调价利润模拟器',
      ],
    });
    return;
  }

  emit({
    type: 'thought',
    stepIndex: 3,
    title: 'Step 3/3 · 批量提交 2 项高危广告变更提案（触发 HITL 批量审批队列）',
    content: '统一广告变更工具 mutate_ad_campaign 属于 require_approval 级别，已打包挂起等待运营逐条审查。',
  });
  await sleep(240);

  const bidPreview = TOOL_REGISTRY.mutate_ad_campaign.buildApprovalPreview!(proposedBidArgs);
  const pausePreview = TOOL_REGISTRY.mutate_ad_campaign.buildApprovalPreview!(proposedPauseArgs);

  emit({
    type: 'approvals_required',
    stepIndex: 3,
    batch: {
      resumeToken: `demo-res-${Date.now()}`,
      approvals: [
        {
          callId: `call-bid-${Date.now()}`,
          toolName: 'mutate_ad_campaign',
          title: bidPreview.title,
          description: bidPreview.description,
          args: proposedBidArgs,
          diffPreview: bidPreview.diffPreview,
        },
        {
          callId: `call-pause-${Date.now() + 1}`,
          toolName: 'mutate_ad_campaign',
          title: pausePreview.title,
          description: pausePreview.description,
          args: proposedPauseArgs,
          diffPreview: pausePreview.diffPreview,
        },
      ],
    },
  });

  emit({
    type: 'text_delta',
    delta: `### 已完成全店早检与风险优先级排序\n\n1. **【P0 广告止血】** \`SB-ERG-MOUSE-01\` ACOS 高达 **44.0%**（目标 25%），建议下调 CPC 竞价。\n2. **【P0 断货保护】** \`SB-USB-HUB-02\` 仅剩 **8.3 天可售** 且无在途库存，建议紧急暂停广告保权重。\n\nHarness 权限网关已将上述 **2 项高危写操作** 打包挂起（默认拒绝），请在下方审批队列中显式勾选「批准」或微调参数后提交。`,
  });
}
