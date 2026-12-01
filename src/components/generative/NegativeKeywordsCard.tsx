'use client';

import { AlertTriangle, Ban, CheckCircle2, FlaskConical } from 'lucide-react';
import type { MutationTargetFailure, NegativeKeywordMatchType } from '@/lib/amazon/types';

export interface NegativeKeywordsResult {
  campaignId: string;
  campaignName?: string;
  matchType: NegativeKeywordMatchType;
  keywords: string[];
  dryRun?: boolean;
  applied?: boolean;
  status?: string;
  requestedTargetCount?: number;
  succeededTargetCount?: number;
  failedTargetCount?: number;
  failedTargets?: MutationTargetFailure[];
  note?: string;
  reason?: string;
}

interface NegativeKeywordsCardProps {
  data: NegativeKeywordsResult;
}

/** 广告否定词批量添加回执卡片（严格区分演练校验 / 全部生效 / HTTP 207 部分成功 / 上游失败） */
export function NegativeKeywordsCard({ data }: NegativeKeywordsCardProps) {
  const isDryRun = data.dryRun === true || data.status === 'DRY_RUN_VALIDATED';
  const isPartial = data.status === 'PARTIALLY_APPLIED';
  const isFailed =
    !isDryRun &&
    (data.applied === false ||
      data.status === 'FAILED_UPSTREAM' ||
      data.status === 'NO_CHANGES_APPLIED');

  const toneColor = isDryRun
    ? 'var(--sb-accent)'
    : isFailed
      ? 'var(--sb-danger)'
      : isPartial
        ? 'var(--sb-warn)'
        : 'var(--sb-success)';
  const toneBg = isDryRun
    ? 'var(--sb-accent-soft)'
    : isFailed
      ? 'var(--sb-danger-soft)'
      : isPartial
        ? 'var(--sb-warn-soft)'
        : 'var(--sb-success-soft)';

  const badgeLabel = isDryRun
    ? '演练校验 · 未写入亚马逊'
    : isFailed
      ? '未生效 / 上游失败'
      : isPartial
        ? `部分提交 (${data.succeededTargetCount ?? 0}/${data.requestedTargetCount ?? data.keywords.length})`
        : `已提交 ${data.succeededTargetCount ?? data.keywords.length} 个否定词`;

  const matchLabel = data.matchType === 'NEGATIVE_PHRASE' ? '词组否定' : '精准否定';

  return (
    <div className="rounded-2xl glass-card p-3.5 space-y-2.5 animate-sb-enter">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div style={{ background: toneBg, color: toneColor }} className="p-1.5 rounded-lg shrink-0">
            {isDryRun ? (
              <FlaskConical className="w-3.5 h-3.5" />
            ) : isFailed || isPartial ? (
              <AlertTriangle className="w-3.5 h-3.5" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--sb-text)] truncate">
              广告否定词回执 · {data.campaignName || data.campaignId}
            </div>
            <div className="text-[11px] text-[var(--sb-text-subtle)] font-mono">
              {matchLabel} ({data.matchType})
            </div>
          </div>
        </div>
        <span
          style={{ background: toneBg, color: toneColor }}
          className="px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0"
        >
          {badgeLabel}
        </span>
      </div>

      {data.keywords.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {data.keywords.map((kw) => (
            <span
              key={kw}
              style={{
                background: 'var(--sb-pill-bg)',
                border: '0.5px solid var(--sb-card-border)',
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono text-[var(--sb-text)]"
            >
              <Ban className="w-2.5 h-2.5 text-[var(--sb-text-subtle)]" />
              {kw}
            </span>
          ))}
        </div>
      )}

      {data.note && (
        <p className="text-[11px] text-[var(--sb-text-muted)] leading-relaxed">{data.note}</p>
      )}

      {data.failedTargets && data.failedTargets.length > 0 && (
        <div
          style={{ background: 'var(--sb-danger-soft)', color: 'var(--sb-danger)' }}
          className="rounded-xl p-2 text-[11px] space-y-1"
        >
          <div className="font-medium">失败明细（{data.failedTargets.length}）：</div>
          {data.failedTargets.slice(0, 5).map((f, i) => (
            <div key={i} className="font-mono text-[10px] break-all">
              · {f.targetId}: {f.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
