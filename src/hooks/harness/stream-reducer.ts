import { HarnessMessage, HarnessStreamEvent } from '@/lib/harness/protocol';
import { HarnessSessionRecord, SessionRuntime } from './types';

/**
 * Strategy / Handler Map 模式：
 * 将原先 310 行的巨型 switch(event.type) 拆分为按事件类型注册的独立处理器，
 * 新增 AG-UI / Harness 流式事件时只需追加一个条目，无需修改分发主干（开闭原则 OCP）。
 */

export interface StreamEventDispatchContext {
  sessionId: string;
  assistantMsgId: string;
  checkpointLabel?: string;
  isActiveSession: () => boolean;
  updateSession: (
    updater: (prev: HarnessSessionRecord) => HarnessSessionRecord,
    opts?: { immediatePersist?: boolean }
  ) => void;
  updateRuntime: (updater: (prev: SessionRuntime) => SessionRuntime) => void;
  markUnreadIfBackground: () => void;
  saveCheckpoint: (label: string) => void;
  onArtifactReady?: () => void;
  onAdsSyncStarted: (sessionId: string) => void;
}

type StreamEventHandler<T extends HarnessStreamEvent['type']> = (
  event: Extract<HarnessStreamEvent, { type: T }>,
  ctx: StreamEventDispatchContext
) => void;

type StreamEventHandlerMap = {
  [K in HarnessStreamEvent['type']]?: StreamEventHandler<K>;
};

const STREAM_EVENT_HANDLERS: StreamEventHandlerMap = {
  thought: (event, ctx) => {
    ctx.updateSession((s) => ({
      ...s,
      traces: [
        ...s.traces,
        {
          id: `tr-${Date.now()}-${Math.random()}`,
          stepIndex: event.stepIndex,
          type: 'thought',
          title: event.title,
          detail: event.content,
          timestamp: Date.now(),
          status: 'running',
        },
      ],
    }));
  },

  tool_start: (event, ctx) => {
    ctx.updateSession((s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === ctx.assistantMsgId ? { ...m, toolCalls: [...(m.toolCalls ?? []), event.call] } : m
      ),
      traces: [
        ...s.traces,
        {
          id: `tr-${event.call.callId}`,
          stepIndex: event.stepIndex,
          type: 'tool_call',
          title: `调用工具：${event.call.toolName}`,
          detail: `权限等级: ${event.call.riskLevel} | 入参: ${JSON.stringify(event.call.args)}`,
          timestamp: Date.now(),
          status: 'running',
        },
      ],
    }));
  },

  tool_result: (event, ctx) => {
    ctx.updateSession((s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === ctx.assistantMsgId
          ? {
              ...m,
              toolCalls: (m.toolCalls ?? []).map((tc) =>
                tc.callId === event.callId
                  ? {
                      ...tc,
                      status: 'completed',
                      result: event.result,
                      durationMs: event.durationMs,
                      uiComponent: event.uiComponent ?? tc.uiComponent,
                    }
                  : tc
              ),
            }
          : m
      ),
      traces: s.traces.map((t) =>
        t.id === `tr-${event.callId}`
          ? {
              ...t,
              status: 'success',
              detail: t.detail
                ? `${t.detail} | 耗时: ${event.durationMs}ms`
                : `耗时: ${event.durationMs}ms`,
            }
          : t
      ),
    }));

    // 若工具触发了后台 Amazon Ads 异步报表同步，精准绑定当前 sessionId 开启监听
    if (
      event.result &&
      typeof event.result === 'object' &&
      (event.result as { adsSyncStatus?: string }).adsSyncStatus === 'syncing'
    ) {
      ctx.onAdsSyncStarted(ctx.sessionId);
    }
  },

  approvals_required: (event, ctx) => {
    ctx.updateRuntime((rt) => ({ ...rt, status: 'waiting_approval' }));
    ctx.updateSession(
      (s) => ({
        ...s,
        pendingApprovalBatch: event.batch,
        messages: s.messages.map((m) =>
          m.id === ctx.assistantMsgId ? { ...m, streaming: false } : m
        ),
        traces: [
          ...s.traces.map((t) =>
            t.status === 'running' ? { ...t, status: 'success' as const } : t
          ),
          {
            id: `tr-appr-${event.batch.resumeToken}`,
            stepIndex: event.stepIndex,
            type: 'approval',
            title: `HITL 批量挂起审批（${event.batch.approvals.length} 项）`,
            detail: event.batch.approvals.map((a) => a.toolName).join(' + '),
            timestamp: Date.now(),
            status: 'paused',
          },
        ],
      }),
      { immediatePersist: true }
    );
    ctx.markUnreadIfBackground();
    setTimeout(
      () => ctx.saveCheckpoint(`批量审批前 (${event.batch.approvals.length} 项)`),
      50
    );
  },

  sandbox_artifact: (event, ctx) => {
    ctx.updateSession((s) => ({ ...s, artifact: event.artifact }));
    if (ctx.isActiveSession()) {
      ctx.onArtifactReady?.();
    }
  },

  session_renamed: (event, ctx) => {
    if (!event.title) return;
    const nextTitle = event.title;
    ctx.updateSession((s) => ({ ...s, title: nextTitle }), { immediatePersist: true });
  },

  text_delta: (event, ctx) => {
    ctx.updateSession((s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === ctx.assistantMsgId ? { ...m, content: m.content + event.delta } : m
      ),
    }));
  },

  token_usage: (event, ctx) => {
    ctx.updateSession((s) => ({ ...s, totalTokens: s.totalTokens + event.tokens }));
  },

  context_compacted: (event, ctx) => {
    const boundaryMsg: HarnessMessage = {
      id: `cmp-mid-${Date.now()}`,
      role: 'assistant',
      createdAt: Date.now(),
      isCompactionBoundary: true,
      content: `[运行中途已自动优化上下文 · ${event.beforeTokens.toLocaleString()} → ${event.afterTokens.toLocaleString()} Tokens]\n${event.summary}`,
    };
    ctx.updateSession((s) => {
      const idx = s.messages.findIndex((m) => m.id === ctx.assistantMsgId);
      const nextMessages =
        idx === -1
          ? [...s.messages, boundaryMsg]
          : [...s.messages.slice(0, idx), boundaryMsg, ...s.messages.slice(idx)];
      return {
        ...s,
        messages: nextMessages,
        totalTokens: event.afterTokens,
        traces: [
          ...s.traces,
          {
            id: `tr-mid-compact-${Date.now()}`,
            stepIndex: event.stepIndex,
            type: 'thought',
            title: '中途自动优化上下文完成',
            detail: `上下文已从 ${event.beforeTokens.toLocaleString()} Tokens 压缩至 ${event.afterTokens.toLocaleString()} Tokens，推理循环继续执行。`,
            timestamp: Date.now(),
            status: 'success',
          },
        ],
      };
    });
  },

  guardrail_triggered: (event, ctx) => {
    ctx.updateRuntime((rt) => ({ ...rt, status: 'halted_guardrail' }));
    ctx.updateSession(
      (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === ctx.assistantMsgId ? { ...m, streaming: false } : m
        ),
        traces: [
          ...s.traces.map((t) =>
            t.status === 'running' ? { ...t, status: 'warning' as const } : t
          ),
          {
            id: `tr-guard-${Date.now()}`,
            stepIndex: s.traces.length + 1,
            type: 'guardrail',
            title: `护栏熔断 [${event.code}]`,
            detail: event.reason,
            timestamp: Date.now(),
            status: 'error',
          },
        ],
      }),
      { immediatePersist: true }
    );
    ctx.markUnreadIfBackground();
  },

  run_completed: (event, ctx) => {
    ctx.updateRuntime((rt) => ({
      ...rt,
      status: rt.status === 'halted_guardrail' ? rt.status : 'completed',
    }));
    ctx.updateSession(
      (s) => ({
        ...s,
        pendingApprovalBatch: null,
        messages: s.messages.map((m) =>
          m.id === ctx.assistantMsgId
            ? {
                ...m,
                streaming: false,
                interrupted: false,
                followups:
                  event.followups && event.followups.length > 0 ? event.followups : m.followups,
              }
            : m
        ),
        traces: [
          ...s.traces.map((t) =>
            t.status === 'running' ? { ...t, status: 'success' as const } : t
          ),
          {
            id: `tr-done-${Date.now()}`,
            stepIndex: s.traces.length + 1,
            type: 'final_answer',
            title: '执行环收敛完成',
            detail: `本轮消耗 ${event.totalTokens} Tokens`,
            timestamp: Date.now(),
            status: 'success',
          },
        ],
      }),
      { immediatePersist: true }
    );
    ctx.markUnreadIfBackground();
    setTimeout(() => ctx.saveCheckpoint(ctx.checkpointLabel ?? '任务完成快照'), 60);
  },

  error: (event, ctx) => {
    ctx.updateRuntime((rt) => ({ ...rt, status: 'error' }));
    ctx.updateSession(
      (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === ctx.assistantMsgId
            ? {
                ...m,
                streaming: false,
                isError: true,
                content: m.content ? `${m.content}\n\n❌ ${event.message}` : `❌ ${event.message}`,
              }
            : m
        ),
        traces: s.traces.map((t) =>
          t.status === 'running' ? { ...t, status: 'error' as const } : t
        ),
      }),
      { immediatePersist: true }
    );
    ctx.markUnreadIfBackground();
  },
};

/** 统一分发单条 SSE 事件 */
export function dispatchStreamEvent(event: HarnessStreamEvent, ctx: StreamEventDispatchContext) {
  const handler = STREAM_EVENT_HANDLERS[event.type] as
    | ((ev: HarnessStreamEvent, c: StreamEventDispatchContext) => void)
    | undefined;
  handler?.(event, ctx);
}
