'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Loader2,
  MessageSquareCheck,
  RefreshCw,
  Users,
} from 'lucide-react';
import { notifyUnauthorized } from '@/hooks/useAuth';
import type { UsageOverviewData, UsageRange } from '@/lib/db/usage-db';
import { Tooltip } from '../Tooltip';

const RANGE_OPTIONS: Array<{ value: UsageRange; label: string }> = [
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部' },
];

function formatTokensShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatRelativeTime(ts: number | null): string {
  if (!ts) return '暂无记录';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes()
  ).padStart(2, '0')}`;
}

/**
 * 系统设置 · 本地隐私使用概览页签（仅主账号可见，数据 100% 留存在私有 D1）
 */
export function UsageOverviewTab() {
  const [range, setRange] = useState<UsageRange>('30d');
  const [data, setData] = useState<UsageOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchUsageOverview = useCallback(async (targetRange: UsageRange) => {
    const res = await fetch(`/api/usage?range=${targetRange}`, { cache: 'no-store' });
    if (res.status === 401) {
      notifyUnauthorized();
      return null;
    }
    const json = (await res.json()) as {
      ok?: boolean;
      overview?: UsageOverviewData;
      error?: string;
    };
    if (!res.ok || !json.ok || !json.overview) {
      throw new Error(json.error || `加载失败 (HTTP ${res.status})`);
    }
    return json.overview;
  }, []);

  const loadUsage = useCallback(
    async (targetRange: UsageRange) => {
      setLoading(true);
      setError(null);
      try {
        const overview = await fetchUsageOverview(targetRange);
        if (overview) setData(overview);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载使用概览失败');
      } finally {
        setLoading(false);
      }
    },
    [fetchUsageOverview]
  );

  useEffect(() => {
    let cancelled = false;
    void fetchUsageOverview(range)
      .then((overview) => {
        if (!cancelled && overview) {
          setData(overview);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载使用概览失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range, fetchUsageOverview]);

  const maxFeatureCount = Math.max(1, ...(data?.topFeatures.map((f) => f.count) ?? [1]));

  return (
    <div className="flex-1 min-w-0 flex flex-col">
      {/* 头部标题 + 时间范围切换 */}
      <div className="px-4 sm:px-8 py-4 sm:py-5 hairline-b flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h4 className="text-sm sm:text-[15px] font-semibold text-[var(--sb-text)]">使用概览</h4>
          <p className="text-[11px] sm:text-xs text-[var(--sb-text-subtle)] mt-0.5 sm:mt-1">
            汇总当前私有实例的团队活跃度、高频诊断能力与主动巡检产出
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            style={{
              background: 'var(--sb-pill-bg)',
              border: '0.5px solid var(--sb-card-border)',
            }}
            className="inline-flex items-center p-0.5 rounded-xl gap-0.5"
          >
            {RANGE_OPTIONS.map((opt) => {
              const active = range === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    if (opt.value !== range) {
                      setLoading(true);
                      setError(null);
                      setRange(opt.value);
                    }
                  }}
                  style={active ? { background: 'var(--sb-pill-active-bg)' } : undefined}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                    active
                      ? 'text-[var(--sb-text)]'
                      : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <Tooltip content="刷新统计">
            <button
              type="button"
              aria-label="刷新使用概览"
              disabled={loading}
              onClick={() => void loadUsage(range)}
              className="w-8 h-8 rounded-xl glass-card glass-card-interactive flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] disabled:opacity-50 transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* 主体统计区 */}
      <div className="flex-1 px-4 sm:px-8 py-4 sm:py-6 overflow-y-auto space-y-5">
        {error && (
          <div
            style={{
              background: 'var(--sb-danger-soft)',
              border: '1px solid var(--sb-danger-border)',
              color: 'var(--sb-danger)',
            }}
            className="rounded-xl px-3.5 py-2.5 text-xs"
          >
            {error}
          </div>
        )}

        {loading && !data ? (
          <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--sb-text-muted)]">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--sb-accent)]" />
            <span>正在汇总本地统计数据...</span>
          </div>
        ) : (
          data && (
            <>
              {/* 4 张核心 KPI 卡片（纯数字与事实，不堆叠装饰图标） */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="glass-card rounded-xl p-4">
                  <div className="text-xs text-[var(--sb-text-muted)]">活跃天数</div>
                  <div className="mt-2 flex items-baseline gap-1">
                    <span className="text-2xl font-medium text-[var(--sb-text)] font-mono tabular-nums">
                      {data.activeDays}
                    </span>
                    <span className="text-xs text-[var(--sb-text-subtle)]">天</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-[var(--sb-text-subtle)]">
                    周期内有诊断或巡检记录
                  </div>
                </div>

                <div className="glass-card rounded-xl p-4">
                  <div className="text-xs text-[var(--sb-text-muted)]">AI 对话轮次</div>
                  <div className="mt-2 flex items-baseline gap-1">
                    <span className="text-2xl font-medium text-[var(--sb-text)] font-mono tabular-nums">
                      {data.chatTurns}
                    </span>
                    <span className="text-xs text-[var(--sb-text-subtle)]">次</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-[var(--sb-text-subtle)] font-mono tabular-nums">
                    工具 {data.toolCallsCount} 次 · {formatTokensShort(data.totalTokens)} Tokens
                  </div>
                </div>

                <div className="glass-card rounded-xl p-4">
                  <div className="text-xs text-[var(--sb-text-muted)]">巡检发现异常</div>
                  <div className="mt-2 flex items-baseline gap-1">
                    <span className="text-2xl font-medium text-[var(--sb-text)] font-mono tabular-nums">
                      {data.patrolAnomalies}
                    </span>
                    <span className="text-xs text-[var(--sb-text-subtle)]">项</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-[var(--sb-text-subtle)] tabular-nums">
                    累计执行巡检 {data.patrolRunsCount} 次
                  </div>
                </div>

                <div className="glass-card rounded-xl p-4">
                  <div className="text-xs text-[var(--sb-text-muted)]">高危操作审批</div>
                  <div className="mt-2 flex items-baseline gap-1">
                    <span className="text-2xl font-medium text-[var(--sb-text)] font-mono tabular-nums">
                      {data.approvalsApproved + data.approvalsRejected}
                    </span>
                    <span className="text-xs text-[var(--sb-text-subtle)]">项</span>
                  </div>
                  <div className="mt-1.5 text-[11px] text-[var(--sb-text-subtle)] tabular-nums">
                    批准 {data.approvalsApproved} · 拒绝 {data.approvalsRejected}
                  </div>
                </div>
              </div>

              {/* 下半区：高频能力排行 + 团队成员活跃度 */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* 高频能力排行 */}
                <div className="glass-card rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--sb-text)]">
                      <BarChart3 className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" strokeWidth={1.75} />
                      <span>高频诊断与执行能力</span>
                    </div>
                    <span className="text-[11px] text-[var(--sb-text-subtle)] font-mono tabular-nums">
                      共 {data.toolCallsCount} 次
                    </span>
                  </div>

                  {data.topFeatures.length === 0 ? (
                    <div className="py-8 text-center text-xs text-[var(--sb-text-subtle)]">
                      该周期内暂无工具调用记录
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {data.topFeatures.map((item) => {
                        const pct = Math.max(6, Math.round((item.count / maxFeatureCount) * 100));
                        return (
                          <div key={item.key} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-[var(--sb-text)] truncate">{item.label}</span>
                              <span className="text-[11px] font-mono tabular-nums text-[var(--sb-text-muted)] shrink-0 ml-2">
                                {item.count} 次
                              </span>
                            </div>
                            <div
                              style={{ background: 'var(--sb-pill-bg)' }}
                              className="h-1.5 w-full rounded-full overflow-hidden"
                            >
                              <div
                                style={{
                                  transform: `scaleX(${pct / 100})`,
                                  background: 'var(--sb-accent)',
                                }}
                                className="h-full w-full rounded-full origin-left transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 团队成员活跃分布 */}
                <div className="glass-card rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--sb-text)]">
                      <Users className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" strokeWidth={1.75} />
                      <span>团队成员活跃度</span>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-[var(--sb-text-subtle)]">
                      {data.members.length} 位成员
                    </span>
                  </div>

                  <div className="divide-y divide-[var(--sb-divider)]">
                    {data.members.map((m) => (
                      <div
                        key={m.id}
                        className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium text-[var(--sb-text)] truncate">
                              {m.displayName}
                            </span>
                            <span
                              style={{
                                background: m.isOwner
                                  ? 'var(--sb-accent-soft)'
                                  : 'var(--sb-pill-bg)',
                                color: m.isOwner ? 'var(--sb-accent)' : 'var(--sb-text-subtle)',
                              }}
                              className="px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
                            >
                              {m.isOwner ? '主账号' : '子账号'}
                            </span>
                          </div>
                          <div className="text-[11px] text-[var(--sb-text-subtle)] font-mono mt-0.5">
                            @{m.username} · 最近活跃 {formatRelativeTime(m.lastActiveAt)}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-xs font-medium text-[var(--sb-text)] tabular-nums">
                            {m.chatTurns} 轮对话
                          </div>
                          <div className="text-[10px] text-[var(--sb-text-subtle)] tabular-nums mt-0.5">
                            活跃 {m.activeDays} 天 · {m.toolCalls} 次工具
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* 试点诊断反馈汇总（供评估早检/诊断准确率、修正与误报原因） */}
              {data.pilotFeedback && (
                <div className="glass-card rounded-xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--sb-text)]">
                      <MessageSquareCheck
                        className="w-3.5 h-3.5 text-[var(--sb-text-muted)]"
                        strokeWidth={1.75}
                      />
                      <span>试点诊断反馈</span>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums">
                      <span style={{ color: 'var(--sb-success)' }}>
                        准确 {data.pilotFeedback.helpful}
                      </span>
                      <span style={{ color: 'var(--sb-warn)' }}>
                        需修正 {data.pilotFeedback.needsEdit}
                      </span>
                      <span style={{ color: 'var(--sb-danger)' }}>
                        误报 {data.pilotFeedback.falsePositive}
                      </span>
                    </div>
                  </div>

                  {data.pilotFeedback.total === 0 ? (
                    <div className="text-xs text-[var(--sb-text-subtle)]">
                      暂无运营反馈记录。在对话回复下方点击「准确 / 需修正 / 误报」即可沉淀试点质量数据。
                    </div>
                  ) : (
                    data.pilotFeedback.recentNotes.length > 0 && (
                      <div className="divide-y divide-[var(--sb-divider)]">
                        {data.pilotFeedback.recentNotes.map((item, idx) => {
                          const tagLabel =
                            item.rating === 'helpful'
                              ? '准确'
                              : item.rating === 'needs_edit'
                                ? '需修正'
                                : '误报';
                          const tagColor =
                            item.rating === 'helpful'
                              ? 'var(--sb-success)'
                              : item.rating === 'needs_edit'
                                ? 'var(--sb-warn)'
                                : 'var(--sb-danger)';
                          const tagSoft =
                            item.rating === 'helpful'
                              ? 'var(--sb-success-soft)'
                              : item.rating === 'needs_edit'
                                ? 'var(--sb-warn-soft)'
                                : 'var(--sb-danger-soft)';
                          return (
                            <div
                              key={`${item.updatedAt}-${idx}`}
                              className="py-2 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-xs"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span
                                    style={{ background: tagSoft, color: tagColor }}
                                    className="px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
                                  >
                                    {tagLabel}
                                  </span>
                                  <span className="text-[var(--sb-text)]">
                                    {item.note || item.messageExcerpt || '无备注'}
                                  </span>
                                </div>
                                {item.note && item.messageExcerpt && (
                                  <div className="text-[11px] text-[var(--sb-text-subtle)] truncate">
                                    回复摘要：{item.messageExcerpt}
                                  </div>
                                )}
                              </div>
                              <span className="text-[10px] font-mono text-[var(--sb-text-subtle)] shrink-0">
                                {item.actorName} · {formatRelativeTime(item.updatedAt)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )
                  )}
                </div>
              )}

              {/* 隐私承诺声明条 */}
              <div
                style={{
                  background: 'var(--sb-pill-bg)',
                  border: '0.5px solid var(--sb-card-border)',
                }}
                className="rounded-xl px-3.5 py-2.5 flex items-center gap-2 text-[11px] text-[var(--sb-text-muted)]"
              >
                <Activity className="w-3.5 h-3.5 text-[var(--sb-success)] shrink-0" />
                <span>
                  隐私保护：以上统计仅记录功能频次与活跃天数，不包含任何聊天内容或店铺明文，数据 100% 留存于当前实例的私有 Cloudflare D1 数据库，绝不向外部上报。
                </span>
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
}
