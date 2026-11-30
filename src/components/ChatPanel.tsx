'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowDown, ArrowUpRight, Loader2 } from 'lucide-react';
import type { DiagnosticFeedbackRating } from '@/lib/db/feedback-db';
import {
  ApprovalDecisionItem,
  HarnessMessage,
  HarnessRunStatus,
  PendingApprovalBatch,
} from '@/lib/harness/protocol';
import { ModelProfile } from '@/hooks/useHarnessSession';
import { ApprovalCard } from './ApprovalCard';
import { ChatComposer } from './chat/ChatComposer';
import { MessageItem } from './chat/MessageItem';
import {
  formatMessageTime,
  loadGlobalPromptHistory,
  MAX_PROMPT_HISTORY,
  saveGlobalPromptHistory,
  TIME_DIVIDER_GAP_MS,
} from './chat/message-utils';
import { DEMO_QUICK_PROMPTS, LIVE_QUICK_PROMPTS } from './chat/slash-commands';
import { Tooltip } from './Tooltip';

/** 主对话面板（组合模式：欢迎卡片 + MessageItem 列表 + ApprovalCard + 悬浮按钮 + ChatComposer） */
export function ChatPanel({
  userId,
  sessionId = null,
  draftReady = true,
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
}: {
  userId?: string;
  sessionId?: string | null;
  draftReady?: boolean;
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
}) {
  const [copiedActionKey, setCopiedActionKey] = useState<string | null>(null);
  const [feedbackMap, setFeedbackMap] = useState<
    Record<string, { rating: DiagnosticFeedbackRating; note: string }>
  >({});
  const [globalHistory, setGlobalHistory] = useState<string[]>([]);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const isNearBottomRef = useRef(true);
  const isProgrammaticScrollRef = useRef(false);
  const programmaticResetTimerRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const scrollAnimRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentWrapperRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  /** 瞬时贴底：用于流式输出/卡片撑高时的自动跟随，避免 smooth 动画被高速更新打断而误弹回底按钮 */
  const pinToBottomInstant = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (scrollAnimRef.current !== null) {
      cancelAnimationFrame(scrollAnimRef.current);
      scrollAnimRef.current = null;
    }
    isProgrammaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
    setShowScrollBottom(false);
    if (programmaticResetTimerRef.current !== null) {
      window.clearTimeout(programmaticResetTimerRef.current);
    }
    programmaticResetTimerRef.current = window.setTimeout(() => {
      isProgrammaticScrollRef.current = false;
      programmaticResetTimerRef.current = null;
    }, 60);
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const currentTop = el.scrollTop;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = currentTop;

    if (isProgrammaticScrollRef.current || scrollAnimRef.current !== null) {
      return;
    }

    const distanceFromBottom = el.scrollHeight - currentTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 96;

    if (nearBottom) {
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
      return;
    }

    // 仅在用户主动向上滚动或已脱离底部时显示回底按钮；内容高速撑高且用户未上滑时立即补齐贴底
    const scrolledUp = currentTop < prevTop - 2;
    if (scrolledUp || !isNearBottomRef.current) {
      isNearBottomRef.current = false;
      setShowScrollBottom(el.scrollHeight > el.clientHeight + 96);
    } else {
      pinToBottomInstant();
    }
  }, [pinToBottomInstant]);

  /** 按滚动距离自适应缓动回底（320ms ~ 460ms，仅用于用户手动点击回底悬浮按钮） */
  const scrollToBottom = useCallback((instant = false) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (scrollAnimRef.current !== null) {
      cancelAnimationFrame(scrollAnimRef.current);
      scrollAnimRef.current = null;
    }
    isNearBottomRef.current = true;
    setShowScrollBottom(false);

    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (instant || Math.abs(targetTop - el.scrollTop) < 8) {
      pinToBottomInstant();
      return;
    }

    const startTop = el.scrollTop;
    const delta = targetTop - startTop;
    const duration = Math.min(460, Math.max(320, Math.round(Math.abs(delta) * 0.2)));
    const startTime = performance.now();

    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const liveTarget = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = startTop + (liveTarget - startTop) * eased;
      lastScrollTopRef.current = el.scrollTop;
      if (t < 1) {
        scrollAnimRef.current = requestAnimationFrame(step);
      } else {
        scrollAnimRef.current = null;
        pinToBottomInstant();
      }
    };
    scrollAnimRef.current = requestAnimationFrame(step);
  }, [pinToBottomInstant]);

  useEffect(() => {
    return () => {
      if (scrollAnimRef.current !== null) cancelAnimationFrame(scrollAnimRef.current);
      if (programmaticResetTimerRef.current !== null) {
        window.clearTimeout(programmaticResetTimerRef.current);
      }
    };
  }, []);

  const isEmpty = messages.length === 0;

  // 监听消息内容区高度变化（如大盘卡片/Markdown 表格/流式文本快速撑高），贴底状态下实时锁底
  useEffect(() => {
    const wrapper = contentWrapperRef.current;
    if (!wrapper || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (isNearBottomRef.current) {
        pinToBottomInstant();
      }
    });
    ro.observe(wrapper);
    return () => ro.disconnect();
  }, [isEmpty, pinToBottomInstant]);

  useEffect(() => {
    setGlobalHistory(loadGlobalPromptHistory(userId));
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    if (!sessionId) return;
    void fetch(`/api/feedback?sessionId=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { ok?: boolean; items?: Record<string, { rating: DiagnosticFeedbackRating; note: string }> } | null) => {
        if (!cancelled && json?.ok && json.items) {
          setFeedbackMap(json.items);
        }
      })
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
  const showMobileInspectorFab = Boolean(
    onOpenMobileInspector && messages.length > 0 && !busy
  );
  const tokenBudget = Math.max(1, activeModel.tokenBudget);
  const tokenPct = Math.min(100, Math.round((totalTokens / tokenBudget) * 100));

  useEffect(() => {
    if (isNearBottomRef.current) {
      pinToBottomInstant();
    } else {
      handleScroll();
    }
  }, [messages, pendingApprovalBatch, status, queuedPrompts.length, pinToBottomInstant, handleScroll]);

  useEffect(() => {
    isNearBottomRef.current = true;
    const raf = requestAnimationFrame(() => {
      pinToBottomInstant();
    });
    return () => cancelAnimationFrame(raf);
  }, [sessionId, isEmpty, pinToBottomInstant]);

  const submitPrompt = (text: string, steerNow = false) => {
    const val = text.trim();
    if (!val) return;
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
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
    <main className="flex-1 flex flex-col min-w-0 glass-panel rounded-2xl overflow-hidden">
      {/* 极简会话头 */}
      <div className="h-12 shrink-0 hairline-b px-4 sm:px-5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {busy && (
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--sb-accent)] animate-pulse shrink-0" />
          )}
          {status === 'waiting_approval' && (
            <span
              style={{ background: 'var(--sb-warn)' }}
              className="w-1.5 h-1.5 rounded-full shrink-0"
            />
          )}
          <span className="text-xs font-medium text-[var(--sb-text)] truncate">{sessionTitle}</span>
          {busy && (
            <span className="text-[11px] text-[var(--sb-text-subtle)] shrink-0">
              {isCompacting
                ? '· 正在优化上下文'
                : status === 'self_healing'
                ? '· 自愈修复中'
                : '· 处理中'}
            </span>
          )}
          {status === 'waiting_approval' && (
            <span style={{ color: 'var(--sb-warn)' }} className="text-[11px] shrink-0">
              · 等待审批
            </span>
          )}
        </div>
      </div>

      {/* 主对话流 + 底部悬浮按钮（移动/平板端底部预留 pb-16 避免悬浮按钮遮挡最后一条消息） */}
      <div className="flex-1 min-h-0 relative flex flex-col">
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          onWheel={() => {
            if (scrollAnimRef.current !== null) {
              cancelAnimationFrame(scrollAnimRef.current);
              scrollAnimRef.current = null;
            }
          }}
          onTouchStart={() => {
            if (scrollAnimRef.current !== null) {
              cancelAnimationFrame(scrollAnimRef.current);
              scrollAnimRef.current = null;
            }
          }}
          className={`flex-1 min-h-0 overflow-y-auto px-3.5 sm:px-6 ${
            messages.length === 0
              ? 'sb-scrollbar-none flex flex-col justify-start sm:justify-center pt-5 pb-4 sm:pt-8 sm:pb-14'
              : `pt-4 sm:pt-5 ${showMobileInspectorFab ? 'pb-16 lg:pb-5' : 'pb-5'}`
          }`}
        >
          {messages.length === 0 && (
            <div className="max-w-2xl w-full mx-auto animate-sb-enter">
              <div>
                <h2 className="text-xl sm:text-[28px] font-medium text-[var(--sb-text)] tracking-tight leading-snug">
                  从库存、广告或 Listing 开始排查
                </h2>
                <p className="text-xs sm:text-sm text-[var(--sb-text-muted)] mt-2 leading-relaxed">
                  直连店铺库存、在途货件与广告归因，高危变更均由你确认后执行
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-6">
                  {quickPrompts.map((item) => (
                    <button
                      key={item.label}
                      onClick={() => submitPrompt(item.prompt)}
                      className="text-left glass-card glass-card-interactive rounded-xl p-3.5 sm:p-4 group cursor-pointer flex flex-col justify-between gap-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] sm:text-sm font-medium text-[var(--sb-text)] group-hover:text-[var(--sb-accent)] transition-colors duration-150 truncate">
                          {item.label}
                        </span>
                        <ArrowUpRight
                          className="w-3.5 h-3.5 text-[var(--sb-text-subtle)] group-hover:text-[var(--sb-accent)] transition-colors duration-150 shrink-0"
                          strokeWidth={1.75}
                        />
                      </div>
                      <p className="text-xs text-[var(--sb-text-muted)] leading-relaxed line-clamp-1 sm:line-clamp-2">
                        {item.desc}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {messages.length > 0 && (
            <div ref={contentWrapperRef} className="space-y-4">
              {messages.map((msg, idx) => {
                const prev = idx > 0 ? messages[idx - 1] : null;
                const showTimeDivider =
                  !msg.isCompactionBoundary &&
                  Boolean(prev?.createdAt && msg.createdAt) &&
                  msg.createdAt - (prev?.createdAt ?? 0) >= TIME_DIVIDER_GAP_MS;

                return (
                  <React.Fragment key={msg.id}>
                    {showTimeDivider && (
                      <div className="max-w-3xl mx-auto flex justify-center py-1 select-none animate-sb-enter">
                        <span className="text-[11px] font-mono text-[var(--sb-text-subtle)] opacity-75">
                          {formatMessageTime(msg.createdAt)}
                        </span>
                      </div>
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
                  </React.Fragment>
                );
              })}

              {pendingApprovalBatch && canApproveActions && (
                <div className="max-w-3xl mx-auto animate-sb-enter">
                  <ApprovalCard
                    key={pendingApprovalBatch.resumeToken}
                    batch={pendingApprovalBatch}
                    disabled={busy}
                    canApprove={canApproveActions}
                    onSubmitBatch={onSubmitApprovalBatch}
                  />
                </div>
              )}

              {isCompacting && (
                <div className="max-w-3xl mx-auto flex items-center gap-3 py-1 animate-sb-enter">
                  <div className="flex-1 h-px" style={{ background: 'var(--sb-divider)' }} />
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--sb-accent)] px-2.5 py-0.5 rounded-full glass-card">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    正在优化上下文...
                  </span>
                  <div className="flex-1 h-px" style={{ background: 'var(--sb-divider)' }} />
                </div>
              )}

              <div ref={endRef} />
            </div>
          )}
        </div>

        {/* 居中悬浮回底按钮 */}
        {messages.length > 0 && (
          <div
            className={`absolute bottom-3 left-1/2 -translate-x-1/2 z-20 transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              showScrollBottom
                ? 'opacity-100 translate-y-0 scale-100 pointer-events-auto'
                : 'opacity-0 translate-y-2 scale-95 pointer-events-none'
            }`}
          >
            <Tooltip content="回到底部最新消息">
              <button
                type="button"
                tabIndex={showScrollBottom ? 0 : -1}
                aria-label="回到底部最新消息"
                onClick={() => scrollToBottom(false)}
                className="sb-float-surface w-10 h-10 sm:w-8 sm:h-8 rounded-full flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition-colors cursor-pointer"
              >
                <ArrowDown className="w-4 h-4" />
              </button>
            </Tooltip>
          </div>
        )}

        {/* 移动 / 平板端右下角悬浮检查器按钮：未开聊前隐藏，首轮有输出/结束后渐显 */}
        {onOpenMobileInspector && (
          <div
            className={`lg:hidden absolute bottom-3 right-3 z-20 transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              showMobileInspectorFab
                ? 'opacity-100 scale-100 translate-y-0 pointer-events-auto'
                : 'opacity-0 scale-90 translate-y-2 pointer-events-none'
            }`}
          >
            <Tooltip content="执行轨迹 / 隔离沙盒 / 快照" side="left">
              <button
                type="button"
                tabIndex={showMobileInspectorFab ? 0 : -1}
                aria-label="打开执行轨迹与沙盒"
                onClick={onOpenMobileInspector}
                className="sb-float-surface relative w-10 h-10 rounded-full flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition-colors cursor-pointer"
              >
                <Activity className="w-4 h-4" />
                {hasInspectorActivity && (
                  <span
                    style={{ background: 'var(--sb-accent)' }}
                    className="absolute top-2 right-2 w-2 h-2 rounded-full"
                  />
                )}
              </button>
            </Tooltip>
          </div>
        )}
      </div>

      <ChatComposer
        userId={userId}
        sessionId={sessionId}
        draftReady={draftReady}
        busy={busy}
        hasPendingApproval={Boolean(pendingApprovalBatch)}
        isCompacting={isCompacting}
        canCompact={tokenPct >= 50 && !busy && !isCompacting && messages.length > 2}
        totalTokens={totalTokens}
        tokenBudget={tokenBudget}
        tokenPct={tokenPct}
        models={models}
        activeModel={activeModel}
        queuedPrompts={queuedPrompts}
        promptHistoryList={promptHistoryList}
        historyResetKey={`${userId ?? ''}:${sessionTitle}:${messages.length === 0}`}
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
