'use client';

import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Package } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export interface InventoryResult {
  coverageNotes?: string[];
  thresholdDays: number;
  atRiskCount: number;
  items: {
    sku: string;
    title: string;
    fbaStock: number;
    inboundStock: number;
    dailyUnits: number;
    daysOfSupply: number;
    severity: 'critical' | 'warning';
    recommendedRestock: number;
  }[];
}

const DEFAULT_VISIBLE = 5;

export function InventoryAlertCard({ data }: { data: InventoryResult }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? data.items : data.items.slice(0, DEFAULT_VISIBLE);
  const hiddenCount = Math.max(0, data.items.length - DEFAULT_VISIBLE);

  return (
    <Card className="@container">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex flex-wrap items-center gap-2">
          <Package aria-hidden className="size-[18px] text-ink" />
          <span>FBA 库存预警</span>
        </CardTitle>
        <span className="text-[13px] text-muted-foreground tabular-nums">
          预警线 {data.thresholdDays} 天 · {data.atRiskCount} 个 SKU
        </span>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {Boolean(data.coverageNotes?.length) && (
          <Alert>
            <AlertTriangle className="text-warning" />
            <AlertDescription>{data.coverageNotes?.join('，')}</AlertDescription>
          </Alert>
        )}
        {visible.map((item) => {
          const critical = item.severity === 'critical';
          return (
            <div key={item.sku} className="flex flex-col gap-3 border-divider not-first:border-t not-first:pt-4">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 @min-[520px]:grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto]">
                <span className="font-semibold [overflow-wrap:anywhere]">{item.sku}</span>
                <span className="col-span-full row-start-2 text-[13px] text-muted-foreground [overflow-wrap:anywhere] @min-[520px]:col-span-1 @min-[520px]:row-auto">
                  {item.title}
                </span>
                <Badge variant={critical ? 'destructive' : 'secondary'} className={cn(!critical && 'text-warning')}>
                  {item.fbaStock === 0 ? '已断货' : `可售 ${item.daysOfSupply} 天`}
                </Badge>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 tabular-nums [overflow-wrap:anywhere] @min-[440px]:grid-cols-4 [&_dd]:mt-1 [&_dd]:font-medium [&_dt]:text-[13px] [&_dt]:text-muted-foreground">
                <div>
                  <dt>FBA 可售</dt>
                  <dd>{item.fbaStock} 件</dd>
                </div>
                <div>
                  <dt>在途库存</dt>
                  <dd>{item.inboundStock} 件</dd>
                </div>
                <div>
                  <dt>日均销量</dt>
                  <dd>{item.dailyUnits} 件</dd>
                </div>
                <div>
                  <dt>建议补货</dt>
                  <dd className={cn(item.recommendedRestock > 0 && 'text-ink')}>{item.recommendedRestock} 件</dd>
                </div>
              </dl>
            </div>
          );
        })}
        {hiddenCount > 0 && (
          <Button type="button" variant="outline" aria-expanded={expanded} className="min-h-11 sm:min-h-9"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? '收起列表' : `展开全部 ${data.items.length} 个预警 SKU`}
            {expanded ? <ChevronUp data-icon="inline-end" /> : <ChevronDown data-icon="inline-end" />}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
