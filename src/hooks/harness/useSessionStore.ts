'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { HarnessSessionRecord } from './types';

/**
 * 会话数据仓库 Hook（Repository Pattern）：
 * 统一维护 sessions 单一数据源、按 sessionId 隔离的防抖落盘（PUT /api/sessions）以及 Checkpoint 快照。
 * 所有 Ref 同步均在 useEffect 或事件回调中完成，严格遵循 React 19 Compiler 规则。
 */
export function useSessionStore(userId: string | null) {
  const [sessions, setSessions] = useState<HarnessSessionRecord[]>([]);

  /** 始终指向最新 sessions 列表，供异步回调/定时器/pagehide 安全读取，避免闭包拿到旧状态 */
  const sessionsRef = useRef<HarnessSessionRecord[]>(sessions);
  /** 按 sessionId 索引的最新快照映射（在防抖落盘和并发更新时保证拿到最新一帧，不丢中间事件） */
  const latestSessionMapRef = useRef<Map<string, HarnessSessionRecord>>(new Map());
  /** 按 sessionId 隔离的 300ms 防抖定时器表，防止后台多会话同时流式输出时互相取消落盘 */
  const persistTimersRef = useRef<Map<string, number>>(new Map());

  // 遵循 React 19 Compiler 规则：Ref 同步放在 useEffect，不在 render 阶段直接写 .current
  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  // 组件卸载时清理所有未触发的防抖落盘定时器，防止内存泄漏
  useEffect(() => {
    const timers = persistTimersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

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

  /** 直接替换全部会话列表并同步 Ref（用于 hydrate / refresh / create / delete） */
  const setSessionsDirect = useCallback(
    (
      nextOrUpdater:
        | HarnessSessionRecord[]
        | ((prev: HarnessSessionRecord[]) => HarnessSessionRecord[])
    ) => {
      setSessions((prev) => {
        const next =
          typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        sessionsRef.current = next;
        return next;
      });
    },
    []
  );

  /** 按 sessionId 原子更新会话数据并触发独立持久化（bumpToTop=true 时置顶至列表首位） */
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

  /**
   * 为指定会话保存一个 Time-Travel 检查点快照（使用 structuredClone 深拷贝，防止后续流式更新污染历史快照）
   * 常见触发时机：任务收敛完成、进入高危批量审批前、手动/自动上下文压缩前
   */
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

  /** 取消单个会话待执行的防抖落盘定时器（用于删除会话或 pagehide 立即 keepalive 落盘前） */
  const clearPersistTimer = useCallback((sessionId: string) => {
    const timer = persistTimersRef.current.get(sessionId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      persistTimersRef.current.delete(sessionId);
    }
  }, []);

  /** 退出登录或切换账号时彻底清空本地会话仓库与所有定时器 */
  const resetStore = useCallback(() => {
    for (const timer of persistTimersRef.current.values()) window.clearTimeout(timer);
    persistTimersRef.current.clear();
    latestSessionMapRef.current.clear();
    sessionsRef.current = [];
    setSessions([]);
  }, []);

  return {
    sessions,
    sessionsRef,
    latestSessionMapRef,
    setSessionsDirect,
    updateSessionById,
    saveCheckpointForSession,
    clearPersistTimer,
    resetStore,
  };
}
