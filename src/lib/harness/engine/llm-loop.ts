import { generateText, ModelMessage, tool as aiTool } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { getCurrentRequestUser } from '@/lib/auth/session';
import { HarnessGuardrails } from '../guardrails';
import { HarnessRequestPayload, PendingApproval } from '../protocol';
import { saveSuspendedRun } from '../suspend-store';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import { EmitFn } from './types';

function buildSystemPrompt(canApproveActions: boolean): string {
  const listingRule = canApproveActions
    ? '   - 优化 Listing：先调用 research_competitor_keywords 提取通用高频词根与竞品商标黑名单，再 100% 原创撰写并调用 propose_listing_update 提交审批。'
    : '   - 优化 Listing：先调用 research_competitor_keywords 提取通用高频词根与竞品商标黑名单，再 100% 原创撰写标题与五点文案并以纯文本/表格形式输出建议（不要调用任何审批工具）。';

  const actionRule = canApproveActions
    ? `3. 【主动提案原则】当你诊断出：
   - ACOS 严重超标（高于目标 10 个百分点以上）的广告活动，请直接调用 mutate_ad_campaign (action="adjust_budget_bid") 发起调价提案；
   - FBA 可售天数不足 10 天且无在途库存的高断货风险 SKU，请同时调用 mutate_ad_campaign (action="pause") 发起暂停广告提案防断货降权；
   （高危写工具均受 HITL 权限网关保护，系统会自动收集成批量审批清单交由运营审核，绝不会在未经批准前生效）。`
    : `3. 【仅查看权限原则】当前操作员为「仅查看」权限子账号，系统已禁用所有高危写操作与审批工具：
   - 严禁尝试触发任何广告调价、预算变更、暂停广告或 Listing 修改审批动作；
   - 当诊断出 ACOS 超标、断货风险或 Listing 优化机会时，请直接以清晰的中文与表格输出具体优化建议及建议参数，并说明「当前账号为仅查看权限，如需执行变更请联系主账号处理」。`;

  return `你是 SellBino 亚马逊电商 AI 运营专家，运行在受控的 Agent Harness 之上。
原则：
1. 【精准工具路由】涉及店铺数据时必须基于确定性工具结果作答，严禁编造数字，并按场景精准选型：
   - 查全店财务/销量/SKU 诊断：调用 diagnose_store_metrics；
   - 查 FBA 断货预警与补货建议：调用 check_inventory_risk；
   - 查 FBA 在途货件物流节点与入仓接收进度：调用 check_inbound_shipments；
   - 查投放中/暂停的广告活动与预算：调用 list_ad_campaigns；
   - 查广告活动具体绑定了哪些推广商品（ASIN/SKU）：调用 list_campaign_product_ads；
   - 查近 30 天广告搜索词花费、烧钱 0 出单词（否定词）与高转化词：调用 analyze_search_terms；
${listingRule}
2. 【结果复用原则】如果本会话的历史上下文中已经包含所需的工具查询结果，且用户未明确要求“重新拉取/刷新”，请直接基于已有数据推理作答，严禁重复调用相同的只读工具造成界面冗余和 Token 浪费。
${actionRule}
4. 若用户要求生成自定义看板或模拟器，调用 render_custom_dashboard 输出完整 HTML 代码。
5. 使用简洁专业的中文回答。输出 Markdown 表格时保持每格精炼易读：不要把超过 3 个搜索词或 SKU 堆进同一个单元格（条目较多时请按条拆成多行，或改用按活动分组的精简列表）。每次最终回复结束时，在全文最末尾附带 2~3 条贴合当前上下文的下一步追问建议，严格使用如下单行标签格式（不要加代码块）：
<followups>["建议问题1","建议问题2","建议问题3"]</followups>`;
}

/** 从模型最终回复中提取 <followups> JSON 建议，并清理正文中的标签 */
function extractFollowups(rawText: string, usedTools: string[]): { cleanText: string; followups: string[] } {
  const match = rawText.match(/<followups>\s*(\[[\s\S]*?\])\s*<\/followups>/i);
  if (match) {
    try {
      const parsed = JSON.parse(match[1]) as unknown;
      if (Array.isArray(parsed)) {
        const list = parsed
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .slice(0, 3);
        const cleanText = rawText.replace(match[0], '').trim();
        if (list.length > 0) return { cleanText, followups: list };
      }
    } catch {
      // fallback below
    }
  }

  // 智能兜底建议：根据本轮实际调用的工具给出最自然的下一步行动
  const cleanText = rawText.replace(/<followups>[\s\S]*?<\/followups>/gi, '').trim();
  if (usedTools.includes('list_ad_campaigns') || usedTools.includes('list_campaign_product_ads')) {
    return {
      cleanText,
      followups: [
        '针对预算较高的广告活动，帮我模拟调整竞价后的利润变化',
        '排查这些在投商品是否存在即将断货的 SKU',
        '帮我把这个会话改个更清晰的业务标题',
      ],
    };
  }
  if (usedTools.includes('research_competitor_keywords') || usedTools.includes('propose_listing_update')) {
    return {
      cleanText,
      followups: [
        '再帮我提取 5 个适合放进后台 Search Terms 的长尾词',
        '给同系列其他颜色的 SKU 也做一版原创标题建议',
      ],
    };
  }
  return {
    cleanText,
    followups: [
      '查看正在投放中的广告分别绑定了哪些商品',
      '针对断货或高风险 SKU 生成一份原创 Listing 优化方案',
      '帮我生成一个交互式广告调价利润模拟器',
    ],
  };
}

/**
 * Context Engineering：UI 全量渲染与 LLM 观测上下文分离
 * 前端 Generative UI 依然拿到完整原始数据；喂给 LLM 的 tool-result 进行字段裁剪与标题截断，
 * 避免真实店铺几十个 SKU 的长标题和冗余字段瞬间撑爆 Token 预算（可降低 60%~70% Token 消耗）。
 */
function compactToolResultForLlm(toolName: string, result: unknown): string {
  if (toolName === 'diagnose_store_metrics' && result && typeof result === 'object') {
    const data = result as {
      connectorMode?: string;
      adsSyncStatus?: string;
      adsSyncNote?: string;
      summary?: Record<string, unknown>;
      items?: Array<Record<string, unknown>>;
    };
    const compactItems = (data.items ?? []).map((it) => ({
      sku: it.sku,
      title: String(it.title ?? '').slice(0, 32),
      fbaStock: it.fbaStock,
      inbound: it.inboundStock,
      units30d: it.totalUnits30d,
      sales30d: it.totalSales30d,
      sessions30d: it.sessions30d,
      convRate: it.conversionRate,
      acos: it.acos,
      targetAcos: it.targetAcos,
      daysOfSupply: it.daysOfSupply,
      campId: it.campaignId,
      campStatus: it.campaignStatus,
      budget: it.dailyBudget,
      status: it.healthStatus,
    }));
    return JSON.stringify({
      mode: data.connectorMode,
      currency: 'USD',
      adsSyncStatus: data.adsSyncStatus,
      adsSyncNote: data.adsSyncNote,
      summary: data.summary,
      items: compactItems,
    });
  }

  if (toolName === 'list_campaign_product_ads' && result && typeof result === 'object') {
    const data = result as {
      count?: number;
      mappings?: Array<Record<string, unknown>>;
    };
    return JSON.stringify({
      count: data.count,
      mappings: (data.mappings ?? []).map((m) => ({
        camp: String(m.campaignName ?? '').slice(0, 28),
        campId: m.campaignId,
        sku: m.sku,
        asin: m.asin,
        state: m.state,
      })),
    });
  }

  if (toolName === 'check_inbound_shipments' && result && typeof result === 'object') {
    const data = result as {
      shipmentCount?: number;
      shipments?: Array<{
        shipmentId: string;
        shipmentName: string;
        status: string;
        destinationFc: string;
        deliveryWindow?: string;
        items: Array<{ sku: string; quantityReceived: number; quantityShipped: number }>;
      }>;
    };
    return JSON.stringify({
      totalShipments: data.shipmentCount ?? 0,
      shipments: (data.shipments ?? []).map((sh) => ({
        id: sh.shipmentId,
        name: sh.shipmentName,
        st: sh.status,
        fc: sh.destinationFc,
        ...(sh.deliveryWindow ? { eta: sh.deliveryWindow } : {}),
        items: sh.items.map((it) => `${it.sku}:${it.quantityReceived}/${it.quantityShipped}`),
      })),
    });
  }

  if (toolName === 'analyze_search_terms' && result && typeof result === 'object') {
    const data = result as {
      status?: string;
      window?: string;
      totalRows?: number;
      note?: string;
      wastedSpendTop15?: Array<{
        campaignName: string;
        searchTerm: string;
        spend: number;
        clicks: number;
      }>;
      topConvertingTop15?: Array<{
        campaignName: string;
        searchTerm: string;
        spend: number;
        sales: number;
        orders: number;
        acos: number | null;
      }>;
    };
    if (data.status !== 'ready') return JSON.stringify(data);
    return JSON.stringify({
      window: data.window,
      totalRows: data.totalRows,
      wasted: (data.wastedSpendTop15 ?? []).map((r) => ({
        term: r.searchTerm,
        camp: r.campaignName.slice(0, 24),
        spend: r.spend,
        clicks: r.clicks,
      })),
      converting: (data.topConvertingTop15 ?? []).map((r) => ({
        term: r.searchTerm,
        camp: r.campaignName.slice(0, 24),
        spend: r.spend,
        sales: r.sales,
        orders: r.orders,
        acos: r.acos,
      })),
    });
  }

  const raw = JSON.stringify(result);
  return raw.length > 3500 ? `${raw.slice(0, 3500)}...(truncated)` : raw;
}

/** 真实 LLM 模式：标准 ReAct 多步控制环 + 护栏熔断 + 批量 HITL 挂起与断点续传 */
export async function runRealLlmHarnessLoop(
  payload: HarnessRequestPayload,
  guardrails: HarnessGuardrails,
  emit: EmitFn,
  resumedMessages?: ModelMessage[],
  initialStep = 0,
  abortSignal?: AbortSignal
) {
  const openai = createOpenAI({
    apiKey: payload.config.apiKey,
    baseURL: payload.config.baseUrl || undefined,
  });
  const model = openai(payload.config.model || 'gpt-6.1-terra');

  // 【渐进式上下文治理（参考 Claude Code 策略：优先折叠工具，绝不轻易改写原始对话）】
  // Level 1（无损优先）：仅对最近 2 条历史消息保留完整工具结果缓存，更早轮次的工具输出折叠为极短占位符，
  // 完整保留用户与 AI 的原始文字对话！
  const historyList = payload.history.filter((m) => m.role === 'user' || m.role === 'assistant');
  let foldedToolCount = 0;

  const rawHistoryMessages: ModelMessage[] = resumedMessages
    ? [...resumedMessages]
    : [
        ...historyList
          .map((m, idx) => {
            const isRecentTurn = idx >= historyList.length - 2;
            const completedTools = (m.toolCalls ?? []).filter(
              (tc) => tc.status === 'completed' && tc.result !== undefined
            );

            const toolMemo = completedTools
              .map((tc) => {
                if (isRecentTurn) {
                  return `[近期工具 ${tc.toolName} 结果缓存]: ${compactToolResultForLlm(tc.toolName, tc.result)}`;
                }
                foldedToolCount += 1;
                return `[已折叠早期工具输出: ${tc.toolName} (已执行完成，原文保留下方结论)]`;
              })
              .join('\n');

            const combined = [toolMemo, m.content].filter(Boolean).join('\n\n').trim();
            return { role: m.role as 'user' | 'assistant', content: combined };
          })
          .filter((m) => m.content.length > 0),
        ...(payload.prompt ? [{ role: 'user' as const, content: payload.prompt }] : []),
      ];

  if (!resumedMessages && foldedToolCount > 0) {
    emit({
      type: 'thought',
      stepIndex: 0,
      title: `Level 1 上下文剪枝（折叠 ${foldedToolCount} 条早期工具输出）`,
      content: '优先折叠早期轮次的冗余工具载荷，完整保留所有用户与 AI 原始对话，零语义改写。',
    });
  }

  // Level 2（兜底压缩）：仅当折叠完工具后，纯文本历史仍超过 10 条且超 12000 字符时，才触发早期摘要兜底
  let messages: ModelMessage[] = rawHistoryMessages;
  if (!resumedMessages && rawHistoryMessages.length > 10) {
    const totalChars = rawHistoryMessages.reduce(
      (sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 500),
      0
    );
    if (totalChars > 12000) {
      const older = rawHistoryMessages.slice(0, -6);
      const recent = rawHistoryMessages.slice(-6);
      const compactedSummary = older
        .map((m, i) => {
          const text = typeof m.content === 'string' ? m.content.replace(/\s+/g, ' ').slice(0, 180) : '[结构化消息]';
          return `${i + 1}. [${m.role}]: ${text}`;
        })
        .join('\n');

      messages = [
        {
          role: 'assistant',
          content: `[Level 2 兜底摘要（仅压缩极早期 ${older.length} 条消息）]\n${compactedSummary}`,
        },
        ...recent,
      ];

      emit({
        type: 'thought',
        stepIndex: 0,
        title: `Level 2 兜底摘要压缩（压缩极早期 ${older.length} 条消息）`,
        content: `折叠工具后仍达 ${totalChars} 字符，已将极早期对话浓缩并保留最近 6 条完整原文。`,
      });
    }
  }

  let step = initialStep;
  let midLoopCompactions = 0;
  const MAX_MID_LOOP_COMPACTIONS = 2;
  const usedToolsInRun: string[] = [];

  /** 运行中途语义压缩：当多步推理尚未结束但 Token 逼近/触及预算时，自动浓缩早期上下文并继续执行 */
  const tryMidLoopCompact = async (currentStep: number): Promise<boolean> => {
    if (midLoopCompactions >= MAX_MID_LOOP_COMPACTIONS || messages.length <= 2) {
      return false;
    }
    const beforeTokens = guardrails.getStats().totalTokens;
    emit({
      type: 'thought',
      stepIndex: currentStep,
      title: 'Token 接近预算上限，正在中途自动优化上下文...',
      content: `当前已消耗 ${beforeTokens.toLocaleString()} Tokens，正在提炼前序推理与工具结论以释放空间并无缝继续执行。`,
    });

    const keepTailCount = Math.min(2, messages.length - 1);
    const toCompact = messages.slice(0, messages.length - keepTailCount);
    const tail = messages.slice(messages.length - keepTailCount);

    const transcript = toCompact
      .map((m) => {
        const text =
          typeof m.content === 'string'
            ? m.content.slice(0, 800)
            : JSON.stringify(m.content).slice(0, 800);
        return `[${m.role}]: ${text}`;
      })
      .join('\n\n');

    try {
      const compactRes = await generateText({
        model,
        system:
          '你是 Agent Harness 中途上下文压缩器。请将以下前序推理与工具结果浓缩为 300 字以内的结构化锚点，必须保留所有精确 SKU、ASIN、广告活动 ID、关键数据结论与当前用户目标；剔除冗长过程。',
        prompt: transcript,
        abortSignal,
      });
      const summary = compactRes.text.trim() || '已浓缩前序工具查询结果与推理上下文。';
      const afterTokens = Math.max(
        400,
        compactRes.usage?.outputTokens ?? Math.round(summary.length * 1.2)
      );

      messages = [
        {
          role: 'assistant',
          content: `[运行中途自动优化上下文锚点]\n${summary}`,
        },
        ...tail,
      ];
      guardrails.resetTokens(afterTokens);
      midLoopCompactions += 1;

      emit({
        type: 'context_compacted',
        stepIndex: currentStep,
        summary,
        beforeTokens,
        afterTokens,
      });
      return true;
    } catch {
      return false;
    }
  };

  // 【Harness 核心控制环：Plan -> Act -> Observe】
  // 用 while(true) 驱动多步自主推理，直到满足以下任一退出条件：
  // 1. Guardrail 护栏触发熔断（超步数 / 压缩后仍超预算 / 重复调用死循环）
  // 2. 本轮命中 require_approval 高危工具，保存断点挂起等待 HITL 审批
  // 3. 模型不再调用工具（toolCalls 为空），输出最终结论收敛退出
  while (true) {
    if (abortSignal?.aborted) return;
    step += 1;

    // 中途 Token 预算自救：若未达步数上限但 Token 已 >= 85% 预算，先自动语义压缩再继续下一步
    if (guardrails.isTokenBudgetNearFull(0.85)) {
      await tryMidLoopCompact(step);
      if (abortSignal?.aborted) return;
    }

    // 红线 1 & 2：每进入新一步之前，强制检查最大步数与 Token 预算
    const stepCheck = guardrails.beforeStep();
    if (!stepCheck.allowed) {
      emit({ type: 'guardrail_triggered', code: stepCheck.code!, reason: stepCheck.reason! });
      return;
    }

    emit({
      type: 'thought',
      stepIndex: step,
      title: `Step ${step} · 大模型自主规划中 (${payload.config.model || 'gpt-4o-mini'})`,
      content: resumedMessages && step === initialStep + 1
        ? '已收到人类批量审批执行结果，正在综合最终运营复盘结论...'
        : '正在结合店铺上下文与可用工具列表进行决策...',
    });

    // 动态从 TOOL_REGISTRY 构建可用工具；仅查看权限子账号彻底剔除 require_approval 高危写工具
    const canApproveActions = getCurrentRequestUser()?.canApproveActions !== false;
    const dynamicTools = Object.fromEntries(
      Object.entries(TOOL_REGISTRY)
        .filter(([, def]) => canApproveActions || def.riskLevel !== 'require_approval')
        .map(([name, def]) => [
          name,
          aiTool({
            description: def.description,
            inputSchema: def.parameters,
          }),
        ])
    );

    const response = await generateText({
      model,
      system: buildSystemPrompt(canApproveActions),
      messages,
      tools: dynamicTools,
      abortSignal,
    });
    if (abortSignal?.aborted) return;

    const used = response.usage?.totalTokens ?? 300;
    const total = guardrails.recordTokens(used);
    emit({ type: 'token_usage', tokens: used, totalTokens: total });

    if (!response.toolCalls || response.toolCalls.length === 0) {
      const { cleanText, followups } = extractFollowups(response.text || '已完成分析。', usedToolsInRun);
      emit({ type: 'text_delta', delta: cleanText });
      emit({ type: 'run_completed', finalMessage: cleanText, totalTokens: total, followups });
      return;
    }

    const assistantParts: Array<
      | { type: 'text'; text: string }
      | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
    > = response.text ? [{ type: 'text', text: response.text }] : [];

    const toolResultParts: Array<{
      type: 'tool-result';
      toolCallId: string;
      toolName: string;
      output: { type: 'text'; value: string };
    }> = [];

    const pendingApprovals: PendingApproval[] = [];

    for (const tc of response.toolCalls) {
      if (abortSignal?.aborted) return;
      usedToolsInRun.push(tc.toolName);
      const toolDef = TOOL_REGISTRY[tc.toolName];
      const args = (tc.input ?? {}) as Record<string, unknown>;

      const loopCheck = guardrails.beforeToolCall(tc.toolName, args);
      if (!loopCheck.allowed) {
        emit({ type: 'guardrail_triggered', code: loopCheck.code!, reason: loopCheck.reason! });
        return;
      }

      assistantParts.push({
        type: 'tool-call',
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        input: args,
      });

      // 高危操作：收集进批量审批队列，不丢弃后续工具！
      if (toolDef?.riskLevel === 'require_approval') {
        const preview = toolDef.buildApprovalPreview?.(args);
        pendingApprovals.push({
          callId: tc.toolCallId,
          toolName: tc.toolName,
          title: preview?.title ?? `审批高危操作：${tc.toolName}`,
          description: preview?.description ?? '该操作将修改线上业务状态，请确认参数。',
          args,
          diffPreview: preview?.diffPreview,
        });
        continue;
      }

      emit({
        type: 'tool_start',
        stepIndex: step,
        call: {
          callId: tc.toolCallId,
          toolName: tc.toolName,
          riskLevel: toolDef?.riskLevel ?? 'safe_read',
          args,
          status: 'pending',
          uiComponent: toolDef?.uiComponent,
        },
      });

      const { result, durationMs, uiComponent } = await executeToolViaGateway(tc.toolName, args);
      emit({ type: 'tool_result', stepIndex: step, callId: tc.toolCallId, result, durationMs, uiComponent });

      if (tc.toolName === 'rename_current_session') {
        emit({ type: 'session_renamed', title: String(args.title || '').trim() });
      }

      if (tc.toolName === 'render_custom_dashboard') {
        emit({
          type: 'sandbox_artifact',
          artifact: {
            id: `art-${Date.now()}`,
            title: String(args.title || '自定义运营看板'),
            code: String(args.code || ''),
            version: 1,
            lastError: null,
            healAttempts: 0,
          },
        });
      }

      toolResultParts.push({
        type: 'tool-result',
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        output: { type: 'text', value: compactToolResultForLlm(tc.toolName, result) },
      });
    }

    // 若本轮存在 1 个或多个高危工具，保存断点上下文并一次性挂起等待批量审批
    if (pendingApprovals.length > 0) {
      const resumeToken = `res-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await saveSuspendedRun({
        resumeToken,
        mode: 'llm',
        stepIndex: step,
        messages,
        pendingAssistantParts: assistantParts,
        completedToolResults: toolResultParts,
        createdAt: Date.now(),
      });

      emit({
        type: 'approvals_required',
        stepIndex: step,
        batch: {
          resumeToken,
          approvals: pendingApprovals,
        },
      });

      if (response.text) {
        emit({ type: 'text_delta', delta: response.text });
      }
      return;
    }

    // 【关键协议】：必须把本轮模型发出的 tool-call 和工具返回的 tool-result
    // 成对组装为标准 ModelMessage（role: 'assistant' + role: 'tool'）回填，
    // 否则模型无法感知工具已执行完毕，会陷入重复调用死循环！
    messages.push({ role: 'assistant', content: assistantParts });
    messages.push({ role: 'tool', content: toolResultParts });
  }
}
