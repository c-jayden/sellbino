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
  applied?: boolean;
  status?: string;
  note?: string;
  updatedAt: string;
}

export function BidAppliedCard({ data }: { data: BidAppliedResult }) {
  const isPause = data.action === 'pause';
  const isEnable = data.action === 'enable';
  const isDryRun = Boolean(data.dryRun) || data.status === 'DRY_RUN_VALIDATED';
  const isNotApplied =
    !isDryRun &&
    (data.applied === false ||
      data.status === 'NO_ELIGIBLE_AD_GROUPS' ||
      data.status === 'NO_CHANGES_APPLIED');
  const colorVar = isDryRun
    ? 'var(--sb-info)'
    : isNotApplied || isPause
      ? 'var(--sb-warn)'
      : 'var(--sb-success)';
  const softVar = isDryRun
    ? 'var(--sb-info-soft)'
    : isNotApplied
      ? 'var(--sb-warn-soft)'
      : 'var(--sb-success-soft)';
  const actionLabel = isPause ? '暂停' : isEnable ? '启用' : '调价/预算调整';

  return (
    <div className="rounded-2xl glass-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div style={{ color: colorVar }} className="flex items-center gap-2 text-xs font-semibold">
          {isPause ? (
            <PauseCircle className="w-4 h-4 shrink-0" />
          ) : isEnable ? (
            <PlayCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>
            {isDryRun
              ? `已批准，仅演练 · 广告${actionLabel}（未写入亚马逊）`
              : isNotApplied
                ? data.status === 'NO_ELIGIBLE_AD_GROUPS'
                  ? '已批准，未执行 · 没有可更新的启用广告组'
                  : `已批准，未执行 · ${data.note || '未发出写请求'}`
                : `已实际提交 · 广告活动已${actionLabel}`}
          </span>
        </div>
        <span
          style={{ background: softVar, color: colorVar }}
          className="px-2 py-0.5 rounded-md text-[11px] font-mono tabular-nums font-medium shrink-0"
        >
          {isDryRun ? 'DRY_RUN' : isNotApplied ? 'NO_OP' : 'APPLIED'} · {data.campaignId}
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
