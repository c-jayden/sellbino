'use client';

import { Code2, Loader2 } from 'lucide-react';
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
  if (call.status === 'pending') {
    const label = TOOL_LOADING_LABELS[call.toolName] ?? `正在查询店铺数据 (${call.toolName})...`;
    return (
      <>
        {/* 移动端：极简三圆点加载 + 纯文字胶囊，不渲染占屏大骨架卡片 */}
        <div className="sm:hidden inline-flex items-center gap-2.5 glass-card rounded-2xl px-3.5 py-2 text-xs text-[var(--sb-text-muted)] animate-sb-enter">
          <div className="flex items-center gap-1 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--sb-accent)] sb-dot" />
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--sb-accent)] sb-dot" />
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--sb-accent)] sb-dot" />
          </div>
          <span className="leading-snug">{label}</span>
        </div>

        {/* 桌面/平板端：完整骨架屏占位卡片 */}
        <div className="hidden sm:block glass-card rounded-2xl p-4 animate-pulse">
          <div style={{ color: 'var(--sb-accent)' }} className="flex items-center gap-2 text-xs font-medium">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>{label}</span>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <div className="h-11 rounded-xl bg-slate-400/15" />
            <div className="h-11 rounded-xl bg-slate-400/15" />
            <div className="h-11 rounded-xl bg-slate-400/15" />
          </div>
        </div>
      </>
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
      <div className="glass-card rounded-2xl p-3.5 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div
            style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
            className="p-1.5 rounded-lg"
          >
            <Code2 className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs font-medium text-[var(--sb-text)]">已推送交互式组件至右侧隔离沙盒</div>
            <div className="text-[11px] text-[var(--sb-text-muted)]">
              {String(call.args.title || '自定义运营模拟看板')}
            </div>
          </div>
        </div>
        {onOpenSandbox && (
          <button
            onClick={onOpenSandbox}
            style={{ background: 'var(--sb-accent)' }}
            className="px-3 py-1.5 rounded-xl hover:opacity-90 text-xs font-medium text-white transition cursor-pointer"
          >
            查看沙盒
          </button>
        )}
      </div>
    );
  }

  return null;
}
