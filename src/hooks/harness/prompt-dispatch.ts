'use client';

import type {
  HarnessMessage,
  HarnessRequestPayload,
  HarnessRunStatus,
  SandboxArtifact,
  TraceStep,
} from '@/lib/harness/protocol';
import {
  buildEffectiveLlmHistory,
  collectUnfinishedUserPrompts,
  createEmptySession,
  finalizeSteeredMessages,
} from './recovery';
import { saveLastSessionFirstModelId, syncSessionIdToUrl } from './storage';
import type { HarnessSessionRecord, ModelProfile } from './types';

export interface DispatchHarnessPromptParams {
  userId: string | null;
  targetSessionId: string | null;
  trimmed: string;
  isSteer: boolean;
  abortedAssistantMsgId?: string;
  activeModelId: string;
  getSession: (sessionId: string) => HarnessSessionRecord | undefined;
  registerFreshSession: (fresh: HarnessSessionRecord) => void;
  resolveModelForSession: (sessionId: string) => ModelProfile;
  buildPayloadConfigForSession: (sessionId: string) => HarnessRequestPayload['config'];
  runAutoCompaction: (sessionId: string) => Promise<HarnessMessage[] | null>;
  updateSessionById: (
    sessionId: string,
    updater: (prev: HarnessSessionRecord) => HarnessSessionRecord,
    opts?: { immediatePersist?: boolean; skipPersist?: boolean; bumpToTop?: boolean }
  ) => void;
  executeRequestForSession: (
    sessionId: string,
    reqBody: HarnessRequestPayload,
    opts?: { initialStatus?: HarnessRunStatus; checkpointLabel?: string }
  ) => Promise<void>;
}

/**
 * 编排一次用户指令派发：建会话/查会话 → Steering 合并 → 85% 预算自动压缩 → 追加消息与轨迹 → 触发执行流。
 */
export async function dispatchHarnessPrompt({
  userId,
  targetSessionId,
  trimmed,
  isSteer,
  abortedAssistantMsgId,
  activeModelId,
  getSession,
  registerFreshSession,
  resolveModelForSession,
  buildPayloadConfigForSession,
  runAutoCompaction,
  updateSessionById,
  executeRequestForSession,
}: DispatchHarnessPromptParams): Promise<void> {
  let sessionId = targetSessionId;
  let currentMessages: HarnessMessage[] = [];
  let currentTotalTokens = 0;

  if (!sessionId) {
    saveLastSessionFirstModelId(userId, activeModelId);
    const fresh: HarnessSessionRecord = {
      ...createEmptySession(activeModelId),
      title: trimmed.slice(0, 18),
    };
    sessionId = fresh.id;
    registerFreshSession(fresh);
    syncSessionIdToUrl(fresh.id);
  } else {
    const existing = getSession(sessionId);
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
    const compacted = await runAutoCompaction(sessionId);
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
      ...(unfinishedPrompts.length > 0 ? { steerContext: { unfinishedPrompts } } : {}),
      config: buildPayloadConfigForSession(sessionId),
    },
    { checkpointLabel: trimmed.slice(0, 18) }
  );
}

/** 构造沙盒运行时错误轨迹条目与自愈请求载荷 */
export function buildSandboxSelfHealArtifacts(
  existingTraceCount: number,
  currentMessages: HarnessMessage[],
  brokenArtifact: SandboxArtifact,
  errorMessage: string,
  config: HarnessRequestPayload['config']
): { trace: TraceStep; reqBody: HarnessRequestPayload; checkpointLabel: string } {
  return {
    trace: {
      id: `tr-sbxerr-${Date.now()}`,
      stepIndex: existingTraceCount + 1,
      type: 'sandbox_error',
      title: '沙盒探针捕获 Runtime Error',
      detail: `${errorMessage} -> 自动回传 Harness 触发 Self-Healing`,
      timestamp: Date.now(),
      status: 'warning',
    },
    reqBody: {
      history: currentMessages,
      sandboxErrorReport: {
        artifactId: brokenArtifact.id,
        code: brokenArtifact.code,
        errorMessage,
        healAttempts: brokenArtifact.healAttempts + 1,
      },
      config,
    },
    checkpointLabel: `沙盒自愈 v${brokenArtifact.version + 1}`,
  };
}
