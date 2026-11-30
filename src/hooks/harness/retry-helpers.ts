import type { HarnessMessage, HarnessRequestPayload, TraceStep } from '@/lib/harness/protocol';
import { buildEffectiveLlmHistory } from './recovery';
import type { HarnessSessionRecord } from './types';

export interface RetryExecutionPlan {
  nextMessages: HarnessMessage[];
  traceTitle: string;
  traceDetail: string;
  reqBody: HarnessRequestPayload;
  checkpointLabel: string;
}

/**
 * 构建中断/报错助手消息的智能重试方案（双分支策略）：
 * - 分支 A（已有 completed 工具调用）：保留已渲染业务卡片与工具结果缓存，清除中断/报错标记后直接续跑结论；
 * - 分支 B（尚无已完成工具）：移除残缺消息，保留原用户消息不重复追加，原样重跑上一条指令。
 */
export function buildMessageRetryPlan(
  session: HarnessSessionRecord,
  messageId: string,
  config: HarnessRequestPayload['config']
): RetryExecutionPlan | null {
  const msgIdx = session.messages.findIndex((m) => m.id === messageId);
  if (msgIdx === -1) return null;
  const targetMsg = session.messages[msgIdx];
  if (targetMsg.role !== 'assistant') return null;

  const completedTools = (targetMsg.toolCalls ?? []).filter(
    (tc) => tc.status === 'completed' && tc.result !== undefined
  );

  if (completedTools.length > 0) {
    const cleanedTarget: HarnessMessage = {
      ...targetMsg,
      streaming: false,
      interrupted: false,
      interruptedReason: undefined,
      isError: false,
      content: targetMsg.isError
        ? targetMsg.content.replace(/\n*\s*❌[\s\S]*$/, '').trim()
        : targetMsg.content,
      toolCalls: completedTools,
    };
    const keptMessages = [...session.messages.slice(0, msgIdx), cleanedTarget];
    const continuationPrompt =
      '上一轮在工具数据拉取完成后被中断，请直接基于上述历史中已获取的工具数据缓存继续分析并给出最终结论，无需重复调用已完成的只读工具。';

    return {
      nextMessages: keptMessages,
      traceTitle: '基于已获取数据续跑推理（重试）',
      traceDetail: `已保留 ${completedTools.length} 项已完成工具结果，直接继续汇总结论`,
      reqBody: {
        prompt: continuationPrompt,
        history: buildEffectiveLlmHistory(keptMessages),
        config,
      },
      checkpointLabel: '续跑分析结论',
    };
  }

  const prevMsg = msgIdx > 0 ? session.messages[msgIdx - 1] : null;
  const messagesWithoutBroken = session.messages.slice(0, msgIdx);
  const hasPrevUser = prevMsg?.role === 'user' && prevMsg.content.trim().length > 0;
  const promptToRun = hasPrevUser
    ? prevMsg.content
    : '上次分析或任务在执行途中被意外中断，请基于已有上下文继续完成并给出最终结论。';
  const historyForLlm = hasPrevUser
    ? buildEffectiveLlmHistory(session.messages.slice(0, msgIdx - 1))
    : buildEffectiveLlmHistory(messagesWithoutBroken);

  return {
    nextMessages: messagesWithoutBroken,
    traceTitle: '重新发起推理（重试）',
    traceDetail: hasPrevUser
      ? `重新执行指令：${prevMsg.content.slice(0, 60)}`
      : '继续完成上次中断的任务',
    reqBody: {
      prompt: promptToRun,
      history: historyForLlm,
      config,
    },
    checkpointLabel: `重试：${promptToRun.slice(0, 14)}`,
  };
}

export function createRetryTraceEntry(
  existingTracesCount: number,
  plan: RetryExecutionPlan
): TraceStep {
  return {
    id: `tr-retry-${Date.now()}`,
    stepIndex: existingTracesCount + 1,
    type: 'thought',
    title: plan.traceTitle,
    detail: plan.traceDetail,
    timestamp: Date.now(),
    status: 'running',
  };
}
