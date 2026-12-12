import { buildDemoCampaignPreview } from '../tools/mutate-campaign';
import { getCurrentRequestUser } from '@/lib/auth/session';
import type { HarnessGuardrails } from '../guardrails';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import {
  runAdProductMappingDemo,
  runInboundShipmentsDemo,
  runLoopGuardrailDemo,
  runSearchTermsDemo,
} from './demo-scenarios-read';
import { buildBuggySimulatorCode } from './demo-templates';
import { type EmitFn, sleep } from './types';

/** Strategy Pattern：声明式 Demo 剧本路由表（只读与护栏剧本已拆至 ./demo-scenarios-read） */
type DemoScenarioFn = (guardrails: HarnessGuardrails, emit: EmitFn) => Promise<void>;

const DEMO_SCENARIOS: Array<{ pattern: RegExp; run: DemoScenarioFn }> = [
  { pattern: /店铺早检|每日早检|全店早检|^\/check$/i, run: runStoreDiagnosisHitlDemo },
  { pattern: /熔断|死循环|guardrail/i, run: runLoopGuardrailDemo },
  { pattern: /沙盒|模拟器|推演|sandbox/i, run: runSandboxSelfHealDemo },
  { pattern: /搜索词|否定词|烧钱|不出单|search term/i, run: runSearchTermsDemo },
  { pattern: /货件|入仓|在途|物流/i, run: runInboundShipmentsDemo },
  { pattern: /listing|竞品|词根|标题/i, run: runListingOptimizationDemo },
  { pattern: /绑定|针对|投放中|广告活动/i, run: runAdProductMappingDemo },
];

/** 内置 Demo 确定性多步 Harness 演示器（免 API Key 完整体验 7 大场景 + 熔断护栏） */
export async function runDemoHarnessLoop(
  prompt: string,
  guardrails: HarnessGuardrails,
  emit: EmitFn,
  abortSignal?: AbortSignal
) {
  if (abortSignal?.aborted) return;
  const matched = DEMO_SCENARIOS.find((s) => s.pattern.test(prompt));
  return (matched?.run ?? runStoreDiagnosisHitlDemo)(guardrails, emit);
}

/** 场景：隔离沙盒 + 报错自愈闭环 */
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
    content:
      '准备生成遵循 SellBino 主题 Token 的交互式沙盒组件（v1 含刻意埋入的运行时异常，用于演示 Self-Healing 自动修复闭环）。',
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

/** 场景：竞品词根调研 + 防侵权护栏 + 原创 Listing HITL 审批 */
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
    rationale:
      '前置核心大词 Ergonomic Wireless Vertical Mouse / Silent Click / Rechargeable，剔除竖线杂乱符号，避开竞品商标且将标题控制在 200 字符内。',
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
      executionMode: 'mock',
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
    delta: `已完成类目竞品词根调研，并自动过滤竞品商标词（\`ErgoPro\`、\`DeskLuxe\`）。请核对下方的新标题和全部卖点，确认后再批准。`,
  });
}

/** 场景（默认）：全店早检 + Generative UI 大盘 + 批量 HITL 审批 */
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
    emit({
      type: 'tool_result',
      stepIndex: s.stepIndex,
      callId,
      result: res.result,
      durationMs: res.durationMs,
      uiComponent: res.uiComponent,
    });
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
    reason:
      '无线人体工学鼠标（SB-ERG-MOUSE-01）的 ACOS 为 44.0%，高于目标 25%。建议降低竞价和日预算。',
  };

  const proposedPauseArgs = {
    action: 'pause' as const,
    campaignId: 'CMP-SP-8802',
    reason:
      '11合1 雷电4 扩展坞（SB-USB-HUB-02）FBA 仅剩 86 件（8.3 天可售）且无在途库存，建议暂停广告，降低断货风险。',
  };

  const canApproveActions = getCurrentRequestUser()?.canApproveActions !== false;
  if (!canApproveActions) {
    const finalMsg = `### 店铺早检发现 2 项风险\n\n1. **广告成本偏高**  \`SB-ERG-MOUSE-01\` ACOS 高达 **44.0%**（目标 25%），建议下调 CPC 竞价（\`$1.85 → $1.35\`）并将每日预算从 \`$120\` 收紧至 \`$95\`。\n2. **库存不足**  \`SB-USB-HUB-02\` 仅剩 **8.3 天可售** 且无在途库存，建议紧急暂停广告（\`CMP-SP-8802\`）防止断货降权。\n\n> 当前账号为**仅查看**权限，仅输出诊断与参数建议，不触发高危审批动作；如需执行上述变更，请联系主账号处理或开通审批权限。`;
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

  const bidPreview = buildDemoCampaignPreview(proposedBidArgs);
  const pausePreview = buildDemoCampaignPreview(proposedPauseArgs);

  emit({
    type: 'approvals_required',
    stepIndex: 3,
    batch: {
      executionMode: 'mock',
      resumeToken: `demo-res-${Date.now()}`,
      approvals: [
        {
          callId: `call-bid-${Date.now()}`,
          toolName: 'mutate_ad_campaign',
          title: bidPreview.title,
          blockedReason: bidPreview.blockedReason,
          description: bidPreview.description,
          args: proposedBidArgs,
          diffPreview: bidPreview.diffPreview,
        },
        {
          callId: `call-pause-${Date.now() + 1}`,
          toolName: 'mutate_ad_campaign',
          title: pausePreview.title,
          blockedReason: pausePreview.blockedReason,
          description: pausePreview.description,
          args: proposedPauseArgs,
          diffPreview: pausePreview.diffPreview,
        },
      ],
    },
  });

  emit({
    type: 'text_delta',
    delta: `### 店铺早检发现 2 项风险\n\n1. **广告成本偏高**  \`SB-ERG-MOUSE-01\` ACOS 高达 **44.0%**（目标 25%），建议下调 CPC 竞价。\n2. **库存不足**  \`SB-USB-HUB-02\` 仅剩 **8.3 天可售** 且无在途库存，建议暂停广告，降低断货风险。\n\n请在下方核对两项广告变更。你可以先调整金额，再分别决定是否批准。`,
  });
}
