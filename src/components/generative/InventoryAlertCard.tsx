'use client';

import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Package } from 'lucide-react';

export interface InventoryResult {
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
    <div className="rounded-2xl glass-card p-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <Package className="w-4 h-4 text-[var(--sb-text-muted)] shrink-0" strokeWidth={1.75} />
          <span className="text-xs font-semibold text-[var(--sb-text)] truncate">
            FBA 断货风险雷达
          </span>
          <span className="text-[11px] font-mono tabular-nums text-[var(--sb-text-subtle)] shrink-0">
            预警线 {data.thresholdDays} 天
          </span>
        </div>
        <span
          style={{ color: 'var(--sb-danger)' }}
          className="text-[11px] font-mono tabular-nums font-medium shrink-0"
        >
          {data.atRiskCount} 个 SKU 预警
        </span>
      </div>

      <div className="space-y-2">
        {visible.map((item) => {
          const isCritical = item.severity === 'critical';
          return (
            <div key={item.sku} className="rounded-xl glass-card px-3 sm:px-3.5 py-2.5 space-y-2">
              <div className="space-y-1 sm:space-y-0 sm:flex sm:items-center sm:justify-between sm:gap-2">
                <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0 sm:flex-1">
                  <span
                    style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                    className="shrink-0 whitespace-nowrap px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold"
                  >
                    {item.sku}
                  </span>
                  <span title={item.title} className="hidden sm:inline truncate text-xs text-[var(--sb-text)] font-medium">
                    {item.title}
                  </span>
                  <span
                    style={{
                      background: isCritical ? 'var(--sb-danger-soft)' : 'var(--sb-warn-soft)',
                      color: isCritical ? 'var(--sb-danger)' : 'var(--sb-warn)',
                    }}
                    className="sm:hidden shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[10.5px] font-semibold font-mono tabular-nums"
                  >
                    {item.daysOfSupply} 天断货
                  </span>
                </div>
                <div title={item.title} className="sm:hidden truncate text-[11px] text-[var(--sb-text-muted)]">
                  {item.title}
                </div>
                <span
                  style={{
                    background: isCritical ? 'var(--sb-danger-soft)' : 'var(--sb-warn-soft)',
                    color: isCritical ? 'var(--sb-danger)' : 'var(--sb-warn)',
                  }}
                  className="hidden sm:inline-flex shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[10.5px] font-semibold font-mono tabular-nums"
                >
                  {item.daysOfSupply} 天断货
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="min-w-0">
                  <span className="text-[11px] text-[var(--sb-text-subtle)] block">FBA 可售</span>
                  <strong
                    style={{ color: isCritical ? 'var(--sb-danger)' : 'var(--sb-text)' }}
                    className="font-mono tabular-nums whitespace-nowrap"
                  >
                    {item.fbaStock} 件
                  </strong>
                </div>
                <div className="min-w-0">
                  <span className="text-[11px] text-[var(--sb-text-subtle)] block">在途 / 日均</span>
                  <span className="font-mono tabular-nums text-[var(--sb-text)] whitespace-nowrap text-[11px]">
                    {item.inboundStock}件 · {item.dailyUnits}/天
                  </span>
                </div>
                <div className="text-right min-w-0">
                  <span className="text-[11px] text-[var(--sb-text-subtle)] block">建议补货</span>
                  <strong style={{ color: 'var(--sb-success)' }} className="font-mono tabular-nums whitespace-nowrap">
                    +{item.recommendedRestock} 件
                  </strong>
                </div>
              </div>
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
              展开全部 {data.items.length} 个预警 SKU（还有 {hiddenCount} 个）
              <ChevronDown className="w-3.5 h-3.5" />
            </>
          )}
        </button>
      )}
    </div>
  );
}
