'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { notifyUnauthorized } from '@/hooks/useAuth';
import {
  ApprovalDecisionItem,
  HarnessMessage,
  HarnessRequestPayload,
  HarnessRunStatus,
  HarnessStreamEvent,
  SandboxArtifact,
} from '@/lib/harness/protocol';
import {
  applyInterruptedStateToSession,
  buildEffectiveLlmHistory,
  collectUnfinishedUserPrompts,
  createEmptySession,
  finalizeSteeredMessages,
  isBusyStatus,
} from './recovery';
import { saveLastSessionFirstModelId, syncSessionIdToUrl } from './storage';
import { dispatchStreamEvent } from './stream-reducer';
import {
  AbortReason,
  DEFAULT_RUNTIME,
  HarnessSessionRecord,
  ModelProfile,
  SessionRuntime,
} from './types';

/**
 * Harness 执行调度器 Hook：
 * 负责多会话并发 SSE 执行、离开/强关拦截护栏、排队自动出队、Steer 中断引导、停止生成、智能重试与上下文压缩。
 */
export function useHarnessExecutor({
  userId,
  sessions,
  sessionsRef,
  latestSessionMapRef,
  activeSessionIdRef,
  activeModelRef,
  setActiveSessionId,
  setSessionsDirect,
  updateSessionById,
  saveCheckpointForSession,
  clearPersistTimer,
  resolveModelForSession,
  markUnreadIfBackground,
  onArtifactReady,
  onAdsSyncStarted,
}: {
  userId: string | null;
  sessions: HarnessSessionRecord[];
  sessionsRef: React.RefObject<HarnessSessionRecord[]>;
  latestSessionMapRef: React.RefObject<Map<string, HarnessSessionRecord>>;
  activeSessionIdRef: React.RefObject<string | null>;
  activeModelRef: React.RefObject<ModelProfile>;
  setActiveSessionId: (id: string | null) => void;
  setSessionsDirect: (
    next:
      | HarnessSessionRecord[]
      | ((prev: HarnessSessionRecord[]) => HarnessSessionRecord[])
  ) => void;
  updateSessionById: (
    sessionId: string,
    updater: (prev: HarnessSessionRecord) => HarnessSessionRecord,
    opts?: { immediatePersist?: boolean; skipPersist?: boolean; bumpToTop?: boolean }
  ) => void;
  saveCheckpointForSession: (sessionId: string, label: string) => void;
  clearPersistTimer: (sessionId: string) => void;
  resolveModelForSession: (sessionId: string) => ModelProfile;
  markUnreadIfBackground: (sessionId: string) => void;
  onArtifactReady?: () => void;
  onAdsSyncStarted: (sessionId: string) => void;
}) {
  const [runtimeBySession, setRuntimeBySession] = useState<Record<string, SessionRuntime>>({});

  /** 运行态镜像 Ref，供同步事件回调检查任意会话是否 busy */
  const runtimeBySessionRef = useRef<Record<string, SessionRuntime>>(runtimeBySession);
  /** 按 sessionId 隔离的活动请求 AbortController，切会话不中止，仅针对指定会话精准中止 */
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  /** 按单次 AbortController 实例绑定中断原因，彻底避免 Steer 新旧请求互相覆盖 */
  const abortReasonsRef = useRef<WeakMap<AbortController, AbortReason>>(new WeakMap());
  /** 记录每个正在运行的会话对应的当前流式助手消息 ID（用于手动停止与 pagehide 精准标记中断） */
  const activeRunMsgIdRef = useRef<Map<string, string>>(new Map());
  /** 正在执行自动出队的会话锁，防止 React 重渲染导致同一条排队消息被重复派发 */
  const dequeuingSessionsRef = useRef<Set<string>>(new Set());
  /** 独立维护的自动出队定时器表（脱离 useEffect cleanup，避免队列长度变化时误取消出队） */
  const dequeueTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    runtimeBySessionRef.current = runtimeBySession;
  }, [runtimeBySession]);

  const runningSessionIds = useMemo(() => {
    const ids: string[] = [];
    for (const [sid, rt] of Object.entries(runtimeBySession)) {
      if (isBusyStatus(rt.status) || rt.isCompacting) {
        ids.push(sid);
      }
    }
    return ids;
  }, [runtimeBySession]);

  const updateRuntimeById = useCallback(
    (sessionId: string, updater: (prev: SessionRuntime) => SessionRuntime) => {
      setRuntimeBySession((prev) => {
        const base =
          prev[sessionId] ??
          ({
            status: latestSessionMapRef.current.get(sessionId)?.pendingApprovalBatch
              ? 'waiting_approval'
              : 'idle',
            isCompacting: false,
            queuedPrompts: [],
          } satisfies SessionRuntime);
        const nextRt = updater(base);
        const nextMap = { ...prev, [sessionId]: nextRt };
        runtimeBySessionRef.current = nextMap;
        return nextMap;
      });
    },
    [latestSessionMapRef]
  );

  const initRuntimes = useCallback((initial: Record<string, SessionRuntime>) => {
    runtimeBySessionRef.current = initial;
    setRuntimeBySession(initial);
  }, []);

  const abortSessionRun = useCallback((sessionId: string, reason: AbortReason): string | undefined => {
    const controller = abortControllersRef.current.get(sessionId);
    const abortedMsgId = activeRunMsgIdRef.current.get(sessionId);
    if (!controller) return abortedMsgId;
    abortReasonsRef.current.set(controller, reason);
    controller.abort();
    abortControllersRef.current.delete(sessionId);
    activeRunMsgIdRef.current.delete(sessionId);
    return abortedMsgId;
  }, []);

  const abortAllRuns = useCallback((reason: AbortReason) => {
    for (const [, controller] of abortControllersRef.current.entries()) {
      abortReasonsRef.current.set(controller, reason);
      controller.abort();
    }
    abortControllersRef.current.clear();
    activeRunMsgIdRef.current.clear();
  }, []);

  const clearSessionRuntime = useCallback(
    (sessionId: string) => {
      abortSessionRun(sessionId, 'delete');
      const dqTimer = dequeueTimersRef.current.get(sessionId);
      if (dqTimer !== undefined) {
        window.clearTimeout(dqTimer);
        dequeueTimersRef.current.delete(sessionId);
      }
      dequeuingSessionsRef.current.delete(sessionId);
      setRuntimeBySession((prev) => {
        if (!(sessionId in prev)) return prev;
        const next = { ...prev };
        delete next[sessionId];
        runtimeBySessionRef.current = next;
        return next;
      });
    },
    [abortSessionRun]
  );

  const resetExecutor = useCallback(() => {
    abortAllRuns('logout');
    for (const timer of dequeueTimersRef.current.values()) window.clearTimeout(timer);
    dequeueTimersRef.current.clear();
    dequeuingSessionsRef.current.clear();
    runtimeBySessionRef.current = {};
    setRuntimeBySession({});
  }, [abortAllRuns]);

  const buildPayloadConfigForSession = useCallback(
    (sessionId: string) => {
      const m = resolveModelForSession(sessionId);
      return {
        modelId: m.id,
        mode: m.mode,
        maxSteps: m.maxSteps,
        tokenBudget: m.tokenBudget,
      };
    },
    [resolveModelForSession]
  );

  // 护栏 1：任意会话正在处理中时，关闭/刷新标签页弹出浏览器原生确认框拦截
  const hasAnyRunningSession = runningSessionIds.length > 0;
  useEffect(() => {
    if (!hasAnyRunningSession) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasAnyRunningSession]);

  // 护栏 2：用户强行关闭/刷新页面时，将运行中会话标为已中断并 keepalive 落盘 + abort
  useEffect(() => {
    if (!userId) return;
    const handlePageHide = () => {
      const activeIds = Array.from(abortControllersRef.current.keys());
      for (const sid of activeIds) {
        clearPersistTimer(sid);
        const current =
          latestSessionMapRef.current.get(sid) ??
          sessionsRef.current.find((s) => s.id === sid);
        if (current && current.messages.length > 0) {
          const msgId = activeRunMsgIdRef.current.get(sid);
          const interruptedSession = applyInterruptedStateToSession(
            current,
            '页面已关闭或刷新，本次推理在完成前被中断',
            msgId
          );
          latestSessionMapRef.current.set(sid, interruptedSession);
          try {
            void fetch('/api/sessions', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(interruptedSession),
              keepalive: true,
            }).catch(() => {});
          } catch {
            // ignore
          }
        }
        abortSessionRun(sid, 'unload');
      }
    };

    window.addEventListener('pagehide', handlePageHide);
    return () => window.removeEventListener('pagehide', handlePageHide);
  }, [userId, abortSessionRun, clearPersistTimer, latestSessionMapRef, sessionsRef]);

  // 卸载清理（先拷贝 Ref 至局部变量，严格满足 react-hooks/exhaustive-deps）
  useEffect(() => {
    const dqTimers = dequeueTimersRef.current;
    const dqSet = dequeuingSessionsRef.current;
    return () => {
      for (const timer of dqTimers.values()) window.clearTimeout(timer);
      dqTimers.clear();
      dqSet.clear();
      abortAllRuns('unload');
    };
  }, [abortAllRuns]);

  /**
   * 核心 SSE 请求执行器（按 sessionId 隔离）：
   * 1. 创建专属 AbortController 并追加一条 streaming=true 的助手占位消息（立即落盘，用于强退自愈）
   * 2. POST /api/harness 并逐块解析 `data: {...}\n\n` SSE 事件，交由 stream-reducer 分发
   * 3. 若流提前 EOF 且未收到终结事件，自动转为中断态防止界面永久卡死在 running
   */
  const executeRequestForSession = useCallback(
    async (
      sessionId: string,
      reqBody: HarnessRequestPayload,
      opts?: { initialStatus?: HarnessRunStatus; checkpointLabel?: string }
    ) => {
      const controller = new AbortController();
      abortControllersRef.current.set(sessionId, controller);

      const assistantMsgId = `asst-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      activeRunMsgIdRef.current.set(sessionId, assistantMsgId);

      updateRuntimeById(sessionId, (rt) => ({
        ...rt,
        status: opts?.initialStatus ?? 'running',
      }));

      updateSessionById(
        sessionId,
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
          updateRuntimeById(sessionId, (rt) => ({ ...rt, status: 'idle' }));
          updateSessionById(
            sessionId,
            (s) => ({ ...s, messages: s.messages.filter((m) => m.id !== assistantMsgId) }),
            { skipPersist: true }
          );
          notifyUnauthorized();
          return;
        }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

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
            dispatchStreamEvent(event, {
              sessionId,
              assistantMsgId,
              checkpointLabel: opts?.checkpointLabel,
              isActiveSession: () => activeSessionIdRef.current === sessionId,
              updateSession: (updater, updateOpts) =>
                updateSessionById(sessionId, updater, updateOpts),
              updateRuntime: (updater) => updateRuntimeById(sessionId, updater),
              markUnreadIfBackground: () => markUnreadIfBackground(sessionId),
              saveCheckpoint: (label) => saveCheckpointForSession(sessionId, label),
              onArtifactReady,
              onAdsSyncStarted,
            });
          }
        }

        if (!terminalEventReceived && !controller.signal.aborted) {
          updateRuntimeById(sessionId, (rt) => ({ ...rt, status: 'error' }));
          updateSessionById(
            sessionId,
            (s) =>
              applyInterruptedStateToSession(
                s,
                '服务端连接提前断开，本次推理未完成',
                assistantMsgId
              ),
            { immediatePersist: true }
          );
          markUnreadIfBackground(sessionId);
        }
      } catch (err) {
        const abortReason = abortReasonsRef.current.get(controller);
        if (err instanceof Error && err.name === 'AbortError') {
          if (abortReason === 'steer') {
            updateSessionById(sessionId, (s) => ({
              ...s,
              messages: finalizeSteeredMessages(s.messages, assistantMsgId),
            }));
          }
          return;
        }
        updateRuntimeById(sessionId, (rt) => ({ ...rt, status: 'error' }));
        const msg = err instanceof Error ? err.message : String(err);
        updateSessionById(
          sessionId,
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
        markUnreadIfBackground(sessionId);
      } finally {
        if (abortControllersRef.current.get(sessionId) === controller) {
          abortControllersRef.current.delete(sessionId);
        }
        if (activeRunMsgIdRef.current.get(sessionId) === assistantMsgId) {
          activeRunMsgIdRef.current.delete(sessionId);
        }
      }
    },
    [
      activeSessionIdRef,
      markUnreadIfBackground,
      onAdsSyncStarted,
      onArtifactReady,
      saveCheckpointForSession,
      updateRuntimeById,
      updateSessionById,
    ]
  );

  /**
   * 语义级上下文压缩（手动 /compact、点击 Token 环，或发送新消息达 85% 预算自动触发）：
   * 压缩前自动打一份 Checkpoint 快照，压缩后插入 isCompactionBoundary=true 的分割锚点消息，
   * UI 上方仍完整保留历史供翻阅，但后续发给 LLM 时仅从此边界往后截取。
   */
  const runContextCompactionForSession = useCallback(
    async (
      sessionId: string,
      mode: 'manual' | 'auto' = 'manual'
    ): Promise<HarnessMessage[] | null> => {
      const currentSess =
        latestSessionMapRef.current.get(sessionId) ??
        sessionsRef.current.find((s) => s.id === sessionId);
      if (!currentSess) return null;

      const effectiveMsgs = buildEffectiveLlmHistory(currentSess.messages);
      if (effectiveMsgs.length <= 2) return null;

      saveCheckpointForSession(
        sessionId,
        mode === 'auto' ? '自动优化上下文前快照' : '优化上下文前快照 (/compact)'
      );
      updateRuntimeById(sessionId, (rt) => ({ ...rt, isCompacting: true, status: 'running' }));

      try {
        const res = await fetch('/api/harness/compact', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: effectiveMsgs,
            config: buildPayloadConfigForSession(sessionId),
          }),
        });
        if (res.status === 401) {
          notifyUnauthorized();
          return null;
        }
        const json = (await res.json()) as {
          ok?: boolean;
          summary?: string;
          compactedTokens?: number;
          error?: string;
        };
        if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);

        const latestSess = latestSessionMapRef.current.get(sessionId) ?? currentSess;
        const afterTokens =
          json.compactedTokens ?? Math.max(300, Math.round(latestSess.totalTokens * 0.2));
        const boundaryMsg: HarnessMessage = {
          id: `cmp-${Date.now()}`,
          role: 'assistant',
          createdAt: Date.now(),
          isCompactionBoundary: true,
          content: `[${mode === 'auto' ? '已自动优化上下文' : '上下文语义优化锚点'}]\n${json.summary}`,
        };

        updateSessionById(
          sessionId,
          (s) => ({
            ...s,
            messages: [...s.messages, boundaryMsg],
            totalTokens: afterTokens,
            pendingApprovalBatch: null,
            traces: [
              ...s.traces,
              {
                id: `tr-compact-${Date.now()}`,
                stepIndex: s.traces.length + 1,
                type: 'thought',
                title:
                  mode === 'auto'
                    ? '上下文达预算阈值，已自动语义压缩'
                    : '手动触发上下文语义优化',
                detail: `Token 水位已回落至 ${afterTokens.toLocaleString()}，后续对话基于精简锚点继续。`,
                timestamp: Date.now(),
                status: 'success',
              },
            ],
          }),
          { immediatePersist: true }
        );
        if (mode === 'manual') {
          updateRuntimeById(sessionId, (rt) => ({ ...rt, status: 'completed' }));
        }
        return [boundaryMsg];
      } catch {
        if (mode === 'manual') {
          updateRuntimeById(sessionId, (rt) => ({ ...rt, status: 'error' }));
        }
        return null;
      } finally {
        updateRuntimeById(sessionId, (rt) => ({ ...rt, isCompacting: false }));
      }
    },
    [
      buildPayloadConfigForSession,
      latestSessionMapRef,
      saveCheckpointForSession,
      sessionsRef,
      updateRuntimeById,
      updateSessionById,
    ]
  );

  /**
   * 向指定会话真正派发一条用户指令：
   * - 若尚未创建会话（空白欢迎页首次提问），即时生成新会话并同步 URL；
   * - 若 Token 水位 >= 85% 且非 Steer 引导，先自动完成语义压缩；
   * - 将会话置顶（bumpToTop: true）后调用 executeRequestForSession 发起 SSE。
   */
  const dispatchPromptForSession = useCallback(
    (
      targetSessionId: string | null,
      trimmed: string,
      isSteer = false,
      abortedAssistantMsgId?: string
    ) => {
      void (async () => {
        let sessionId = targetSessionId;
        let currentMessages: HarnessMessage[] = [];
        let currentTotalTokens = 0;

        if (!sessionId) {
          const firstModelId = activeModelRef.current.id;
          saveLastSessionFirstModelId(userId, firstModelId);
          const fresh: HarnessSessionRecord = {
            ...createEmptySession(firstModelId),
            title: trimmed.slice(0, 18),
          };
          sessionId = fresh.id;
          latestSessionMapRef.current.set(fresh.id, fresh);
          setSessionsDirect((prev) => [fresh, ...prev]);
          setActiveSessionId(fresh.id);
          syncSessionIdToUrl(fresh.id);
        } else {
          const existing =
            latestSessionMapRef.current.get(sessionId) ??
            sessionsRef.current.find((s) => s.id === sessionId);
          if (!existing) return;
          currentMessages = isSteer
            ? finalizeSteeredMessages(existing.messages, abortedAssistantMsgId)
            : existing.messages;
          currentTotalTokens = existing.totalTokens;
        }

        const unfinishedPrompts = isSteer ? collectUnfinishedUserPrompts(currentMessages) : [];

        updateSessionById(sessionId, (s) => ({ ...s, pendingApprovalBatch: null }));
        let effectiveHistory = buildEffectiveLlmHistory(currentMessages);

        const modelForSession = resolveModelForSession(sessionId);
        const budget = Math.max(1, modelForSession.tokenBudget);
        const shouldAutoCompact =
          !isSteer && currentTotalTokens >= budget * 0.85 && effectiveHistory.length > 2;

        if (shouldAutoCompact) {
          const compacted = await runContextCompactionForSession(sessionId, 'auto');
          if (compacted) effectiveHistory = compacted;
        }

        const userMsg: HarnessMessage = {
          id: `usr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          role: 'user',
          content: trimmed,
          createdAt: Date.now(),
          ...(isSteer && unfinishedPrompts.length > 0 ? { isSteer: true } : {}),
        };

        updateSessionById(
          sessionId,
          (s) => {
            const baseMessages = isSteer
              ? finalizeSteeredMessages(s.messages, abortedAssistantMsgId)
              : s.messages;
            const baseTraces = isSteer
              ? s.traces.map((t) => (t.status === 'running' ? { ...t, status: 'warning' as const } : t))
              : s.traces;

            return {
              ...s,
              messages: [...baseMessages, userMsg],
              traces: isSteer
                ? [
                    ...baseTraces,
                    {
                      id: `tr-steer-${Date.now()}`,
                      stepIndex: baseTraces.length + 1,
                      type: 'thought',
                      title:
                        unfinishedPrompts.length > 0
                          ? `用户触发合并引导（保留 ${unfinishedPrompts.length} 条未完成请求）`
                          : '用户触发即时引导（Steering）',
                      detail:
                        unfinishedPrompts.length > 0
                          ? `已合并未完成请求「${unfinishedPrompts.join(' / ')}」与新引导：${trimmed}`
                          : `已中止上轮等待并立即切入新指令：${trimmed}`,
                      timestamp: Date.now(),
                      status: 'warning',
                    },
                  ]
                : baseTraces,
            };
          },
          { immediatePersist: true, bumpToTop: true }
        );

        await executeRequestForSession(
          sessionId,
          {
            prompt: trimmed,
            history: effectiveHistory,
            ...(unfinishedPrompts.length > 0
              ? { steerContext: { unfinishedPrompts } }
              : {}),
            config: buildPayloadConfigForSession(sessionId),
          },
          { checkpointLabel: trimmed.slice(0, 18) }
        );
      })();
    },
    [
      activeModelRef,
      buildPayloadConfigForSession,
      executeRequestForSession,
      latestSessionMapRef,
      resolveModelForSession,
      runContextCompactionForSession,
      sessionsRef,
      setActiveSessionId,
      setSessionsDirect,
      updateSessionById,
      userId,
    ]
  );

  // 任意会话收敛完成且队列不为空时，独立自动出队执行下一条排队消息
  useEffect(() => {
    for (const [sid, rt] of Object.entries(runtimeBySession)) {
      if (
        (rt.status === 'completed' || rt.status === 'halted_guardrail') &&
        !rt.isCompacting &&
        rt.queuedPrompts.length > 0 &&
        !dequeuingSessionsRef.current.has(sid)
      ) {
        const sess =
          latestSessionMapRef.current.get(sid) ??
          sessionsRef.current.find((s) => s.id === sid);
        if (!sess || sess.pendingApprovalBatch) continue;

        const [nextPrompt, ...rest] = rt.queuedPrompts;
        dequeuingSessionsRef.current.add(sid);
        updateRuntimeById(sid, (prev) => ({ ...prev, queuedPrompts: rest }));

        const timer = window.setTimeout(() => {
          dequeueTimersRef.current.delete(sid);
          dequeuingSessionsRef.current.delete(sid);
          dispatchPromptForSession(sid, nextPrompt, false);
        }, 150);
        dequeueTimersRef.current.set(sid, timer);
      }
    }
  }, [
    runtimeBySession,
    sessions,
    dispatchPromptForSession,
    latestSessionMapRef,
    sessionsRef,
    updateRuntimeById,
  ]);

  /**
   * 统一发送入口（仅作用于当前活跃会话，完全不影响后台运行的其他会话）：
   * - `/compact`：触发手动上下文优化
   * - 当前会话空闲：直接派发执行
   * - 当前会话忙碌 + Enter：优雅进入该会话的待发队列（Queue），本轮收敛后自动出队
   * - 当前会话忙碌 + Cmd/Ctrl+Enter（steerNow=true）：中止当前轮并立即切入新指令（Steering）
   */
  const sendPrompt = useCallback(
    (text: string, opts?: { steerNow?: boolean }) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const sid = activeSessionIdRef.current;

      if (trimmed.toLowerCase() === '/compact') {
        if (sid) {
          const rt = runtimeBySessionRef.current[sid] ?? DEFAULT_RUNTIME;
          if (!isBusyStatus(rt.status) && !rt.isCompacting) {
            void runContextCompactionForSession(sid, 'manual');
          }
        }
        return;
      }

      if (sid) {
        const rt = runtimeBySessionRef.current[sid] ?? DEFAULT_RUNTIME;
        if (isBusyStatus(rt.status)) {
          if (opts?.steerNow) {
            const abortedMsgId = abortSessionRun(sid, 'steer');
            dispatchPromptForSession(sid, trimmed, true, abortedMsgId);
          } else {
            updateRuntimeById(sid, (prev) => ({
              ...prev,
              queuedPrompts: [...prev.queuedPrompts, trimmed],
            }));
          }
          return;
        }
      }

      dispatchPromptForSession(sid, trimmed, false);
    },
    [
      abortSessionRun,
      activeSessionIdRef,
      dispatchPromptForSession,
      runContextCompactionForSession,
      updateRuntimeById,
    ]
  );

  /** 手动停止当前会话正在进行的生成（压缩期间不可停止；停止后保留已有工具卡片并支持一键重试） */
  const stopCurrentRun = useCallback(() => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    const rt = runtimeBySessionRef.current[sid];
    if (!rt || !isBusyStatus(rt.status) || rt.isCompacting) return;

    const msgId = activeRunMsgIdRef.current.get(sid);
    abortSessionRun(sid, 'manual_stop');
    updateRuntimeById(sid, (prev) => ({ ...prev, status: 'idle' }));
    updateSessionById(
      sid,
      (s) => applyInterruptedStateToSession(s, '已手动停止本次推理', msgId),
      { immediatePersist: true }
    );
  }, [abortSessionRun, activeSessionIdRef, updateRuntimeById, updateSessionById]);

  /**
   * 智能重试中断/报错的助手消息（双分支策略）：
   * - 分支 A（已有 completed 工具调用）：保留已渲染的业务卡片与工具结果缓存，清除中断/报错标记后直接续跑 Step 2 结论，避免重复拉取亚马逊接口；
   * - 分支 B（尚无已完成工具）：删除该条残缺/报错消息，保留原用户消息不重复追加，原样重跑上一条用户指令。
   */
  const retryMessage = useCallback(
    (messageId: string) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      const rt = runtimeBySessionRef.current[sid] ?? DEFAULT_RUNTIME;
      if (isBusyStatus(rt.status) || rt.isCompacting) return;

      const currentSess =
        latestSessionMapRef.current.get(sid) ??
        sessionsRef.current.find((s) => s.id === sid);
      if (!currentSess) return;

      const msgIdx = currentSess.messages.findIndex((m) => m.id === messageId);
      if (msgIdx === -1) return;
      const targetMsg = currentSess.messages[msgIdx];
      if (targetMsg.role !== 'assistant') return;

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
        const keptMessages = [...currentSess.messages.slice(0, msgIdx), cleanedTarget];
        const continuationPrompt =
          '上一轮在工具数据拉取完成后被中断，请直接基于上述历史中已获取的工具数据缓存继续分析并给出最终结论，无需重复调用已完成的只读工具。';

        updateSessionById(
          sid,
          (s) => ({
            ...s,
            pendingApprovalBatch: null,
            messages: keptMessages,
            traces: [
              ...s.traces,
              {
                id: `tr-retry-${Date.now()}`,
                stepIndex: s.traces.length + 1,
                type: 'thought',
                title: '基于已获取数据续跑推理（重试）',
                detail: `已保留 ${completedTools.length} 项已完成工具结果，直接继续汇总结论`,
                timestamp: Date.now(),
                status: 'running',
              },
            ],
          }),
          { immediatePersist: true, bumpToTop: true }
        );

        void executeRequestForSession(
          sid,
          {
            prompt: continuationPrompt,
            history: buildEffectiveLlmHistory(keptMessages),
            config: buildPayloadConfigForSession(sid),
          },
          { checkpointLabel: '续跑分析结论' }
        );
        return;
      }

      const prevMsg = msgIdx > 0 ? currentSess.messages[msgIdx - 1] : null;
      const messagesWithoutBroken = currentSess.messages.slice(0, msgIdx);
      const hasPrevUser = prevMsg?.role === 'user' && prevMsg.content.trim().length > 0;
      const promptToRun = hasPrevUser
        ? prevMsg.content
        : '上次分析或任务在执行途中被意外中断，请基于已有上下文继续完成并给出最终结论。';
      const historyForLlm = hasPrevUser
        ? buildEffectiveLlmHistory(currentSess.messages.slice(0, msgIdx - 1))
        : buildEffectiveLlmHistory(messagesWithoutBroken);

      updateSessionById(
        sid,
        (s) => ({
          ...s,
          pendingApprovalBatch: null,
          messages: messagesWithoutBroken,
          traces: [
            ...s.traces,
            {
              id: `tr-retry-${Date.now()}`,
              stepIndex: s.traces.length + 1,
              type: 'thought',
              title: '重新发起推理（重试）',
              detail: hasPrevUser
                ? `重新执行指令：${prevMsg.content.slice(0, 60)}`
                : '继续完成上次中断的任务',
              timestamp: Date.now(),
              status: 'running',
            },
          ],
        }),
        { immediatePersist: true, bumpToTop: true }
      );

      void executeRequestForSession(
        sid,
        {
          prompt: promptToRun,
          history: historyForLlm,
          config: buildPayloadConfigForSession(sid),
        },
        { checkpointLabel: `重试：${promptToRun.slice(0, 14)}` }
      );
    },
    [
      activeSessionIdRef,
      buildPayloadConfigForSession,
      executeRequestForSession,
      latestSessionMapRef,
      sessionsRef,
      updateSessionById,
    ]
  );

  /** 从当前会话的待发队列中移除指定索引的消息 */
  const removeQueuedPrompt = useCallback(
    (index: number) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      updateRuntimeById(sid, (rt) => ({
        ...rt,
        queuedPrompts: rt.queuedPrompts.filter((_, i) => i !== index),
      }));
    },
    [activeSessionIdRef, updateRuntimeById]
  );

  /** 将队列中某条消息提前取出，立刻中止当前生成并作为即时引导（Steering）发出 */
  const steerQueuedPrompt = useCallback(
    (index: number) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      const target = runtimeBySessionRef.current[sid]?.queuedPrompts[index];
      if (!target) return;
      updateRuntimeById(sid, (prev) => ({
        ...prev,
        queuedPrompts: prev.queuedPrompts.filter((_, i) => i !== index),
      }));
      const abortedMsgId = abortSessionRun(sid, 'steer');
      dispatchPromptForSession(sid, target, true, abortedMsgId);
    },
    [abortSessionRun, activeSessionIdRef, dispatchPromptForSession, updateRuntimeById]
  );

  /** 提交人类批量 HITL 审批决策，携带 resumeToken 断点续传恢复后端 Agent 控制环 */
  const submitApprovalBatch = useCallback(
    (decisions: ApprovalDecisionItem[]) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      const currentSess =
        latestSessionMapRef.current.get(sid) ??
        sessionsRef.current.find((s) => s.id === sid);
      const currentBatch = currentSess?.pendingApprovalBatch;
      if (!currentBatch || !currentSess) return;

      updateSessionById(sid, (s) => ({ ...s, pendingApprovalBatch: null }), { bumpToTop: true });
      const approvedCount = decisions.filter((d) => d.approved).length;
      void executeRequestForSession(
        sid,
        {
          history: buildEffectiveLlmHistory(currentSess.messages),
          approvalBatch: { resumeToken: currentBatch.resumeToken, decisions },
          config: buildPayloadConfigForSession(sid),
        },
        { checkpointLabel: `HITL 批量审批 (${approvedCount}/${decisions.length} 批准)` }
      );
    },
    [
      activeSessionIdRef,
      buildPayloadConfigForSession,
      executeRequestForSession,
      latestSessionMapRef,
      sessionsRef,
      updateSessionById,
    ]
  );

  /** 接收隔离沙盒探针捕获的 Runtime Error，自动回传 Harness 触发 Self-Healing 自愈修复轮次 */
  const reportSandboxError = useCallback(
    (brokenArtifact: SandboxArtifact, errorMessage: string) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      const currentSess =
        latestSessionMapRef.current.get(sid) ??
        sessionsRef.current.find((s) => s.id === sid);
      if (!currentSess) return;

      updateSessionById(sid, (s) => ({
        ...s,
        traces: [
          ...s.traces,
          {
            id: `tr-sbxerr-${Date.now()}`,
            stepIndex: s.traces.length + 1,
            type: 'sandbox_error',
            title: '沙盒探针捕获 Runtime Error',
            detail: `${errorMessage} -> 自动回传 Harness 触发 Self-Healing`,
            timestamp: Date.now(),
            status: 'warning',
          },
        ],
      }));

      void executeRequestForSession(
        sid,
        {
          history: currentSess.messages,
          sandboxErrorReport: {
            artifactId: brokenArtifact.id,
            code: brokenArtifact.code,
            errorMessage,
            healAttempts: brokenArtifact.healAttempts + 1,
          },
          config: buildPayloadConfigForSession(sid),
        },
        {
          initialStatus: 'self_healing',
          checkpointLabel: `沙盒自愈 v${brokenArtifact.version + 1}`,
        }
      );
    },
    [
      activeSessionIdRef,
      buildPayloadConfigForSession,
      executeRequestForSession,
      latestSessionMapRef,
      sessionsRef,
      updateSessionById,
    ]
  );

  const isSessionRunningLive = useCallback((sessionId: string) => {
    return abortControllersRef.current.has(sessionId);
  }, []);

  return {
    runtimeBySession,
    runningSessionIds,
    updateRuntimeById,
    initRuntimes,
    abortSessionRun,
    clearSessionRuntime,
    resetExecutor,
    isSessionRunningLive,
    sendPrompt,
    stopCurrentRun,
    retryMessage,
    removeQueuedPrompt,
    steerQueuedPrompt,
    submitApprovalBatch,
    reportSandboxError,
  };
}
