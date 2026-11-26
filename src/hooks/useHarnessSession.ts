'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { notifyUnauthorized } from '@/hooks/useAuth';
import { clearSessionDraft } from '@/components/chat/message-utils';
import { HarnessCheckpoint } from '@/lib/harness/protocol';
import { recoverInterruptedSession } from './harness/recovery';
import {
  clearLegacyLocalCaches,
  readSessionIdFromUrl,
  resolvePreferredNewSessionModelId,
  syncSessionIdToUrl,
} from './harness/storage';
import {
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
import { useHarnessExecutor } from './harness/useHarnessExecutor';
import { useSessionStore } from './harness/useSessionStore';

export type {
  HarnessSessionRecord,
  ModelProfile,
  ModelRegistrySavePayload,
  ModelRegistryState,
} from './harness/types';

/**
 * useHarnessSession（Facade 外观模式 · ~270 行）：
 * 组合 7 个高内聚子模块，对外提供统一的多会话并发与 Agent Harness 控制接口：
 * - harness/types.ts             领域类型与默认值
 * - harness/storage.ts           URL 与 localStorage 持久化适配器
 * - harness/recovery.ts          纯函数中断自愈与历史裁剪状态机
 * - harness/stream-reducer.ts    按事件类型注册的 SSE 分发器（Strategy Map）
 * - harness/useSessionStore.ts   会话数据源 + 按 sessionId 防抖落盘 + Checkpoint
 * - harness/useHarnessExecutor.ts 多会话 SSE 执行、离开护栏、队列/Steer/重试/压缩
 * - harness/useAdsSyncWatcher.ts 后台异步广告报表轮询 Hook
 */
export function useHarnessSession(userId: string | null, onArtifactReady?: () => void) {
  const [modelRegistry, setModelRegistryState] = useState<ModelRegistryState>(DEFAULT_REGISTRY);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeModelId, setActiveModelId] = useState<string>(BUILTIN_DEMO_MODEL.id);
  const [hydrated, setHydrated] = useState(false);
  const [unreadSessionIds, setUnreadSessionIds] = useState<string[]>([]);

  const store = useSessionStore(userId);

  const activeModel = useMemo(
    () =>
      modelRegistry.models.find((m) => m.id === activeModelId) ??
      modelRegistry.models.find((m) => m.id === modelRegistry.defaultModelId) ??
      BUILTIN_DEMO_MODEL,
    [modelRegistry, activeModelId]
  );

  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  const modelRegistryRef = useRef<ModelRegistryState>(modelRegistry);
  const activeModelRef = useRef<ModelProfile>(activeModel);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    modelRegistryRef.current = modelRegistry;
  }, [modelRegistry]);

  useEffect(() => {
    activeModelRef.current = activeModel;
  }, [activeModel]);

  const markUnreadIfBackground = useCallback((sessionId: string) => {
    if (activeSessionIdRef.current !== sessionId) {
      setUnreadSessionIds((prev) => (prev.includes(sessionId) ? prev : [...prev, sessionId]));
    }
  }, []);

  const adsSyncWatcher = useAdsSyncWatcher({
    userId,
    updateSessionById: store.updateSessionById,
    markUnreadIfBackground,
  });

  const resolveModelForSession = useCallback(
    (sessionId: string): ModelProfile => {
      const sess =
        store.latestSessionMapRef.current.get(sessionId) ??
        store.sessionsRef.current.find((s) => s.id === sessionId);
      const registry = modelRegistryRef.current;
      if (sess?.modelId) {
        const matched = registry.models.find((m) => m.id === sess.modelId);
        if (matched) return matched;
      }
      return activeModelRef.current;
    },
    [store.latestSessionMapRef, store.sessionsRef]
  );

  const executor = useHarnessExecutor({
    userId,
    sessions: store.sessions,
    sessionsRef: store.sessionsRef,
    latestSessionMapRef: store.latestSessionMapRef,
    activeSessionIdRef,
    activeModelRef,
    setActiveSessionId,
    setSessionsDirect: store.setSessionsDirect,
    updateSessionById: store.updateSessionById,
    saveCheckpointForSession: store.saveCheckpointForSession,
    clearPersistTimer: store.clearPersistTimer,
    resolveModelForSession,
    markUnreadIfBackground,
    onArtifactReady,
    onAdsSyncStarted: adsSyncWatcher.startWatching,
  });

  const activeSession = useMemo(
    () => (activeSessionId ? store.sessions.find((s) => s.id === activeSessionId) ?? null : null),
    [store.sessions, activeSessionId]
  );

  const activeRuntime: SessionRuntime = useMemo(() => {
    if (!activeSessionId) return DEFAULT_RUNTIME;
    const rt = executor.runtimeBySession[activeSessionId];
    if (rt) return rt;
    return {
      status: activeSession?.pendingApprovalBatch ? 'waiting_approval' : 'idle',
      isCompacting: false,
      queuedPrompts: [],
    };
  }, [activeSessionId, executor.runtimeBySession, activeSession?.pendingApprovalBatch]);

  const selectActiveModelId = useCallback(
    (modelId: string) => {
      setActiveModelId(modelId);
      const sid = activeSessionIdRef.current;
      if (sid) store.updateSessionById(sid, (s) => ({ ...s, modelId }));
    },
    [store]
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

  // 登录态就绪或切换账号时，拉取模型列表与历史会话（登出时异步复位避免 React 19 同步 setState 警告）
  useEffect(() => {
    let cancelled = false;

    async function syncForUser() {
      if (!userId) {
        executor.resetExecutor();
        store.resetStore();
        adsSyncWatcher.resetWatcher();
        setModelRegistryState(DEFAULT_REGISTRY);
        setActiveModelId(BUILTIN_DEMO_MODEL.id);
        setActiveSessionId(null);
        setUnreadSessionIds([]);
        setHydrated(false);
        return;
      }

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

      const recoveredToPersist: HarnessSessionRecord[] = [];
      const sanitizedSessions = loadedSessions.map((sess) => {
        const { session: nextSess, recovered } = recoverInterruptedSession(sess);
        store.latestSessionMapRef.current.set(nextSess.id, nextSess);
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
      store.setSessionsDirect(sanitizedSessions);
      executor.initRuntimes(initialRuntimes);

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

    void syncForUser();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  /** 回滚到指定 Checkpoint 快照：仅中止当前会话，恢复消息/轨迹/沙盒/Token 水位并立即落盘 */
  const restoreCheckpoint = (cp: HarnessCheckpoint) => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    executor.abortSessionRun(sid, 'restore');
    store.updateSessionById(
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
    executor.updateRuntimeById(sid, () => ({
      status: 'idle',
      isCompacting: false,
      queuedPrompts: [],
    }));
  };

  /** 新建空白会话（不中断其他正在后台运行的会话，自动沿用上次偏好的模型） */
  const createSession = () => {
    setActiveSessionId(null);
    syncSessionIdToUrl(null);
    setActiveModelId(resolvePreferredNewSessionModelId(modelRegistry, store.sessions, userId));
  };

  /** 切换当前展示的会话（不中断原会话后台推理，同时清除目标会话未读圆点并同步 URL） */
  const switchSession = (sessionId: string) => {
    const target = store.sessionsRef.current.find((s) => s.id === sessionId);
    if (!target) return;
    setUnreadSessionIds((prev) => prev.filter((id) => id !== sessionId));
    setActiveSessionId(target.id);
    syncSessionIdToUrl(target.id);
    setActiveModelId(
      target.modelId && modelRegistry.models.some((m) => m.id === target.modelId)
        ? target.modelId
        : resolvePreferredNewSessionModelId(modelRegistry, store.sessionsRef.current, userId)
    );
  };

  /** 删除指定会话：仅中止该会话运行态与定时器、清除本地草稿并调用后端 DELETE /api/sessions */
  const deleteSession = (sessionId: string) => {
    executor.clearSessionRuntime(sessionId);
    store.clearPersistTimer(sessionId);
    store.latestSessionMapRef.current.delete(sessionId);

    void fetch(`/api/sessions?id=${encodeURIComponent(sessionId)}`, { method: 'DELETE' }).catch(
      () => {}
    );
    clearSessionDraft(userId ?? undefined, sessionId);

    const remaining = store.sessionsRef.current.filter((s) => s.id !== sessionId);
    store.setSessionsDirect(remaining);
    setUnreadSessionIds((prev) => prev.filter((id) => id !== sessionId));

    if (sessionId === activeSessionIdRef.current) {
      setActiveSessionId(null);
      syncSessionIdToUrl(null);
      setActiveModelId(resolvePreferredNewSessionModelId(modelRegistry, remaining, userId));
    }
  };

  /** 复制会话副本（深拷贝历史并剥离 streaming 态与待审批挂起态，避免副本出现假运行或重复审批） */
  const duplicateSession = (sessionId: string) => {
    const source =
      store.latestSessionMapRef.current.get(sessionId) ??
      store.sessionsRef.current.find((s) => s.id === sessionId);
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
    store.latestSessionMapRef.current.set(copy.id, copy);
    const nextList = [copy, ...store.sessionsRef.current];
    store.setSessionsDirect(nextList);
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

  /** 重命名会话标题并立即持久化（不改变侧边栏排序） */
  const renameSession = (sessionId: string, nextTitle: string) => {
    const trimmed = nextTitle.trim();
    if (!trimmed) return;
    store.updateSessionById(sessionId, (s) => ({ ...s, title: trimmed }), {
      immediatePersist: true,
    });
  };

  /** 从服务端刷新会话列表（自动保留本地正在后台运行的实时内存态，防止刷新覆盖流式进度） */
  const refreshSessions = useCallback(
    async (openSessionId?: string) => {
      try {
        const res = await fetch('/api/sessions');
        if (!res.ok) return;
        const json = (await res.json()) as { ok?: boolean; sessions?: HarnessSessionRecord[] };
        if (!json.ok || !Array.isArray(json.sessions)) return;

        const merged = json.sessions.map((remote) => {
          if (executor.isSessionRunningLive(remote.id)) {
            return store.latestSessionMapRef.current.get(remote.id) ?? remote;
          }
          const { session: recovered } = recoverInterruptedSession(remote);
          store.latestSessionMapRef.current.set(recovered.id, recovered);
          return recovered;
        });

        for (const local of store.sessionsRef.current) {
          if (!merged.some((m) => m.id === local.id) && executor.isSessionRunningLive(local.id)) {
            merged.unshift(local);
          }
        }

        store.setSessionsDirect(merged);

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
    [executor, store, userId]
  );

  return {
    modelRegistry,
    saveModelRegistry,
    activeModel,
    activeModelId,
    setActiveModelId: selectActiveModelId,
    sessions: store.sessions,
    activeSessionId,
    hydrated,
    runningSessionId: executor.runningSessionIds[0] ?? null,
    runningSessionIds: executor.runningSessionIds,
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
    sendPrompt: executor.sendPrompt,
    stopCurrentRun: executor.stopCurrentRun,
    retryMessage: executor.retryMessage,
    removeQueuedPrompt: executor.removeQueuedPrompt,
    steerQueuedPrompt: executor.steerQueuedPrompt,
    submitApprovalBatch: executor.submitApprovalBatch,
    reportSandboxError: executor.reportSandboxError,
    restoreCheckpoint,
    createSession,
    switchSession,
    refreshSessions,
    deleteSession,
    duplicateSession,
    renameSession,
  };
}
