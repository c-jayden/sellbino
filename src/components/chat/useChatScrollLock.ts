'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  HarnessMessage,
  HarnessRunStatus,
  PendingApprovalBatch,
} from '@/lib/harness/protocol';

/**
 * 聊天消息流智能贴底滚动 Hook：
 * - 流式输出 / 卡片撑高时通过 ResizeObserver 瞬时贴底，不误弹回底按钮；
 * - 用户主动向上滚动后解锁贴底并显示回底悬浮按钮；
 * - 手动点击回底按钮时使用 320~460ms 缓动动画，遇滚轮/触控立即中止动画。
 */
export function useChatScrollLock({
  sessionId,
  isEmpty,
  messages,
  pendingApprovalBatch,
  status,
  queuedCount,
}: {
  sessionId: string | null;
  isEmpty: boolean;
  messages: HarnessMessage[];
  pendingApprovalBatch: PendingApprovalBatch | null;
  status: HarnessRunStatus;
  queuedCount: number;
}) {
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const isNearBottomRef = useRef(true);
  const isProgrammaticScrollRef = useRef(false);
  const programmaticResetTimerRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const scrollAnimRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentWrapperRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const cancelScrollAnim = useCallback(() => {
    if (scrollAnimRef.current !== null) {
      cancelAnimationFrame(scrollAnimRef.current);
      scrollAnimRef.current = null;
    }
  }, []);

  /** 瞬时贴底：用于流式输出/卡片撑高时的自动跟随，避免 smooth 动画被高速更新打断而误弹回底按钮 */
  const pinToBottomInstant = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    cancelScrollAnim();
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
  }, [cancelScrollAnim]);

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
  const scrollToBottom = useCallback(
    (instant = false) => {
      const el = scrollContainerRef.current;
      if (!el) return;
      cancelScrollAnim();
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
    },
    [cancelScrollAnim, pinToBottomInstant]
  );

  const markPinnedForSend = useCallback(() => {
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
  }, []);

  useEffect(() => {
    return () => {
      if (scrollAnimRef.current !== null) cancelAnimationFrame(scrollAnimRef.current);
      if (programmaticResetTimerRef.current !== null) {
        window.clearTimeout(programmaticResetTimerRef.current);
      }
    };
  }, []);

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
    if (isNearBottomRef.current) {
      pinToBottomInstant();
    } else {
      handleScroll();
    }
  }, [messages, pendingApprovalBatch, status, queuedCount, pinToBottomInstant, handleScroll]);

  useEffect(() => {
    isNearBottomRef.current = true;
    const raf = requestAnimationFrame(() => {
      pinToBottomInstant();
    });
    return () => cancelAnimationFrame(raf);
  }, [sessionId, isEmpty, pinToBottomInstant]);

  return {
    scrollContainerRef,
    contentWrapperRef,
    endRef,
    showScrollBottom,
    handleScroll,
    scrollToBottom,
    cancelScrollAnim,
    markPinnedForSend,
  };
}
