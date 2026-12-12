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
  onAdsSyncStarted: (sessionId: string, reportScope: string) => void;
}

type StreamEventHandler<T extends HarnessStreamEvent['type']> = (
  event: Extract<HarnessStreamEvent, { type: T }>,
  ctx: StreamEventDispatchContext
) => void;

type StreamEventHandlerMap = {
  [K in HarnessStreamEvent['type']]?: StreamEventHandler<K>;
};

const STREAM_EVENT_HANDLERS: StreamEventHandlerMap = {
  /** 模型进入新一步规划：在右侧执行轨迹追加一条 running 状态的思考节点 */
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

  /** 工具开始调用：向当前助手消息追加 pending 工具卡片，并在轨迹中记录入参与权限等级 */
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

  /** 工具执行返回：将对应卡片更新为 completed 并写入业务数据与耗时；若触发异步报表同步则启动后台监听 */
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

    const sync = event.result as { adsSyncStatus?: string; reportScope?: string } | null;
    if (sync?.adsSyncStatus === 'syncing' && typeof sync.reportScope === 'string' && sync.reportScope) {
      ctx.onAdsSyncStarted(ctx.sessionId, sync.reportScope);
    }
  },

  /** 命中高危写工具：挂起运行态为 waiting_approval、保存批量审批载荷、打审批前快照并在后台点亮未读 */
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
            title: `已发起 ${event.batch.approvals.length} 项审批`,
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

  /** 隔离沙盒产出物更新：仅当用户正在查看该会话时自动展开右侧沙盒面板 */
  sandbox_artifact: (event, ctx) => {
    ctx.updateSession((s) => ({ ...s, artifact: event.artifact }));
    if (ctx.isActiveSession()) {
      ctx.onArtifactReady?.();
    }
  },

  /** 模型调用 rename_current_session：精准更新原会话标题并立即落盘 */
  session_renamed: (event, ctx) => {
    if (!event.title) return;
    const nextTitle = event.title;
    ctx.updateSession((s) => ({ ...s, title: nextTitle }), { immediatePersist: true });
  },

  /** 流式文本增量：向当前助手消息末尾拼接正文 */
  text_delta: (event, ctx) => {
    ctx.updateSession((s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === ctx.assistantMsgId ? { ...m, content: m.content + event.delta } : m
      ),
    }));
  },

  /** 任务用量取服务端累计值；会话统计只加本次增量，不能把两者当作上下文长度。 */
  token_usage: (event, ctx) => {
    ctx.updateSession((s) => ({
      ...s,
      totalTokens: s.totalTokens + event.tokens,
      messages: s.messages.map(m =>
        m.id === ctx.assistantMsgId && event.tokenBudget
          ? { ...m, runUsage: { used: event.totalTokens, budget: event.tokenBudget } }
          : m
      ),
    }));
  },

  /** 摘要只替换旧历史，边界放在本次请求之前，后续追问仍可看到原问题。 */
  context_compacted: (event, ctx) => {
    const boundaryMsg: HarnessMessage = {
      id: `cmp-mid-${Date.now()}`,
      role: 'assistant',
      createdAt: Date.now(),
      isCompactionBoundary: true,
      content: `[运行中途已自动优化上下文 · ${event.beforeTokens.toLocaleString()} → ${event.afterTokens.toLocaleString()} Tokens]\n${event.summary}`,
    };
    ctx.updateSession((s) => {
      const assistant = s.messages.findIndex((m) => m.id === ctx.assistantMsgId);
      if (assistant < 0) return s;
      const user = s.messages.slice(0, assistant).findLastIndex((m) => m.role === 'user');
      const idx = user < 0 ? assistant : user;
      const nextMessages = [...s.messages.slice(0, idx), boundaryMsg, ...s.messages.slice(idx)];
      return {
        ...s,
        messages: nextMessages,
        traces: [
          ...s.traces,
          {
            id: `tr-mid-compact-${Date.now()}`,
            stepIndex: event.stepIndex,
            type: 'thought',
            title: '中途自动优化上下文完成',
            detail: `保留的消息约从 ${event.beforeTokens.toLocaleString()} Tokens 减至 ${event.afterTokens.toLocaleString()} Tokens，继续执行。`,
            timestamp: Date.now(),
            status: 'success',
          },
        ],
      };
    });
  },

  /** 触发最大步数/死循环/预算护栏熔断：终止当前流并在轨迹中标红记录原因 */
  guardrail_triggered: (event, ctx) => {
    ctx.updateRuntime((rt) => ({ ...rt, status: 'halted_guardrail' }));
    ctx.updateSession(
      (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === ctx.assistantMsgId
            ? {
                ...m,
                streaming: false,
                ...((event.code === 'TOKEN_BUDGET' || event.code === 'CONTEXT_WINDOW')
                  ? { interrupted: true, interruptedReason: event.reason }
                  : {}),
              }
            : m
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

  /** 执行环收敛完成：清除 streaming/interrupted 标记、写入追问建议、打完成快照并通知后台未读 */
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
            title: '执行完成',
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

  /** 服务端或模型异常：保留已输出部分正文并追加错误提示，支持底部一键重试 */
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
