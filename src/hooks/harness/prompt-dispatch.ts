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
import { estimateHistoryTokens } from '@/lib/harness/engine/context-manager';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/harness/protocol';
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
 * 编排一次用户指令派发：建会话/查会话 → Steering 合并 → 演示会话窗口检查 → 追加消息与轨迹 → 触发执行流。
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
    if (!existing || existing.pendingApprovalBatch) return;
    currentMessages = isSteer
      ? finalizeSteeredMessages(existing.messages, abortedAssistantMsgId)
      : existing.messages;
  }

  const unfinishedPrompts = isSteer ? collectUnfinishedUserPrompts(currentMessages) : [];

  let effectiveHistory = buildEffectiveLlmHistory(currentMessages);

  const modelForSession = resolveModelForSession(sessionId);
  // 真实模型的自动摘要统一在服务端计入当前任务，避免在发问前另付一次压缩费用。
  const shouldAutoCompact = modelForSession.mode === 'demo' && !isSteer && effectiveHistory.length > 2 &&
    estimateHistoryTokens(effectiveHistory) >= (modelForSession.contextWindow ?? DEFAULT_CONTEXT_WINDOW) * 0.85;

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
                    ? `已合并 ${unfinishedPrompts.length} 条未完成的请求`
                    : '优先处理新问题',
                detail:
                  unfinishedPrompts.length > 0
                    ? `原问题「${unfinishedPrompts.join(' / ')}」，补充内容「${trimmed}」`
                    : `已暂停等待，开始处理「${trimmed}」`,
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
      title: '沙盒运行出错',
      detail: `${errorMessage}`,
      timestamp: Date.now(),
      status: 'warning',
    },
    reqBody: {
      history: currentMessages,
      sandboxErrorReport: {
        artifactId: brokenArtifact.id,
        title: brokenArtifact.title,
        code: brokenArtifact.code,
        errorMessage,
        healAttempts: brokenArtifact.healAttempts + 1,
      },
      config,
    },
    checkpointLabel: `沙盒修复 v${brokenArtifact.version + 1}`,
  };
}
