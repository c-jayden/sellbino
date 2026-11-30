'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { notifyUnauthorized } from '@/hooks/useAuth';
import { HarnessMessage } from '@/lib/harness/protocol';
import {
  clearPendingAdsSyncSessionId,
  loadPendingAdsSyncSessionId,
  savePendingAdsSyncSessionId,
} from './storage';
import { HarnessSessionRecord } from './types';

interface UseAdsSyncWatcherOptions {
  userId: string | null;
  updateSessionById: (
    sessionId: string,
    updater: (prev: HarnessSessionRecord) => HarnessSessionRecord,
    opts?: { immediatePersist?: boolean; skipPersist?: boolean; bumpToTop?: boolean }
  ) => void;
  markUnreadIfBackground: (sessionId: string) => void;
}

/**
 * 独立后台监听 Hook：追踪由特定对话显式触发的 Amazon Ads 30 天归因报表异步任务。
 * 同步完成后仅向原触发会话推送主动通知（不会误打扰其他会话或后台 Cron 静默同步）。
 */
export function useAdsSyncWatcher({
  userId,
  updateSessionById,
  markUnreadIfBackground,
}: UseAdsSyncWatcherOptions) {
  const [watching, setWatching] = useState(false);
  const targetSessionIdRef = useRef<string | null>(null);

  const startWatching = useCallback(
    (sessionId: string) => {
      targetSessionIdRef.current = sessionId;
      savePendingAdsSyncSessionId(userId, sessionId);
      setWatching(true);
    },
    [userId]
  );

  const resetWatcher = useCallback(() => {
    setWatching(false);
    targetSessionIdRef.current = null;
  }, []);

  /** 冷启动续接：仅当本机近期有明确由对话触发的异步报表任务时才恢复轮询 */
  const resumeIfPending = useCallback(
    async (validSessionIds: Set<string>, isCancelled: () => boolean) => {
      const pendingSyncSid = loadPendingAdsSyncSessionId(userId);
      if (!pendingSyncSid) return;
      if (!validSessionIds.has(pendingSyncSid)) {
        clearPendingAdsSyncSessionId(userId);
        return;
      }
      try {
        const syncRes = await fetch('/api/amazon/ads-sync');
        if (syncRes.ok && !isCancelled()) {
          const syncJson = (await syncRes.json()) as { ok?: boolean; status?: string };
          if (syncJson.ok && syncJson.status === 'syncing') {
            targetSessionIdRef.current = pendingSyncSid;
            setWatching(true);
          } else {
            clearPendingAdsSyncSessionId(userId);
          }
        }
      } catch {
        // ignore
      }
    },
    [userId]
  );

  useEffect(() => {
    if (!watching || !userId) return;

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch('/api/amazon/ads-sync');
        if (res.status === 401) {
          notifyUnauthorized();
          return;
        }
        if (!res.ok || cancelled) return;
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
          setWatching(false);
          clearPendingAdsSyncSessionId(userId);
          const s = json.summary;
          const targetSessionId = targetSessionIdRef.current;
          targetSessionIdRef.current = null;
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
          setWatching(false);
          clearPendingAdsSyncSessionId(userId);
          const targetSessionId = targetSessionIdRef.current;
          targetSessionIdRef.current = null;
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
            { immediatePersist: true, bumpToTop: true }
          );
          markUnreadIfBackground(targetSessionId);
        } else if (json.status === 'idle') {
          setWatching(false);
          clearPendingAdsSyncSessionId(userId);
          targetSessionIdRef.current = null;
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
  }, [watching, userId, markUnreadIfBackground, updateSessionById]);

  return { startWatching, resetWatcher, resumeIfPending };
}
