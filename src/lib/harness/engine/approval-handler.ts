import { getCurrentRequestUser } from '@/lib/auth/session';
import { recordUsageEvent } from '@/lib/db/usage-db';
import { getCurrentRagCredentials } from '@/lib/rag/context';
import { ingestApprovalDecisionToKb } from '@/lib/rag/service';
import { HarnessGuardrails } from '../guardrails';
import { HarnessRequestPayload, ToolCallRecord } from '../protocol';
import { consumeSuspendedRun } from '../suspend-store';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import { runRealLlmHarnessLoop } from './llm-loop';
import { EmitFn, sleep } from './types';

/** 处理批量 HITL 审批队列，并支持从 resumeToken 断点无缝恢复 ReAct 控制环 */
export async function handleApprovalBatchResume(
  payload: HarnessRequestPayload,
  guardrails: HarnessGuardrails,
  emit: EmitFn
) {
  const batch = payload.approvalBatch!;
  const suspended = await consumeSuspendedRun(batch.resumeToken);

  const check = guardrails.beforeStep();
  if (!check.allowed) {
    emit({ type: 'guardrail_triggered', code: check.code!, reason: check.reason! });
    return;
  }

  const approvedCount = batch.decisions.filter((d) => d.approved).length;
  const rejectedCount = batch.decisions.length - approvedCount;

  const reqUser = getCurrentRequestUser();
  if (reqUser && reqUser.role !== 'demo') {
    if (approvedCount > 0) {
      await recordUsageEvent({
        workspaceUserId: reqUser.workspaceUserId,
        actorUserId: reqUser.id,
        eventType: 'approval_approved',
        valueNum: approvedCount,
      });
    }
    if (rejectedCount > 0) {
      await recordUsageEvent({
        workspaceUserId: reqUser.workspaceUserId,
        actorUserId: reqUser.id,
        eventType: 'approval_rejected',
        valueNum: rejectedCount,
      });
    }
  }

  emit({
    type: 'thought',
    stepIndex: (suspended?.stepIndex ?? 0) + 1,
    title: `HITL 批量审批已提交（批准 ${approvedCount} 项 / 拒绝 ${rejectedCount} 项）`,
    content: '正在按决策逐项通过 Tool Gateway 执行已批准的写操作，并将全部结果回填至断点上下文...',
  });

  const batchToolResults: Array<{
    type: 'tool-result';
    toolCallId: string;
    toolName: string;
    output: { type: 'text'; value: string };
  }> = [];

  const summaryLines: string[] = [];

  for (const decision of batch.decisions) {
    const toolDef = TOOL_REGISTRY[decision.toolName];

    if (!decision.approved) {
      batchToolResults.push({
        type: 'tool-result',
        toolCallId: decision.callId,
        toolName: decision.toolName,
        output: {
          type: 'text',
          value: JSON.stringify({
            status: 'REJECTED_BY_HUMAN',
            message: '运营人员在 HITL 审批环节拒绝了此高危写操作，请尊重人工决策并调整后续建议。',
          }),
        },
      });
      summaryLines.push(`- ⛔ **已拒绝** \`${decision.toolName}\`（未对线上数据做任何修改）`);
      continue;
    }

    const args = decision.modifiedArgs ?? {};
    const call: ToolCallRecord = {
      callId: decision.callId,
      toolName: decision.toolName,
      riskLevel: 'require_approval',
      args,
      status: 'approved',
      uiComponent: toolDef?.uiComponent,
    };

    emit({ type: 'tool_start', stepIndex: (suspended?.stepIndex ?? 0) + 1, call });
    await sleep(220);

    const { result, durationMs, uiComponent } = await executeToolViaGateway(decision.toolName, args);
    const total = guardrails.recordTokens(160);
    emit({ type: 'token_usage', tokens: 160, totalTokens: total });
    emit({
      type: 'tool_result',
      stepIndex: (suspended?.stepIndex ?? 0) + 1,
      callId: decision.callId,
      result,
      durationMs,
      uiComponent,
    });

    batchToolResults.push({
      type: 'tool-result',
      toolCallId: decision.callId,
      toolName: decision.toolName,
      output: { type: 'text', value: JSON.stringify(result) },
    });

    // 自动沉淀已批准的高危写操作到 RAG 知识库，便于后续复盘调价/改状态效果（非阻塞兜底）
    if (reqUser && reqUser.role !== 'demo') {
      try {
        await ingestApprovalDecisionToKb({
          userId: reqUser.workspaceUserId,
          callId: decision.callId,
          toolName: decision.toolName,
          args,
          result,
          creds: getCurrentRagCredentials(),
        });
      } catch {
        // 知识库归档异常绝不阻塞审批执行主链路
      }
    }

    summaryLines.push(`- ✅ **已批准并执行** \`${decision.toolName}\`（入参：\`${JSON.stringify(args)}\`）`);
  }

  // 【断点续传核心】：
  // 如果当前是真实 LLM 模式且拿到了挂起时保存的上下文快照，
  // 将本轮已执行完的 safe_read 结果 + 刚刚人类批复（批准/拒绝）的结果合并回填为标准 role:'tool' 消息，
  // 递归调用 runRealLlmHarnessLoop 让模型从上次中断的地方无缝继续推理！
  if (suspended && suspended.mode === 'llm' && payload.config.apiKey) {
    const nextMessages = [
      ...suspended.messages,
      { role: 'assistant' as const, content: suspended.pendingAssistantParts },
      {
        role: 'tool' as const,
        content: [...suspended.completedToolResults, ...batchToolResults],
      },
    ];

    await runRealLlmHarnessLoop(payload, guardrails, emit, nextMessages, suspended.stepIndex);
    return;
  }

  // Demo 模式直接输出清晰的批量执行回执 + 智能追问建议
  const footerNote =
    approvedCount > 0
      ? '已批准的变更已写入演练状态并自动生成 Checkpoint 快照，可在右侧「执行轨迹 → 快照」随时回滚。'
      : '本次审批队列已全部拒绝，未对任何广告或商品做修改。';
  const finalMessage = `### 批量 HITL 审批执行回执\n\n${summaryLines.join('\n')}\n\n${footerNote}`;
  emit({ type: 'text_delta', delta: finalMessage });
  emit({
    type: 'run_completed',
    finalMessage,
    totalTokens: guardrails.getStats().totalTokens,
    followups: [
      '帮我分析近 30 天广告搜索词，找出烧钱 0 出单的否定词',
      '帮我调研竞品高频词根并生成原创 Listing 优化方案',
      '帮我生成一个交互式的广告调价利润模拟器',
    ],
  });
}
