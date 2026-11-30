'use client';

import React from 'react';
import { CheckCircle2, FileText } from 'lucide-react';

export interface ListingUpdatedResult {
  sku: string;
  newTitle: string;
  bulletPointsCount: number;
  titleLength: number;
  compliancePassed: boolean;
  dryRun: boolean;
  status: string;
  updatedAt: string;
}

export function ListingUpdatedCard({ data }: { data: ListingUpdatedResult }) {
  const isDryRun = Boolean(data.dryRun) || data.status === 'DRY_RUN_VALIDATED';
  const colorVar = isDryRun ? 'var(--sb-info)' : 'var(--sb-success)';
  const softVar = isDryRun ? 'var(--sb-info-soft)' : 'var(--sb-success-soft)';

  return (
    <div className="rounded-2xl glass-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div style={{ color: colorVar }} className="flex items-center gap-2 text-xs font-semibold">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>
            {isDryRun
              ? `已批准，仅演练 · Listing 合规校验通过（未写入亚马逊 · ${data.sku}）`
              : `已实际提交 · Listing 优化已推送 SP-API（${data.sku}）`}
          </span>
        </div>
        <span
          style={{ background: softVar, color: colorVar }}
          className="px-2 py-0.5 text-[11px] font-mono tabular-nums rounded-md font-medium shrink-0"
        >
          {isDryRun ? 'DRY_RUN' : 'PATCHED'} · {data.titleLength}/200 字符
        </span>
      </div>
      <div className="rounded-xl glass-card p-3 text-xs space-y-1.5">
        <div className="flex items-center gap-1.5 text-[11px] text-[var(--sb-text-subtle)]">
          <FileText className="w-3.5 h-3.5" />
          <span>新版原创标题（含 {data.bulletPointsCount} 条五点描述）</span>
        </div>
        <p className="text-[var(--sb-text)] font-medium leading-relaxed">{data.newTitle}</p>
      </div>
    </div>
  );
}
