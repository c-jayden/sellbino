'use client';

import { PauseCircle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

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
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 [overflow-wrap:anywhere]">
          <PauseCircle className="size-4 shrink-0 text-warning" aria-hidden />
          广告活动已暂停（{data.campaignId}）
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap justify-between gap-2">
          <span className="text-muted-foreground">投放状态</span>
          <span>{data.beforeStatus} → {data.afterStatus}</span>
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <span className="text-muted-foreground">保护库存 SKU</span>
          <span>{data.sku}（{data.fbaStock} 件）</span>
        </div>
      </CardContent>
    </Card>
  );
}
