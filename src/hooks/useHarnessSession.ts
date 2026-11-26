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
  PendingApprovalBatch,
  SandboxArtifact,
  TraceStep,
} from '@/lib/harness/protocol';

/** 同步浏览器地址栏中的 ?session=xxx（无刷新更新 URL，支持分享与刷新定位） */
function syncSessionIdToUrl(sessionId: string | null) {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (sessionId) {
    url.searchParams.set('session', sessionId);
  } else {
    url.searchParams.delete('session');
  }
  window.history.replaceState({}, '', `${url.pathname}${url.search}`);
}

function readSessionIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('session');
}

/** 前端持有的脱敏模型配置（绝不包含明文 apiKey） */
export interface ModelProfile {
  id: string;
  label: string;
  mode: 'demo' | 'llm';
  baseUrl: string;
  modelName: string;
  hasApiKey: boolean;
  maxSteps: number;
  tokenBudget: number;
}

export interface ModelRegistryState {
  defaultModelId: string;
  models: ModelProfile[];
}

export interface ModelRegistrySavePayload {
  defaultModelId: string;
  models: Array<Omit<ModelProfile, 'hasApiKey'> & { apiKey?: string }>;
}

export interface HarnessSessionRecord {
  id: string;
  title: string;
  modelId?: string;
  updatedAt: number;
  messages: HarnessMessage[];
  traces: TraceStep[];
  checkpoints: HarnessCheckpoint[];
  artifact: SandboxArtifact | null;
  pendingApprovalBatch?: PendingApprovalBatch | null;
  totalTokens: number;
}

interface SessionRuntime {
  status: HarnessRunStatus;
  isCompacting: boolean;
  queuedPrompts: string[];
}

type AbortReason = 'steer' | 'restore' | 'delete' | 'logout' | 'unload' | 'manual_stop';

const DEFAULT_RUNTIME: SessionRuntime = {
  status: 'idle',
  isCompacting: false,
  queuedPrompts: [],
};

const BUILTIN_DEMO_MODEL: ModelProfile = {
  id: 'demo-builtin',
  label: 'Demo 引擎',
  mode: 'demo',
  baseUrl: '',
  modelName: 'demo-harness',
  hasApiKey: false,
  maxSteps: 6,
  tokenBudget: 60000,
};

const DEFAULT_REGISTRY: ModelRegistryState = {
  defaultModelId: BUILTIN_DEMO_MODEL.id,
  models: [BUILTIN_DEMO_MODEL],
};

const LAST_FIRST_MSG_MODEL_PREFIX = 'sellbino_last_session_model_v1';
const PENDING_ADS_SYNC_SESSION_PREFIX = 'sellbino_pending_ads_sync_session_v1';
const PENDING_ADS_SYNC_TTL_MS = 60 * 60 * 1000; // 60 分钟有效期，避免历史旧会话被后台 Cron 同步误发通知

function pendingAdsSyncStorageKey(userId: string | null): string {
  return userId
    ? `${PENDING_ADS_SYNC_SESSION_PREFIX}_${userId}`
    : PENDING_ADS_SYNC_SESSION_PREFIX;
}

function loadPendingAdsSyncSessionId(userId: string | null): string | null {
  if (typeof window === 'undefined' || !userId) return null;
  try {
    const raw = window.localStorage.getItem(pendingAdsSyncStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { sessionId?: string; createdAt?: number };
    if (
      !parsed?.sessionId ||
      typeof parsed.createdAt !== 'number' ||
      Date.now() - parsed.createdAt > PENDING_ADS_SYNC_TTL_MS
    ) {
      window.localStorage.removeItem(pendingAdsSyncStorageKey(userId));
      return null;
    }
    return parsed.sessionId;
  } catch {
    return null;
  }
}

function savePendingAdsSyncSessionId(userId: string | null, sessionId: string) {
  if (typeof window === 'undefined' || !userId || !sessionId) return;
  try {
    window.localStorage.setItem(
      pendingAdsSyncStorageKey(userId),
      JSON.stringify({ sessionId, createdAt: Date.now() })
    );
  } catch {
    // ignore
  }
}

function clearPendingAdsSyncSessionId(userId: string | null) {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.removeItem(pendingAdsSyncStorageKey(userId));
  } catch {
    // ignore
  }
}

function lastSessionModelStorageKey(userId: string | null): string {
  return userId ? `${LAST_FIRST_MSG_MODEL_PREFIX}_${userId}` : LAST_FIRST_MSG_MODEL_PREFIX;
}

function loadLastSessionFirstModelId(userId: string | null): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(lastSessionModelStorageKey(userId));
    return val && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}

function saveLastSessionFirstModelId(userId: string | null, modelId: string) {
  if (typeof window === 'undefined' || !modelId) return;
  try {
    window.localStorage.setItem(lastSessionModelStorageKey(userId), modelId);
  } catch {
    // ignore
  }
}

/**
 * 解析新会话默认使用的模型：
 * 1. 优先沿用上次会话第一条消息所使用的模型（按用户隔离持久化）
 * 2. 若本机尚无记录，回退到最近一条历史会话的模型
 * 3. 若均不存在或原模型已删除，回退到第一个已配置 API Key 的真实模型或内置 Demo 引擎
 */
function resolvePreferredNewSessionModelId(
  registry: ModelRegistryState,
  sessionList: HarnessSessionRecord[],
  userId: string | null
): string {
  const validIds = new Set(registry.models.map((m) => m.id));
  const remembered = loadLastSessionFirstModelId(userId);
  if (remembered && validIds.has(remembered)) return remembered;

  const latestSessionModel = sessionList[0]?.modelId;
  if (latestSessionModel && validIds.has(latestSessionModel)) return latestSessionModel;

  const firstLive = registry.models.find((m) => m.mode === 'llm' && m.hasApiKey);
  if (firstLive) return firstLive.id;

  return registry.models[0]?.id ?? BUILTIN_DEMO_MODEL.id;
}

function createEmptySession(modelId: string): HarnessSessionRecord {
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

function buildEffectiveLlmHistory(allMessages: HarnessMessage[]): HarnessMessage[] {
  for (let i = allMessages.length - 1; i >= 0; i -= 1) {
    if (allMessages[i].isCompactionBoundary) {
      return allMessages.slice(i);
    }
  }
  return allMessages;
}

/** 将一条未完成的助手消息标记为已中断，同时收尾未完成的工具调用 */
function markMessageInterrupted(msg: HarnessMessage, reason: string): HarnessMessage {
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

/** 将运行中的会话快照标记为已中断（用于强关标签页、连接断流或冷启动自愈） */
function applyInterruptedStateToSession(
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
 * 冷启动恢复检查：识别上次因强制关闭浏览器/刷新/崩溃而停在半路的会话，
 * 补齐「已中断」状态与轨迹节点，避免右侧停在规划中而中间无气泡的假死态。
 */
function recoverInterruptedSession(session: HarnessSessionRecord): {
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

function isBusyStatus(status: HarnessRunStatus): boolean {
  return status === 'running' || status === 'self_healing';
}

/**
 * useHarnessSession — 按登录用户隔离的多会话并发后台运行 + 离开拦截护栏 + 断点中断恢复与重试状态机
 */
export function useHarnessSession(userId: string | null, onArtifactReady?: () => void) {
  const [modelRegistry, setModelRegistryState] = useState<ModelRegistryState>(DEFAULT_REGISTRY);
  const [sessions, setSessions] = useState<HarnessSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeModelId, setActiveModelId] = useState<string>(BUILTIN_DEMO_MODEL.id);
  const [hydrated, setHydrated] = useState(false);

  /** 每个会话独立的运行态（支持切走会话后原会话继续在后台流式生成与自动出队） */
  const [runtimeBySession, setRuntimeBySession] = useState<Record<string, SessionRuntime>>({});
  /** 存在未读新消息/新审批/新结果的会话 ID 列表（用户点开对应会话后清除） */
  const [unreadSessionIds, setUnreadSessionIds] = useState<string[]>([]);
  /** 后台 Amazon Ads 30 天报表异步同步监听（同步完成后主动推送 Agent 消息提醒用户） */
  const [watchingAdsSync, setWatchingAdsSync] = useState(false);

  const watchingAdsSyncSessionIdRef = useRef<string | null>(null);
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

  const messages = activeSession?.messages ?? [];
  const traces = activeSession?.traces ?? [];
  const checkpoints = activeSession?.checkpoints ?? [];
  const pendingApprovalBatch = activeSession?.pendingApprovalBatch ?? null;
  const artifact = activeSession?.artifact ?? null;
  const totalTokens = activeSession?.totalTokens ?? 0;
  const status = activeRuntime.status;
  const isCompacting = activeRuntime.isCompacting;
  const queuedPrompts = activeRuntime.queuedPrompts;

  const runningSessionIds = useMemo(() => {
    const ids: string[] = [];
    for (const [sid, rt] of Object.entries(runtimeBySession)) {
      if (isBusyStatus(rt.status) || rt.isCompacting) {
        ids.push(sid);
      }
    }
    return ids;
  }, [runtimeBySession]);

  const runningSessionId = runningSessionIds[0] ?? null;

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

  /** 按 sessionId 更新运行态 */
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

  /** 解析指定会话对应的模型配置（后台会话独立使用自身绑定的模型） */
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

  /** 切换当前模型（若在已有会话中，同步更新该会话绑定的 modelId） */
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

  /** 保存多模型配置至服务端 SQLite（空 API Key 自动保留原值，前端只接收脱敏结果） */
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

  // 一次性清理旧版未登录时期的浏览器本地缓存，避免残留明文 API Key 或历史会话
  useEffect(() => {
    try {
      window.localStorage.removeItem('sellbino_harness_config_v1');
      window.localStorage.removeItem('sellbino_model_profiles_v2');
      window.localStorage.removeItem('sellbino_sessions_v1');
    } catch {
      // ignore
    }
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

  // 护栏 2：若用户仍强行关闭/刷新页面，在 pagehide 时立刻将运行中会话标为已中断并 keepalive 落盘 + abort
  useEffect(() => {
    if (!userId) return;
    const handlePageHide = () => {
      const activeIds = Array.from(abortControllersRef.current.keys());
      if (activeIds.length === 0) return;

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

  // 组件卸载时清理定时器与活动请求
  useEffect(() => {
    return () => {
      for (const timer of persistTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      persistTimersRef.current.clear();
      for (const timer of dequeueTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      dequeueTimersRef.current.clear();
      dequeuingSessionsRef.current.clear();
      abortAllRuns('unload');
    };
  }, [abortAllRuns]);

  // 登录态就绪或切换账号时，从服务端按 userId 拉取脱敏模型列表与历史会话
  useEffect(() => {
    if (!userId) {
      abortAllRuns('logout');
      for (const timer of persistTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      persistTimersRef.current.clear();
      for (const timer of dequeueTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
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
      setWatchingAdsSync(false);
      watchingAdsSyncSessionIdRef.current = null;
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
          const json = (await modelsRes.json()) as {
            ok?: boolean;
            registry?: ModelRegistryState;
          };
          if (json.ok && json.registry?.models?.length) {
            loadedRegistry = json.registry;
          }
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
          if (json.ok && Array.isArray(json.sessions)) {
            loadedSessions = json.sessions;
          }
        } catch {
          // ignore
        }
      }

      if (cancelled) return;

      // 冷启动自愈：将上次被强杀/崩溃中断的未完成会话自动标记为已中断并回写落盘
      const recoveredToPersist: HarnessSessionRecord[] = [];
      const sanitizedSessions = loadedSessions.map((sess) => {
        const { session: nextSess, recovered } = recoverInterruptedSession(sess);
        latestSessionMapRef.current.set(nextSess.id, nextSess);
        if (recovered && nextSess.messages.length > 0) {
          recoveredToPersist.push(nextSess);
        }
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

      // 仅当本机近期有明确由对话触发的异步广告报表任务时才续接监听，避免后台 Cron 自动同步误向历史会话发消息
      const pendingSyncSid = loadPendingAdsSyncSessionId(userId);
      const validPendingSyncSid =
        pendingSyncSid && sanitizedSessions.some((s) => s.id === pendingSyncSid)
          ? pendingSyncSid
          : null;
      if (validPendingSyncSid) {
        try {
          const syncRes = await fetch('/api/amazon/ads-sync');
          if (syncRes.ok && !cancelled) {
            const syncJson = (await syncRes.json()) as { ok?: boolean; status?: string };
            if (syncJson.ok && syncJson.status === 'syncing') {
              watchingAdsSyncSessionIdRef.current = validPendingSyncSid;
              setWatchingAdsSync(true);
            } else {
              clearPendingAdsSyncSessionId(userId);
            }
          }
        } catch {
          // ignore
        }
      } else if (pendingSyncSid) {
        clearPendingAdsSyncSessionId(userId);
      }
    }

    void hydrate();
    return () => {
      cancelled = true;
    };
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

  const applyStreamEventForSession = useCallback(
    (
      sessionId: string,
      event: HarnessStreamEvent,
      assistantMsgId: string,
      checkpointLabel?: string
    ) => {
      switch (event.type) {
        case 'thought':
          updateSessionById(sessionId, (s) => ({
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
          break;

        case 'tool_start':
          updateSessionById(sessionId, (s) => ({
            ...s,
            messages: s.messages.map((m) =>
              m.id === assistantMsgId
                ? { ...m, toolCalls: [...(m.toolCalls ?? []), event.call] }
                : m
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
          break;

        case 'tool_result':
          updateSessionById(sessionId, (s) => ({
            ...s,
            messages: s.messages.map((m) =>
              m.id === assistantMsgId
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
          // 若工具触发了后台 Amazon Ads 异步报表同步，则精准绑定该 sessionId 开启后台监听
          if (
            event.result &&
            typeof event.result === 'object' &&
            (event.result as { adsSyncStatus?: string }).adsSyncStatus === 'syncing'
          ) {
            watchingAdsSyncSessionIdRef.current = sessionId;
            savePendingAdsSyncSessionId(userId, sessionId);
            setWatchingAdsSync(true);
          }
          break;

        case 'approvals_required':
          updateRuntimeById(sessionId, (rt) => ({ ...rt, status: 'waiting_approval' }));
          updateSessionById(
            sessionId,
            (s) => ({
              ...s,
              pendingApprovalBatch: event.batch,
              messages: s.messages.map((m) =>
                m.id === assistantMsgId ? { ...m, streaming: false } : m
              ),
              traces: [
                ...s.traces.map((t) => (t.status === 'running' ? { ...t, status: 'success' as const } : t)),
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
          markUnreadIfBackground(sessionId);
          setTimeout(
            () => saveCheckpointForSession(sessionId, `批量审批前 (${event.batch.approvals.length} 项)`),
            50
          );
          break;

        case 'sandbox_artifact':
          updateSessionById(sessionId, (s) => ({
            ...s,
            artifact: event.artifact,
          }));
          if (activeSessionIdRef.current === sessionId) {
            onArtifactReady?.();
          }
          break;

        case 'session_renamed':
          if (event.title) {
            const nextTitle = event.title;
            updateSessionById(
              sessionId,
              (s) => ({
                ...s,
                title: nextTitle,
              }),
              { immediatePersist: true }
            );
          }
          break;

        case 'text_delta':
          updateSessionById(sessionId, (s) => ({
            ...s,
            messages: s.messages.map((m) =>
              m.id === assistantMsgId ? { ...m, content: m.content + event.delta } : m
            ),
          }));
          break;

        case 'token_usage':
          updateSessionById(sessionId, (s) => ({
            ...s,
            totalTokens: s.totalTokens + event.tokens,
          }));
          break;

        case 'context_compacted': {
          const boundaryMsg: HarnessMessage = {
            id: `cmp-mid-${Date.now()}`,
            role: 'assistant',
            createdAt: Date.now(),
            isCompactionBoundary: true,
            content: `[运行中途已自动优化上下文 · ${event.beforeTokens.toLocaleString()} → ${event.afterTokens.toLocaleString()} Tokens]\n${event.summary}`,
          };
          updateSessionById(sessionId, (s) => {
            const idx = s.messages.findIndex((m) => m.id === assistantMsgId);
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
          break;
        }

        case 'guardrail_triggered':
          updateRuntimeById(sessionId, (rt) => ({ ...rt, status: 'halted_guardrail' }));
          updateSessionById(
            sessionId,
            (s) => ({
              ...s,
              messages: s.messages.map((m) =>
                m.id === assistantMsgId ? { ...m, streaming: false } : m
              ),
              traces: [
                ...s.traces.map((t) => (t.status === 'running' ? { ...t, status: 'warning' as const } : t)),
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
          markUnreadIfBackground(sessionId);
          break;

        case 'run_completed':
          updateRuntimeById(sessionId, (rt) => ({
            ...rt,
            status: rt.status === 'halted_guardrail' ? rt.status : 'completed',
          }));
          updateSessionById(
            sessionId,
            (s) => ({
              ...s,
              pendingApprovalBatch: null,
              messages: s.messages.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      streaming: false,
                      interrupted: false,
                      followups:
                        event.followups && event.followups.length > 0
                          ? event.followups
                          : m.followups,
                    }
                  : m
              ),
              traces: [
                ...s.traces.map((t) => (t.status === 'running' ? { ...t, status: 'success' as const } : t)),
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
          markUnreadIfBackground(sessionId);
          setTimeout(
            () => saveCheckpointForSession(sessionId, checkpointLabel ?? '任务完成快照'),
            60
          );
          break;

        case 'error':
          updateRuntimeById(sessionId, (rt) => ({ ...rt, status: 'error' }));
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
                        ? `${m.content}\n\n❌ ${event.message}`
                        : `❌ ${event.message}`,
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
          break;
      }
    },
    [
      markUnreadIfBackground,
      onArtifactReady,
      saveCheckpointForSession,
      updateRuntimeById,
      updateSessionById,
      userId,
    ]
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
            (s) => ({
              ...s,
              messages: s.messages.filter((m) => m.id !== assistantMsgId),
            }),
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
            applyStreamEventForSession(sessionId, event, assistantMsgId, opts?.checkpointLabel);
          }
        }

        // 兜底：若 SSE 提前 EOF 却没收到任何终结事件（例如网关超时、服务端重启），避免状态永久卡死在 running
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
          // 主动引导中断 / 手动停止 / 回滚 / 删除 / 登出 / 页面卸载：由对应触发方接管状态，不报红错
          if (abortReason === 'steer') {
            // 若上轮占位助手消息完全为空，直接清理掉；若已有部分内容或工具卡片，则收尾 streaming 标记
            updateSessionById(sessionId, (s) => ({
              ...s,
              messages: s.messages
                .map((m) =>
                  m.id === assistantMsgId ? { ...m, streaming: false } : m
                )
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
      applyStreamEventForSession,
      markUnreadIfBackground,
      updateRuntimeById,
      updateSessionById,
    ]
  );

  /** 语义级上下文优化（按 sessionId 独立执行） */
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

        const latestSess =
          latestSessionMapRef.current.get(sessionId) ?? currentSess;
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

  /** 内部真正向指定会话派发一条用户消息 */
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
          if (compacted) {
            effectiveHistory = compacted;
          }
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

  /**
   * 发送消息（仅作用于当前会话，完全不影响其他后台运行中的会话）：
   * - 空闲态：直接执行
   * - 当前会话处理中 + 默认 Enter：优雅进入该会话的待发队列（Queue）
   * - 当前会话处理中 + Cmd/Ctrl+Enter（steerNow=true）：仅中断当前会话并作为引导发出
   */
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

  /** 手动停止当前会话正在进行的生成（保留已获取的工具卡片与部分内容，并支持一键重试） */
  const stopCurrentRun = useCallback(() => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    const rt = runtimeBySessionRef.current[sid];
    if (!rt || !isBusyStatus(rt.status) || rt.isCompacting) return;

    const msgId = activeRunMsgIdRef.current.get(sid);
    abortSessionRun(sid, 'manual_stop');
    updateRuntimeById(sid, (prev) => ({
      ...prev,
      status: 'idle',
    }));
    updateSessionById(
      sid,
      (s) => applyInterruptedStateToSession(s, '已手动停止本次推理', msgId),
      { immediatePersist: true }
    );
  }, [abortSessionRun, updateRuntimeById, updateSessionById]);

  /**
   * 重试被中断或出错的助手消息（仅作用于当前会话）：
   * - 若该条消息已有 completed 工具调用（如 7 张卡片已拉完、在 Step 2 汇总时中断），
   *   则保留已渲染的卡片与数据缓存，直接续跑 Step 2 结论，避免重复拉取亚马逊接口；
   * - 若尚无已完成工具，则移除该残缺/报错消息并原样重跑上一条用户指令。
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
        // 保留已完成工具卡片，清理中断/错误标记，直接基于缓存数据续跑结论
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
        const keptMessages = [
          ...currentSess.messages.slice(0, msgIdx),
          cleanedTarget,
        ];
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

      let promptToRun: string;
      let historyForLlm: HarnessMessage[];

      if (prevMsg?.role === 'user' && prevMsg.content.trim().length > 0) {
        promptToRun = prevMsg.content;
        historyForLlm = buildEffectiveLlmHistory(currentSess.messages.slice(0, msgIdx - 1));
      } else {
        promptToRun = '上次分析或任务在执行途中被意外中断，请基于已有上下文继续完成并给出最终结论。';
        historyForLlm = buildEffectiveLlmHistory(messagesWithoutBroken);
      }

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

  /** 后台异步监听 Amazon Ads 报表同步进度：完成后按原会话精准推送通知 */
  useEffect(() => {
    if (!watchingAdsSync || !userId) return;

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch('/api/amazon/ads-sync');
        if (!res.ok || cancelled) return;
        if (res.status === 401) {
          notifyUnauthorized();
          return;
        }
        const json = (await res.json()) as {
          ok?: boolean;
          status?: 'idle' | 'syncing' | 'ready' | 'error';
          error?: string;
          summary?: {
            totalAdSpend30d: number;
            totalAdSales30d: number;
            blendedAcos: number;
            startDate: string;
            endDate: string;
          };
        };
        if (cancelled) return;

        if (json.status === 'ready' && json.summary) {
          setWatchingAdsSync(false);
          clearPendingAdsSyncSessionId(userId);
          const s = json.summary;
          const targetSessionId = watchingAdsSyncSessionIdRef.current;
          watchingAdsSyncSessionIdRef.current = null;

          if (!targetSessionId) return;

          const proactiveMsg: HarnessMessage = {
            id: `ast-sync-${Date.now()}`,
            role: 'assistant',
            createdAt: Date.now(),
            content:
              `**亚马逊近 30 天广告归因报表已同步完成**（统计周期 \`${s.startDate} ~ ${s.endDate}\`）：\n\n` +
              `- **全店广告花费**：\`$${s.totalAdSpend30d.toLocaleString()}\`\n` +
              `- **广告归因销售额**：\`$${s.totalAdSales30d.toLocaleString()}\`\n` +
              `- **综合广告 ACOS**：\`${s.blendedAcos}%\`\n\n` +
              `数据已缓存 6 小时，是否需要我结合最新广告数据为你重新做一次完整的店铺早检？`,
            followups: [
              '结合最新广告数据重新做一次店铺早检',
              '排查 ACOS 偏高的 SKU 并给出调价建议',
            ],
          };

          updateSessionById(
            targetSessionId,
            (sess) => ({
              ...sess,
              messages: [...sess.messages, proactiveMsg],
              traces: [
                ...sess.traces,
                {
                  id: `tr-sync-${Date.now()}`,
                  stepIndex: sess.traces.length + 1,
                  type: 'thought',
                  title: '自主 Agent 通知：Amazon Ads 30 天归因报表已同步完成',
                  detail: `广告花费 $${s.totalAdSpend30d} · 归因销售 $${s.totalAdSales30d} · ACOS ${s.blendedAcos}%`,
                  timestamp: Date.now(),
                  status: 'success',
                },
              ],
            }),
            { immediatePersist: true, bumpToTop: true }
          );
          markUnreadIfBackground(targetSessionId);
        } else if (json.status === 'error') {
          setWatchingAdsSync(false);
          clearPendingAdsSyncSessionId(userId);
          const targetSessionId = watchingAdsSyncSessionIdRef.current;
          watchingAdsSyncSessionIdRef.current = null;
          if (!targetSessionId) return;

          updateSessionById(
            targetSessionId,
            (sess) => ({
              ...sess,
              messages: [
                ...sess.messages,
                {
                  id: `ast-sync-err-${Date.now()}`,
                  role: 'assistant',
                  createdAt: Date.now(),
                  isError: true,
                  content: `后台同步亚马逊近 30 天广告报表时遇到异常：${json.error || '请稍后重试'}`,
                },
              ],
            }),
            { immediatePersist: true }
          );
          markUnreadIfBackground(targetSessionId);
        } else if (json.status === 'idle') {
          setWatchingAdsSync(false);
          clearPendingAdsSyncSessionId(userId);
          watchingAdsSyncSessionIdRef.current = null;
        }
      } catch {
        // ignore transient network errors
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [watchingAdsSync, userId, markUnreadIfBackground, updateSessionById]);

  /** 任意会话当前轮收敛完成且该会话队列不为空时，独立自动出队执行下一条排队消息（不受 effect cleanup 误杀） */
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
        updateRuntimeById(sid, (prev) => ({
          ...prev,
          queuedPrompts: rest,
        }));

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
    const rt = runtimeBySessionRef.current[sid];
    const target = rt?.queuedPrompts[index];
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
    updateRuntimeById(sid, () => ({
      status: 'idle',
      isCompacting: false,
      queuedPrompts: [],
    }));
  };

  /** 新建会话：不中断其他正在后台运行的会话 */
  const createSession = () => {
    setActiveSessionId(null);
    syncSessionIdToUrl(null);
    setActiveModelId(resolvePreferredNewSessionModelId(modelRegistry, sessions, userId));
  };

  /** 切换会话：不中断原会话，无缝保留后台运行态并在切回时自动恢复气泡与轨迹 */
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

        // 保留本地正在后台运行的会话实时内存态，防止刷新列表覆盖流式进度
        const merged = json.sessions.map((remote) => {
          if (abortControllersRef.current.has(remote.id)) {
            return latestSessionMapRef.current.get(remote.id) ?? remote;
          }
          const { session: recovered } = recoverInterruptedSession(remote);
          latestSessionMapRef.current.set(recovered.id, recovered);
          return recovered;
        });

        // 若有本地刚创建、尚未落盘的运行中会话，也一并保留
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
    runningSessionId,
    runningSessionIds,
    unreadSessionIds,
    messages,
    traces,
    checkpoints,
    pendingApprovalBatch,
    artifact,
    status,
    isCompacting,
    totalTokens,
    queuedPrompts,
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
