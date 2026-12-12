'use client';

import { useState } from 'react';
import { Calendar, ChevronDown, ChevronUp, MapPin, Truck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription } from '@/components/ui/empty';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';
import type { InboundShipmentRecord } from '@/lib/amazon/types';

export interface InboundShipmentsResult {
  connectorMode?: 'mock' | 'live';
  shipmentCount: number;
  shipments: InboundShipmentRecord[];
}

const STAGES = [
  { key: 'SHIPPED', label: '已发货' },
  { key: 'IN_TRANSIT', label: '运输中' },
  { key: 'DELIVERED', label: '已送达' },
  { key: 'CHECKED_IN', label: '已登记' },
  { key: 'RECEIVING', label: '接收上架' },
];

function getStageIndex(status: string): number {
  const s = status.toUpperCase();
  if (s === 'CLOSED') return STAGES.length;
  if (s === 'RECEIVING') return 4;
  if (s === 'CHECKED_IN') return 3;
  if (s === 'DELIVERED') return 2;
  if (s === 'IN_TRANSIT') return 1;
  if (s === 'SHIPPED') return 0;
  return -1; // WORKING / READY_TO_SHIP
}

const DEFAULT_VISIBLE = 3;

export function InboundShipmentsCard({
  data,
  durationMs,
}: {
  data: InboundShipmentsResult;
  durationMs?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [expandedSkuIds, setExpandedSkuIds] = useState<Record<string, boolean>>({});
  const visible = expanded ? data.shipments : data.shipments.slice(0, DEFAULT_VISIBLE);
  const hiddenCount = Math.max(0, data.shipments.length - DEFAULT_VISIBLE);

  const toggleShipmentSkus = (shipmentId: string) => {
    setExpandedSkuIds((prev) => ({ ...prev, [shipmentId]: !prev[shipmentId] }));
  };

  return (
    <Card className="@container">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex flex-wrap items-center gap-2" title={durationMs === undefined ? undefined : `工具耗时 ${durationMs} ms`}>
          <Truck aria-hidden className="size-[18px] text-ink" />
          <span>FBA 在途货件入仓进度</span>
        </CardTitle>
        <CardDescription className="text-[13px]">{data.shipmentCount} 票活跃货件</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!visible.length && (
          <Empty className="p-3"><EmptyDescription>当前没有在途或正在接收中的 FBA 货件</EmptyDescription></Empty>
        )}
        {visible.map((sh) => {
          const stage = getStageIndex(sh.status);
          const receiving = stage >= 4;
          const showAll = expandedSkuIds[sh.shipmentId];
          const items = showAll ? sh.items : sh.items.slice(0, 6);
          return (
            <div key={sh.shipmentId} className="flex min-w-0 flex-col gap-3 border-divider not-first:border-t not-first:pt-3">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
                <span className="font-semibold [overflow-wrap:anywhere]">{sh.shipmentId}</span>
                <Badge variant="secondary" className={cn(receiving ? 'text-success' : 'text-info')}>
                  {sh.statusLabel.replace(/\s*\([A-Z_]+\)/, '')}
                </Badge>
                <div className="col-span-full flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
                  <span className="min-w-0 basis-full [overflow-wrap:anywhere] @min-[580px]:flex-1">{sh.shipmentName}</span>
                  {sh.deliveryWindow && (
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <Calendar className="size-3.5" aria-hidden />预计送达 {sh.deliveryWindow}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="size-3.5" aria-hidden />{sh.destinationFc}
                  </span>
                </div>
              </div>

              <ol className="grid grid-cols-5 gap-1">
                {STAGES.map(({ key, label }, idx) => (
                  <li
                    key={key}
                    aria-current={stage === idx ? 'step' : undefined}
                    className={cn('flex flex-col gap-1.5 text-center text-[13px] text-muted-foreground', stage === idx && 'font-medium text-foreground')}
                  >
                    <div
                      aria-hidden
                      className={cn('h-1 rounded-full bg-muted', idx <= stage && (receiving ? 'bg-success' : 'bg-primary'))}
                    />
                    {label}
                  </li>
                ))}
              </ol>

              {items.map((it) => {
                const pct = it.quantityShipped > 0
                  ? Math.min(100, Math.round((it.quantityReceived / it.quantityShipped) * 100))
                  : 0;
                return (
                  <div key={it.sku} className="flex flex-wrap items-center gap-2 text-[13px] tabular-nums">
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{it.sku}</span>
                    <Progress aria-label={`${it.sku} 接收进度`} value={pct} className="w-12 @min-[420px]:w-24" />
                    <span className="text-right text-muted-foreground @min-[420px]:min-w-24">
                      已收 <strong className="font-semibold text-foreground">{it.quantityReceived}</strong> / {it.quantityShipped} 件
                    </span>
                  </div>
                );
              })}
              {sh.items.length > 6 && (
                <Button
                  type="button" variant="ghost" size="sm" className="min-h-11 self-end sm:min-h-9"
                  aria-expanded={Boolean(showAll)} onClick={() => toggleShipmentSkus(sh.shipmentId)}
                >
                  {showAll ? '收起 SKU 明细' : `展开全部 ${sh.items.length} 个 SKU`}
                  {showAll ? <ChevronUp data-icon="inline-end" /> : <ChevronDown data-icon="inline-end" />}
                </Button>
              )}
            </div>
          );
        })}
        {hiddenCount > 0 && (
          <Button type="button" variant="outline" aria-expanded={expanded}
            className="min-h-11 sm:min-h-9" onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? '收起货件列表' : `展开全部 ${data.shipments.length} 票货件（还有 ${hiddenCount} 票）`}
            {expanded ? <ChevronUp data-icon="inline-end" /> : <ChevronDown data-icon="inline-end" />}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
