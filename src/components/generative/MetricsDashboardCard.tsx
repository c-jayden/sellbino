'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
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
    <Card className="@container">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span>店铺归因诊断大盘</span>
          {durationMs !== undefined && <Badge variant="secondary">{durationMs} ms</Badge>}
        </CardTitle>
        <ToggleGroup
          variant="outline"
          spacing={0}
          size="sm"
          aria-label="筛选 SKU"
          value={[filter]}
          onValueChange={([next]) => {
            if (next === 'all' || next === 'issues' || next === 'healthy') {
              setFilter(next);
              setExpanded(false);
            }
          }}
          className="tabular-nums"
        >
          <ToggleGroupItem value="all" className="min-h-11 @min-[480px]:min-h-8">全部 {counts.all}</ToggleGroupItem>
          <ToggleGroupItem value="issues" className="min-h-11 @min-[480px]:min-h-8">异常 {counts.issues}</ToggleGroupItem>
          <ToggleGroupItem value="healthy" className="min-h-11 @min-[480px]:min-h-8">健康 {counts.healthy}</ToggleGroupItem>
        </ToggleGroup>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        {Boolean(data.summary.coverageNotes?.length) && (
          <Alert>
            <AlertTriangle className="text-warning" />
            <AlertDescription>{data.summary.coverageNotes?.join('，')}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-2 @[560px]:grid-cols-4 gap-3">
          <KpiBox
            label="30 天总销售额"
            value={data.summary.totalSales30d == null ? '—' : `$${data.summary.totalSales30d.toLocaleString()}`}
          />
          <KpiBox
            label="30 天广告花费"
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
              <div key={item.sku} className="border-t pt-3 flex flex-col gap-2.5">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 @min-[520px]:grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto]">
                  <Badge variant="outline" className="h-auto max-w-full whitespace-normal [overflow-wrap:anywhere]">{item.sku}</Badge>
                  <span title={item.title} className="col-span-full row-start-2 truncate text-sm @min-[520px]:col-span-1 @min-[520px]:row-auto">
                    {item.title}
                  </span>
                  <StatusBadge status={item.healthStatus} />
                </div>

                {/* 第二行：按容器宽度自适应 2 列 / 4 列，确保毛利率与 ROAS 在平板与窄栏下不截断 */}
                <div className="grid grid-cols-2 @[640px]:grid-cols-4 gap-2 pt-0.5">
                  <MetricCell
                    label="30 天总销"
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
                    value={adSynced ? formatAcos(item.acos, item.adSpend30d, item.adSales30d) : '—'}
                    valueColor={
                      overTarget ? 'var(--sb-danger)' : item.acos !== null ? 'var(--sb-success)' : undefined
                    }
                    barPct={
                      isZeroSalesAcos ? 100 : item.acos === null
                        ? undefined
                        : Math.min(100, (item.acos / Math.max(item.targetAcos * 2, 50)) * 100)
                    }
                    barColor={overTarget ? 'var(--sb-danger)' : 'var(--sb-success)'}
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
                  <Alert variant={item.healthStatus === 'critical' ? 'destructive' : 'default'}>
                    <AlertTriangle />
                    <AlertDescription>
                      {item.issues.map((issue, idx) => <p key={idx}>{issue}</p>)}
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            );
          })}
        </div>

        {hiddenCount > 0 && (
          <Button type="button" variant="outline" className="w-full min-h-11 sm:min-h-8"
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
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="flex flex-wrap items-baseline gap-x-1.5 mt-0.5">
        <span
          style={{ color: valueColor ?? 'var(--sb-text)' }}
          className="text-[13px] font-semibold font-mono tabular-nums [overflow-wrap:anywhere]"
        >
          {value}
        </span>
        {sub && <span className="text-xs text-muted-foreground">{sub}</span>}
      </div>
      {barPct !== undefined && (
        <Progress
          aria-label={label}
          aria-valuetext={value}
          value={Math.max(0, Math.min(100, barPct))}
          className="mt-1.5"
          style={{ '--primary': barColor ?? 'var(--sb-accent)' } as React.CSSProperties}
        />
      )}
    </div>
  );
}

function KpiBox({ label, value, colorVar }: { label: string; value: string; colorVar?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        style={{ color: colorVar ?? 'var(--sb-text)' }}
        className="text-base font-semibold tabular-nums mt-1 [overflow-wrap:anywhere]"
      >
        {value}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: 'healthy' | 'warning' | 'critical' }) {
  if (status === 'critical') return <Badge variant="destructive">高危异常</Badge>;
  if (status === 'warning') return <Badge variant="secondary" className="text-warning">需关注</Badge>;
  return <Badge variant="secondary" className="text-success">健康</Badge>;
}
