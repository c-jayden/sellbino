import { generateText, type ModelMessage, tool as aiTool } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { getCurrentRequestUser } from '@/lib/auth/session';
import { runWithApprovalScope } from '@/lib/amazon';
import type { CampaignBaseline } from '@/lib/amazon/types';
import { amazonApprovalScope, amazonExecutionMode, getEffectiveAmazonSettings } from '@/lib/db/amazon-settings-db';
import { extractApprovalTargetKey } from '@/lib/db/approval-executions-db';
import type { HarnessGuardrails } from '../guardrails';
import type { HarnessRequestPayload, PendingApproval } from '../protocol';
import { saveSuspendedRun } from '../suspend-store';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import { prepareCampaignApproval } from '../tools/mutate-campaign';
import { buildLlmContextMessages } from './context-manager';
import {
  buildApprovalHistoryDiffItems,
  buildWorkspaceMemoryBrief,
} from './memory-injector';
import { buildSystemPrompt, extractFollowups } from './prompts';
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
  abortSignal?: AbortSignal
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
  let midLoopCompactions = 0;
  const MAX_MID_LOOP_COMPACTIONS = 2;
  const usedToolsInRun: string[] = [];

  /** 运行中途语义压缩：当多步推理尚未结束但 Token 逼近预算上限时自动浓缩早期上下文 */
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
        { role: 'assistant', content: `[运行中途自动优化上下文锚点]\n${summary}` },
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

  const reqUser = getCurrentRequestUser();
  const canApproveActions = reqUser?.canApproveActions !== false;
  const workspaceId = reqUser ? (reqUser.workspaceUserId ?? reqUser.id) : null;
  const [userSettings, memoryBrief] = await Promise.all([
    reqUser && workspaceId ? getEffectiveAmazonSettings(workspaceId, reqUser.role) : null,
    reqUser && reqUser.role !== 'demo' && workspaceId
      ? buildWorkspaceMemoryBrief(workspaceId)
      : Promise.resolve(''),
  ]);
  const customSop = userSettings?.customSop;
  const approvalScope = userSettings ? amazonApprovalScope(userSettings) : undefined;

  // 【Harness 核心控制环：Plan -> Act -> Observe】
  // 每轮循环依次完成：断连检查 → 85% 预算中途压缩自救 → 护栏步数检查 → 动态按权限裁剪工具 → LLM 推理 → 工具执行或 HITL 挂起
  while (true) {
    if (abortSignal?.aborted) return;
    step += 1;

    // 1. 中途 Token 预算自救：逼近 85% 上限时自动语义压缩前序上下文，避免多步推理中途爆窗
    if (guardrails.isTokenBudgetNearFull(0.85)) {
      await tryMidLoopCompact(step);
      if (abortSignal?.aborted) return;
    }

    // 2. 步数与总预算硬护栏：超限时主动熔断，防止失控消耗 Token
    const stepCheck = guardrails.beforeStep();
    if (!stepCheck.allowed) {
      emit({ type: 'guardrail_triggered', code: stepCheck.code!, reason: stepCheck.reason! });
      return;
    }

    emit({
      type: 'thought',
      stepIndex: step,
      title: `Step ${step} · 大模型自主规划中 (${payload.config.model || 'gpt-6.1-terra'})`,
      content:
        resumedMessages && step === initialStep + 1
          ? '已收到人类批量审批执行结果，正在综合最终运营复盘结论...'
          : '正在结合店铺上下文与可用工具列表进行决策...',
    });

    // 3. 动态工具白名单：仅查看权限子账号彻底剔除 require_approval 高危写工具，让模型根本看不到写工具签名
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
      system: buildSystemPrompt(canApproveActions, customSop, memoryBrief),
      messages,
      tools: dynamicTools,
      abortSignal,
    });
    if (abortSignal?.aborted) return;

    const used = response.usage?.totalTokens ?? 300;
    const total = guardrails.recordTokens(used);
    emit({ type: 'token_usage', tokens: used, totalTokens: total });

    // 4. 模型不再调用工具 -> 提取 <followups> 追问建议，推送正文并收敛退出循环
    if (!response.toolCalls || response.toolCalls.length === 0) {
      const { cleanText, followups } = extractFollowups(
        response.text || '已完成分析。',
        usedToolsInRun
      );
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
    const campaignBaselines = new Map<string, CampaignBaseline>();
    const safeReadCalls: Array<{
      toolCallId: string;
      toolName: string;
      args: Record<string, unknown>;
    }> = [];

    // 5. 逐条校验模型发出的 toolCalls：死循环检测 → 高危工具收集挂起 / 只读工具登记并发执行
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

      // 高危操作：收集进批量审批队列，绝不直接执行；同时强制挂载同对象近期决策/冷却期提示
      if (toolDef?.riskLevel === 'require_approval') {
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
          riskLevel: toolDef?.riskLevel ?? 'safe_read',
          args,
          status: 'pending',
          uiComponent: toolDef?.uiComponent,
        },
      });

      safeReadCalls.push({ toolCallId: tc.toolCallId, toolName: tc.toolName, args });
    }

    // 同一步内的多个 safe_read 工具并发执行，避免合并查询多个维度时串行累加延迟
    if (safeReadCalls.length > 0) {
      const settledResults = await Promise.all(
        safeReadCalls.map(async ({ toolCallId, toolName, args }) => {
          const { result, durationMs, uiComponent } = await executeToolViaGateway(toolName, args);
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
      const resumeToken = `res-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await saveSuspendedRun({
        resumeToken,
        approvalScope,
        workspaceUserId: reqUser?.workspaceUserId ?? reqUser?.id ?? undefined,
        mode: 'llm',
        stepIndex: step,
        messages,
        pendingAssistantParts: assistantParts,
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

      if (response.text) {
        emit({ type: 'text_delta', delta: response.text });
      }
      return;
    }

    // 6. 全部为 safe_read 工具时，将本轮 tool_calls 与压缩后的 tool_results 拼回对话历史，进入下一步推理
    messages = [
      ...messages,
      { role: 'assistant', content: assistantParts },
      { role: 'tool', content: toolResultParts },
    ];
  }
}
