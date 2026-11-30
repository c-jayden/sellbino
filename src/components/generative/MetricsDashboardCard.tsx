'use client';

import React, { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';

export interface MetricsResult {
  adMetricsSynced?: boolean;
  adsSyncStatus?: 'ready' | 'syncing' | 'not_configured';
  adsReportWindow?: string;
  summary: {
    skuCount: number;
    totalSales30d: number;
    totalAdSpend30d: number | null;
    totalAdSales30d?: number | null;
    blendedAcos: number | null;
    blendedTacos: number | null;
    criticalCount: number;
  };
  items: {
    sku: string;
    asin: string;
    title: string;
    price: number;
    totalSales30d: number;
    adSales30d: number;
    adSpend30d: number;
    acos: number | null;
    tacos: number | null;
    roas: number | null;
    targetAcos: number;
    daysOfSupply: number;
    grossMarginRate: number | null;
    sessions30d?: number;
    conversionRate?: number;
    healthStatus: 'healthy' | 'warning' | 'critical';
    issues: string[];
  }[];
}

const DEFAULT_VISIBLE_SKUS = 5;

export function MetricsDashboardCard({
  data,
  durationMs,
}: {
  data: MetricsResult;
  durationMs?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<'all' | 'issues' | 'healthy'>('all');

  const counts = useMemo(() => {
    const issues = data.items.filter((i) => i.healthStatus !== 'healthy').length;
    return {
      all: data.items.length,
      issues,
      healthy: data.items.length - issues,
    };
  }, [data.items]);

  const sortedItems = useMemo(() => {
    const rank = { critical: 0, warning: 1, healthy: 2 };
    return [...data.items]
      .filter((item) => {
        if (filter === 'issues') return item.healthStatus !== 'healthy';
        if (filter === 'healthy') return item.healthStatus === 'healthy';
        return true;
      })
      .sort((a, b) => {
        if (rank[a.healthStatus] !== rank[b.healthStatus]) {
          return rank[a.healthStatus] - rank[b.healthStatus];
        }
        return b.totalSales30d - a.totalSales30d;
      });
  }, [data.items, filter]);

  const visibleItems = expanded ? sortedItems : sortedItems.slice(0, DEFAULT_VISIBLE_SKUS);
  const hiddenCount = Math.max(0, sortedItems.length - DEFAULT_VISIBLE_SKUS);

  return (
    <div className="@container glass-card rounded-2xl p-4">
      {/* 顶栏：标题 + 耗时 + 快捷筛选 */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-[var(--sb-text)]">
            店铺归因诊断大盘
          </span>
          {durationMs !== undefined && (
            <span className="text-[11px] font-mono tabular-nums text-[var(--sb-text-subtle)]">
              {durationMs}ms
            </span>
          )}
        </div>

        {/* 一键筛选：全部 / 异常 / 健康 */}
        <div
          style={{
            background: 'var(--sb-pill-bg)',
            border: '1px solid var(--sb-card-border)',
          }}
          className="inline-flex p-0.5 rounded-lg text-[11px] tabular-nums"
        >
          {(
            [
              { key: 'all', label: `全部 ${counts.all}` },
              { key: 'issues', label: `异常 ${counts.issues}` },
              { key: 'healthy', label: `健康 ${counts.healthy}` },
            ] as const
          ).map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setFilter(tab.key);
                  setExpanded(false);
                }}
                style={{
                  background: active ? 'var(--sb-pill-active-bg)' : 'transparent',
                  color:
                    active && tab.key === 'issues' && counts.issues > 0
                      ? 'var(--sb-danger)'
                      : active
                        ? 'var(--sb-text)'
                        : 'var(--sb-text-muted)',
                }}
                className="px-2 py-0.5 rounded-md font-medium transition cursor-pointer"
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 顶部 4 项核心 KPI（按容器实际宽度自适应，避免平板或右侧展开时挤压截断） */}
      <div className="grid grid-cols-2 @[560px]:grid-cols-4 gap-2 mb-3">
        <KpiBox label="30天总销售额" value={`$${data.summary.totalSales30d.toLocaleString()}`} />
        <KpiBox
          label="30天广告花费"
          value={
            data.summary.totalAdSpend30d !== null
              ? `$${data.summary.totalAdSpend30d.toLocaleString()}`
              : data.adsSyncStatus === 'syncing'
                ? '后台同步中...'
                : '未同步'
          }
          colorVar={
            data.summary.totalAdSpend30d === null && data.adsSyncStatus === 'syncing'
              ? 'var(--sb-accent)'
              : undefined
          }
        />
        <KpiBox
          label="综合广告 ACOS"
          value={data.summary.blendedAcos !== null ? `${data.summary.blendedAcos}%` : '—'}
          colorVar="var(--sb-warn)"
        />
        <KpiBox
          label="综合 TACOS"
          value={data.summary.blendedTacos !== null ? `${data.summary.blendedTacos}%` : '—'}
          colorVar="var(--sb-success)"
        />
      </div>

      {/* SKU 精简卡片列表 */}
      <div className="space-y-2">
        {visibleItems.map((item) => {
          const hasAcos = item.acos !== null;
          const isZeroSalesAcos = hasAcos && item.acos! >= 999;
          const overTarget = hasAcos && item.acos! > item.targetAcos;
          const lowStock = item.daysOfSupply < 14;
          const tightStock = !lowStock && item.daysOfSupply < 21;

          return (
            <div key={item.sku} className="rounded-xl glass-card px-3.5 py-3 flex flex-col gap-2.5">
              {/* 第一行：移动端 SKU+状态放首行、标题单起一行防挤压；桌面端单行对齐 */}
              <div className="space-y-1 sm:space-y-0 sm:flex sm:items-center sm:justify-between sm:gap-2.5">
                <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0 sm:flex-1">
                  <span
                    style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                    className="shrink-0 whitespace-nowrap px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold"
                  >
                    {item.sku}
                  </span>
                  <span
                    title={item.title}
                    className="hidden sm:inline truncate text-xs text-[var(--sb-text)] font-medium"
                  >
                    {item.title}
                  </span>
                  <div className="sm:hidden">
                    <StatusBadge status={item.healthStatus} />
                  </div>
                </div>
                <div
                  title={item.title}
                  className="sm:hidden truncate text-[11px] text-[var(--sb-text-muted)]"
                >
                  {item.title}
                </div>
                <div className="hidden sm:block shrink-0">
                  <StatusBadge status={item.healthStatus} />
                </div>
              </div>

              {/* 第二行：按容器宽度自适应 2 列 / 4 列，确保毛利率与 ROAS 在平板与窄栏下不截断 */}
              <div className="grid grid-cols-2 @[640px]:grid-cols-4 gap-2 pt-0.5">
                <MetricCell
                  label="30天总销"
                  value={`$${item.totalSales30d.toLocaleString()}`}
                  sub={
                    item.conversionRate !== undefined
                      ? `转化率 ${item.conversionRate}%`
                      : item.grossMarginRate !== null
                        ? `毛利率 ${item.grossMarginRate}%`
                        : undefined
                  }
                />
                <MetricCell
                  label="广告归因"
                  value={item.roas !== null ? `$${item.adSales30d.toLocaleString()}` : '未同步'}
                  sub={item.roas !== null ? `ROAS ${item.roas}x` : undefined}
                />
                <MetricCell
                  label={`ACOS (目标 ≤${item.targetAcos}%)`}
                  value={!hasAcos ? '—' : isZeroSalesAcos ? '∞ (0单)' : `${item.acos}%`}
                  valueColor={
                    !hasAcos
                      ? 'var(--sb-text-subtle)'
                      : overTarget
                        ? 'var(--sb-danger)'
                        : 'var(--sb-success)'
                  }
                  barPct={
                    !hasAcos
                      ? 0
                      : isZeroSalesAcos
                        ? 100
                        : Math.min(100, (item.acos! / Math.max(item.targetAcos * 2, 50)) * 100)
                  }
                  barColor={overTarget ? 'var(--sb-danger)' : 'var(--sb-success)'}
                />
                <MetricCell
                  label="可售天数"
                  value={item.daysOfSupply >= 999 ? '充足' : `${item.daysOfSupply} 天`}
                  valueColor={
                    lowStock
                      ? 'var(--sb-danger)'
                      : tightStock
                        ? 'var(--sb-warn)'
                        : 'var(--sb-text)'
                  }
                />
              </div>

              {/* 第三行：仅存在异常时显示紧凑告警标签 */}
              {item.issues.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {item.issues.map((issue, idx) => (
                    <span
                      key={idx}
                      style={{ background: 'var(--sb-danger-soft)', color: 'var(--sb-danger)' }}
                      className="inline-flex items-center gap-1 text-[10.5px] px-2 py-0.5 rounded-md"
                    >
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      {issue}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-2.5 w-full py-1.5 rounded-xl glass-card glass-card-interactive text-[11px] font-medium text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] inline-flex items-center justify-center gap-1 transition cursor-pointer"
        >
          {expanded ? (
            <>
              收起列表
              <ChevronUp className="w-3.5 h-3.5" />
            </>
          ) : (
            <>
              展开全部 {sortedItems.length} 个 SKU（还有 {hiddenCount} 个）
              <ChevronDown className="w-3.5 h-3.5" />
            </>
          )}
        </button>
      )}
    </div>
  );
}

function MetricCell({
  label,
  value,
  sub,
  valueColor,
  barPct,
  barColor,
}: {
  label: string;
  value: string;
  sub?: string;
  valueColor?: string;
  barPct?: number;
  barColor?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-[var(--sb-text-subtle)] truncate">{label}</div>
      <div className="flex items-baseline gap-1.5 mt-0.5">
        <span
          style={{ color: valueColor ?? 'var(--sb-text)' }}
          className="text-xs font-semibold font-mono tabular-nums"
        >
          {value}
        </span>
        {sub && <span className="text-[11px] text-[var(--sb-text-muted)] truncate">{sub}</span>}
      </div>
      {barPct !== undefined && (
        <div className="h-1 w-full rounded-full bg-[var(--sb-pill-bg)] overflow-hidden mt-1.5">
          <div
            className="h-full w-full rounded-full origin-left transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{
              transform: `scaleX(${Math.max(0, Math.min(1, barPct / 100))})`,
              background: barColor ?? 'var(--sb-accent)',
              opacity: 0.9,
            }}
          />
        </div>
      )}
    </div>
  );
}

function KpiBox({ label, value, colorVar }: { label: string; value: string; colorVar?: string }) {
  return (
    <div
      style={{ background: 'var(--sb-panel-bg)', border: '1px solid var(--sb-card-border)' }}
      className="rounded-xl px-3 py-2.5"
    >
      <div className="text-[11px] text-[var(--sb-text-subtle)]">{label}</div>
      <div
        style={{ color: colorVar ?? 'var(--sb-text)' }}
        className="text-base font-semibold font-mono tabular-nums mt-0.5"
      >
        {value}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: 'healthy' | 'warning' | 'critical' }) {
  const map = {
    critical: { bg: 'var(--sb-danger-soft)', color: 'var(--sb-danger)', label: '高危异常' },
    warning: { bg: 'var(--sb-warn-soft)', color: 'var(--sb-warn)', label: '需关注' },
    healthy: { bg: 'var(--sb-success-soft)', color: 'var(--sb-success)', label: '健康' },
  }[status];
  return (
    <span
      style={{ background: map.bg, color: map.color }}
      className="shrink-0 px-2 py-0.5 rounded-md text-[11px] font-medium"
    >
      {map.label}
    </span>
  );
}
