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
  { pattern: /绑定|投放中|在投广告|广告活动/i, run: runAdProductMappingDemo },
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
  if (matched) return matched.run(guardrails, emit);
  const finalMessage = '当前是演示模式，仅支持预设场景。可以试试店铺早检、搜索词分析、在途货件或 Listing 优化。';
  emit({ type: 'text_delta', delta: finalMessage });
  emit({
    type: 'run_completed', finalMessage, totalTokens: 0,
    followups: ['运行店铺早检', '查看广告搜索词', '查看在途货件'],
  });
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
    title: '准备调价利润模拟器',
    content:
      '演示第一版模拟器发生错误时，沙盒如何检测并尝试修复。',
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

  const msg = `已在沙盒中启动**广告调价利润模拟器**。如运行出错，系统会自动尝试修复。`;
  emit({ type: 'text_delta', delta: msg });
  emit({
    type: 'run_completed',
    finalMessage: msg,
    totalTokens: total,
    followups: [
      '运行店铺早检',
      '优化 Listing 标题和卖点',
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
    title: '提取类目高频词',
    content: '区分类目通用词和竞品品牌词，避免在商品文案中使用竞品商标。',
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
    title: '检查新标题和卖点',
    content: '检查标题是否超过 200 个字符，并核对禁用词和竞品品牌词。',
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
      '新标题突出人体工学、静音和充电功能，移除了竖线分隔符。',
  };

  const canApproveActions = getCurrentRequestUser()?.canApproveActions !== false;
  if (!canApproveActions) {
    const finalMsg = `已完成类目竞品词根调研，并自动过滤竞品商标词（\`ErgoPro\`、\`DeskLuxe\`）。以下是拟发布的标题和卖点。\n\n- **建议新标题**：\`${proposedListingArgs.newTitle}\`\n- **核心卖点（Bullet Points）**：\n${proposedListingArgs.bulletPoints.map((b, i) => `  ${i + 1}. ${b}`).join('\n')}\n\n> 当前账号只能查看。请联系主账号发布或开通审批权限。`;
    emit({ type: 'text_delta', delta: finalMsg });
    emit({
      type: 'run_completed',
      finalMessage: finalMsg,
      totalTokens: guardrails.getStats().totalTokens,
      followups: [
        '查看在投广告活动',
        '排查高花费零出单的搜索词',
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
    delta: `已排除竞品品牌词 \`ErgoPro\` 和 \`DeskLuxe\`。请核对标题和全部卖点，再决定是否批准。`,
  });
}

/** 场景（默认）：全店早检 + Generative UI 大盘 + 批量 HITL 审批 */
async function runStoreDiagnosisHitlDemo(guardrails: HarnessGuardrails, emit: EmitFn) {
  const steps = [
    {
      stepIndex: 1,
      title: '读取店铺经营指标',
      content: '根据销量和广告数据计算 ACOS、TACOS、ROAS 与毛利率。',
      toolName: 'diagnose_store_metrics',
      args: {},
      uiComponent: 'metrics_dashboard' as const,
      tokens: 320,
    },
    {
      stepIndex: 2,
      title: '核对 FBA 可售天数',
      content: '按近期日均销量估算剩余库存能卖多久，并核对在途数量。',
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
      '鼠标（SB-ERG-MOUSE-01）的 ACOS 为 44%，高于目标 25%。',
  };

  const proposedPauseArgs = {
    action: 'pause' as const,
    campaignId: 'CMP-SP-8802',
    reason:
      '扩展坞（SB-USB-HUB-02）剩 86 件，可售 8.3 天，暂无在途库存。',
  };

  const canApproveActions = getCurrentRequestUser()?.canApproveActions !== false;
  if (!canApproveActions) {
    const finalMsg = `### 建议优先处理的两项变更\n\n1. **广告成本偏高**  \`SB-ERG-MOUSE-01\` ACOS 高达 **44.0%**（目标 25%），建议下调 CPC 竞价（\`$1.85 → $1.35\`）并将每日预算从 \`$120\` 收紧至 \`$95\`。\n2. **库存不足**  \`SB-USB-HUB-02\` 仅剩 **8.3 天可售** 且无在途库存，建议暂停广告（\`CMP-SP-8802\`），降低断货风险。\n\n> 当前账号只能查看。请联系主账号执行或开通审批权限。`;
    emit({ type: 'text_delta', delta: finalMsg });
    emit({
      type: 'run_completed',
      finalMessage: finalMsg,
      totalTokens: guardrails.getStats().totalTokens,
      followups: [
        '排查高花费零出单的搜索词',
        '查看在途货件入仓进度与预计送达窗',
        '打开调价利润模拟器',
      ],
    });
    return;
  }

  emit({
    type: 'thought',
    stepIndex: 3,
    title: '准备 2 项广告变更',
    content: '调整竞价和预算、暂停广告都需要你逐项确认。',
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
    delta: `**建议降低鼠标广告成本，暂停扩展坞广告。** 这两项变更需要分别确认。`,
  });
}
