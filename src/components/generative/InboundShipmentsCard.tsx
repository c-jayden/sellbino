'use client';

import React, { useState } from 'react';
import { Calendar, ChevronDown, ChevronUp, MapPin, Truck } from 'lucide-react';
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
    <div className="rounded-2xl glass-card p-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <Truck style={{ color: 'var(--sb-accent)' }} className="w-4 h-4 shrink-0" />
          <span
            style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
            className="px-2.5 py-0.5 text-[10px] font-medium rounded-full"
          >
            FBA 在途货件入仓进度
          </span>
          {durationMs !== undefined && (
            <span className="text-[11px] font-mono text-[var(--sb-text-subtle)]">{durationMs}ms</span>
          )}
        </div>
        <span className="text-[11px] text-[var(--sb-text-muted)] shrink-0">
          共 {data.shipmentCount} 票活跃货件
        </span>
      </div>

      {data.shipments.length === 0 ? (
        <div className="rounded-xl glass-card p-4 text-center text-xs text-[var(--sb-text-muted)]">
          当前没有在途或正在接收中的 FBA 货件
        </div>
      ) : (
        <div className="space-y-2.5">
          {visible.map((sh) => {
            const stageIdx = getStageIndex(sh.status);
            return (
              <div key={sh.shipmentId} className="rounded-xl glass-card px-3.5 py-3 space-y-2.5">
                {/* 顶部：移动端自动折成两行防重叠，桌面端单行左右对齐 */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-2">
                  <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0 sm:flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                        className="shrink-0 whitespace-nowrap px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold"
                      >
                        {sh.shipmentId}
                      </span>
                      <span
                        title={sh.shipmentName}
                        className="truncate text-xs text-[var(--sb-text)] font-medium"
                      >
                        {sh.shipmentName}
                      </span>
                    </div>
                    {/* 移动端状态胶囊放首行最右，避免与预计日期重叠 */}
                    <span
                      style={{
                        background:
                          stageIdx >= 4 ? 'var(--sb-success-soft)' : 'var(--sb-info-soft)',
                        color: stageIdx >= 4 ? 'var(--sb-success)' : 'var(--sb-info)',
                      }}
                      className="sm:hidden shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-medium"
                    >
                      {sh.statusLabel.replace(/\s*\([A-Z_]+\)/, '')}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {sh.deliveryWindow && (
                      <span
                        title="亚马逊预计送达时间窗"
                        style={{
                          background: 'var(--sb-pill-bg)',
                          border: '0.5px solid var(--sb-card-border)',
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[10px] sm:text-[10.5px] text-[var(--sb-text-muted)] whitespace-nowrap"
                      >
                        <Calendar className="w-2.5 h-2.5 opacity-80 shrink-0" />
                        预计 {sh.deliveryWindow}
                      </span>
                    )}
                    <span
                      style={{
                        background: 'var(--sb-pill-bg)',
                        border: '0.5px solid var(--sb-card-border)',
                      }}
                      className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md font-mono text-[10px] sm:text-[10.5px] text-[var(--sb-text-muted)] whitespace-nowrap"
                    >
                      <MapPin className="w-2.5 h-2.5 shrink-0" />
                      {sh.destinationFc}
                    </span>
                    <span
                      style={{
                        background:
                          stageIdx >= 4 ? 'var(--sb-success-soft)' : 'var(--sb-info-soft)',
                        color: stageIdx >= 4 ? 'var(--sb-success)' : 'var(--sb-info)',
                      }}
                      className="hidden sm:inline-flex shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[10.5px] font-medium"
                    >
                      {sh.statusLabel.replace(/\s*\([A-Z_]+\)/, '')}
                    </span>
                  </div>
                </div>

                {/* 横向物流阶段进度条 */}
                <div className="grid grid-cols-5 gap-1">
                  {STAGES.map((st, idx) => {
                    const reached = idx <= stageIdx;
                    const current = idx === stageIdx;
                    return (
                      <div key={st.key} className="space-y-1">
                        <div
                          className="h-1 rounded-full transition-all"
                          style={{
                            background: reached
                              ? stageIdx >= 4
                                ? 'var(--sb-success)'
                                : 'var(--sb-accent)'
                              : 'rgba(148, 163, 184, 0.18)',
                            opacity: reached ? (current ? 1 : 0.72) : 1,
                          }}
                        />
                        <div
                          className={`text-[9.5px] text-center truncate ${
                            current
                              ? 'text-[var(--sb-text)] font-semibold'
                              : reached
                                ? 'text-[var(--sb-text-muted)]'
                                : 'text-[var(--sb-text-subtle)]'
                          }`}
                        >
                          {st.label}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* SKU 发货与接收进度明细 */}
                {sh.items.length > 0 && (() => {
                  const skusExpanded = Boolean(expandedSkuIds[sh.shipmentId]);
                  const visibleItems = skusExpanded ? sh.items : sh.items.slice(0, 6);
                  return (
                    <div
                      style={{ borderTop: '0.5px solid var(--sb-divider)' }}
                      className="pt-2 space-y-1.5"
                    >
                      {visibleItems.map((it) => {
                        const pct =
                          it.quantityShipped > 0
                            ? Math.min(100, Math.round((it.quantityReceived / it.quantityShipped) * 100))
                            : 0;
                        return (
                          <div key={it.sku} className="flex items-center justify-between gap-2 sm:gap-3 text-[11px]">
                            <span title={it.sku} className="font-mono text-[var(--sb-text)] truncate min-w-0">
                              {it.sku}
                            </span>
                            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                              <div className="w-10 sm:w-16 h-1.5 rounded-full bg-slate-400/15 overflow-hidden">
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${pct}%`,
                                    background: pct === 100 ? 'var(--sb-success)' : 'var(--sb-accent)',
                                  }}
                                />
                              </div>
                              <span className="font-mono tabular-nums text-[var(--sb-text-muted)] whitespace-nowrap sm:w-24 text-right text-[10.5px] sm:text-[11px]">
                                已收 <strong className="text-[var(--sb-text)]">{it.quantityReceived}</strong>/{it.quantityShipped}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                      {sh.items.length > 6 && (
                        <div className="flex justify-end pt-0.5">
                          <button
                            type="button"
                            onClick={() => toggleShipmentSkus(sh.shipmentId)}
                            className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-[var(--sb-accent)] hover:opacity-80 transition cursor-pointer"
                          >
                            {skusExpanded ? (
                              <>
                                收起 SKU 明细
                                <ChevronUp className="w-3 h-3" />
                              </>
                            ) : (
                              <>
                                展开全部 {sh.items.length} 个 SKU（另有 {sh.items.length - 6} 个）
                                <ChevronDown className="w-3 h-3" />
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      )}

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-2.5 w-full py-1.5 rounded-xl glass-card glass-card-interactive text-[11px] font-medium text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] inline-flex items-center justify-center gap-1 transition cursor-pointer"
        >
          {expanded ? (
            <>
              收起货件列表
              <ChevronUp className="w-3.5 h-3.5" />
            </>
          ) : (
            <>
              展开全部 {data.shipments.length} 票货件（还有 {hiddenCount} 票）
              <ChevronDown className="w-3.5 h-3.5" />
            </>
          )}
        </button>
      )}
    </div>
  );
}
