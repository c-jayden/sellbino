'use client';

import { useCallback, useEffect, useState } from 'react';
import { notifyUnauthorized } from '@/hooks/useAuth';
import { formatAcos } from '@/lib/amazon/ad-metrics';
import { HarnessMessage } from '@/lib/harness/protocol';
import {
  clearPendingAdsSync,
  loadPendingAdsSync,
  type PendingAdsSync,
  savePendingAdsSync,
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
  const [watching, setWatching] = useState<(PendingAdsSync & { userId: string }) | null>(null);

  const startWatching = useCallback(
    (sessionId: string, reportScope: string) => {
      if (!userId || !reportScope) return;
      const binding = { sessionId, reportScope, createdAt: Date.now() };
      savePendingAdsSync(userId, binding);
      setWatching({ ...binding, userId });
    },
    [userId]
  );

  const resetWatcher = useCallback(() => setWatching(null), []);

  /** 恢复和新建监听共用同一条校验路径，不可仅凭会话 ID 推送金额。 */
  const resumeIfPending = useCallback(
    (validSessionIds: Set<string>, isCancelled: () => boolean) => {
      if (!userId || isCancelled()) return;
      const binding = loadPendingAdsSync(userId);
      if (!binding) return;
      if (!validSessionIds.has(binding.sessionId)) {
        clearPendingAdsSync(userId, binding);
        return;
      }
      setWatching({ ...binding, userId });
    },
    [userId]
  );

  useEffect(() => {
    if (!watching || watching.userId !== userId) return;
    const { sessionId: targetSessionId, reportScope } = watching;
    let cancelled = false;
    let polling = false;
    const poll = async () => {
      if (polling || cancelled) return;
      polling = true;
      try {
        const res = await fetch('/api/amazon/ads-sync', {
          cache: 'no-store',
          headers: { 'X-SellBino-Report-Scope': reportScope },
        });
        if (cancelled) return;
        if (res.status === 401) {
          notifyUnauthorized();
          return;
        }
        if (!res.ok) return;
        const json = (await res.json()) as {
          ok?: boolean;
          reportScope?: string;
          status?: 'idle' | 'syncing' | 'ready' | 'error';
          error?: string;
          summary?: {
            totalAdSpend30d: number;
            totalAdSales30d: number;
            blendedAcos: number | null;
            startDate: string;
            endDate: string;
          };
        };
        if (cancelled || !json.ok) return;
        if (json.reportScope === reportScope && json.status === 'syncing') return;

        cancelled = true;
        setWatching((current) => current === watching ? null : current);
        clearPendingAdsSync(userId, watching);
        if (json.reportScope !== reportScope) return;

        if (json.status === 'ready' && json.summary) {
          const s = json.summary;
          const acos = formatAcos(s.blendedAcos, s.totalAdSpend30d, s.totalAdSales30d);

          const proactiveMsg: HarnessMessage = {
            id: `ast-sync-${Date.now()}`,
            role: 'assistant',
            createdAt: Date.now(),
            content:
              `**亚马逊近 30 天广告归因报表已同步完成**（统计周期 \`${s.startDate} ~ ${s.endDate}\`）：\n\n` +
              `- **全店广告花费**：\`$${s.totalAdSpend30d.toLocaleString()}\`\n` +
              `- **广告归因销售额**：\`$${s.totalAdSales30d.toLocaleString()}\`\n` +
              `- **综合广告 ACOS**：\`${acos}\`\n\n` +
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
                  detail: `广告花费 $${s.totalAdSpend30d} · 归因销售 $${s.totalAdSales30d} · ACOS ${acos}`,
                  timestamp: Date.now(),
                  status: 'success',
                },
              ],
            }),
            { immediatePersist: true, bumpToTop: true }
          );
          markUnreadIfBackground(targetSessionId);
        } else if (json.status === 'error') {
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
        }
      } catch {
        // ignore transient network errors
      } finally {
        polling = false;
      }
    };

    void poll();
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
