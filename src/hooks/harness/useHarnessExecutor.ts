'use client';

import { useCallback, useEffect } from 'react';
import type {
  ApprovalDecisionItem,
  HarnessRequestPayload,
  HarnessRunStatus,
  SandboxArtifact,
} from '@/lib/harness/protocol';
import { runSessionContextCompaction } from './compaction-client';
import { buildSandboxSelfHealArtifacts, dispatchHarnessPrompt } from './prompt-dispatch';
import {
  applyInterruptedStateToSession,
  buildEffectiveLlmHistory,
  isBusyStatus,
} from './recovery';
import { buildMessageRetryPlan, createRetryTraceEntry } from './retry-helpers';
import { runHarnessStreamRequest } from './stream-client';
import { DEFAULT_RUNTIME, type HarnessSessionRecord, type ModelProfile } from './types';
import { useSessionRuntimeState } from './useSessionRuntimeState';

interface UseHarnessExecutorOptions {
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
  onAdsSyncStarted: (sessionId: string, reportScope: string) => void;
}

/**
 * Harness 执行调度器 Hook：
 * 组合运行态管理（useSessionRuntimeState）、指令派发（prompt-dispatch）、SSE 流消费（stream-client）
 * 与语义压缩（compaction-client），对外提供多会话并发执行、排队出队、Steer、停止与审批回调。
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
}: UseHarnessExecutorOptions) {
  const {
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
  } = useSessionRuntimeState({
    userId,
    sessionsRef,
    latestSessionMapRef,
    clearPersistTimer,
  });

  const getSessionById = useCallback(
    (sessionId: string) =>
      latestSessionMapRef.current.get(sessionId) ??
      sessionsRef.current.find((s) => s.id === sessionId),
    [latestSessionMapRef, sessionsRef]
  );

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

  /** 发起单次 Harness SSE 执行请求，并在 finally 中仅清理属于当前这次执行的句柄（防并发 Steer 误删新句柄） */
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

      try {
        await runHarnessStreamRequest({
          sessionId,
          reqBody,
          controller,
          assistantMsgId,
          initialStatus: opts?.initialStatus,
          checkpointLabel: opts?.checkpointLabel,
          getAbortReason: () => abortReasonsRef.current.get(controller),
          isActiveSession: () => activeSessionIdRef.current === sessionId,
          updateSession: (updater, updateOpts) =>
            updateSessionById(sessionId, updater, updateOpts),
          updateRuntime: (updater) => updateRuntimeById(sessionId, updater),
          markUnreadIfBackground: () => markUnreadIfBackground(sessionId),
          saveCheckpoint: (label) => saveCheckpointForSession(sessionId, label),
          onArtifactReady,
          onAdsSyncStarted,
        });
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
      abortControllersRef,
      abortReasonsRef,
      activeRunMsgIdRef,
      activeSessionIdRef,
      markUnreadIfBackground,
      onAdsSyncStarted,
      onArtifactReady,
      saveCheckpointForSession,
      updateRuntimeById,
      updateSessionById,
    ]
  );

  const runContextCompactionForSession = useCallback(
    (sessionId: string, mode: 'manual' | 'auto' = 'manual') =>
      runSessionContextCompaction({
        sessionId,
        mode,
        getSession: () => getSessionById(sessionId),
        buildConfig: () => buildPayloadConfigForSession(sessionId),
        saveCheckpoint: (label) => saveCheckpointForSession(sessionId, label),
        updateSession: (updater, opts) => updateSessionById(sessionId, updater, opts),
        updateRuntime: (updater) => updateRuntimeById(sessionId, updater),
      }),
    [
      buildPayloadConfigForSession,
      getSessionById,
      saveCheckpointForSession,
      updateRuntimeById,
      updateSessionById,
    ]
  );

  const dispatchPromptForSession = useCallback(
    (
      targetSessionId: string | null,
      trimmed: string,
      isSteer = false,
      abortedAssistantMsgId?: string
    ) => {
      // 审批中的追问（含快捷指令和合并引导）沿用待发队列，不覆盖原批次。
      if (targetSessionId && getSessionById(targetSessionId)?.pendingApprovalBatch) {
        updateRuntimeById(targetSessionId, (rt) => ({
          ...rt,
          queuedPrompts: [...rt.queuedPrompts, trimmed],
        }));
        return;
      }
      void dispatchHarnessPrompt({
        userId,
        targetSessionId,
        trimmed,
        isSteer,
        abortedAssistantMsgId,
        activeModelId: activeModelRef.current.id,
        getSession: getSessionById,
        registerFreshSession: (fresh) => {
          latestSessionMapRef.current.set(fresh.id, fresh);
          setSessionsDirect((prev) => [fresh, ...prev]);
          setActiveSessionId(fresh.id);
        },
        resolveModelForSession,
        buildPayloadConfigForSession,
        runAutoCompaction: (sid) => runContextCompactionForSession(sid, 'auto'),
        updateSessionById,
        executeRequestForSession,
      });
    },
    [
      activeModelRef,
      buildPayloadConfigForSession,
      executeRequestForSession,
      getSessionById,
      latestSessionMapRef,
      resolveModelForSession,
      runContextCompactionForSession,
      setActiveSessionId,
      setSessionsDirect,
      updateRuntimeById,
      updateSessionById,
      userId,
    ]
  );

  // 任意会话收敛完成且队列不为空时，独立自动出队执行下一条排队消息
  // 用 dequeuingSessionsRef + 150ms 延迟防抖，避免 React 连续重渲染时重复消费同一条队首指令
  useEffect(() => {
    for (const [sid, rt] of Object.entries(runtimeBySession)) {
      if (
        (rt.status === 'completed' || rt.status === 'halted_guardrail') &&
        !rt.isCompacting &&
        rt.queuedPrompts.length > 0 &&
        !dequeuingSessionsRef.current.has(sid)
      ) {
        const sess = getSessionById(sid);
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
    dequeueTimersRef,
    dequeuingSessionsRef,
    dispatchPromptForSession,
    getSessionById,
    updateRuntimeById,
  ]);

  /** 统一入口：拦截 `/compact` 斜杠指令；会话忙碌时按 steerNow 决定立即中断引导或追加排队 */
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
      runtimeBySessionRef,
      updateRuntimeById,
    ]
  );

  /** 手动停止当前活跃会话推理并落盘中断态 */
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
  }, [
    abortSessionRun,
    activeRunMsgIdRef,
    activeSessionIdRef,
    runtimeBySessionRef,
    updateRuntimeById,
    updateSessionById,
  ]);

  /** 从指定历史消息处回退截断并重新触发推理 */
  const retryMessage = useCallback(
    (messageId: string) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      const rt = runtimeBySessionRef.current[sid] ?? DEFAULT_RUNTIME;
      if (isBusyStatus(rt.status) || rt.isCompacting) return;

      const currentSess = getSessionById(sid);
      if (!currentSess || currentSess.pendingApprovalBatch) return;

      const plan = buildMessageRetryPlan(currentSess, messageId, buildPayloadConfigForSession(sid));
      if (!plan) return;

      updateSessionById(
        sid,
        (s) => ({
          ...s,
          pendingApprovalBatch: null,
          messages: plan.nextMessages,
          traces: [...s.traces, createRetryTraceEntry(s.traces.length, plan)],
        }),
        { immediatePersist: true, bumpToTop: true }
      );

      void executeRequestForSession(sid, plan.reqBody, {
        checkpointLabel: plan.checkpointLabel,
      });
    },
    [
      activeSessionIdRef,
      buildPayloadConfigForSession,
      executeRequestForSession,
      getSessionById,
      runtimeBySessionRef,
      updateSessionById,
    ]
  );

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

  const steerQueuedPrompt = useCallback(
    (index: number) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      const target = runtimeBySessionRef.current[sid]?.queuedPrompts[index];
      if (!target || getSessionById(sid)?.pendingApprovalBatch) return;
      updateRuntimeById(sid, (prev) => ({
        ...prev,
        queuedPrompts: prev.queuedPrompts.filter((_, i) => i !== index),
      }));
      const abortedMsgId = abortSessionRun(sid, 'steer');
      dispatchPromptForSession(sid, target, true, abortedMsgId);
    },
    [abortSessionRun, activeSessionIdRef, dispatchPromptForSession, getSessionById, runtimeBySessionRef, updateRuntimeById]
  );

  /** 提交 HITL 批量审批决策并恢复挂起的执行流 */
  const submitApprovalBatch = useCallback(
    (decisions: ApprovalDecisionItem[]) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      const currentSess = getSessionById(sid);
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
      getSessionById,
      updateSessionById,
    ]
  );

  /** 接收隔离沙盒回传的运行时异常，写入轨迹并触发 Self-Healing 自愈重绘 */
  const reportSandboxError = useCallback(
    (brokenArtifact: SandboxArtifact, errorMessage: string) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      const currentSess = getSessionById(sid);
      if (!currentSess) return;

      const { trace, reqBody, checkpointLabel } = buildSandboxSelfHealArtifacts(
        currentSess.traces.length,
        currentSess.messages,
        brokenArtifact,
        errorMessage,
        buildPayloadConfigForSession(sid)
      );

      updateSessionById(sid, (s) => ({ ...s, traces: [...s.traces, trace] }));
      void executeRequestForSession(sid, reqBody, {
        initialStatus: 'self_healing',
        checkpointLabel,
      });
    },
    [
      activeSessionIdRef,
      buildPayloadConfigForSession,
      executeRequestForSession,
      getSessionById,
      updateSessionById,
    ]
  );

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
