/**
 * Strategy Registry 模式：工具观测结果压缩注册表（Context Engineering）
 *
 * UI 渲染层仍接收完整原始 JSON；喂给 LLM 的 tool-result 按工具名查找对应压缩策略，
 * 剔除冗余字段降低 60%~70% Token 消耗。新增工具只需在此注册，无需修改 llm-loop.ts（OCP）。
 */

type ToolCompactorFn = (result: Record<string, unknown>) => string;

const TOOL_RESULT_COMPACTORS: Record<string, ToolCompactorFn> = {
  diagnose_store_metrics: (result) => {
    const data = result as {
      connectorMode?: string;
      adsSyncStatus?: string;
      adsSyncNote?: string;
      summary?: Record<string, unknown>;
      items?: Array<Record<string, unknown>>;
    };
    const compactItems = (data.items ?? []).map((it) => ({
      sku: it.sku,
      title: String(it.title ?? '').slice(0, 32),
      stage: it.lifecycleStage,
      price: it.price,
      fbaStock: it.fbaStock,
      inbound: it.inboundStock,
      units30d: it.totalUnits30d,
      sales30d: it.totalSales30d,
      sessions30d: it.sessions30d,
      convRate: it.conversionRate,
      adSpend30d: it.adSpend30d,
      adClicks30d: it.adClicks30d,
      adSampleOk: it.adSampleSufficient,
      acos: it.acos,
      acos7d: it.acos7d,
      targetAcos: it.targetAcos,
      breakevenAcos: it.breakevenAcos,
      suggestedBid: it.suggestedBid,
      daysOfSupply: it.daysOfSupply,
      campId: it.campaignId,
      campStatus: it.campaignStatus,
      budget: it.dailyBudget,
      status: it.healthStatus,
    }));
    return JSON.stringify({
      mode: data.connectorMode,
      currency: 'USD',
      adsSyncStatus: data.adsSyncStatus,
      adsSyncNote: data.adsSyncNote,
      summary: data.summary,
      items: compactItems,
    });
  },

  list_campaign_product_ads: (result) => {
    const data = result as {
      count?: number;
      mappings?: Array<Record<string, unknown>>;
    };
    return JSON.stringify({
      count: data.count,
      mappings: (data.mappings ?? []).map((m) => ({
        camp: String(m.campaignName ?? ''),
        campId: m.campaignId,
        sku: m.sku,
        asin: m.asin,
        state: m.state,
      })),
    });
  },

  check_inbound_shipments: (result) => {
    const data = result as {
      shipmentCount?: number;
      shipments?: Array<{
        shipmentId: string;
        shipmentName: string;
        status: string;
        destinationFc: string;
        deliveryWindow?: string;
        items: Array<{ sku: string; quantityReceived: number; quantityShipped: number }>;
      }>;
    };
    return JSON.stringify({
      totalShipments: data.shipmentCount ?? 0,
      shipments: (data.shipments ?? []).map((sh) => ({
        id: sh.shipmentId,
        name: sh.shipmentName,
        st: sh.status,
        fc: sh.destinationFc,
        ...(sh.deliveryWindow ? { eta: sh.deliveryWindow } : {}),
        items: sh.items.map((it) => `${it.sku}:${it.quantityReceived}/${it.quantityShipped}`),
      })),
    });
  },

  analyze_search_terms: (result) => {
    const data = result as {
      status?: string;
      window?: string;
      totalRows?: number;
      note?: string;
      wastedSpendTop15?: Array<{
        campaignName: string;
        searchTerm: string;
        spend: number;
        clicks: number;
      }>;
      topConvertingTop15?: Array<{
        campaignName: string;
        searchTerm: string;
        spend: number;
        sales: number;
        orders: number;
        acos: number | null;
      }>;
    };
    if (data.status !== 'ready') return JSON.stringify(data);
    return JSON.stringify({
      window: data.window,
      totalRows: data.totalRows,
      wasted: (data.wastedSpendTop15 ?? []).map((r) => ({
        term: r.searchTerm,
        camp: r.campaignName,
        spend: r.spend,
        clicks: r.clicks,
      })),
      converting: (data.topConvertingTop15 ?? []).map((r) => ({
        term: r.searchTerm,
        camp: r.campaignName,
        spend: r.spend,
        sales: r.sales,
        orders: r.orders,
        acos: r.acos,
      })),
    });
  },
};

export function compactToolResultForLlm(toolName: string, result: unknown): string {
  if (result && typeof result === 'object') {
    const compactor = TOOL_RESULT_COMPACTORS[toolName];
    if (compactor) return compactor(result as Record<string, unknown>);
  }
  const raw = JSON.stringify(result);
  return raw.length > 3500 ? `${raw.slice(0, 3500)}...(truncated)` : raw;
}
