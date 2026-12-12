'use client';

import { AlertTriangle, CheckCircle2, FlaskConical, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { CampaignMutationResult } from '@/lib/amazon/types';

export type BidAppliedResult = CampaignMutationResult;

function amount(value?: number) {
  return value && value > 0 ? `$${value.toFixed(2)}` : '未知';
}

function statusLabel(value?: string) {
  return value === 'enabled' ? '投放中' : value === 'paused' ? '已暂停' : '未知';
}

export function BidAppliedCard({ data }: { data: BidAppliedResult }) {
  const { status, before, after } = data;
  const dryRun = data.dryRun || status === 'DRY_RUN_VALIDATED';
  const rejected = status === 'FAILED_UPSTREAM';
  const partial = status === 'PARTIALLY_APPLIED';
  const skipped = status === 'NO_ELIGIBLE_AD_GROUPS' || status === 'NO_CHANGES_APPLIED';
  const complete = status === 'APPLIED_TO_AMAZON_ADS' && data.applied !== false;
  const title = dryRun
    ? '仅演练 · 未写入亚马逊'
    : rejected ? '广告变更被拒绝'
    : skipped ? '未执行广告变更'
    : partial ? `部分提交 · 已确认 ${data.succeededTargetCount}/${data.requestedTargetCount} 个目标`
    : complete ? '已提交广告变更'
    : '执行状态待核实';
  const Icon = dryRun ? FlaskConical : complete ? CheckCircle2 : rejected ? XCircle : AlertTriangle;
  const tone = dryRun ? 'text-info' : complete ? 'text-success' : rejected ? 'text-destructive' : 'text-warning';
  const showChange = dryRun || complete || partial;
  const changeStatus = data.action === 'pause' || data.action === 'enable';
  const rows: [string, string, string][] = [];
  if (showChange && changeStatus && after?.status) {
    rows.push(['投放状态', statusLabel(before?.status), statusLabel(after.status)]);
  }
  if (showChange && !changeStatus) {
    if (after?.bid && after.bid > 0) {
      rows.push([partial ? '已提交组的 CPC' : 'CPC 竞价', amount(before?.bid), amount(after.bid)]);
    }
    if (after?.dailyBudget && after.dailyBudget > 0) {
      rows.push(['每日预算', amount(before?.dailyBudget), amount(after.dailyBudget)]);
    }
  }

  return (
    <Card size="sm">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <Icon className={cn("size-4 shrink-0", tone)} aria-hidden />
          {title}
        </CardTitle>
        <span className="text-[13px] text-muted-foreground tabular-nums [overflow-wrap:anywhere]">{data.campaignId}</span>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 [overflow-wrap:anywhere]">
        {rows.length > 0 && (
          <dl className="flex flex-col gap-2">
            {rows.map(([label, from, to]) => (
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1" key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="tabular-nums">
                  <span className="text-muted-foreground">{from}</span> <span aria-hidden className="mx-1 text-subtle">→</span>
                  <strong className="font-semibold">{to}</strong>
                </dd>
              </div>
            ))}
          </dl>
        )}
        {data.sku && <p className="text-[13px] text-muted-foreground">SKU · {data.sku}</p>}
        {data.note && !complete && !dryRun && <p className="leading-relaxed text-muted-foreground">{data.note}</p>}
        {!!data.unverifiedTargetIds?.length && <p className="text-warning">待核实目标 · {data.unverifiedTargetIds.join('、')}</p>}
        {!!data.failedTargets?.length && (
          <ul className="flex flex-col gap-1 text-destructive">
            {data.failedTargets.map((target) => (
              <li key={`${target.targetType}-${target.targetId}`}>{target.targetId} · {target.message}</li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
