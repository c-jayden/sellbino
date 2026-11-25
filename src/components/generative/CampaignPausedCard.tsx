'use client';

import React from 'react';
import { PauseCircle } from 'lucide-react';

export interface CampaignPausedResult {
  campaignId: string;
  campaignName: string;
  sku: string;
  beforeStatus: string;
  afterStatus: string;
  fbaStock: number;
  updatedAt: string;
}

export function CampaignPausedCard({ data }: { data: CampaignPausedResult }) {
  return (
    <div className="rounded-2xl glass-card p-4">
      <div style={{ color: 'var(--sb-warn)' }} className="flex items-center gap-2 text-xs font-semibold mb-2.5">
        <PauseCircle className="w-4 h-4" />
        <span>HITL 审批已落地 · 广告活动已暂停 ({data.campaignId})</span>
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-xl glass-card p-2.5 flex items-center justify-between">
          <span className="text-[var(--sb-text-muted)]">投放状态</span>
          <span style={{ color: 'var(--sb-warn)' }} className="font-mono font-semibold">
            {data.beforeStatus} → {data.afterStatus}
          </span>
        </div>
        <div className="rounded-xl glass-card p-2.5 flex items-center justify-between">
          <span className="text-[var(--sb-text-muted)]">保护库存 SKU</span>
          <span className="font-mono font-medium text-[var(--sb-text)]">
            {data.sku} ({data.fbaStock} 件)
          </span>
        </div>
      </div>
    </div>
  );
}
