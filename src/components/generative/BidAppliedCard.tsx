'use client';

import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  TrendingDown,
  TrendingUp,
  XCircle,
} from 'lucide-react';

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
  requestedTargetCount?: number;
  succeededTargetCount?: number;
  failedTargetCount?: number;
  updatedAdGroupCount?: number;
  failedTargets?: Array<{ targetType: string; targetId: string; code?: string; message: string }>;
  note?: string;
  updatedAt: string;
}

export function BidAppliedCard({ data }: { data: BidAppliedResult }) {
  const isPause = data.action === 'pause';
  const isEnable = data.action === 'enable';
  const isDryRun = Boolean(data.dryRun) || data.status === 'DRY_RUN_VALIDATED';
  const isFailedUpstream = !isDryRun && data.status === 'FAILED_UPSTREAM';
  const isPartial = !isDryRun && data.status === 'PARTIALLY_APPLIED';
  const isNotApplied =
    !isDryRun &&
    !isFailedUpstream &&
    (data.applied === false ||
      data.status === 'NO_ELIGIBLE_AD_GROUPS' ||
      data.status === 'NO_CHANGES_APPLIED');
  const colorVar = isDryRun
    ? 'var(--sb-info)'
    : isFailedUpstream
      ? 'var(--sb-danger)'
      : isPartial || isNotApplied || isPause
        ? 'var(--sb-warn)'
        : 'var(--sb-success)';
  const softVar = isDryRun
    ? 'var(--sb-info-soft)'
    : isFailedUpstream
      ? 'var(--sb-danger-soft)'
      : isPartial || isNotApplied
        ? 'var(--sb-warn-soft)'
        : 'var(--sb-success-soft)';
  const actionLabel = isPause ? '暂停' : isEnable ? '启用' : '调价/预算调整';
  const badgeTag = isDryRun
    ? 'DRY_RUN'
    : isFailedUpstream
      ? 'FAILED'
      : isPartial
        ? 'PARTIAL'
        : isNotApplied
          ? 'NO_OP'
          : 'APPLIED';

  return (
    <div className="rounded-2xl glass-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div style={{ color: colorVar }} className="flex items-center gap-2 text-xs font-semibold">
          {isFailedUpstream ? (
            <XCircle className="w-4 h-4 shrink-0" />
          ) : isPartial ? (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          ) : isPause ? (
            <PauseCircle className="w-4 h-4 shrink-0" />
          ) : isEnable ? (
            <PlayCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>
            {isDryRun
              ? `已批准，仅演练 · 广告${actionLabel}（未写入亚马逊）`
              : isFailedUpstream
                ? '已批准，上游拒绝 · 全部目标写入失败（未生效）'
                : isPartial
                  ? `部分提交 · 广告${actionLabel}（成功 ${data.succeededTargetCount ?? 0}/${data.requestedTargetCount ?? 0}，存在失败或跳过目标）`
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
          {badgeTag} · {data.campaignId}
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

      {(data.note || (data.failedTargets && data.failedTargets.length > 0)) && (
        <div className="mt-2.5 rounded-xl glass-card px-3 py-2 text-[11px] text-[var(--sb-text-muted)] space-y-1">
          {data.note && <p className="leading-relaxed">{data.note}</p>}
          {data.failedTargets && data.failedTargets.length > 0 && (
            <ul className="space-y-0.5 font-mono text-[10px] text-[var(--sb-danger)]">
              {data.failedTargets.slice(0, 4).map((f) => (
                <li key={`${f.targetType}-${f.targetId}`}>
                  失败目标 {f.targetId}
                  {f.code ? ` [${f.code}]` : ''}：{f.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
