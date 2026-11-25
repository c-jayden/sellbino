'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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
    totalTokens: 0,
  };
}

/**
 * useHarnessSession — 按登录用户隔离的多会话 + 服务端多模型 + 队列与即时引导（Queue & Steer）核心状态机
 */
export function useHarnessSession(userId: string | null, onArtifactReady?: () => void) {
  const [modelRegistry, setModelRegistryState] = useState<ModelRegistryState>(DEFAULT_REGISTRY);
  const [sessions, setSessions] = useState<HarnessSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeModelId, setActiveModelId] = useState<string>(BUILTIN_DEMO_MODEL.id);
  const [hydrated, setHydrated] = useState(false);

  const [messages, setMessages] = useState<HarnessMessage[]>([]);
  const [traces, setTraces] = useState<TraceStep[]>([]);
  const [checkpoints, setCheckpoints] = useState<HarnessCheckpoint[]>([]);
  const [pendingApprovalBatch, setPendingApprovalBatch] = useState<PendingApprovalBatch | null>(null);
  const [artifact, setArtifact] = useState<SandboxArtifact | null>(null);
  const [status, setStatus] = useState<HarnessRunStatus>('idle');
  const [isCompacting, setIsCompacting] = useState(false);
  const [totalTokens, setTotalTokens] = useState(0);

  /** 消息队列：AI 处理中发送的新消息进入队列，本轮结束后自动出队执行 */
  const [queuedPrompts, setQueuedPrompts] = useState<string[]>([]);
  /** 存在未读新消息的会话 ID 列表（仅在用户点开对应会话后清除） */
  const [unreadSessionIds, setUnreadSessionIds] = useState<string[]>([]);
  /** 后台 Amazon Ads 30 天报表异步同步监听（同步完成后主动推送 Agent 消息提醒用户） */
  const [watchingAdsSync, setWatchingAdsSync] = useState(false);
  const watchingAdsSyncSessionIdRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const activeModel =
    modelRegistry.models.find((m) => m.id === activeModelId) ??
    modelRegistry.models.find((m) => m.id === modelRegistry.defaultModelId) ??
    BUILTIN_DEMO_MODEL;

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

  // 登录态就绪或切换账号时，从服务端按 userId 拉取脱敏模型列表与历史会话
  useEffect(() => {
    if (!userId) {
      setModelRegistryState(DEFAULT_REGISTRY);
      setActiveModelId(BUILTIN_DEMO_MODEL.id);
      setSessions([]);
      setActiveSessionId(null);
      setMessages([]);
      setTraces([]);
      setCheckpoints([]);
      setPendingApprovalBatch(null);
      setArtifact(null);
      setStatus('idle');
      setTotalTokens(0);
      setQueuedPrompts([]);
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

      setModelRegistryState(loadedRegistry);
      const preferredNewModelId = resolvePreferredNewSessionModelId(
        loadedRegistry,
        loadedSessions,
        userId
      );
      setActiveModelId(preferredNewModelId);
      setSessions(loadedSessions);

      const urlSessionId = readSessionIdFromUrl();
      const matched = urlSessionId
        ? loadedSessions.find((s) => s.id === urlSessionId)
        : undefined;

      if (matched) {
        setActiveSessionId(matched.id);
        setActiveModelId(
          matched.modelId && loadedRegistry.models.some((m) => m.id === matched.modelId)
            ? matched.modelId
            : preferredNewModelId
        );
        setMessages(matched.messages ?? []);
        setTraces(matched.traces ?? []);
        setCheckpoints(matched.checkpoints ?? []);
        setArtifact(matched.artifact ?? null);
        setTotalTokens(matched.totalTokens ?? 0);
        setPendingApprovalBatch(matched.pendingApprovalBatch ?? null);
        setStatus(matched.pendingApprovalBatch ? 'waiting_approval' : 'idle');
      } else {
        setActiveSessionId(null);
        setMessages([]);
        setTraces([]);
        setCheckpoints([]);
        setArtifact(null);
        setTotalTokens(0);
        if (urlSessionId) syncSessionIdToUrl(null);
      }

      setHydrated(true);

      // 登录后自动检查该账号是否有未收尾的亚马逊广告后台报表任务（无缝续接）
      try {
        const syncRes = await fetch('/api/amazon/ads-sync');
        if (syncRes.ok && !cancelled) {
          const syncJson = (await syncRes.json()) as { ok?: boolean; status?: string };
          if (syncJson.ok && syncJson.status === 'syncing') {
            watchingAdsSyncSessionIdRef.current = matched?.id ?? loadedSessions[0]?.id ?? null;
            setWatchingAdsSync(true);
          }
        }
      } catch {
        // ignore
      }
    }

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const sessionsRef = useRef<HarnessSessionRecord[]>(sessions);
  sessionsRef.current = sessions;

  // 自动同步当前活动会话到服务端 SQLite（纯函数更新 state + 独立构建持久化载荷，避免 React 并发模式漏同步）
  useEffect(() => {
    if (!hydrated || !userId || !activeSessionId) return;

    const current = sessionsRef.current.find((s) => s.id === activeSessionId);
    if (!current) return;

    const firstUserMsg = messages.find((m) => m.role === 'user')?.content;
    const autoTitle =
      current.title === '新运营会话' && firstUserMsg ? firstUserMsg.slice(0, 18) : current.title;
    const updatedSession: HarnessSessionRecord = {
      ...current,
      title: autoTitle,
      modelId: activeModelId,
      updatedAt: Date.now(),
      messages,
      traces,
      checkpoints,
      artifact,
      pendingApprovalBatch,
      totalTokens,
    };

    setSessions((prev) => prev.map((s) => (s.id === activeSessionId ? updatedSession : s)));

    if (updatedSession.messages.length === 0) return;

    const timer = window.setTimeout(() => {
      void fetch('/api/sessions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedSession),
      }).catch(() => {});
    }, 300);

    return () => window.clearTimeout(timer);
  }, [
    hydrated,
    userId,
    activeSessionId,
    activeModelId,
    messages,
    traces,
    checkpoints,
    artifact,
    pendingApprovalBatch,
    totalTokens,
  ]);

  const latestRef = useRef({
    messages,
    traces,
    artifact,
    totalTokens,
    activeModel,
    activeSessionId,
    status,
  });
  latestRef.current = {
    messages,
    traces,
    artifact,
    totalTokens,
    activeModel,
    activeSessionId,
    status,
  };

  const buildPayloadConfig = useCallback(() => {
    const m = latestRef.current.activeModel;
    return {
      modelId: m.id,
      mode: m.mode,
      maxSteps: m.maxSteps,
      tokenBudget: m.tokenBudget,
    };
  }, []);

  const buildEffectiveLlmHistory = (allMessages: HarnessMessage[]): HarnessMessage[] => {
    for (let i = allMessages.length - 1; i >= 0; i -= 1) {
      if (allMessages[i].isCompactionBoundary) {
        return allMessages.slice(i);
      }
    }
    return allMessages;
  };

  const saveCheckpoint = useCallback((label: string) => {
    const snap = latestRef.current;
    setCheckpoints((prev) => [
      ...prev,
      {
        id: `cp-${Date.now()}`,
        label,
        createdAt: Date.now(),
        messages: structuredClone(snap.messages),
        traces: structuredClone(snap.traces),
        artifact: snap.artifact ? structuredClone(snap.artifact) : null,
        totalTokens: snap.totalTokens,
      },
    ]);
  }, []);

  const applyStreamEvent = (
    event: HarnessStreamEvent,
    assistantMsgId: string,
    checkpointLabel?: string
  ) => {
    switch (event.type) {
      case 'thought':
        setTraces((prev) => [
          ...prev,
          {
            id: `tr-${Date.now()}-${Math.random()}`,
            stepIndex: event.stepIndex,
            type: 'thought',
            title: event.title,
            detail: event.content,
            timestamp: Date.now(),
            status: 'running',
          },
        ]);
        break;

      case 'tool_start':
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId ? { ...m, toolCalls: [...(m.toolCalls ?? []), event.call] } : m
          )
        );
        setTraces((prev) => [
          ...prev,
          {
            id: `tr-${event.call.callId}`,
            stepIndex: event.stepIndex,
            type: 'tool_call',
            title: `调用工具：${event.call.toolName}`,
            detail: `权限等级: ${event.call.riskLevel} | 入参: ${JSON.stringify(event.call.args)}`,
            timestamp: Date.now(),
            status: 'running',
          },
        ]);
        break;

      case 'tool_result':
        setMessages((prev) =>
          prev.map((m) =>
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
          )
        );
        setTraces((prev) =>
          prev.map((t) =>
            t.id === `tr-${event.callId}`
              ? {
                  ...t,
                  status: 'success',
                  detail: t.detail
                    ? `${t.detail} | 耗时: ${event.durationMs}ms`
                    : `耗时: ${event.durationMs}ms`,
                }
              : t
          )
        );
        // 若工具触发了后台 Amazon Ads 异步报表同步，则开启后台监听，完成后主动发消息通知用户
        if (
          event.result &&
          typeof event.result === 'object' &&
          (event.result as { adsSyncStatus?: string }).adsSyncStatus === 'syncing'
        ) {
          watchingAdsSyncSessionIdRef.current = latestRef.current.activeSessionId;
          setWatchingAdsSync(true);
        }
        break;

      case 'approvals_required':
        setPendingApprovalBatch(event.batch);
        setStatus('waiting_approval');
        setTraces((prev) => [
          ...prev,
          {
            id: `tr-appr-${event.batch.resumeToken}`,
            stepIndex: event.stepIndex,
            type: 'approval',
            title: `HITL 批量挂起审批（${event.batch.approvals.length} 项）`,
            detail: event.batch.approvals.map((a) => a.toolName).join(' + '),
            timestamp: Date.now(),
            status: 'paused',
          },
        ]);
        setTimeout(() => saveCheckpoint(`批量审批前 (${event.batch.approvals.length} 项)`), 50);
        break;

      case 'sandbox_artifact':
        setArtifact(event.artifact);
        onArtifactReady?.();
        break;

      case 'session_renamed':
        if (event.title && latestRef.current.activeSessionId) {
          const sid = latestRef.current.activeSessionId;
          const nextTitle = event.title;
          setSessions((prev) => {
            const next = prev.map((s) =>
              s.id === sid ? { ...s, title: nextTitle, updatedAt: Date.now() } : s
            );
            const target = next.find((s) => s.id === sid);
            if (target && target.messages.length > 0) {
              void fetch('/api/sessions', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(target),
              }).catch(() => {});
            }
            return next;
          });
        }
        break;

      case 'text_delta':
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? { ...m, content: m.content + event.delta } : m))
        );
        break;

      case 'token_usage':
        setTotalTokens((prev) => prev + event.tokens);
        break;

      case 'context_compacted': {
        const boundaryMsg: HarnessMessage = {
          id: `cmp-mid-${Date.now()}`,
          role: 'assistant',
          createdAt: Date.now(),
          isCompactionBoundary: true,
          content: `[运行中途已自动优化上下文 · ${event.beforeTokens.toLocaleString()} → ${event.afterTokens.toLocaleString()} Tokens]\n${event.summary}`,
        };
        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === assistantMsgId);
          if (idx === -1) return [...prev, boundaryMsg];
          return [...prev.slice(0, idx), boundaryMsg, ...prev.slice(idx)];
        });
        setTotalTokens(event.afterTokens);
        setTraces((prev) => [
          ...prev,
          {
            id: `tr-mid-compact-${Date.now()}`,
            stepIndex: event.stepIndex,
            type: 'thought',
            title: '中途自动优化上下文完成',
            detail: `上下文已从 ${event.beforeTokens.toLocaleString()} Tokens 压缩至 ${event.afterTokens.toLocaleString()} Tokens，推理循环继续执行。`,
            timestamp: Date.now(),
            status: 'success',
          },
        ]);
        break;
      }

      case 'guardrail_triggered':
        setStatus('halted_guardrail');
        setTraces((prev) => [
          ...prev,
          {
            id: `tr-guard-${Date.now()}`,
            stepIndex: prev.length + 1,
            type: 'guardrail',
            title: `护栏熔断 [${event.code}]`,
            detail: event.reason,
            timestamp: Date.now(),
            status: 'error',
          },
        ]);
        break;

      case 'run_completed':
        setPendingApprovalBatch(null);
        setStatus((prev) => (prev === 'halted_guardrail' ? prev : 'completed'));
        if (event.followups && event.followups.length > 0) {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantMsgId ? { ...m, followups: event.followups } : m))
          );
        }
        setTraces((prev) => [
          ...prev,
          {
            id: `tr-done-${Date.now()}`,
            stepIndex: prev.length + 1,
            type: 'final_answer',
            title: '执行环收敛完成',
            detail: `本轮消耗 ${event.totalTokens} Tokens`,
            timestamp: Date.now(),
            status: 'success',
          },
        ]);
        setTimeout(() => saveCheckpoint(checkpointLabel ?? '任务完成快照'), 60);
        break;

      case 'error':
        setStatus('error');
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? { ...m, content: `❌ ${event.message}` } : m))
        );
        break;
    }
  };

  const executeRequest = useCallback(
    async (
      reqBody: HarnessRequestPayload,
      opts?: { initialStatus?: HarnessRunStatus; checkpointLabel?: string }
    ) => {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setStatus(opts?.initialStatus ?? 'running');
      const assistantMsgId = `asst-${Date.now()}`;

      setMessages((prev) => [
        ...prev,
        {
          id: assistantMsgId,
          role: 'assistant',
          content: '',
          createdAt: Date.now(),
          toolCalls: [],
          isSelfHeal: Boolean(reqBody.sandboxErrorReport),
        },
      ]);

      try {
        const res = await fetch('/api/harness', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(reqBody),
          signal: controller.signal,
        });
        if (res.status === 401) {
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
            applyStreamEvent(event, assistantMsgId, opts?.checkpointLabel);
          }
        }
      } catch (err) {
        // 如果是用户主动按 Cmd+Enter 引导中断，静默收尾不报红错
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        setStatus('error');
        const msg = err instanceof Error ? err.message : String(err);
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? { ...m, content: `❌ 请求异常：${msg}` } : m))
        );
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saveCheckpoint, onArtifactReady]
  );

  /** 语义级上下文优化（手动 /compact、点击 Token 环，或超 85% 预算发新消息时自动触发） */
  const runContextCompaction = useCallback(
    async (mode: 'manual' | 'auto' = 'manual'): Promise<HarnessMessage[] | null> => {
      const currentMsgs = latestRef.current.messages;
      const effectiveMsgs = buildEffectiveLlmHistory(currentMsgs);
      if (effectiveMsgs.length <= 2) return null;

      saveCheckpoint(
        mode === 'auto' ? '自动优化上下文前快照' : '优化上下文前快照 (/compact)'
      );
      setIsCompacting(true);
      setStatus('running');
      try {
        const res = await fetch('/api/harness/compact', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: effectiveMsgs, config: buildPayloadConfig() }),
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

        const afterTokens =
          json.compactedTokens ?? Math.max(300, Math.round(latestRef.current.totalTokens * 0.2));
        const boundaryMsg: HarnessMessage = {
          id: `cmp-${Date.now()}`,
          role: 'assistant',
          createdAt: Date.now(),
          isCompactionBoundary: true,
          content: `[${mode === 'auto' ? '已自动优化上下文' : '上下文语义优化锚点'}]\n${json.summary}`,
        };
        setMessages((prev) => [...prev, boundaryMsg]);
        setTotalTokens(afterTokens);
        setPendingApprovalBatch(null);
        setTraces((prev) => [
          ...prev,
          {
            id: `tr-compact-${Date.now()}`,
            stepIndex: prev.length + 1,
            type: 'thought',
            title: mode === 'auto' ? '上下文达预算阈值，已自动语义压缩' : '手动触发上下文语义优化',
            detail: `Token 水位已回落至 ${afterTokens.toLocaleString()}，后续对话基于精简锚点继续。`,
            timestamp: Date.now(),
            status: 'success',
          },
        ]);
        if (mode === 'manual') {
          setStatus('completed');
        }
        return [boundaryMsg];
      } catch {
        if (mode === 'manual') {
          setStatus('error');
        }
        return null;
      } finally {
        setIsCompacting(false);
      }
    },
    [buildPayloadConfig, saveCheckpoint]
  );

  const runManualCompact = () => runContextCompaction('manual');

  /** 内部真正派发一条用户消息（若 Token 水位 >= 85%，先自动完成语义压缩并更新圆环与分割锚点） */
  const dispatchPromptNow = useCallback(
    (trimmed: string, isSteer = false) => {
      void (async () => {
        setPendingApprovalBatch(null);
        let effectiveHistory = buildEffectiveLlmHistory(latestRef.current.messages);

        const budget = Math.max(1, latestRef.current.activeModel.tokenBudget);
        const shouldAutoCompact =
          !isSteer &&
          latestRef.current.totalTokens >= budget * 0.85 &&
          effectiveHistory.length > 2;

        if (shouldAutoCompact) {
          const compacted = await runContextCompaction('auto');
          if (compacted) {
            effectiveHistory = compacted;
          }
        }

        const userMsg: HarnessMessage = {
          id: `usr-${Date.now()}`,
          role: 'user',
          content: trimmed,
          createdAt: Date.now(),
        };

        if (!latestRef.current.activeSessionId) {
          const firstModelId = latestRef.current.activeModel.id;
          saveLastSessionFirstModelId(userId, firstModelId);
          const fresh: HarnessSessionRecord = {
            ...createEmptySession(firstModelId),
            title: trimmed.slice(0, 18),
            messages: [userMsg],
          };
          setActiveSessionId(fresh.id);
          syncSessionIdToUrl(fresh.id);
          setSessions((prev) => [fresh, ...prev]);
        }

        if (isSteer) {
          setTraces((prev) => [
            ...prev,
            {
              id: `tr-steer-${Date.now()}`,
              stepIndex: prev.length + 1,
              type: 'thought',
              title: '用户触发即时引导（Steering 中断）',
              detail: `已中止上轮生成并立即切入新指令：${trimmed}`,
              timestamp: Date.now(),
              status: 'warning',
            },
          ]);
        }

        setMessages((prev) => [...prev, userMsg]);
        await executeRequest(
          { prompt: trimmed, history: effectiveHistory, config: buildPayloadConfig() },
          { checkpointLabel: trimmed.slice(0, 18) }
        );
      })();
    },
    [buildPayloadConfig, executeRequest, runContextCompaction, userId]
  );

  /**
   * 发送消息：
   * - 空闲态：直接执行
   * - AI 处理中 + 默认 Enter：优雅进入待发队列（Queue），本轮收敛后自动出队执行
   * - AI 处理中 + Cmd/Ctrl+Enter（steerNow=true）：立即 Abort 中断当前轮并作为引导发出！
   */
  const sendPrompt = (text: string, opts?: { steerNow?: boolean }) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    if (trimmed.toLowerCase() === '/compact') {
      if (status !== 'running' && status !== 'self_healing') {
        void runManualCompact();
      }
      return;
    }

    const busy = status === 'running' || status === 'self_healing';
    if (busy) {
      if (opts?.steerNow) {
        abortControllerRef.current?.abort();
        dispatchPromptNow(trimmed, true);
      } else {
        setQueuedPrompts((prev) => [...prev, trimmed]);
      }
      return;
    }

    dispatchPromptNow(trimmed, false);
  };

  /** 后台异步监听 Amazon Ads 报表同步进度：完成后由 Agent 主动发出通知与一键重检建议 */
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
          const s = json.summary;
          const targetSessionId = watchingAdsSyncSessionIdRef.current;
          watchingAdsSyncSessionIdRef.current = null;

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

          const isViewingTarget =
            !targetSessionId || targetSessionId === latestRef.current.activeSessionId;

          if (isViewingTarget) {
            setMessages((prev) => [...prev, proactiveMsg]);
            setTraces((prev) => [
              ...prev,
              {
                id: `tr-sync-${Date.now()}`,
                stepIndex: prev.length + 1,
                type: 'thought',
                title: '自主 Agent 通知：Amazon Ads 30 天归因报表已同步完成',
                detail: `广告花费 $${s.totalAdSpend30d} · 归因销售 $${s.totalAdSales30d} · ACOS ${s.blendedAcos}%`,
                timestamp: Date.now(),
                status: 'success',
              },
            ]);
          } else if (targetSessionId) {
            // 用户已切走至其他会话：将主动消息写入原会话并标为未读圆点，直到用户点开
            setSessions((prev) =>
              prev.map((sess) => {
                if (sess.id !== targetSessionId) return sess;
                const updated: HarnessSessionRecord = {
                  ...sess,
                  updatedAt: Date.now(),
                  messages: [...sess.messages, proactiveMsg],
                };
                void fetch('/api/sessions', {
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(updated),
                }).catch(() => {});
                return updated;
              })
            );
            setUnreadSessionIds((prev) =>
              prev.includes(targetSessionId) ? prev : [...prev, targetSessionId]
            );
          }
        } else if (json.status === 'error') {
          setWatchingAdsSync(false);
          setMessages((prev) => [
            ...prev,
            {
              id: `ast-sync-err-${Date.now()}`,
              role: 'assistant',
              createdAt: Date.now(),
              content: `后台同步亚马逊近 30 天广告报表时遇到异常：${json.error || '请稍后重试'}`,
            },
          ]);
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
  }, [watchingAdsSync, userId]);

  /** 当前轮收敛完成且队列不为空时，自动出队执行下一条排队消息 */
  useEffect(() => {
    if (
      (status === 'completed' || status === 'idle' || status === 'halted_guardrail') &&
      queuedPrompts.length > 0 &&
      !pendingApprovalBatch
    ) {
      const [nextPrompt, ...rest] = queuedPrompts;
      setQueuedPrompts(rest);
      const timer = window.setTimeout(() => {
        dispatchPromptNow(nextPrompt, false);
      }, 150);
      return () => window.clearTimeout(timer);
    }
  }, [status, queuedPrompts, pendingApprovalBatch, dispatchPromptNow]);

  const removeQueuedPrompt = (index: number) => {
    setQueuedPrompts((prev) => prev.filter((_, i) => i !== index));
  };

  const steerQueuedPrompt = (index: number) => {
    const target = queuedPrompts[index];
    if (!target) return;
    setQueuedPrompts((prev) => prev.filter((_, i) => i !== index));
    abortControllerRef.current?.abort();
    dispatchPromptNow(target, true);
  };

  const submitApprovalBatch = (decisions: ApprovalDecisionItem[]) => {
    if (!pendingApprovalBatch) return;
    const current = pendingApprovalBatch;
    setPendingApprovalBatch(null);
    const approvedCount = decisions.filter((d) => d.approved).length;
    void executeRequest(
      {
        history: buildEffectiveLlmHistory(latestRef.current.messages),
        approvalBatch: { resumeToken: current.resumeToken, decisions },
        config: buildPayloadConfig(),
      },
      { checkpointLabel: `HITL 批量审批 (${approvedCount}/${decisions.length} 批准)` }
    );
  };

  const reportSandboxError = useCallback(
    (brokenArtifact: SandboxArtifact, errorMessage: string) => {
      setTraces((prev) => [
        ...prev,
        {
          id: `tr-sbxerr-${Date.now()}`,
          stepIndex: prev.length + 1,
          type: 'sandbox_error',
          title: '沙盒探针捕获 Runtime Error',
          detail: `${errorMessage} -> 自动回传 Harness 触发 Self-Healing`,
          timestamp: Date.now(),
          status: 'warning',
        },
      ]);

      void executeRequest(
        {
          history: latestRef.current.messages,
          sandboxErrorReport: {
            artifactId: brokenArtifact.id,
            code: brokenArtifact.code,
            errorMessage,
            healAttempts: brokenArtifact.healAttempts + 1,
          },
          config: buildPayloadConfig(),
        },
        { initialStatus: 'self_healing', checkpointLabel: `沙盒自愈 v${brokenArtifact.version + 1}` }
      );
    },
    [buildPayloadConfig, executeRequest]
  );

  const restoreCheckpoint = (cp: HarnessCheckpoint) => {
    abortControllerRef.current?.abort();
    setMessages(structuredClone(cp.messages));
    setTraces(structuredClone(cp.traces));
    setArtifact(cp.artifact ? structuredClone(cp.artifact) : null);
    setTotalTokens(cp.totalTokens);
    setPendingApprovalBatch(null);
    setQueuedPrompts([]);
    setStatus('idle');
  };

  const createSession = () => {
    abortControllerRef.current?.abort();
    setActiveSessionId(null);
    syncSessionIdToUrl(null);
    setActiveModelId(resolvePreferredNewSessionModelId(modelRegistry, sessions, userId));
    setMessages([]);
    setTraces([]);
    setCheckpoints([]);
    setPendingApprovalBatch(null);
    setArtifact(null);
    setTotalTokens(0);
    setQueuedPrompts([]);
    setStatus('idle');
  };

  const switchSession = (sessionId: string) => {
    const target = sessions.find((s) => s.id === sessionId);
    if (!target) return;
    abortControllerRef.current?.abort();
    setUnreadSessionIds((prev) => prev.filter((id) => id !== sessionId));
    setActiveSessionId(target.id);
    syncSessionIdToUrl(target.id);
    setActiveModelId(
      target.modelId && modelRegistry.models.some((m) => m.id === target.modelId)
        ? target.modelId
        : resolvePreferredNewSessionModelId(modelRegistry, sessions, userId)
    );
    setMessages(target.messages ?? []);
    setTraces(target.traces ?? []);
    setCheckpoints(target.checkpoints ?? []);
    setArtifact(target.artifact ?? null);
    setTotalTokens(target.totalTokens ?? 0);
    setPendingApprovalBatch(target.pendingApprovalBatch ?? null);
    setQueuedPrompts([]);
    setStatus(target.pendingApprovalBatch ? 'waiting_approval' : 'idle');
  };

  const deleteSession = (sessionId: string) => {
    void fetch(`/api/sessions?id=${encodeURIComponent(sessionId)}`, { method: 'DELETE' }).catch(() => {});
    clearSessionDraft(userId ?? undefined, sessionId);
    const remaining = sessions.filter((s) => s.id !== sessionId);

    setSessions(remaining);
    setUnreadSessionIds((prev) => prev.filter((id) => id !== sessionId));
    if (sessionId === activeSessionId) {
      abortControllerRef.current?.abort();
      setActiveSessionId(null);
      syncSessionIdToUrl(null);
      setActiveModelId(resolvePreferredNewSessionModelId(modelRegistry, remaining, userId));
      setMessages([]);
      setTraces([]);
      setCheckpoints([]);
      setArtifact(null);
      setTotalTokens(0);
      setPendingApprovalBatch(null);
      setQueuedPrompts([]);
      setStatus('idle');
    }
  };

  const duplicateSession = (sessionId: string) => {
    const source = sessions.find((s) => s.id === sessionId);
    if (!source) return;
    const copy: HarnessSessionRecord = {
      ...structuredClone(source),
      id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: `${source.title} (副本)`,
      pendingApprovalBatch: null,
      updatedAt: Date.now(),
    };
    const nextList = [copy, ...sessions];
    setSessions(nextList);
    setActiveSessionId(copy.id);
    syncSessionIdToUrl(copy.id);
    setActiveModelId(
      copy.modelId && modelRegistry.models.some((m) => m.id === copy.modelId)
        ? copy.modelId
        : resolvePreferredNewSessionModelId(modelRegistry, nextList, userId)
    );
    setMessages(copy.messages);
    setTraces(copy.traces);
    setCheckpoints(copy.checkpoints);
    setArtifact(copy.artifact);
    setTotalTokens(copy.totalTokens);
    setPendingApprovalBatch(null);
    setQueuedPrompts([]);
    setStatus('idle');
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
    setSessions((prev) => {
      const next = prev.map((s) => (s.id === sessionId ? { ...s, title: trimmed, updatedAt: Date.now() } : s));
      const target = next.find((s) => s.id === sessionId);
      if (target && target.messages.length > 0) {
        void fetch('/api/sessions', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(target),
        }).catch(() => {});
      }
      return next;
    });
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
        const loaded = json.sessions;
        setSessions(loaded);

        if (openSessionId) {
          const target = loaded.find((s) => s.id === openSessionId);
          if (target) {
            abortControllerRef.current?.abort();
            setUnreadSessionIds((prev) => prev.filter((id) => id !== openSessionId));
            setActiveSessionId(target.id);
            syncSessionIdToUrl(target.id);
            setActiveModelId(
              target.modelId && modelRegistry.models.some((m) => m.id === target.modelId)
                ? target.modelId
                : resolvePreferredNewSessionModelId(modelRegistry, loaded, userId)
            );
            setMessages(target.messages ?? []);
            setTraces(target.traces ?? []);
            setCheckpoints(target.checkpoints ?? []);
            setArtifact(target.artifact ?? null);
            setTotalTokens(target.totalTokens ?? 0);
            setPendingApprovalBatch(target.pendingApprovalBatch ?? null);
            setQueuedPrompts([]);
            setStatus(target.pendingApprovalBatch ? 'waiting_approval' : 'idle');
          }
        }
      } catch {
        // ignore
      }
    },
    [modelRegistry, userId]
  );

  const runningSessionId =
    status === 'running' || status === 'self_healing' ? activeSessionId : null;

  return {
    modelRegistry,
    saveModelRegistry,
    activeModel,
    activeModelId,
    setActiveModelId,
    sessions,
    activeSessionId,
    hydrated,
    runningSessionId,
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
