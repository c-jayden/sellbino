'use client';

import React from 'react';
import { CheckCircle2, FileText, XCircle } from 'lucide-react';

export interface ListingUpdatedResult {
  sku: string;
  asin?: string;
  newTitle: string;
  bulletPointsCount: number;
  titleLength: number;
  compliancePassed: boolean;
  dryRun: boolean;
  applied?: boolean;
  status: string;
  upstreamStatus?: string;
  issues?: Array<{ code?: string; severity?: string; message: string }>;
  note?: string;
  updatedAt: string;
}

export function ListingUpdatedCard({ data }: { data: ListingUpdatedResult }) {
  const isDryRun = Boolean(data.dryRun) || data.status === 'DRY_RUN_VALIDATED';
  const isRejected = !isDryRun && (data.status === 'REJECTED_BY_SP_API' || data.applied === false);
  const isAccepted = !isDryRun && !isRejected && data.status === 'ACCEPTED_BY_SP_API';
  const colorVar = isDryRun
    ? 'var(--sb-info)'
    : isRejected
      ? 'var(--sb-danger)'
      : 'var(--sb-success)';
  const softVar = isDryRun
    ? 'var(--sb-info-soft)'
    : isRejected
      ? 'var(--sb-danger-soft)'
      : 'var(--sb-success-soft)';
  const badgeTag = isDryRun
    ? 'DRY_RUN'
    : isRejected
      ? 'REJECTED'
      : isAccepted
        ? 'ACCEPTED'
        : 'PATCHED';

  return (
    <div className="rounded-2xl glass-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div style={{ color: colorVar }} className="flex items-center gap-2 text-xs font-semibold">
          {isRejected ? (
            <XCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>
            {isDryRun
              ? `已批准，仅演练 · Listing 合规校验通过（未写入亚马逊 · ${data.sku}）`
              : isRejected
                ? `SP-API 拒绝 · Listing 变更未生效（${data.sku}）`
                : isAccepted
                  ? `已提交 SP-API 受理 · Listing 变更异步生效中（${data.sku}）`
                  : `已实际提交 · Listing 优化已推送 SP-API（${data.sku}）`}
          </span>
        </div>
        <span
          style={{ background: softVar, color: colorVar }}
          className="px-2 py-0.5 text-[11px] font-mono tabular-nums rounded-md font-medium shrink-0"
        >
          {badgeTag} · {data.titleLength}/200 字符
        </span>
      </div>
      <div className="rounded-xl glass-card p-3 text-xs space-y-1.5">
        <div className="flex items-center gap-1.5 text-[11px] text-[var(--sb-text-subtle)]">
          <FileText className="w-3.5 h-3.5" />
          <span>新版原创标题（含 {data.bulletPointsCount} 条五点描述）</span>
        </div>
        <p className="text-[var(--sb-text)] font-medium leading-relaxed">{data.newTitle}</p>
        {data.note && (
          <p className="text-[11px] text-[var(--sb-text-muted)] pt-1 hairline-t leading-relaxed">
            {data.note}
          </p>
        )}
        {data.issues && data.issues.length > 0 && (
          <ul className="pt-1 space-y-0.5 text-[11px] text-[var(--sb-danger)] font-mono">
            {data.issues.slice(0, 4).map((iss, i) => (
              <li key={`${iss.code || 'issue'}-${i}`}>
                {iss.code ? `[${iss.code}] ` : ''}
                {iss.message}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
