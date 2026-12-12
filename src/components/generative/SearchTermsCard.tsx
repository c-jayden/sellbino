'use client';

import { useState } from 'react';
import { Check, Copy, Search } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription } from '@/components/ui/empty';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatAcos } from '@/lib/amazon/ad-metrics';
import { cn } from '@/lib/utils';
import type { SearchTermRow } from '@/lib/db/reports-cache-db';

export interface SearchTermsResult {
  status: 'ready' | 'syncing' | 'not_configured';
  window?: string;
  totalRows?: number;
  filteredBy?: string;
  note?: string;
  wastedSpendTop15?: SearchTermRow[];
  topConvertingTop15?: SearchTermRow[];
}

export function SearchTermsCard({
  data,
  durationMs,
}: {
  data: SearchTermsResult;
  durationMs?: number;
}) {
  const [tab, setTab] = useState<'wasted' | 'converting'>('wasted');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');

  if (data.status !== 'ready') {
    return (
      <Alert role="status">
        <Search />
        <AlertDescription>{data.note || '广告搜索词报表正在同步，完成后即可查看。'}</AlertDescription>
      </Alert>
    );
  }

  const wasted = data.wastedSpendTop15 ?? [];
  const converting = data.topConvertingTop15 ?? [];
  const rows = tab === 'wasted' ? wasted : converting;

  const handleCopyTerms = async () => {
    try {
      await navigator.clipboard.writeText(rows.map((row) => row.searchTerm).join('\n'));
      setCopyState('copied');
    } catch {
      setCopyState('error');
    }
    setTimeout(() => setCopyState('idle'), 1800);
  };

  return (
    <Card className="@container">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex min-w-0 flex-wrap items-center gap-2">
          <Search aria-hidden className="size-4" />
          <span>广告搜索词诊断</span>
          {durationMs !== undefined && <Badge variant="secondary">{durationMs} ms</Badge>}
          {data.filteredBy && <Badge variant="outline" className="h-auto max-w-full whitespace-normal [overflow-wrap:anywhere]">筛选 · {data.filteredBy}</Badge>}
        </CardTitle>
        <Button
          type="button" size="sm" variant="outline" disabled={!rows.length}
          className="min-h-11 w-28 sm:min-h-8"
          onClick={handleCopyTerms}
          aria-live="polite"
        >
          {copyState === 'copied' ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
          {copyState === 'copied' ? '已复制' : copyState === 'error' ? '复制失败' : tab === 'wasted' ? '复制否定词' : '复制词表'}
        </Button>
      </CardHeader>
      <CardContent>
        <Tabs
          value={tab}
          onValueChange={(next) => {
            if (next === 'wasted' || next === 'converting') {
              setTab(next);
              setCopyState('idle');
            }
          }}
        >
          <TabsList aria-label="按转化情况筛选" className="min-h-11 max-w-full sm:min-h-8">
            <TabsTrigger value="wasted">高花费零出单 {wasted.length}</TabsTrigger>
            <TabsTrigger value="converting">高转化 {converting.length}</TabsTrigger>
          </TabsList>
          {(['wasted', 'converting'] as const).map((key) => (
            <TabsContent key={key} value={key} className="min-w-0 divide-y">
              {key === tab && !rows.length && (
                <Empty className="p-3">
                  <EmptyDescription>
                    {data.filteredBy && `活动「${data.filteredBy}」`}暂无{tab === 'wasted' ? '高花费零出单' : '出单'}搜索词
                  </EmptyDescription>
                </Empty>
              )}
              {key === tab && rows.map((row, idx) => (
                <div
                  key={`${row.campaignId}-${row.searchTerm}-${idx}`}
                  className="flex flex-col gap-2 py-3 last:pb-0 @min-[580px]:flex-row @min-[580px]:items-center"
                >
                  <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <div className="font-medium">{row.searchTerm}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{row.campaignName || row.campaignId}</div>
                  </div>
                  <dl className={cn(
                    'grid gap-2 text-right tabular-nums [overflow-wrap:anywhere] [&_dt]:text-xs [&_dt]:text-muted-foreground',
                    tab === 'wasted' ? 'grid-cols-2 @min-[580px]:w-44' : 'grid-cols-4 @min-[580px]:w-80'
                  )}>
                    <div><dt>花费</dt><dd className={cn(tab === 'wasted' && 'text-destructive')}>${row.spend.toFixed(2)}</dd></div>
                    <div><dt>点击</dt><dd>{row.clicks}</dd></div>
                    {tab === 'converting' && (
                      <>
                        <div><dt>归因</dt><dd className="text-success">${row.sales.toFixed(2)}</dd></div>
                        <div><dt>ACOS</dt><dd>{formatAcos(row.acos, row.spend, row.sales)}</dd></div>
                      </>
                    )}
                  </dl>
                </div>
              ))}
            </TabsContent>
          ))}
        </Tabs>
      </CardContent>
    </Card>
  );
}
