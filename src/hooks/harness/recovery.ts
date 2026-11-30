import { HarnessMessage, HarnessRunStatus, TraceStep } from '@/lib/harness/protocol';
import { HarnessSessionRecord } from './types';

/**
 * 纯函数状态机与自愈恢复模块（零 React 依赖，便于独立测试与复用）
 */

export function isBusyStatus(status: HarnessRunStatus): boolean {
  return status === 'running' || status === 'self_healing';
}

export function createEmptySession(modelId: string): HarnessSessionRecord {
  return {
    id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: '新运营会话',
    modelId,
    updatedAt: Date.now(),
    messages: [],
    traces: [],
    checkpoints: [],
    artifact: null,
    pendingApprovalBatch: null,
    totalTokens: 0,
  };
}

/** 仅截取最近一次 /compact 压缩边界之后的有效历史发给 LLM，UI 上方仍完整保留 */
export function buildEffectiveLlmHistory(allMessages: HarnessMessage[]): HarnessMessage[] {
  for (let i = allMessages.length - 1; i >= 0; i -= 1) {
    if (allMessages[i].isCompactionBoundary) {
      return allMessages.slice(i);
    }
  }
  return allMessages;
}

/**
 * 同步清理因 Steering 被中止的半截助手消息：
 * - 丢弃尚未返回的 pending 工具占位（防止骨架屏永久滞留）；
 * - 保留已经 completed 的工具结果缓存（供合并后的新推理直接复用）；
 * - 若清理后既无正文也无已完成工具卡片，则直接移除该空白占位消息。
 */
export function finalizeSteeredMessages(
  messages: HarnessMessage[],
  abortedAssistantMsgId?: string
): HarnessMessage[] {
  const result: HarnessMessage[] = [];
  for (const m of messages) {
    const isAbortedTarget =
      m.role === 'assistant' &&
      (abortedAssistantMsgId ? m.id === abortedAssistantMsgId : Boolean(m.streaming));
    if (!isAbortedTarget) {
      result.push(m);
      continue;
    }

    const keptTools = m.toolCalls?.filter((tc) => tc.status !== 'pending');
    const hasTools = Boolean(keptTools && keptTools.length > 0);
    const hasContent = m.content.trim().length > 0;
    if (!hasContent && !hasTools) {
      continue;
    }

    result.push({
      ...m,
      streaming: false,
      toolCalls: keptTools,
    });
  }
  return result;
}

/**
 * 从最近一条已完整回答的助手消息（或压缩边界）之后，收集所有尚未获得最终结论的用户请求。
 * 支持用户连续多次中途引导而不丢失更早的未答问题。
 */
export function collectUnfinishedUserPrompts(messages: HarnessMessage[]): string[] {
  const effective = buildEffectiveLlmHistory(messages);
  let lastCompletedAssistantIdx = -1;

  for (let i = effective.length - 1; i >= 0; i -= 1) {
    const m = effective[i];
    if (
      m.role === 'assistant' &&
      (m.isCompactionBoundary ||
        (m.content.trim().length > 0 && !m.streaming && !m.interrupted && !m.isError))
    ) {
      lastCompletedAssistantIdx = i;
      break;
    }
  }

  const unfinished: string[] = [];
  for (let i = lastCompletedAssistantIdx + 1; i < effective.length; i += 1) {
    const m = effective[i];
    if (m.role === 'user' && m.content.trim().length > 0) {
      unfinished.push(m.content.trim());
    }
  }
  return unfinished;
}

/** 将一条未完成的助手消息标记为已中断，并收尾仍处于 pending 的工具调用 */
export function markMessageInterrupted(msg: HarnessMessage, reason: string): HarnessMessage {
  return {
    ...msg,
    streaming: false,
    interrupted: true,
    interruptedReason: reason,
    toolCalls: msg.toolCalls?.map((tc) =>
      tc.status === 'pending' ? { ...tc, status: 'failed', error: '推理已中断' } : tc
    ),
  };
}

/** 将运行中的会话快照标记为已中断（用于强关标签页、连接断流、手动停止或冷启动自愈） */
export function applyInterruptedStateToSession(
  session: HarnessSessionRecord,
  reason: string,
  targetAssistantMsgId?: string
): HarnessSessionRecord {
  const messages = session.messages.map((m, idx) => {
    const isTarget = targetAssistantMsgId
      ? m.id === targetAssistantMsgId
      : idx === session.messages.length - 1 && m.role === 'assistant';
    if (isTarget) {
      return markMessageInterrupted(m, reason);
    }
    return m.streaming ? { ...m, streaming: false } : m;
  });

  const normalizedTraces: TraceStep[] = session.traces.map((t) =>
    t.status === 'running' ? { ...t, status: 'warning' } : t
  );
  const lastTrace = normalizedTraces[normalizedTraces.length - 1];
  const hasInterruptTrace = lastTrace?.title === '上次会话推理已中断';
  const nextTraces: TraceStep[] = hasInterruptTrace
    ? normalizedTraces
    : [
        ...normalizedTraces,
        {
          id: `tr-int-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          stepIndex: normalizedTraces.length + 1,
          type: 'guardrail',
          title: '上次会话推理已中断',
          detail: `${reason}。可在对话底部点击「重试」继续。`,
          timestamp: Date.now(),
          status: 'warning',
        },
      ];

  return {
    ...session,
    updatedAt: Date.now(),
    messages,
    traces: nextTraces,
  };
}

/**
 * 冷启动中断自愈检查：
 * 识别上次因强制关闭浏览器/刷新/崩溃而停在半路的会话，
 * 补齐「已中断」状态与轨迹节点，避免右侧停在规划中而中间无气泡的假死态。
 */
export function recoverInterruptedSession(session: HarnessSessionRecord): {
  session: HarnessSessionRecord;
  recovered: boolean;
} {
  const messages = session.messages ?? [];
  const traces = session.traces ?? [];

  if (session.pendingApprovalBatch) {
    const hasStaleStreaming = messages.some((m) => m.streaming);
    if (!hasStaleStreaming) return { session, recovered: false };
    return {
      session: {
        ...session,
        messages: messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
      },
      recovered: true,
    };
  }

  const lastMsg = messages[messages.length - 1];
  const lastTrace = traces[traces.length - 1];
  const hasTerminalTrace =
    lastTrace?.type === 'final_answer' ||
    lastTrace?.type === 'guardrail' ||
    lastTrace?.type === 'approval';
  const isUnfinishedAssistant =
    lastMsg?.role === 'assistant' &&
    !lastMsg.interrupted &&
    !lastMsg.isError &&
    !lastMsg.isCompactionBoundary &&
    (Boolean(lastMsg.streaming) ||
      Boolean(lastMsg.toolCalls?.some((tc) => tc.status === 'pending')) ||
      (!lastMsg.content &&
        !hasTerminalTrace &&
        ((lastMsg.toolCalls && lastMsg.toolCalls.length > 0) ||
          lastTrace?.status === 'running')));

  if (isUnfinishedAssistant) {
    return {
      session: applyInterruptedStateToSession(
        session,
        '页面关闭、刷新或连接异常导致上次推理未完成',
        lastMsg.id
      ),
      recovered: true,
    };
  }

  const hasStaleStreaming = messages.some((m) => m.streaming);
  if (hasStaleStreaming) {
    return {
      session: {
        ...session,
        messages: messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
      },
      recovered: true,
    };
  }

  return { session, recovered: false };
}
