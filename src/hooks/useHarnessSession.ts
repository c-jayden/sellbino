'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { notifyUnauthorized } from '@/hooks/useAuth';
import { clearSessionDraft } from '@/components/chat/message-utils';
import {
  ApprovalDecisionItem,
  HarnessCheckpoint,
  HarnessMessage,
  HarnessRequestPayload,
  HarnessRunStatus,
  HarnessStreamEvent,
  SandboxArtifact,
} from '@/lib/harness/protocol';
import {
  applyInterruptedStateToSession,
  buildEffectiveLlmHistory,
  createEmptySession,
  isBusyStatus,
  recoverInterruptedSession,
} from './harness/recovery';
import {
  clearLegacyLocalCaches,
  readSessionIdFromUrl,
  resolvePreferredNewSessionModelId,
  saveLastSessionFirstModelId,
  syncSessionIdToUrl,
} from './harness/storage';
import { dispatchStreamEvent } from './harness/stream-reducer';
import {
  AbortReason,
  BUILTIN_DEMO_MODEL,
  DEFAULT_REGISTRY,
  DEFAULT_RUNTIME,
  HarnessSessionRecord,
  ModelProfile,
  ModelRegistrySavePayload,
  ModelRegistryState,
  SessionRuntime,
} from './harness/types';
import { useAdsSyncWatcher } from './harness/useAdsSyncWatcher';

export type {
  HarnessSessionRecord,
  ModelProfile,
  ModelRegistrySavePayload,
  ModelRegistryState,
} from './harness/types';

/**
 * useHarnessSession（Facade 外观模式）：
 * 对外保持统一简洁的会话状态机接口，内部职责已拆分为：
 * - harness/types.ts          领域类型与默认值
 * - harness/storage.ts        URL 与 localStorage 持久化适配器
 * - harness/recovery.ts       纯函数中断自愈与历史裁剪状态机
 * - harness/stream-reducer.ts 按事件类型注册的 SSE 分发器（Strategy Map）
 * - harness/useAdsSyncWatcher.ts 后台异步报表轮询 Hook
 */
export function useHarnessSession(userId: string | null, onArtifactReady?: () => void) {
  const [modelRegistry, setModelRegistryState] = useState<ModelRegistryState>(DEFAULT_REGISTRY);
  const [sessions, setSessions] = useState<HarnessSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeModelId, setActiveModelId] = useState<string>(BUILTIN_DEMO_MODEL.id);
  const [hydrated, setHydrated] = useState(false);

  const [runtimeBySession, setRuntimeBySession] = useState<Record<string, SessionRuntime>>({});
  const [unreadSessionIds, setUnreadSessionIds] = useState<string[]>([]);

  const sessionsRef = useRef<HarnessSessionRecord[]>(sessions);
  sessionsRef.current = sessions;

  const latestSessionMapRef = useRef<Map<string, HarnessSessionRecord>>(new Map());
  const persistTimersRef = useRef<Map<string, number>>(new Map());
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  /** 按单次 AbortController 实例绑定中断原因，彻底避免 Steer 新旧请求互相覆盖 */
  const abortReasonsRef = useRef<WeakMap<AbortController, AbortReason>>(new WeakMap());
  const activeRunMsgIdRef = useRef<Map<string, string>>(new Map());
  const dequeuingSessionsRef = useRef<Set<string>>(new Set());
  const dequeueTimersRef = useRef<Map<string, number>>(new Map());

  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  activeSessionIdRef.current = activeSessionId;

  const runtimeBySessionRef = useRef<Record<string, SessionRuntime>>(runtimeBySession);
  runtimeBySessionRef.current = runtimeBySession;

  const modelRegistryRef = useRef<ModelRegistryState>(modelRegistry);
  modelRegistryRef.current = modelRegistry;

  const activeModel = useMemo(
    () =>
      modelRegistry.models.find((m) => m.id === activeModelId) ??
      modelRegistry.models.find((m) => m.id === modelRegistry.defaultModelId) ??
      BUILTIN_DEMO_MODEL,
    [modelRegistry, activeModelId]
  );

  const activeModelRef = useRef<ModelProfile>(activeModel);
  activeModelRef.current = activeModel;

  const activeSession = useMemo(
    () => (activeSessionId ? sessions.find((s) => s.id === activeSessionId) ?? null : null),
    [sessions, activeSessionId]
  );

  const activeRuntime: SessionRuntime = useMemo(() => {
    if (!activeSessionId) return DEFAULT_RUNTIME;
    const rt = runtimeBySession[activeSessionId];
    if (rt) return rt;
    return {
      status: activeSession?.pendingApprovalBatch ? 'waiting_approval' : 'idle',
      isCompacting: false,
      queuedPrompts: [],
    };
  }, [activeSessionId, runtimeBySession, activeSession?.pendingApprovalBatch]);

  const runningSessionIds = useMemo(() => {
    const ids: string[] = [];
    for (const [sid, rt] of Object.entries(runtimeBySession)) {
      if (isBusyStatus(rt.status) || rt.isCompacting) {
        ids.push(sid);
      }
    }
    return ids;
  }, [runtimeBySession]);

  /** 防抖持久化指定会话至服务端 D1（按 sessionId 独立防抖，后台会话互不覆盖） */
  const schedulePersistSession = useCallback(
    (sessionId: string, snapshot: HarnessSessionRecord, immediate = false) => {
      latestSessionMapRef.current.set(sessionId, snapshot);
      if (!userId || snapshot.messages.length === 0) return;

      const existingTimer = persistTimersRef.current.get(sessionId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        persistTimersRef.current.delete(sessionId);
      }

      const flush = () => {
        persistTimersRef.current.delete(sessionId);
        const latest = latestSessionMapRef.current.get(sessionId) ?? snapshot;
        if (latest.messages.length === 0) return;
        void fetch('/api/sessions', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(latest),
        }).catch(() => {});
      };

      if (immediate) {
        flush();
      } else {
        const timer = window.setTimeout(flush, 300);
        persistTimersRef.current.set(sessionId, timer);
      }
    },
    [userId]
  );

  /** 按 sessionId 原子更新会话数据并触发独立持久化（bumpToTop=true 时将该会话置顶至列表首位） */
  const updateSessionById = useCallback(
    (
      sessionId: string,
      updater: (prev: HarnessSessionRecord) => HarnessSessionRecord,
      opts?: { immediatePersist?: boolean; skipPersist?: boolean; bumpToTop?: boolean }
    ) => {
      setSessions((prev) => {
        let changed = false;
        let bumpedRecord: HarnessSessionRecord | null = null;
        const mapped = prev.map((s) => {
          if (s.id !== sessionId) return s;
          changed = true;
          const updated = updater(s);
          const firstUserMsg = updated.messages.find((m) => m.role === 'user')?.content;
          const autoTitle =
            updated.title === '新运营会话' && firstUserMsg
              ? firstUserMsg.slice(0, 18)
              : updated.title;
          const finalRecord: HarnessSessionRecord = {
            ...updated,
            title: autoTitle,
            updatedAt: Date.now(),
          };
          bumpedRecord = finalRecord;
          latestSessionMapRef.current.set(sessionId, finalRecord);
          if (!opts?.skipPersist) {
            schedulePersistSession(sessionId, finalRecord, opts?.immediatePersist);
          }
          return finalRecord;
        });
        if (!changed) return prev;
        const next =
          opts?.bumpToTop && bumpedRecord
            ? [bumpedRecord, ...mapped.filter((s) => s.id !== sessionId)]
            : mapped;
        sessionsRef.current = next;
        return next;
      });
    },
    [schedulePersistSession]
  );

  /** 按 sessionId 更新瞬时运行态 */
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
    []
  );

  const markUnreadIfBackground = useCallback((sessionId: string) => {
    if (activeSessionIdRef.current !== sessionId) {
      setUnreadSessionIds((prev) => (prev.includes(sessionId) ? prev : [...prev, sessionId]));
    }
  }, []);

  const adsSyncWatcher = useAdsSyncWatcher({
    userId,
    updateSessionById,
    markUnreadIfBackground,
  });

  const abortSessionRun = useCallback((sessionId: string, reason: AbortReason) => {
    const controller = abortControllersRef.current.get(sessionId);
    if (!controller) return;
    abortReasonsRef.current.set(controller, reason);
    controller.abort();
    abortControllersRef.current.delete(sessionId);
    activeRunMsgIdRef.current.delete(sessionId);
  }, []);

  const abortAllRuns = useCallback((reason: AbortReason) => {
    for (const [, controller] of abortControllersRef.current.entries()) {
      abortReasonsRef.current.set(controller, reason);
      controller.abort();
    }
    abortControllersRef.current.clear();
    activeRunMsgIdRef.current.clear();
  }, []);

  const resolveModelForSession = useCallback((sessionId: string): ModelProfile => {
    const sess =
      latestSessionMapRef.current.get(sessionId) ??
      sessionsRef.current.find((s) => s.id === sessionId);
    const registry = modelRegistryRef.current;
    if (sess?.modelId) {
      const matched = registry.models.find((m) => m.id === sess.modelId);
      if (matched) return matched;
    }
    return activeModelRef.current;
  }, []);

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

  const selectActiveModelId = useCallback(
    (modelId: string) => {
      setActiveModelId(modelId);
      const sid = activeSessionIdRef.current;
      if (sid) {
        updateSessionById(sid, (s) => ({ ...s, modelId }));
      }
    },
    [updateSessionById]
  );

  const saveModelRegistry = useCallback(
    async (payload: ModelRegistrySavePayload): Promise<ModelRegistryState> => {
      const res = await fetch('/api/models', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        notifyUnauthorized();
        throw new Error('登录态已失效，请重新登录');
      }
      const json = (await res.json()) as {
        ok?: boolean;
        registry?: ModelRegistryState;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.registry) {
        throw new Error(json.error || `保存模型配置失败 (HTTP ${res.status})`);
      }
      setModelRegistryState(json.registry);
      return json.registry;
    },
    []
  );

  useEffect(() => {
    clearLegacyLocalCaches();
  }, []);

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
        const timer = persistTimersRef.current.get(sid);
        if (timer !== undefined) {
          window.clearTimeout(timer);
          persistTimersRef.current.delete(sid);
        }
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
  }, [userId, abortSessionRun]);

  // 卸载清理
  useEffect(() => {
    return () => {
      for (const timer of persistTimersRef.current.values()) window.clearTimeout(timer);
      persistTimersRef.current.clear();
      for (const timer of dequeueTimersRef.current.values()) window.clearTimeout(timer);
      dequeueTimersRef.current.clear();
      dequeuingSessionsRef.current.clear();
      abortAllRuns('unload');
    };
  }, [abortAllRuns]);

  // 登录态就绪或切换账号时，从服务端拉取脱敏模型列表与历史会话
  useEffect(() => {
    if (!userId) {
      abortAllRuns('logout');
      for (const timer of persistTimersRef.current.values()) window.clearTimeout(timer);
      persistTimersRef.current.clear();
      for (const timer of dequeueTimersRef.current.values()) window.clearTimeout(timer);
      dequeueTimersRef.current.clear();
      dequeuingSessionsRef.current.clear();
      latestSessionMapRef.current.clear();

      setModelRegistryState(DEFAULT_REGISTRY);
      setActiveModelId(BUILTIN_DEMO_MODEL.id);
      setSessions([]);
      sessionsRef.current = [];
      setActiveSessionId(null);
      setRuntimeBySession({});
      runtimeBySessionRef.current = {};
      setUnreadSessionIds([]);
      adsSyncWatcher.resetWatcher();
      setHydrated(false);
      return;
    }

    let cancelled = false;

    async function hydrate() {
      let loadedRegistry: ModelRegistryState = DEFAULT_REGISTRY;
      let loadedSessions: HarnessSessionRecord[] = [];

      const [modelsRes, sessionsRes] = await Promise.all([
        fetch('/api/models').catch(() => null),
        fetch('/api/sessions').catch(() => null),
      ]);

      if (modelsRes?.ok) {
        try {
          const json = (await modelsRes.json()) as { ok?: boolean; registry?: ModelRegistryState };
          if (json.ok && json.registry?.models?.length) loadedRegistry = json.registry;
        } catch {
          // ignore
        }
      }

      if (sessionsRes?.ok) {
        try {
          const json = (await sessionsRes.json()) as {
            ok?: boolean;
            sessions?: HarnessSessionRecord[];
          };
          if (json.ok && Array.isArray(json.sessions)) loadedSessions = json.sessions;
        } catch {
          // ignore
        }
      }

      if (cancelled) return;

      // 冷启动中断自愈
      const recoveredToPersist: HarnessSessionRecord[] = [];
      const sanitizedSessions = loadedSessions.map((sess) => {
        const { session: nextSess, recovered } = recoverInterruptedSession(sess);
        latestSessionMapRef.current.set(nextSess.id, nextSess);
        if (recovered && nextSess.messages.length > 0) recoveredToPersist.push(nextSess);
        return nextSess;
      });

      for (const rec of recoveredToPersist) {
        void fetch('/api/sessions', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(rec),
        }).catch(() => {});
      }

      const initialRuntimes: Record<string, SessionRuntime> = {};
      for (const s of sanitizedSessions) {
        if (s.pendingApprovalBatch) {
          initialRuntimes[s.id] = {
            status: 'waiting_approval',
            isCompacting: false,
            queuedPrompts: [],
          };
        }
      }

      setModelRegistryState(loadedRegistry);
      const preferredNewModelId = resolvePreferredNewSessionModelId(
        loadedRegistry,
        sanitizedSessions,
        userId
      );
      setActiveModelId(preferredNewModelId);
      setSessions(sanitizedSessions);
      sessionsRef.current = sanitizedSessions;
      setRuntimeBySession(initialRuntimes);
      runtimeBySessionRef.current = initialRuntimes;

      const urlSessionId = readSessionIdFromUrl();
      const matched = urlSessionId
        ? sanitizedSessions.find((s) => s.id === urlSessionId)
        : undefined;

      if (matched) {
        setActiveSessionId(matched.id);
        setActiveModelId(
          matched.modelId && loadedRegistry.models.some((m) => m.id === matched.modelId)
            ? matched.modelId
            : preferredNewModelId
        );
      } else {
        setActiveSessionId(null);
        if (urlSessionId) syncSessionIdToUrl(null);
      }

      setHydrated(true);

      await adsSyncWatcher.resumeIfPending(
        new Set(sanitizedSessions.map((s) => s.id)),
        () => cancelled
      );
    }

    void hydrate();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, abortAllRuns]);

  const saveCheckpointForSession = useCallback(
    (sessionId: string, label: string) => {
      updateSessionById(sessionId, (s) => ({
        ...s,
        checkpoints: [
          ...s.checkpoints,
          {
            id: `cp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            label,
            createdAt: Date.now(),
            messages: structuredClone(s.messages),
            traces: structuredClone(s.traces),
            artifact: s.artifact ? structuredClone(s.artifact) : null,
            totalTokens: s.totalTokens,
          },
        ],
      }));
    },
    [updateSessionById]
  );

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
              updateSession: (updater, updateOpts) => updateSessionById(sessionId, updater, updateOpts),
              updateRuntime: (updater) => updateRuntimeById(sessionId, updater),
              markUnreadIfBackground: () => markUnreadIfBackground(sessionId),
              saveCheckpoint: (label) => saveCheckpointForSession(sessionId, label),
              onArtifactReady,
              onAdsSyncStarted: adsSyncWatcher.startWatching,
            });
          }
        }

        // 兜底：若 SSE 提前 EOF 却没收到终结事件，避免状态永久卡死在 running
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
              messages: s.messages
                .map((m) => (m.id === assistantMsgId ? { ...m, streaming: false } : m))
                .filter(
                  (m) =>
                    !(
                      m.id === assistantMsgId &&
                      !m.content &&
                      (!m.toolCalls || m.toolCalls.length === 0)
                    )
                ),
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
      adsSyncWatcher.startWatching,
      markUnreadIfBackground,
      onArtifactReady,
      saveCheckpointForSession,
      updateRuntimeById,
      updateSessionById,
    ]
  );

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
    [buildPayloadConfigForSession, saveCheckpointForSession, updateRuntimeById, updateSessionById]
  );

  const dispatchPromptForSession = useCallback(
    (targetSessionId: string | null, trimmed: string, isSteer = false) => {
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
          setSessions((prev) => {
            const next = [fresh, ...prev];
            sessionsRef.current = next;
            return next;
          });
          setActiveSessionId(fresh.id);
          syncSessionIdToUrl(fresh.id);
        } else {
          const existing =
            latestSessionMapRef.current.get(sessionId) ??
            sessionsRef.current.find((s) => s.id === sessionId);
          if (!existing) return;
          currentMessages = existing.messages;
          currentTotalTokens = existing.totalTokens;
        }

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
        };

        updateSessionById(
          sessionId,
          (s) => ({
            ...s,
            messages: [...s.messages, userMsg],
            traces: isSteer
              ? [
                  ...s.traces,
                  {
                    id: `tr-steer-${Date.now()}`,
                    stepIndex: s.traces.length + 1,
                    type: 'thought',
                    title: '用户触发即时引导（Steering 中断）',
                    detail: `已中止上轮生成并立即切入新指令：${trimmed}`,
                    timestamp: Date.now(),
                    status: 'warning',
                  },
                ]
              : s.traces,
          }),
          { immediatePersist: true, bumpToTop: true }
        );

        await executeRequestForSession(
          sessionId,
          {
            prompt: trimmed,
            history: effectiveHistory,
            config: buildPayloadConfigForSession(sessionId),
          },
          { checkpointLabel: trimmed.slice(0, 18) }
        );
      })();
    },
    [
      buildPayloadConfigForSession,
      executeRequestForSession,
      resolveModelForSession,
      runContextCompactionForSession,
      updateSessionById,
      userId,
    ]
  );

  const sendPrompt = (text: string, opts?: { steerNow?: boolean }) => {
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
          abortSessionRun(sid, 'steer');
          dispatchPromptForSession(sid, trimmed, true);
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
  };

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
  }, [abortSessionRun, updateRuntimeById, updateSessionById]);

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
      const promptToRun =
        prevMsg?.role === 'user' && prevMsg.content.trim().length > 0
          ? prevMsg.content
          : '上次分析或任务在执行途中被意外中断，请基于已有上下文继续完成并给出最终结论。';
      const historyForLlm =
        prevMsg?.role === 'user' && prevMsg.content.trim().length > 0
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
              detail:
                prevMsg?.role === 'user'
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
    [buildPayloadConfigForSession, executeRequestForSession, updateSessionById]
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
  }, [runtimeBySession, sessions, dispatchPromptForSession, updateRuntimeById]);

  const removeQueuedPrompt = (index: number) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    updateRuntimeById(sid, (rt) => ({
      ...rt,
      queuedPrompts: rt.queuedPrompts.filter((_, i) => i !== index),
    }));
  };

  const steerQueuedPrompt = (index: number) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    const target = runtimeBySessionRef.current[sid]?.queuedPrompts[index];
    if (!target) return;
    updateRuntimeById(sid, (prev) => ({
      ...prev,
      queuedPrompts: prev.queuedPrompts.filter((_, i) => i !== index),
    }));
    abortSessionRun(sid, 'steer');
    dispatchPromptForSession(sid, target, true);
  };

  const submitApprovalBatch = (decisions: ApprovalDecisionItem[]) => {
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
  };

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
    [buildPayloadConfigForSession, executeRequestForSession, updateSessionById]
  );

  const restoreCheckpoint = (cp: HarnessCheckpoint) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    abortSessionRun(sid, 'restore');
    updateSessionById(
      sid,
      (s) => ({
        ...s,
        messages: structuredClone(cp.messages),
        traces: structuredClone(cp.traces),
        artifact: cp.artifact ? structuredClone(cp.artifact) : null,
        totalTokens: cp.totalTokens,
        pendingApprovalBatch: null,
      }),
      { immediatePersist: true }
    );
    updateRuntimeById(sid, () => ({ status: 'idle', isCompacting: false, queuedPrompts: [] }));
  };

  const createSession = () => {
    setActiveSessionId(null);
    syncSessionIdToUrl(null);
    setActiveModelId(resolvePreferredNewSessionModelId(modelRegistry, sessions, userId));
  };

  const switchSession = (sessionId: string) => {
    const target = sessionsRef.current.find((s) => s.id === sessionId);
    if (!target) return;
    setUnreadSessionIds((prev) => prev.filter((id) => id !== sessionId));
    setActiveSessionId(target.id);
    syncSessionIdToUrl(target.id);
    setActiveModelId(
      target.modelId && modelRegistry.models.some((m) => m.id === target.modelId)
        ? target.modelId
        : resolvePreferredNewSessionModelId(modelRegistry, sessionsRef.current, userId)
    );
  };

  const deleteSession = (sessionId: string) => {
    abortSessionRun(sessionId, 'delete');
    const timer = persistTimersRef.current.get(sessionId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      persistTimersRef.current.delete(sessionId);
    }
    const dqTimer = dequeueTimersRef.current.get(sessionId);
    if (dqTimer !== undefined) {
      window.clearTimeout(dqTimer);
      dequeueTimersRef.current.delete(sessionId);
    }
    dequeuingSessionsRef.current.delete(sessionId);
    latestSessionMapRef.current.delete(sessionId);

    void fetch(`/api/sessions?id=${encodeURIComponent(sessionId)}`, { method: 'DELETE' }).catch(
      () => {}
    );
    clearSessionDraft(userId ?? undefined, sessionId);

    const remaining = sessionsRef.current.filter((s) => s.id !== sessionId);
    setSessions(remaining);
    sessionsRef.current = remaining;
    setUnreadSessionIds((prev) => prev.filter((id) => id !== sessionId));
    setRuntimeBySession((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      runtimeBySessionRef.current = next;
      return next;
    });

    if (sessionId === activeSessionIdRef.current) {
      setActiveSessionId(null);
      syncSessionIdToUrl(null);
      setActiveModelId(resolvePreferredNewSessionModelId(modelRegistry, remaining, userId));
    }
  };

  const duplicateSession = (sessionId: string) => {
    const source =
      latestSessionMapRef.current.get(sessionId) ??
      sessionsRef.current.find((s) => s.id === sessionId);
    if (!source) return;
    const cloned = structuredClone(source);
    const copy: HarnessSessionRecord = {
      ...cloned,
      id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: `${source.title} (副本)`,
      messages: cloned.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
      pendingApprovalBatch: null,
      updatedAt: Date.now(),
    };
    latestSessionMapRef.current.set(copy.id, copy);
    const nextList = [copy, ...sessionsRef.current];
    setSessions(nextList);
    sessionsRef.current = nextList;
    setActiveSessionId(copy.id);
    syncSessionIdToUrl(copy.id);
    setActiveModelId(
      copy.modelId && modelRegistry.models.some((m) => m.id === copy.modelId)
        ? copy.modelId
        : resolvePreferredNewSessionModelId(modelRegistry, nextList, userId)
    );
    if (copy.messages.length > 0) {
      void fetch('/api/sessions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(copy),
      }).catch(() => {});
    }
  };

  const renameSession = (sessionId: string, nextTitle: string) => {
    const trimmed = nextTitle.trim();
    if (!trimmed) return;
    updateSessionById(sessionId, (s) => ({ ...s, title: trimmed }), { immediatePersist: true });
  };

  const refreshSessions = useCallback(
    async (openSessionId?: string) => {
      try {
        const res = await fetch('/api/sessions');
        if (!res.ok) return;
        const json = (await res.json()) as {
          ok?: boolean;
          sessions?: HarnessSessionRecord[];
        };
        if (!json.ok || !Array.isArray(json.sessions)) return;

        const merged = json.sessions.map((remote) => {
          if (abortControllersRef.current.has(remote.id)) {
            return latestSessionMapRef.current.get(remote.id) ?? remote;
          }
          const { session: recovered } = recoverInterruptedSession(remote);
          latestSessionMapRef.current.set(recovered.id, recovered);
          return recovered;
        });

        for (const local of sessionsRef.current) {
          if (!merged.some((m) => m.id === local.id) && abortControllersRef.current.has(local.id)) {
            merged.unshift(local);
          }
        }

        setSessions(merged);
        sessionsRef.current = merged;

        if (openSessionId) {
          const target = merged.find((s) => s.id === openSessionId);
          if (target) {
            setUnreadSessionIds((prev) => prev.filter((id) => id !== openSessionId));
            setActiveSessionId(target.id);
            syncSessionIdToUrl(target.id);
            setActiveModelId(
              target.modelId && modelRegistryRef.current.models.some((m) => m.id === target.modelId)
                ? target.modelId
                : resolvePreferredNewSessionModelId(modelRegistryRef.current, merged, userId)
            );
          }
        }
      } catch {
        // ignore
      }
    },
    [userId]
  );

  return {
    modelRegistry,
    saveModelRegistry,
    activeModel,
    activeModelId,
    setActiveModelId: selectActiveModelId,
    sessions,
    activeSessionId,
    hydrated,
    runningSessionId: runningSessionIds[0] ?? null,
    runningSessionIds,
    unreadSessionIds,
    messages: activeSession?.messages ?? [],
    traces: activeSession?.traces ?? [],
    checkpoints: activeSession?.checkpoints ?? [],
    pendingApprovalBatch: activeSession?.pendingApprovalBatch ?? null,
    artifact: activeSession?.artifact ?? null,
    status: activeRuntime.status,
    isCompacting: activeRuntime.isCompacting,
    totalTokens: activeSession?.totalTokens ?? 0,
    queuedPrompts: activeRuntime.queuedPrompts,
    sendPrompt,
    stopCurrentRun,
    retryMessage,
    removeQueuedPrompt,
    steerQueuedPrompt,
    submitApprovalBatch,
    reportSandboxError,
    restoreCheckpoint,
    createSession,
    switchSession,
    refreshSessions,
    deleteSession,
    duplicateSession,
    renameSession,
  };
}
