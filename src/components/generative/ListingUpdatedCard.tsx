'use client';

import { CheckCircle2, FlaskConical, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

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
  const title = isDryRun ? '仅演练 · 未写入亚马逊'
    : isRejected ? '亚马逊已拒绝 · Listing 未生效'
    : isAccepted ? '亚马逊已受理 · 等待 Listing 生效'
    : '已提交 Listing 变更';
  const tag = isDryRun ? 'DRY_RUN' : isRejected ? 'REJECTED' : isAccepted ? 'ACCEPTED' : 'PATCHED';
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {isDryRun ? <FlaskConical className="size-4 text-info" /> : isRejected ? (
            <XCircle className="size-4 text-destructive" />
          ) : <CheckCircle2 className="size-4 text-success" />}
          {title}
          <Badge variant={isRejected ? 'destructive' : 'outline'}>{tag}</Badge>
        </CardTitle>
        <CardDescription className="text-[13px] tabular-nums [overflow-wrap:anywhere]">
          {data.sku} · 标题 {data.titleLength} / 200 字符 · {data.bulletPointsCount} 条卖点
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 [overflow-wrap:anywhere]">
        <p className="font-medium leading-relaxed">{data.newTitle}</p>
        {data.note && <p className="text-muted-foreground">{data.note}</p>}
        {!!data.issues?.length && (
          <ul className="flex flex-col gap-1 text-destructive">
            {data.issues.map((issue, index) => (
              <li key={index}>{issue.code && `[${issue.code}] `}{issue.message}</li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
