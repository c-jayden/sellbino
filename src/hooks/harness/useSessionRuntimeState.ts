'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyInterruptedStateToSession, isBusyStatus } from './recovery';
import { type AbortReason, type HarnessSessionRecord, type SessionRuntime } from './types';

interface UseSessionRuntimeStateOptions {
  userId: string | null;
  sessionsRef: React.RefObject<HarnessSessionRecord[]>;
  latestSessionMapRef: React.RefObject<Map<string, HarnessSessionRecord>>;
  clearPersistTimer: (sessionId: string) => void;
}

/**
 * 管理多会话并发运行态、AbortController 映射、排队定时器与页面离开/强关护栏。
 */
export function useSessionRuntimeState({
  userId,
  sessionsRef,
  latestSessionMapRef,
  clearPersistTimer,
}: UseSessionRuntimeStateOptions) {
  const [runtimeBySession, setRuntimeBySession] = useState<Record<string, SessionRuntime>>({});

  // runtimeBySessionRef 与 state 同步镜像，保证高频连续调用（如连发指令/立即 Steer）读到最新值
  const runtimeBySessionRef = useRef<Record<string, SessionRuntime>>(runtimeBySession);
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  // 用 WeakMap 按 AbortController 实例记录中止原因，请求结束后随 GC 自动回收，避免内存泄漏
  const abortReasonsRef = useRef<WeakMap<AbortController, AbortReason>>(new WeakMap());
  const activeRunMsgIdRef = useRef<Map<string, string>>(new Map());
  const dequeuingSessionsRef = useRef<Set<string>>(new Set());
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

  /** 原子更新单个会话的运行态并同步刷新 ref 镜像，防止同一 tick 内的后续读取拿到旧快照 */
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

  /** 中止指定会话正在进行的 SSE 流，并记录中止原因供 stream-client 决定是否标记中断态 */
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

  const isSessionRunningLive = useCallback((sessionId: string) => {
    return abortControllersRef.current.has(sessionId);
  }, []);

  // 护栏 1：任意会话正在处理中时，关闭/刷新标签页弹出浏览器原生确认框拦截
  const hasAnyRunningSession = runningSessionIds.length > 0;
  useEffect(() => {
    if (!hasAnyRunningSession) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Chrome/Safari 要求对 returnValue 赋空串才会弹出原生离开确认框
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
            // keepalive: true 允许标签页关闭/刷新后由浏览器在后台继续把中断快照送达服务端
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

  // 卸载清理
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

  return {
    runtimeBySession,
    runtimeBySessionRef,
    runningSessionIds,
    abortControllersRef,
    abortReasonsRef,
    activeRunMsgIdRef,
    dequeuingSessionsRef,
    dequeueTimersRef,
    updateRuntimeById,
    initRuntimes,
    abortSessionRun,
    clearSessionRuntime,
    resetExecutor,
    isSessionRunningLive,
  };
}
