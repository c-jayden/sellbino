'use client';

import { AlertTriangle, Code2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@/components/ui/trace';
import { ToolCallRecord } from '@/lib/harness/protocol';
import { BidAppliedCard, BidAppliedResult } from './generative/BidAppliedCard';
import { CampaignPausedCard, CampaignPausedResult } from './generative/CampaignPausedCard';
import { InboundShipmentsCard, InboundShipmentsResult } from './generative/InboundShipmentsCard';
import { InventoryAlertCard, InventoryResult } from './generative/InventoryAlertCard';
import { ListingUpdatedCard, ListingUpdatedResult } from './generative/ListingUpdatedCard';
import { MetricsDashboardCard, MetricsResult } from './generative/MetricsDashboardCard';
import { NegativeKeywordsCard, NegativeKeywordsResult } from './generative/NegativeKeywordsCard';
import { SearchTermsCard, SearchTermsResult } from './generative/SearchTermsCard';

const TOOL_LOADING_LABELS: Record<string, string> = {
  diagnose_store_metrics: '正在诊断全店销量、转化率与广告归因...',
  check_inventory_risk: '正在排查 FBA 库存与断货风险...',
  check_inbound_shipments: '正在查询 FBA 在途货件与预计送达时间...',
  analyze_search_terms: '正在分析近 30 天广告搜索词与烧钱词...',
  list_ad_campaigns: '正在拉取广告活动列表与日预算...',
  list_campaign_product_ads: '正在查询在投广告绑定的商品 (ASIN/SKU)...',
  research_competitor_keywords: '正在调研类目竞品词根与商标合规...',
  search_knowledge: '正在混合检索运营 SOP 与历史复盘知识库...',
  mutate_ad_campaign: '正在提交广告调整方案...',
  add_negative_keywords: '正在提交广告否定词方案...',
  propose_listing_update: '正在校验并生成原创 Listing 方案...',
  render_custom_dashboard: '正在生成交互式数据看板...',
  rename_current_session: '正在更新会话标题...',
};

interface GenerativeUIRendererProps {
  call: ToolCallRecord;
  onOpenSandbox?: () => void;
}

export function GenerativeUIRenderer({
  call,
  onOpenSandbox,
}: GenerativeUIRendererProps) {
  if (call.status === 'pending' || call.status === 'failed') {
    const failed = call.status === 'failed';
    const label = failed
      ? call.error || `工具调用失败（${call.toolName}）`
      : TOOL_LOADING_LABELS[call.toolName] ?? `正在查询店铺数据（${call.toolName}）`;
    return (
      <Trace role="status">
        <TraceLine status={failed ? 'error' : 'running'}>
          <TraceIcon>{failed ? <AlertTriangle /> : <Spinner />}</TraceIcon>
          <TraceTitle className="whitespace-normal [overflow-wrap:anywhere]">{label}</TraceTitle>
        </TraceLine>
        {!failed && call.uiComponent && (
          <div className="hidden grid-cols-3 gap-2 sm:grid" aria-hidden>
            <Skeleton className="h-11" />
            <Skeleton className="h-11" />
            <Skeleton className="h-11" />
          </div>
        )}
      </Trace>
    );
  }

  if (call.uiComponent === 'metrics_dashboard' && call.result) {
    return <MetricsDashboardCard data={call.result as MetricsResult} durationMs={call.durationMs} />;
  }

  if (call.uiComponent === 'inventory_alert' && call.result) {
    return <InventoryAlertCard data={call.result as InventoryResult} />;
  }

  if (call.uiComponent === 'inbound_shipments' && call.result) {
    return <InboundShipmentsCard data={call.result as InboundShipmentsResult} durationMs={call.durationMs} />;
  }

  if (call.uiComponent === 'search_terms_analysis' && call.result) {
    return <SearchTermsCard data={call.result as SearchTermsResult} durationMs={call.durationMs} />;
  }

  if (call.uiComponent === 'bid_approval_diff' && call.result) {
    return <BidAppliedCard data={call.result as BidAppliedResult} />;
  }

  if (call.uiComponent === 'campaign_paused_receipt' && call.result) {
    return <CampaignPausedCard data={call.result as CampaignPausedResult} />;
  }

  if (call.uiComponent === 'listing_updated_receipt' && call.result) {
    return <ListingUpdatedCard data={call.result as ListingUpdatedResult} />;
  }

  if (call.uiComponent === 'negative_keywords_receipt' && call.result) {
    return <NegativeKeywordsCard data={call.result as NegativeKeywordsResult} />;
  }

  if (call.uiComponent === 'sandbox_artifact') {
    return (
      <Item variant="outline">
        <ItemMedia variant="icon"><Code2 /></ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>沙盒已生成交互式看板</ItemTitle>
          <ItemDescription>{String(call.args.title || '自定义运营模拟看板')}</ItemDescription>
        </ItemContent>
        {onOpenSandbox && (
          <ItemActions>
            <Button type="button" onClick={onOpenSandbox} className="min-h-11 sm:min-h-8">查看沙盒</Button>
          </ItemActions>
        )}
      </Item>
    );
  }

  return null;
}
