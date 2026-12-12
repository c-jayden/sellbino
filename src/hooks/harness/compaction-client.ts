'use client';

import { notifyUnauthorized } from '@/hooks/useAuth';
import type { HarnessMessage, HarnessRequestPayload } from '@/lib/harness/protocol';
import { buildEffectiveLlmHistory } from './recovery';
import type { HarnessSessionRecord, SessionRuntime } from './types';

interface RunSessionContextCompactionOptions {
  sessionId: string;
  mode: 'manual' | 'auto';
  getSession: () => HarnessSessionRecord | undefined;
  buildConfig: () => HarnessRequestPayload['config'];
  saveCheckpoint: (label: string) => void;
  updateSession: (
    updater: (prev: HarnessSessionRecord) => HarnessSessionRecord,
    opts?: { immediatePersist?: boolean; skipPersist?: boolean; bumpToTop?: boolean }
  ) => void;
  updateRuntime: (updater: (prev: SessionRuntime) => SessionRuntime) => void;
}

/**
 * 语义级上下文压缩客户端：
 * 压缩前打一份 Checkpoint 快照，压缩后追加 isCompactionBoundary=true 锚点消息，
 * UI 保留全部历史供翻阅，后续发送给 LLM 时仅从此边界往后截取。
 */
export async function runSessionContextCompaction(params: RunSessionContextCompactionOptions): Promise<HarnessMessage[] | null> {
  const {
    mode,
    getSession,
    buildConfig,
    saveCheckpoint,
    updateSession,
    updateRuntime,
  } = params;

  const currentSess = getSession();
  if (!currentSess || currentSess.pendingApprovalBatch) return null;

  const effectiveMsgs = buildEffectiveLlmHistory(currentSess.messages);
  if (effectiveMsgs.length <= 2) return null;

  saveCheckpoint(mode === 'auto' ? '自动优化上下文前快照' : '优化上下文前快照 (/compact)');
  updateRuntime((rt) => ({ ...rt, isCompacting: true, status: 'running' }));

  try {
    const res = await fetch('/api/harness/compact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: effectiveMsgs,
        config: buildConfig(),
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
      usageTokens?: number;
      error?: string;
    };
    if (json.usageTokens) {
      const used = json.usageTokens;
      updateSession((s) => ({ ...s, totalTokens: s.totalTokens + used }));
    }
    if (!res.ok || !json.ok || !json.summary) throw new Error(json.error || `HTTP ${res.status}`);
    const boundaryMsg: HarnessMessage = {
      id: `cmp-${Date.now()}`,
      role: 'assistant',
      createdAt: Date.now(),
      isCompactionBoundary: true,
      content: `[${mode === 'auto' ? '已自动优化上下文' : '上下文语义优化锚点'}]\n${json.summary}`,
    };

    updateSession(
      (s) => ({
        ...s,
        messages: [...s.messages, boundaryMsg],
        traces: [
          ...s.traces,
          {
            id: `tr-compact-${Date.now()}`,
            stepIndex: s.traces.length + 1,
            type: 'thought',
            title:
              mode === 'auto'
                ? '上下文接近窗口上限，已自动精简'
                : '手动触发上下文语义优化',
            detail: `摘要约 ${json.compactedTokens?.toLocaleString() ?? "未知"} Tokens，后续对话将基于摘要继续。`,
            timestamp: Date.now(),
            status: 'success',
          },
        ],
      }),
      { immediatePersist: true }
    );
    if (mode === 'manual') {
      updateRuntime((rt) => ({ ...rt, status: 'completed' }));
    }
    return [boundaryMsg];
  } catch {
    if (mode === 'manual') {
      updateRuntime((rt) => ({ ...rt, status: 'error' }));
    }
    return null;
  } finally {
    updateRuntime((rt) => ({ ...rt, isCompacting: false }));
  }
}
