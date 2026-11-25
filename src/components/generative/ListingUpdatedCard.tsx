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
  return (
    <div className="rounded-2xl glass-card p-4">
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div style={{ color: 'var(--sb-success)' }} className="flex items-center gap-2 text-xs font-semibold">
          <CheckCircle2 className="w-4 h-4" />
          <span>
            HITL 审批已落地 · Listing 优化已{data.dryRun ? '通过演练校验 (DRY_RUN)' : '推送 SP-API'} ({data.sku})
          </span>
        </div>
        <span
          style={{ background: 'var(--sb-success-soft)', color: 'var(--sb-success)' }}
          className="px-2 py-0.5 text-[10px] rounded-full font-medium"
        >
          {data.titleLength}/200 字符 · 合规通过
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
