'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, ChartNoAxesColumn, ChevronDown, ChevronUp } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription } from '@/components/ui/empty';
import { Progress } from '@/components/ui/progress';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatAcos } from '@/lib/amazon/ad-metrics';

export interface MetricsResult {
  adMetricsSynced?: boolean;
  adsSyncStatus?: 'ready' | 'syncing' | 'not_configured';
  adsReportWindow?: string;
  summary: {
    skuCount: number;
    coverageNotes?: string[];
    totalSales30d: number | null;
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
    hasAdMetrics?: boolean;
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
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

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

  // 共用同一刻度，切换筛选时同一 SKU 的条长保持不变。
  const acosScale = data.items.reduce(
    (max, item) => Math.max(max, item.acos ?? 0, item.targetAcos),
    0
  );
  const visibleItems = expanded ? sortedItems : sortedItems.slice(0, DEFAULT_VISIBLE_SKUS);
  const hiddenCount = Math.max(0, sortedItems.length - DEFAULT_VISIBLE_SKUS);

  return (
    <Card className="@container">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex flex-wrap items-center gap-2" title={durationMs === undefined ? undefined : `工具耗时 ${durationMs} ms`}>
          <ChartNoAxesColumn aria-hidden className="size-[18px] text-ink" />
          <span>店铺经营概览</span>
          <span className="text-[13px] font-normal text-subtle">近 30 天</span>
        </CardTitle>
        <ToggleGroup
          variant="segmented"
          size="sm"
          aria-label="筛选 SKU"
          value={[filter]}
          onValueChange={([next]) => {
            if (next === 'all' || next === 'issues' || next === 'healthy') {
              setFilter(next);
              setExpanded(false);
            }
          }}
          className="w-full tabular-nums @min-[480px]:w-auto"
        >
          <ToggleGroupItem value="all" className="min-h-11 flex-1 @min-[480px]:min-h-9">全部 {counts.all}</ToggleGroupItem>
          <ToggleGroupItem value="issues" className="min-h-11 flex-1 @min-[480px]:min-h-9">异常 {counts.issues}</ToggleGroupItem>
          <ToggleGroupItem value="healthy" className="min-h-11 flex-1 @min-[480px]:min-h-9">健康 {counts.healthy}</ToggleGroupItem>
        </ToggleGroup>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        {Boolean(data.summary.coverageNotes?.length) && (
          <Alert>
            <AlertTriangle className="text-warning" />
            <AlertDescription>{data.summary.coverageNotes?.join('，')}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-2 gap-x-4 gap-y-3 pb-1 @min-[560px]:grid-cols-4">
          <KpiBox
            label="总销售额"
            value={data.summary.totalSales30d == null ? '—' : usd.format(data.summary.totalSales30d)}
            colorVar={data.summary.totalSales30d == null ? undefined : 'var(--sb-accent)'}
          />
          <KpiBox
            label="广告花费"
            value={
              data.summary.totalAdSpend30d !== null
                ? usd.format(data.summary.totalAdSpend30d)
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
            value={formatAcos(data.summary.blendedAcos, data.summary.totalAdSpend30d, data.summary.totalAdSales30d)}
            colorVar={
              data.summary.totalAdSales30d === 0 && (data.summary.totalAdSpend30d ?? 0) > 0
                ? 'var(--sb-danger)'
                : undefined
            }
          />
          <KpiBox
            label="综合 TACOS"
            value={data.summary.blendedTacos !== null ? `${data.summary.blendedTacos}%` : '—'}
          />
        </div>

        {/* SKU 精简卡片列表 */}
        <div className="flex flex-col gap-3">
          {!visibleItems.length && (
            <Empty className="p-3"><EmptyDescription>当前筛选下没有商品</EmptyDescription></Empty>
          )}
          {visibleItems.map((item) => {
            const adSynced = item.hasAdMetrics ?? data.adMetricsSynced ?? (item.roas !== null);
            const isZeroSalesAcos = adSynced && item.adSpend30d > 0 && item.adSales30d === 0;
            const overTarget = isZeroSalesAcos || (item.acos !== null && item.acos > item.targetAcos);
            const lowStock = item.daysOfSupply < 14;
            const tightStock = !lowStock && item.daysOfSupply < 21;

            return (
              <div key={item.sku} className="flex flex-col gap-3 border-divider not-first:border-t not-first:pt-4">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 @min-[520px]:grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto]">
                  <span className="font-semibold [overflow-wrap:anywhere]">{item.sku}</span>
                  <span className="col-span-full row-start-2 text-[13px] text-muted-foreground [overflow-wrap:anywhere] @min-[520px]:col-span-1 @min-[520px]:row-auto">
                    {item.title}
                  </span>
                  <StatusBadge status={item.healthStatus} />
                </div>

                {/* 第二行：按容器宽度自适应 2 列 / 4 列，确保毛利率与 ROAS 在平板与窄栏下不截断 */}
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 @min-[570px]:grid-cols-4">
                  <MetricCell
                    label="销售额"
                    value={usd.format(item.totalSales30d)}
                    sub={
                      item.conversionRate !== undefined
                        ? `转化率 ${item.conversionRate}%`
                        : item.grossMarginRate !== null
                          ? `毛利率 ${item.grossMarginRate}%`
                          : undefined
                    }
                  />
                  <MetricCell
                    label="广告归因销售额"
                    value={item.roas !== null ? usd.format(item.adSales30d) : '未同步'}
                    sub={item.roas !== null ? `ROAS ${item.roas}x` : undefined}
                  />
                  <MetricCell
                    label={`ACOS · 目标 ${item.targetAcos}%`}
                    value={adSynced ? formatAcos(item.acos, item.adSpend30d, item.adSales30d) : '—'}
                    valueColor={overTarget ? 'var(--sb-warn)' : undefined}
                    comparison={adSynced && item.acos !== null && acosScale > 0 ? {
                      actual: (item.acos / acosScale) * 100,
                      target: (item.targetAcos / acosScale) * 100,
                      overTarget,
                    } : undefined}
                  />
                  <MetricCell
                    label="可售天数"
                    value={item.daysOfSupply === 999 ? '暂无销量' : `${item.daysOfSupply} 天`}
                    valueColor={
                      lowStock
                        ? 'var(--sb-danger)'
                        : tightStock
                          ? 'var(--sb-warn)'
                          : 'var(--sb-text)'
                    }
                  />
                </div>

                {item.issues.length > 0 && (
                  <div className="flex items-start gap-2 text-[13px] leading-relaxed text-muted-foreground">
                    <AlertTriangle aria-hidden className="mt-1 size-3.5 shrink-0 text-warning" />
                    <ul className="min-w-0 [overflow-wrap:anywhere]">
                      {item.issues.map((issue, idx) => <li key={idx}>{issue}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {hiddenCount > 0 && (
          <Button type="button" variant="outline" className="w-full min-h-11 sm:min-h-9"
            aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? '收起列表' : `展开全部 ${sortedItems.length} 个 SKU（还有 ${hiddenCount} 个）`}
            {expanded ? <ChevronUp data-icon="inline-end" /> : <ChevronDown data-icon="inline-end" />}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function MetricCell({
  label,
  value,
  sub,
  valueColor,
  comparison,
}: {
  label: string;
  value: string;
  sub?: string;
  valueColor?: string;
  comparison?: { actual: number; target: number; overTarget: boolean };
}) {
  return (
    <div className="min-w-0">
      <div className="text-[13px] text-muted-foreground">{label}</div>
      <div className="mt-1 flex flex-col items-start gap-0.5">
        <span
          style={{ color: valueColor ?? 'var(--sb-text)' }}
          className="font-semibold tabular-nums [overflow-wrap:anywhere]"
        >
          {value}
        </span>
        {sub && <span className="text-[13px] text-muted-foreground">{sub}</span>}
      </div>
      {comparison && (
        <div className="relative mt-2">
          <Progress
            aria-label={label}
            aria-valuetext={value}
            value={comparison.actual}
            style={{ '--primary': comparison.overTarget ? 'var(--sb-warn)' : 'var(--sb-accent)' } as React.CSSProperties}
          />
          <span
            aria-hidden
            className="absolute top-1/2 h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground ring-1 ring-card"
            style={{ left: `${comparison.target}%` }}
          />
        </div>
      )}
    </div>
  );
}

function KpiBox({ label, value, colorVar }: { label: string; value: string; colorVar?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[13px] text-muted-foreground">{label}</div>
      <div
        style={{ color: colorVar ?? 'var(--sb-text)' }}
        className="mt-1 text-lg font-semibold tabular-nums [overflow-wrap:anywhere] @min-[600px]:text-[21px]"
      >
        {value}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: 'healthy' | 'warning' | 'critical' }) {
  if (status === 'critical') return <Badge variant="destructive">高风险</Badge>;
  if (status === 'warning') return <Badge variant="secondary" className="text-warning">需关注</Badge>;
  return <Badge variant="secondary" className="text-success">健康</Badge>;
}
