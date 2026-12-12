'use client';

import { notifyUnauthorized } from '@/hooks/useAuth';
import type {
  HarnessRequestPayload,
  HarnessRunStatus,
  HarnessStreamEvent,
} from '@/lib/harness/protocol';
import { applyInterruptedStateToSession, finalizeSteeredMessages } from './recovery';
import { dispatchStreamEvent } from './stream-reducer';
import type { AbortReason, HarnessSessionRecord, SessionRuntime } from './types';

export interface HarnessStreamRequestContext {
  sessionId: string;
  reqBody: HarnessRequestPayload;
  controller: AbortController;
  assistantMsgId: string;
  initialStatus?: HarnessRunStatus;
  checkpointLabel?: string;
  getAbortReason: () => AbortReason | undefined;
  isActiveSession: () => boolean;
  updateSession: (
    updater: (prev: HarnessSessionRecord) => HarnessSessionRecord,
    opts?: { immediatePersist?: boolean; skipPersist?: boolean; bumpToTop?: boolean }
  ) => void;
  updateRuntime: (updater: (prev: SessionRuntime) => SessionRuntime) => void;
  markUnreadIfBackground: () => void;
  saveCheckpoint: (label: string) => void;
  onArtifactReady?: () => void;
  onAdsSyncStarted: (sessionId: string, reportScope: string) => void;
}

/**
 * 核心 SSE 请求执行器（脱离 Hook 便于独立阅读与维护）：
 * 1. 追加 streaming=true 的助手占位消息并立即落盘（用于强退自愈）
 * 2. POST /api/harness 并逐块解析 `data: {...}\n\n` SSE 事件交由 stream-reducer 分发
 * 3. 流提前 EOF 或网络异常时统一转为中断/报错态，避免界面永久卡死在 running
 */
export async function runHarnessStreamRequest(ctx: HarnessStreamRequestContext): Promise<void> {
  const {
    sessionId,
    reqBody,
    controller,
    assistantMsgId,
    initialStatus,
    checkpointLabel,
    getAbortReason,
    isActiveSession,
    updateSession,
    updateRuntime,
    markUnreadIfBackground,
    saveCheckpoint,
    onArtifactReady,
    onAdsSyncStarted,
  } = ctx;

  updateRuntime((rt) => ({
    ...rt,
    status: initialStatus ?? 'running',
  }));

  updateSession(
    (s) => ({
      ...s,
      messages: [
        ...s.messages,
        {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          createdAt: Date.now(),
          toolCalls: [],
          streaming: true,
          isSelfHeal: Boolean(reqBody.sandboxErrorReport),
          runUsage: { used: 0, budget: reqBody.config.tokenBudget },
        },
      ],
    }),
    { immediatePersist: true }
  );

  let terminalEventReceived = false;

  try {
    const res = await fetch('/api/harness', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqBody),
      signal: controller.signal,
    });

    if (res.status === 401) {
      terminalEventReceived = true;
      updateRuntime((rt) => ({ ...rt, status: 'idle' }));
      updateSession(
        (s) => ({ ...s, messages: s.messages.filter((m) => m.id !== assistantMsgId) }),
        { skipPersist: true }
      );
      notifyUnauthorized();
      return;
    }

    if (!res.ok || !res.body) {
      const failure = await res.json().catch(() => null) as { error?: unknown } | null;
      throw new Error(typeof failure?.error === 'string' ? failure.error : `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
        if (!dataLine) continue;
        const event = JSON.parse(dataLine.slice(6)) as HarnessStreamEvent;
        if (
          event.type === 'run_completed' ||
          event.type === 'approvals_required' ||
          event.type === 'guardrail_triggered' ||
          event.type === 'error'
        ) {
          terminalEventReceived = true;
        }
        if (event.type === 'error' && reqBody.approvalBatch && !event.approvalPending) {
          updateSession((s) => s.pendingApprovalBatch?.resumeToken === reqBody.approvalBatch?.resumeToken
            ? { ...s, pendingApprovalBatch: null }
            : s);
        }
        if (event.type === 'token_usage') event.tokenBudget ??= reqBody.config.tokenBudget;
        dispatchStreamEvent(event, {
          sessionId,
          assistantMsgId,
          checkpointLabel,
          isActiveSession,
          updateSession,
          updateRuntime,
          markUnreadIfBackground,
          saveCheckpoint,
          onArtifactReady,
          onAdsSyncStarted,
        });
      }
    }

    if (!terminalEventReceived && !controller.signal.aborted) {
      updateRuntime((rt) => ({ ...rt, status: 'error' }));
      updateSession(
        (s) =>
          applyInterruptedStateToSession(
            s,
            '服务端连接提前断开，本次推理未完成',
            assistantMsgId
          ),
        { immediatePersist: true }
      );
      markUnreadIfBackground();
    }
  } catch (err) {
    const abortReason = getAbortReason();
    if (err instanceof Error && err.name === 'AbortError') {
      if (abortReason === 'steer') {
        updateSession((s) => ({
          ...s,
          messages: finalizeSteeredMessages(s.messages, assistantMsgId),
        }));
      }
      return;
    }

    updateRuntime((rt) => ({ ...rt, status: 'error' }));
    const msg = err instanceof Error ? err.message : String(err);
    updateSession(
      (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                streaming: false,
                isError: true,
                content: m.content
                  ? `${m.content}\n\n❌ 请求异常：${msg}`
                  : `❌ 请求异常：${msg}`,
              }
            : m
        ),
        traces: s.traces.map((t) =>
          t.status === 'running' ? { ...t, status: 'error' as const } : t
        ),
      }),
      { immediatePersist: true }
    );
    markUnreadIfBackground();
  }
}
