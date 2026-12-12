'use client';

import { AlertTriangle, Ban, CheckCircle2, FlaskConical } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
  unverifiedTargetIds?: string[];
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
  const unverified = data.status === 'STATUS_UNVERIFIED';
  const isFailed =
    !isDryRun && !unverified &&
    (data.applied === false ||
      data.status === 'FAILED_UPSTREAM' ||
      data.status === 'NO_CHANGES_APPLIED');

  const badgeLabel = isDryRun
    ? '演练校验 · 未写入亚马逊'
    : unverified ? '状态待核实'
    : isFailed
      ? '未生效 / 上游失败'
      : isPartial
        ? `部分提交 (${data.succeededTargetCount ?? 0}/${data.requestedTargetCount ?? data.keywords.length})`
        : `已提交 ${data.succeededTargetCount ?? data.keywords.length} 个否定词`;

  const matchLabel = data.matchType === 'NEGATIVE_PHRASE' ? '词组否定' : '精准否定';

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
          {isDryRun ? <FlaskConical className="size-4 text-info" /> :
            isFailed || isPartial || unverified ? <AlertTriangle className="size-4 text-warning" /> :
              <CheckCircle2 className="size-4 text-success" />}
          广告否定词回执 · {data.campaignName || data.campaignId}
          <Badge variant={isFailed ? 'destructive' : 'secondary'}>{badgeLabel}</Badge>
        </CardTitle>
        <CardDescription className="text-[13px] [overflow-wrap:anywhere]">{matchLabel}（{data.matchType}）</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 [overflow-wrap:anywhere]">
        {data.keywords.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {data.keywords.map((keyword) => (
              <Badge key={keyword} variant="outline" className="h-auto max-w-full whitespace-normal">
                <Ban data-icon="inline-start" />{keyword}
              </Badge>
            ))}
          </div>
        )}
        {data.note && <p className="text-muted-foreground">{data.note}</p>}
        {!!data.unverifiedTargetIds?.length && (
          <p className="text-warning">待核实 · {data.unverifiedTargetIds.join('、')}</p>
        )}
        {!!data.failedTargets?.length && (
          <Alert variant="destructive">
            <AlertTitle>失败明细（{data.failedTargets.length}）</AlertTitle>
            <AlertDescription>
              {data.failedTargets.map((failure, index) => (
                <p key={index}>{failure.targetId} · {failure.message}</p>
              ))}
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
