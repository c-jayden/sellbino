'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity } from 'lucide-react';
import type { DiagnosticFeedbackRating } from '@/lib/db/feedback-db';
import {
  ApprovalDecisionItem,
  HarnessMessage,
  HarnessRunStatus,
  PendingApprovalBatch,
} from '@/lib/harness/protocol';
import type { HarnessSessionRecord, ModelProfile } from '@/hooks/useHarnessSession';
import { ApprovalCard, type ApprovalDrafts } from './ApprovalCard';
import { ChatComposer } from './chat/ChatComposer';
import { ChatWelcomeScreen } from './chat/ChatWelcomeScreen';
import { MessageItem } from './chat/MessageItem';
import {
  formatMessageTime,
  loadGlobalPromptHistory,
  MAX_PROMPT_HISTORY,
  saveGlobalPromptHistory,
  TIME_DIVIDER_GAP_MS,
} from './chat/message-utils';
import { DEMO_QUICK_PROMPTS, LIVE_QUICK_PROMPTS } from './chat/slash-commands';
import { Button } from './ui/button';
import { Marker, MarkerContent, MarkerIcon } from './ui/marker';
import { Spinner } from './ui/spinner';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from './ui/message-scroller';

interface ChatPanelProps {
  userId?: string;
  sessionId?: string | null;
  draftReady?: boolean;
  sessions: HarnessSessionRecord[];
  onOpenSession: (id: string) => void;
  sessionTitle: string;
  messages: HarnessMessage[];
  pendingApprovalBatch: PendingApprovalBatch | null;
  status: HarnessRunStatus;
  isCompacting?: boolean;
  totalTokens: number;
  models: ModelProfile[];
  activeModel: ModelProfile;
  queuedPrompts: string[];
  onSelectModel: (modelId: string) => void;
  onSend: (text: string, opts?: { steerNow?: boolean }) => void;
  onStop?: () => void;
  onRetryMessage?: (messageId: string) => void;
  onRemoveQueued: (index: number) => void;
  onSteerQueued: (index: number) => void;
  onSubmitApprovalBatch: (decisions: ApprovalDecisionItem[]) => void;
  onOpenSandbox: () => void;
  onOpenSettings: () => void;
  onCreateSession?: () => void;
  onOpenMobileInspector?: () => void;
  hasInspectorActivity?: boolean;
  canOpenSettings?: boolean;
  canApproveActions?: boolean;
}

/** https://ui.shadcn.com/docs/ai-elements/base/chat — 保留业务事件和批量审批状态。 */
export function ChatPanel({
  userId,
  sessionId = null,
  draftReady = true,
  sessions,
  onOpenSession,
  sessionTitle,
  messages,
  pendingApprovalBatch,
  status,
  isCompacting = false,
  totalTokens,
  models,
  activeModel,
  queuedPrompts,
  onSelectModel,
  onSend,
  onStop,
  onRetryMessage,
  onRemoveQueued,
  onSteerQueued,
  onSubmitApprovalBatch,
  onOpenSandbox,
  onOpenSettings,
  onCreateSession,
  onOpenMobileInspector,
  hasInspectorActivity = false,
  canOpenSettings = true,
  canApproveActions = true,
}: ChatPanelProps) {
  // 按批次暂存编辑，切换会话不会丢失，退出工作台即清除。
  const [approvalDrafts, setApprovalDrafts] = useState<Record<string, ApprovalDrafts>>({});
  const [copiedActionKey, setCopiedActionKey] = useState<string | null>(null);
  const [feedbackMap, setFeedbackMap] = useState<
    Record<string, { rating: DiagnosticFeedbackRating; note: string }>
  >({});
  const [historyState, setHistoryState] = useState<{ userId?: string; items: string[] }>(() => ({
    userId,
    items: loadGlobalPromptHistory(userId),
  }));
  if (historyState.userId !== userId) {
    setHistoryState({ userId, items: loadGlobalPromptHistory(userId) });
  }
  const globalHistory = historyState.items;
  const setGlobalHistory = useCallback((updater: (prev: string[]) => string[]) => {
    setHistoryState((prev) => ({
      userId: prev.userId,
      items: updater(prev.items),
    }));
  }, []);

  const isEmpty = messages.length === 0 && !pendingApprovalBatch;
  useEffect(() => {
    let cancelled = false;
    if (!sessionId) return;
    void fetch(`/api/feedback?sessionId=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          json: {
            ok?: boolean;
            items?: Record<string, { rating: DiagnosticFeedbackRating; note: string }>;
          } | null
        ) => {
          if (!cancelled && json?.ok && json.items) {
            setFeedbackMap(json.items);
          }
        }
      )
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const handleSubmitFeedback = useCallback(
    async (
      messageId: string,
      rating: DiagnosticFeedbackRating,
      note?: string,
      messageExcerpt?: string
    ) => {
      setFeedbackMap((prev) => ({
        ...prev,
        [messageId]: {
          rating,
          note: note !== undefined ? note.trim() : (prev[messageId]?.note ?? ''),
        },
      }));
      try {
        await fetch('/api/feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sessionId ?? '',
            messageId,
            rating,
            note,
            messageExcerpt,
          }),
        });
      } catch {
        // 反馈提交失败不干扰对话体验
      }
    },
    [sessionId]
  );

  const promptHistoryList = useMemo(() => {
    const sessionUserPrompts = messages
      .filter((m) => m.role === 'user' && m.content.trim().length > 0)
      .map((m) => m.content.trim())
      .reverse();

    const merged: string[] = [];
    const seen = new Set<string>();
    for (const p of [...sessionUserPrompts, ...globalHistory]) {
      if (!seen.has(p)) {
        seen.add(p);
        merged.push(p);
      }
    }
    return merged;
  }, [messages, globalHistory]);

  const quickPrompts = activeModel.mode === 'demo' ? DEMO_QUICK_PROMPTS : LIVE_QUICK_PROMPTS;
  const busy = status === 'running' || status === 'self_healing';
  const approvalRef = React.useRef<HTMLDivElement>(null);
  // 打开带审批的会话时，从变更单首行开始核对。
  const pendingToken = pendingApprovalBatch?.resumeToken;
  useEffect(() => {
    if (!pendingToken) return;
    const frame = requestAnimationFrame(() => approvalRef.current?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [pendingToken]);

  const tokenBudget = Math.max(1, activeModel.tokenBudget);
  const tokenPct = Math.min(100, Math.round((totalTokens / tokenBudget) * 100));

  const submitPrompt = (text: string, steerNow = false) => {
    const val = text.trim();
    if (!val) return;
    if (!val.startsWith('/')) {
      setGlobalHistory((prev) => {
        const next = [val, ...prev.filter((item) => item !== val)].slice(0, MAX_PROMPT_HISTORY);
        saveGlobalPromptHistory(next, userId);
        return next;
      });
    }
    onSend(val, { steerNow });
  };

  const copyMessageContent = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedActionKey(key);
      setTimeout(() => {
        setCopiedActionKey((curr) => (curr === key ? null : curr));
      }, 1800);
    } catch {
      // ignore
    }
  };

  return (
    <main className="flex-1 flex flex-col min-w-0 border bg-card text-card-foreground shadow-xs dark:shadow-none rounded-2xl overflow-hidden">
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-medium">{sessionTitle}</h1>
          {busy && (
            <span role="status" className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
              <Spinner aria-hidden />
              {isCompacting ? '正在优化上下文' : status === 'self_healing' ? '正在修复' : '处理中'}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {pendingApprovalBatch && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => approvalRef.current?.scrollIntoView({ block: 'start' })}
            >
              <span className="text-warning">待审批 {pendingApprovalBatch.approvals.length} 项</span>
            </Button>
          )}
          {!isEmpty && onOpenMobileInspector && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                onOpenMobileInspector();
              }}
              aria-label="打开执行轨迹与沙盒"
              aria-haspopup="dialog"
              className="relative -mr-2 size-11 lg:hidden"
            >
              <Activity />
              {hasInspectorActivity && <span className="absolute right-2 top-2 size-1.5 rounded-full bg-primary" />}
            </Button>
          )}
        </div>
      </header>

      {/* shadcn AI Elements / Chat：空态从顶部开始，消息滚动由 MessageScroller 管理。 */}
      {isEmpty ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 pt-5 pb-4 sm:px-6 sm:pt-8 sm:pb-12 [@media(max-height:500px)]:pt-2">
          <ChatWelcomeScreen
            quickPrompts={quickPrompts}
            sessions={sessions}
            onOpenSession={onOpenSession}
            onSelectPrompt={submitPrompt}
          />
        </div>
      ) : (
        <MessageScrollerProvider
          key={sessionId}
          autoScroll={!pendingApprovalBatch}
          defaultScrollPosition={pendingApprovalBatch ? 'last-anchor' : 'end'}
          scrollPreviousItemPeek={8}
        >
          <MessageScroller className="flex-1">
            <MessageScrollerViewport aria-label="运营会话">
              <MessageScrollerContent
                aria-busy={busy}
                data-approval={pendingApprovalBatch ? 'pending' : undefined}
                className="mx-auto max-w-[51rem] gap-4 px-3.5 py-5 sm:px-6 data-[approval=pending]:*:[content-visibility:visible]"
              >
                {messages.map((msg, idx) => {
                  const prev = messages[idx - 1];
                  const showTime = !msg.isCompactionBoundary && prev?.createdAt && msg.createdAt &&
                    msg.createdAt - prev.createdAt >= TIME_DIVIDER_GAP_MS;
                  return (
                    <MessageScrollerItem
                      key={msg.id}
                      messageId={msg.id}
                      scrollAnchor={msg.role === 'user'}
                    >
                      {Boolean(showTime) && (
                        <Marker variant="separator" className="mb-4">
                          <MarkerContent>{formatMessageTime(msg.createdAt)}</MarkerContent>
                        </Marker>
                      )}
                      <MessageItem
                        msg={msg}
                        isLatest={idx === messages.length - 1}
                        busy={busy}
                        status={status}
                        hasPendingApproval={Boolean(pendingApprovalBatch)}
                        copiedActionKey={copiedActionKey}
                        onCopy={(k, t) => void copyMessageContent(k, t)}
                        onOpenSandbox={onOpenSandbox}
                        onSelectFollowup={(p) => submitPrompt(p)}
                        onRetry={onRetryMessage}
                        feedback={feedbackMap[msg.id]}
                        onSubmitFeedback={handleSubmitFeedback}
                      />
                    </MessageScrollerItem>
                  );
                })}
                {pendingApprovalBatch && canApproveActions && (
                  <MessageScrollerItem ref={approvalRef} messageId="pending-approval" scrollAnchor className="scroll-mt-3">
                    <ApprovalCard
                      key={pendingApprovalBatch.resumeToken}
                      batch={pendingApprovalBatch}
                      disabled={busy}
                      modelUnavailable={!pendingApprovalBatch.resumeToken.startsWith('demo-') &&
                        (activeModel.mode === 'demo' || !activeModel.hasApiKey)}
                      drafts={approvalDrafts[pendingApprovalBatch.resumeToken] ?? {}}
                      onChange={(drafts) => setApprovalDrafts((prev) => ({
                        ...prev, [pendingApprovalBatch.resumeToken]: drafts,
                      }))}
                      onSubmitBatch={(decisions) => {
                        setApprovalDrafts((prev) => {
                          const next = { ...prev };
                          delete next[pendingApprovalBatch.resumeToken];
                          return next;
                        });
                        onSubmitApprovalBatch(decisions);
                      }}
                    />
                  </MessageScrollerItem>
                )}
                {isCompacting && (
                  <MessageScrollerItem messageId="compacting">
                    <Marker variant="separator">
                      <MarkerIcon><Spinner /></MarkerIcon>
                      <MarkerContent>正在优化上下文</MarkerContent>
                    </Marker>
                  </MessageScrollerItem>
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            {!pendingApprovalBatch && <MessageScrollerButton aria-label="回到底部最新消息" />}
          </MessageScroller>
        </MessageScrollerProvider>
      )}

      <ChatComposer
        userId={userId}
        sessionId={sessionId}
        draftReady={draftReady}
        busy={busy}
        hasPendingApproval={Boolean(pendingApprovalBatch)}
        isCompacting={isCompacting}
        canCompact={!pendingApprovalBatch && tokenPct >= 50 && !busy && !isCompacting && messages.length > 2}
        totalTokens={totalTokens}
        tokenBudget={tokenBudget}
        tokenPct={tokenPct}
        models={models}
        activeModel={activeModel}
        queuedPrompts={queuedPrompts}
        promptHistoryList={promptHistoryList}
        historyResetKey={`${userId ?? ''}:${sessionTitle}:${isEmpty}`}
        canOpenSettings={canOpenSettings}
        onSelectModel={onSelectModel}
        onSubmitPrompt={submitPrompt}
        onStop={onStop}
        onExecuteCompact={(steerNow) => onSend('/compact', { steerNow })}
        onCreateSession={onCreateSession}
        onRemoveQueued={onRemoveQueued}
        onSteerQueued={onSteerQueued}
        onOpenSettings={onOpenSettings}
      />
    </main>
  );
}
