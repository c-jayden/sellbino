import { z } from 'zod';
import { APICallError, generateText, type LanguageModelUsage, type ModelMessage, tool as aiTool } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { getCurrentRequestUser } from '@/lib/auth/session';
import { runWithApprovalScope } from '@/lib/amazon';
import type { CampaignBaseline } from '@/lib/amazon/types';
import { amazonApprovalScope, amazonExecutionMode, getEffectiveAmazonSettings } from '@/lib/db/amazon-settings-db';
import { extractApprovalTargetKey } from '@/lib/db/approval-executions-db';
import type { HarnessGuardrails } from '../guardrails';
import { DEFAULT_CONTEXT_WINDOW, type HarnessRequestPayload, type PendingApproval } from '../protocol';
import { saveSuspendedRun } from '../suspend-store';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import { negativeKeywordEvidence, type SearchTermEvidence } from '../tools/add-negative-keywords';
import { prepareCampaignApproval } from '../tools/mutate-campaign';
import { buildLlmContextMessages, estimateMessageTokens, estimateTextTokens, fitModelMessages, SEMANTIC_COMPACTION_PROMPT } from './context-manager';
import {
  buildApprovalHistoryDiffItems,
  buildWorkspaceMemoryBrief,
} from './memory-injector';
import { buildSystemPrompt, extractFollowups, workspaceReference } from './prompts';
import { compactToolResultForLlm } from './tool-compactors';
import type { EmitFn } from './types';

/**
 * 真实 LLM 模式：标准 ReAct 多步控制环 + 护栏熔断 + 批量 HITL 挂起与断点续传
 * （System Prompt、工具结果压缩策略、Level 1/2 上下文治理已拆至同目录独立模块）
 */
export async function runRealLlmHarnessLoop(
  payload: HarnessRequestPayload,
  guardrails: HarnessGuardrails,
  emit: EmitFn,
  resumedMessages?: ModelMessage[],
  initialStep = 0,
  abortSignal?: AbortSignal,
  task: 'chat' | 'patrol' = 'chat'
) {
  const openai = createOpenAI({
    apiKey: payload.config.apiKey,
    baseURL: payload.config.baseUrl || undefined,
  });
  const model = openai(payload.config.model || 'gpt-6.1-terra');

  let messages: ModelMessage[] = buildLlmContextMessages({
    history: payload.history,
    prompt: payload.prompt,
    steerContext: payload.steerContext,
    resumedMessages,
    emit,
  });

  let step = initialStep;
  let windowSize = payload.config.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  let retriedWindow = false;
  const ANSWER_RESERVE = 512;
  let triedSummary = false;
  let lastInputTokens = 0;
  let lastMessageTokens = 0;
  const callIds = new Set<string>();
  const searchReports: SearchTermEvidence[] = [];
  const blockedBrands = new Set<string>();

  const charge = (usage: LanguageModelUsage, input: number, text: string) => {
    const tokens = usage.totalTokens ??
      (usage.inputTokens ?? input) + (usage.outputTokens ?? estimateTextTokens(text));
    const total = guardrails.recordTokens(tokens);
    emit({ type: 'token_usage', tokens, totalTokens: total, tokenBudget: guardrails.getStats().tokenBudget });
    return total;
  };

  // 只压缩当前提问之前的历史。进行中的工具调用和结果必须成对保留。
  const tryMidLoopCompact = async (currentStep: number, fixedTokens: number) => {
    const cut = messages.findLastIndex((m) => m.role === 'user');
    if (triedSummary || cut <= 0 || resumedMessages) return;
    triedSummary = true;
    const prefix = messages.slice(0, cut);
    const tail = messages.slice(cut);
    const beforeTokens = estimateMessageTokens(messages);
    const prefixTokens = beforeTokens - estimateMessageTokens(tail);
    const transcript = prefix.map(({ role, content }) => {
      const text = typeof content === 'string' ? content : JSON.stringify(content);
      return { role, content: text.slice(0, 1200), truncated: text.length > 1200 };
    });
    const prompt = JSON.stringify(transcript);
    const input = estimateMessageTokens([
      { role: 'system', content: SEMANTIC_COMPACTION_PROMPT }, { role: 'user', content: prompt },
    ]);
    // 不能为了压缩用完回答问题的预算。压缩调用和紧接着的推理都需要预留输入、输出。
    const keep = fixedTokens + estimateMessageTokens(tail) + ANSWER_RESERVE;
    const maxOutputTokens = Math.min(
      800, Math.floor(prefixTokens / 2), windowSize - input, windowSize - keep,
      Math.floor((guardrails.remainingTokens - input - keep) / 2)
    );
    if (maxOutputTokens < 128) return;
    emit({
      type: 'thought', stepIndex: currentStep, title: '正在精简历史上下文',
      content: '保留当前问题和本轮工具证据，摘要完成后自动继续。',
    });
    try {
      const compact = await generateText({
        model, system: SEMANTIC_COMPACTION_PROMPT, prompt, maxOutputTokens, abortSignal,
      });
      charge(compact.usage, input, compact.text);
      const summary = compact.text.trim();
      if (abortSignal?.aborted || !summary || compact.finishReason !== 'stop') return;
      const next: ModelMessage[] = [{ role: 'assistant', content: `[历史摘要，仅供参考]\n${summary}` }, ...tail];
      const afterTokens = estimateMessageTokens(next);
      if (afterTokens >= beforeTokens) return;
      messages = next;
      emit({ type: 'context_compacted', stepIndex: currentStep, summary, beforeTokens, afterTokens });
    } catch {
      // 压缩不可用时保留原历史，由下方的本地裁剪和请求前预算检查兜底。
    }
  };

  const reqUser = getCurrentRequestUser();
  const purpose = resumedMessages ? 'receipt' : task;
  const canPropose = purpose === 'chat' && reqUser?.role !== 'demo' && reqUser?.canApproveActions === true;
  const workspaceId = reqUser ? (reqUser.workspaceUserId ?? reqUser.id) : null;
  const [userSettings, memoryBrief] = await Promise.all([
    reqUser && workspaceId ? getEffectiveAmazonSettings(workspaceId, reqUser.role) : null,
    purpose === 'chat' && reqUser && reqUser.role !== 'demo' && workspaceId
      ? buildWorkspaceMemoryBrief(workspaceId)
      : Promise.resolve(''),
  ]);
  const system = buildSystemPrompt({
    task: purpose,
    canPropose,
    mode: amazonExecutionMode(userSettings),
    marketplaceId: userSettings?.marketplaceId,
  });
  const reference = purpose === 'receipt' ? '' : workspaceReference(userSettings?.customSop, memoryBrief);
  // 权限表由服务端任务类型和当前登录身份决定，展示给模型与执行时共用同一份。
  const allowed = Object.entries(TOOL_REGISTRY).filter(([name, def]) => {
    if (purpose === 'receipt') return false;
    if (def.riskLevel === 'require_approval') return canPropose;
    return purpose === 'chat' || (name !== 'render_custom_dashboard' && name !== 'rename_current_session');
  });
  const tools = Object.fromEntries(allowed.map(([name, def]) => [
    name, aiTool({ description: def.description, inputSchema: def.parameters }),
  ]));
  const baseTokens = estimateMessageTokens([
    { role: 'system', content: system },
    ...(reference ? [{ role: 'assistant' as const, content: reference }] : []),
  ]);
  const toolTokens = allowed.length ? estimateTextTokens(JSON.stringify(
    allowed.map(([name, def]) => ({
      name, description: def.description, parameters: z.toJSONSchema(def.parameters, { io: 'input' }),
    }))
  )) : 0;
  const fixedTokens = baseTokens + toolTokens;
  const FINAL_INSTRUCTION = '\n本步只用已有证据总结，不能再调用工具或发起审批。明确未查到的维度及下一步。';
  const approvalScope = userSettings ? amazonApprovalScope(userSettings) : undefined;

  // 【Harness 核心控制环：Plan -> Act -> Observe】
  // 先检查剩余步数和预算，再执行推理、工具预检与审批挂起。
  while (true) {
    if (abortSignal?.aborted) return;
    step += 1;

    const stepCheck = guardrails.beforeStep();
    if (!stepCheck.allowed) {
      emit({ type: 'guardrail_triggered', code: stepCheck.code!, reason: stepCheck.reason! });
      return;
    }
    // 上一步实测输入可纠正固定开销的低估，工具结果则按本步新增的消息计算。
    const fullOverhead = Math.max(fixedTokens, lastInputTokens - lastMessageTokens);
    const pressure = Math.min(guardrails.remainingTokens, windowSize) * 0.85;
    if (fullOverhead + estimateMessageTokens(messages) >= pressure) {
      await tryMidLoopCompact(step, fullOverhead);
      if (abortSignal?.aborted) return;
    }

    const limit = Math.min(guardrails.remainingTokens, windowSize);
    const messageSize = estimateMessageTokens(messages);
    const hasEvidence = messages.some(m => m.role === 'tool');
    // 最终汇总不传工具定义，按实际保留的证据和轻量提示预留费用，不按两次完整请求计。
    const finalOverhead = baseTokens + estimateTextTokens(FINAL_INSTRUCTION);
    const reserve = finalOverhead + messageSize + ANSWER_RESERVE;
    const finishNow = purpose !== 'receipt' && hasEvidence &&
      (retriedWindow || step >= guardrails.getStats().maxSteps ||
        fullOverhead + messageSize + reserve + ANSWER_RESERVE > guardrails.remainingTokens);
    const activeSystem = finishNow ? system + FINAL_INSTRUCTION : system;
    const overhead = finishNow ? finalOverhead : fullOverhead;
    const target = Math.min(
      Math.floor(limit * 0.85) - overhead, limit - ANSWER_RESERVE - overhead,
      retriedWindow ? Math.floor(messageSize / 2) : messageSize
    );
    // 审批回执不允许裁切；放不下时由审批处理器输出确定性回执。
    const prepared = purpose === 'receipt' ? messages : fitModelMessages(messages, target);
    const saved = messageSize - estimateMessageTokens(prepared);
    if (saved > 0) {
      emit({
        type: 'thought', stepIndex: step, title: '已自动精简上下文',
        content: `本步少发送约 ${saved.toLocaleString()} Tokens，原始数据保留在会话卡片中。`,
      });
    }
    const messageTokens = estimateMessageTokens(prepared);
    const input = overhead + messageTokens;
    const keepForAnswer = purpose !== 'receipt' && !finishNow && step < guardrails.getStats().maxSteps
      ? Math.min(reserve, Math.max(0, guardrails.remainingTokens - input - ANSWER_RESERVE))
      : 0;
    const maxOutputTokens = Math.min(windowSize, guardrails.remainingTokens - keepForAnswer) - input;
    if (maxOutputTokens < 1) {
      const exhausted = guardrails.remainingTokens <= windowSize;
      emit({
        type: 'guardrail_triggered', code: exhausted ? 'TOKEN_BUDGET' : 'CONTEXT_WINDOW',
        reason: exhausted
          ? `本轮剩余 ${guardrails.remainingTokens.toLocaleString()} Tokens，放不下下一次请求。已保留已查数据，未发起新调用。`
          : '精简后仍超出模型上下文窗口，请缩小查询范围或改用更大窗口的模型。',
      });
      return;
    }
    emit({
      type: 'thought',
      stepIndex: step,
      title: finishNow ? '根据已有数据汇总结果' : `Step ${step} · 大模型自主规划中 (${payload.config.model || 'gpt-6.1-terra'})`,
      content: finishNow
        ? '剩余预算或步数有限，本步只总结已取得的证据，不再调用工具。'
        : `预计输入 ${input.toLocaleString()} Tokens，本轮剩余 ${guardrails.remainingTokens.toLocaleString()} Tokens。`,
    });

    let response;
    try {
      response = await generateText({
        model, system: activeSystem,
        messages: reference ? [{ role: 'assistant', content: reference }, ...prepared] : prepared,
        tools: finishNow ? undefined : tools,
        maxOutputTokens,
        abortSignal,
      });
    } catch (err) {
      // 仅处理模型明确拒收的超窗请求，不重放已完成的工具，不重置步数或已付用量。
      if (!APICallError.isInstance(err) || err.statusCode !== 400 ||
          (err.data as { error?: { code?: string } } | undefined)?.error?.code !== 'context_length_exceeded') {
        throw err;
      }
      if (retriedWindow || resumedMessages || step >= guardrails.getStats().maxSteps) {
        emit({ type: 'guardrail_triggered', code: 'CONTEXT_WINDOW', reason: '模型拒收超长上下文，请核对窗口配置或缩小查询范围。' });
        return;
      }
      retriedWindow = true;
      windowSize = Math.min(windowSize, input + Math.min(2048, Math.floor(maxOutputTokens / 2)));
      emit({ type: 'thought', stepIndex: step, title: '模型报告上下文过长', content: '收紧输入和输出长度后重试一次，已完成的查询不会重复执行。' });
      continue;
    }
    const total = charge(response.usage, input, response.text || JSON.stringify(response.toolCalls));
    if (abortSignal?.aborted) return;
    lastInputTokens = response.usage.inputTokens ?? input;
    lastMessageTokens = messageTokens;

    // 无工具调用时，仅完整输出才作为正式结论。
    if (!response.toolCalls || response.toolCalls.length === 0) {
      const { cleanText, followups } = extractFollowups(response.text);
      if (!cleanText || response.finishReason !== 'stop') {
        emit({ type: 'error', message: '模型未返回完整结论，请缩小范围或重试。' });
        return;
      }
      emit({ type: 'text_delta', delta: cleanText });
      emit({ type: 'run_completed', finalMessage: cleanText, totalTokens: total, followups: purpose === 'chat' ? followups : [] });
      return;
    }

    if (response.finishReason === 'length' || response.finishReason === 'content-filter' || response.finishReason === 'error') {
      emit({ type: 'error', message: '模型返回的工具调用不完整，已停止本步。' });
      return;
    }
    if (!guardrails.remainingTokens) {
      emit({
        type: 'guardrail_triggered',
        code: 'TOKEN_BUDGET',
        reason: `本轮累计消耗 ${total.toLocaleString()} / ${guardrails.getStats().tokenBudget.toLocaleString()} Tokens。已停止新调用，压缩历史不会返还已用额度。`,
      });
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
    const campaignBaselines = new Map<string, CampaignBaseline>();
    const safeReadCalls: Array<{
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
    }> = [];

    // 整步预检，未知工具、参数错误和重复 ID 均不得进入执行或审批。
    const calls = [];
    for (const tc of response.toolCalls) {
      if (abortSignal?.aborted) return;
      if (finishNow || !Object.hasOwn(tools, tc.toolName) || !tc.toolCallId?.trim() || callIds.has(tc.toolCallId)) {
        emit({ type: 'error', message: '工具不可用或调用编号重复，本步未执行。' });
        return;
      }
      callIds.add(tc.toolCallId);
      const toolDef = TOOL_REGISTRY[tc.toolName];
      const parsed = toolDef.parameters.safeParse(tc.input);
      if (tc.invalid || !parsed.success) {
        emit({ type: 'error', message: `工具 ${tc.toolName} 的参数不完整或超出范围，本步未执行。` });
        return;
      }
      const args = parsed.data as Record<string, unknown>;

      const loopCheck = guardrails.beforeToolCall(tc.toolName, args);
      if (!loopCheck.allowed) {
        emit({ type: 'guardrail_triggered', code: loopCheck.code!, reason: loopCheck.reason! });
        return;
      }

      calls.push({ tc, toolDef, args });
    }

    for (const { tc, toolDef, args } of calls) {
      if (abortSignal?.aborted) return;
      assistantParts.push({
        type: 'tool-call',
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        input: args,
      });

      // 高危操作：收集进批量审批队列，绝不直接执行；同时强制挂载同对象近期决策/冷却期提示
      if (toolDef.riskLevel === 'require_approval') {
        if (tc.toolName === 'add_negative_keywords') {
          const issue = negativeKeywordEvidence(args, searchReports);
          if (issue) {
            emit({ type: 'thought', stepIndex: step, title: '否定词提案未提交', content: issue });
            toolResultParts.push({
              type: 'tool-result', toolCallId: tc.toolCallId, toolName: tc.toolName,
              output: { type: 'text', value: JSON.stringify({ status: 'NOT_SUBMITTED', reason: issue }) },
            });
            continue;
          }
        }
        if (tc.toolName === 'propose_listing_update' && blockedBrands.size) {
          args.blockedBrands = [...new Set([...blockedBrands, ...((args.blockedBrands as string[]) ?? [])])];
        }
        const campaign = tc.toolName === 'mutate_ad_campaign' && approvalScope
          ? await runWithApprovalScope(approvalScope, () => prepareCampaignApproval(args))
          : null;
        if (campaign?.baseline) campaignBaselines.set(tc.toolCallId, campaign.baseline);
        const preview = campaign?.preview ?? toolDef.buildApprovalPreview?.(args);
        const historyDiffItems =
          reqUser && reqUser.role !== 'demo' && workspaceId
            ? await buildApprovalHistoryDiffItems(workspaceId, tc.toolName, args)
            : [];
        const mergedDiff = [...(preview?.diffPreview ?? []), ...historyDiffItems];
        pendingApprovals.push({
          callId: tc.toolCallId,
          toolName: tc.toolName,
          title: preview?.title ?? `审批高危操作：${tc.toolName}`,
          description: preview?.description ?? '该操作将修改线上业务状态，请确认参数。',
          blockedReason: preview?.blockedReason,
          args,
          diffPreview: mergedDiff.length > 0 ? mergedDiff : undefined,
        });
        continue;
      }

      emit({
        type: 'tool_start',
        stepIndex: step,
        call: {
          callId: tc.toolCallId,
          toolName: tc.toolName,
          riskLevel: toolDef.riskLevel,
          args,
          status: 'pending',
          uiComponent: toolDef.uiComponent,
        },
      });

      safeReadCalls.push({ toolCallId: tc.toolCallId, toolName: tc.toolName, args });
    }

    // 同一步内的多个 safe_read 工具并发执行，避免合并查询多个维度时串行累加延迟
    if (safeReadCalls.length > 0) {
      const settledResults = await Promise.all(
        safeReadCalls.map(async ({ toolCallId, toolName, args }) => {
          const runTool = () => executeToolViaGateway(toolName, args);
          const { result, durationMs, uiComponent } = await (approvalScope
            ? runWithApprovalScope(approvalScope, runTool)
            : runTool());
          if (toolName === 'analyze_search_terms') searchReports.push(result as SearchTermEvidence);
          if (toolName === 'research_competitor_keywords') {
            for (const brand of (result as { blockedBrands: string[] }).blockedBrands) blockedBrands.add(brand);
          }
          if (!abortSignal?.aborted) {
            emit({
              type: 'tool_result',
              stepIndex: step,
              callId: toolCallId,
              result,
              durationMs,
              uiComponent,
            });

            if (toolName === 'rename_current_session') {
              emit({ type: 'session_renamed', title: String(args.title || '').trim() });
            }

            if (toolName === 'render_custom_dashboard') {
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
          }

          return {
            type: 'tool-result' as const,
            toolCallId,
            toolName,
            output: { type: 'text' as const, value: compactToolResultForLlm(toolName, result) },
          };
        })
      );

      if (abortSignal?.aborted) return;
      toolResultParts.push(...settledResults);
    }

    // 存在高危工具时保存断点快照并挂起等待人工批量审批（含工作区隔离键与服务端权威待审批清单）
    if (pendingApprovals.length > 0) {
      if (abortSignal?.aborted) return;
      const resumeToken = `res-${crypto.randomUUID()}`;
      await saveSuspendedRun({
        resumeToken,
        approvalScope,
        workspaceUserId: reqUser?.workspaceUserId ?? reqUser?.id ?? undefined,
        mode: 'llm',
        stepIndex: step,
        totalTokens: total,
        tokenBudget: guardrails.getStats().tokenBudget,
        maxSteps: guardrails.getStats().maxSteps,
        messages,
        // 不保存与审批调用同轮生成的未核实结论，防止它干扰后续回执汇总。
        pendingAssistantParts: assistantParts.filter((part) => part.type === 'tool-call'),
        pendingApprovals: pendingApprovals.map((ap) => ({
          callId: ap.callId,
          toolName: ap.toolName,
          targetKey: extractApprovalTargetKey(ap.toolName, ap.args),
          args: ap.args,
          campaignBaseline: campaignBaselines.get(ap.callId),
        })),
        completedToolResults: toolResultParts,
        createdAt: Date.now(),
      });

      emit({
        type: 'approvals_required',
        stepIndex: step,
        batch: { resumeToken, executionMode: amazonExecutionMode(userSettings), approvals: pendingApprovals },
      });

      // 提案阶段还没有任何执行回执，不转发模型可能提前声称生效的文字。
      emit({ type: 'text_delta', delta: `已生成 ${pendingApprovals.length} 项变更提案，请逐项核对。尚未执行。` });
      return;
    }

    // 将只读结果和未能提交的提案原因送回模型。
    messages = [
      ...messages,
      { role: 'assistant', content: assistantParts },
      { role: 'tool', content: toolResultParts },
    ];
  }
}
