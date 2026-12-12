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
          <Package aria-hidden className="size-4" />
          FBA 断货风险雷达
          <span className="text-xs font-normal text-muted-foreground">预警线 {data.thresholdDays} 天</span>
        </CardTitle>
        <Badge variant={data.atRiskCount ? 'destructive' : 'secondary'}>{data.atRiskCount} 个 SKU 预警</Badge>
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
            <div key={item.sku} className="flex flex-col gap-2 border-t pt-3">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 @min-[520px]:grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto]">
                <Badge variant="outline" className="h-auto max-w-full whitespace-normal [overflow-wrap:anywhere]">{item.sku}</Badge>
                <span title={item.title} className="col-span-full row-start-2 truncate text-sm @min-[520px]:col-span-1 @min-[520px]:row-auto">
                  {item.title}
                </span>
                <Badge variant={critical ? 'destructive' : 'secondary'} className={cn(!critical && 'text-warning')}>
                  {item.fbaStock === 0 ? '已断货' : `可售 ${item.daysOfSupply} 天`}
                </Badge>
              </div>
              <dl className="grid grid-cols-[1fr_1.3fr_1fr] gap-2 text-sm tabular-nums [overflow-wrap:anywhere]">
                <div>
                  <dt className="text-xs text-muted-foreground">FBA 可售</dt>
                  <dd className={cn('font-medium', critical && 'text-destructive')}>{item.fbaStock} 件</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">在途 / 日均</dt>
                  <dd>{item.inboundStock} 件 · {item.dailyUnits}/天</dd>
                </div>
                <div className="text-right">
                  <dt className="text-xs text-muted-foreground">建议补货</dt>
                  <dd className="font-medium text-success">+{item.recommendedRestock} 件</dd>
                </div>
              </dl>
            </div>
          );
        })}
        {hiddenCount > 0 && (
          <Button type="button" variant="outline" aria-expanded={expanded} className="min-h-11 sm:min-h-8"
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
