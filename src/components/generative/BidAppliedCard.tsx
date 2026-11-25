'use client';

import React from 'react';
import { CheckCircle2, PauseCircle, PlayCircle, TrendingDown, TrendingUp } from 'lucide-react';

export interface BidAppliedResult {
  action?: 'adjust_budget_bid' | 'pause' | 'enable';
  campaignId: string;
  campaignName: string;
  sku: string;
  before: { bid: number; dailyBudget: number; status?: string };
  after: { bid: number; dailyBudget: number; status?: string };
  dryRun?: boolean;
  updatedAt: string;
}

export function BidAppliedCard({ data }: { data: BidAppliedResult }) {
  const isPause = data.action === 'pause';
  const isEnable = data.action === 'enable';
  const colorVar = isPause ? 'var(--sb-warn)' : 'var(--sb-success)';

  return (
    <div className="rounded-2xl glass-card p-4">
      <div style={{ color: colorVar }} className="flex items-center gap-2 text-xs font-semibold mb-2.5">
        {isPause ? (
          <PauseCircle className="w-4 h-4" />
        ) : isEnable ? (
          <PlayCircle className="w-4 h-4" />
        ) : (
          <CheckCircle2 className="w-4 h-4" />
        )}
        <span>
          HITL 审批已落地 · 广告活动已
          {isPause ? '暂停' : isEnable ? '启用' : '调价更新'}
          {data.dryRun ? ' (DRY_RUN)' : ''} ({data.campaignId})
        </span>
      </div>

      {isPause || isEnable ? (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-xl glass-card p-2.5 flex items-center justify-between">
            <span className="text-[var(--sb-text-muted)]">投放状态</span>
            <span style={{ color: colorVar }} className="font-mono font-semibold">
              {data.before.status ?? 'enabled'} → {data.after.status ?? (isPause ? 'paused' : 'enabled')}
            </span>
          </div>
          <div className="rounded-xl glass-card p-2.5 flex items-center justify-between">
            <span className="text-[var(--sb-text-muted)]">关联 SKU</span>
            <span className="font-mono font-medium text-[var(--sb-text)]">{data.sku}</span>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-xl glass-card p-2.5 flex items-center justify-between">
            <span className="text-[var(--sb-text-muted)]">CPC 竞价</span>
            <span style={{ color: 'var(--sb-success)' }} className="font-mono font-semibold flex items-center gap-1">
              ${data.before.bid.toFixed(2)} → ${data.after.bid.toFixed(2)}
              {data.after.bid < data.before.bid ? (
                <TrendingDown className="w-3.5 h-3.5" />
              ) : (
                <TrendingUp className="w-3.5 h-3.5" />
              )}
            </span>
          </div>
          <div className="rounded-xl glass-card p-2.5 flex items-center justify-between">
            <span className="text-[var(--sb-text-muted)]">每日预算</span>
            <span className="font-mono font-semibold text-[var(--sb-text)]">
              ${data.before.dailyBudget} → ${data.after.dailyBudget}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
