/**
 * Strategy Registry 模式：工具观测结果压缩注册表（Context Engineering）
 *
 * UI 渲染层仍接收完整原始 JSON；喂给 LLM 的 tool-result 按工具名查找对应压缩策略，
 * 剔除冗余字段降低 60%~70% Token 消耗。新增工具只需在此注册，无需修改 llm-loop.ts（OCP）。
 */

type ToolCompactorFn = (result: Record<string, unknown>) => string;

/** 剔除值为 null / undefined / 空字符串的冗余键，避免多轮对话中重复浪费 Token */
function omitEmpty(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== null && v !== undefined && v !== '') {
      out[k] = v;
    }
  }
  return out;
}

const TOOL_RESULT_COMPACTORS: Record<string, ToolCompactorFn> = {
  diagnose_store_metrics: (result) => {
    const data = result as {
      connectorMode?: string;
      adsSyncStatus?: string;
      adsSyncNote?: string;
      trend7dWindow?: string;
      summary?: Record<string, unknown>;
      items?: Array<Record<string, unknown>>;
    };
    const compactItems = (data.items ?? []).map((it) =>
      omitEmpty({
        sku: it.sku,
        title: String(it.title ?? '').slice(0, 24),
        stage: it.lifecycleStage !== 'mature' ? it.lifecycleStage : undefined,
        price: it.price,
        stock: it.fbaStock,
        inb: it.inboundStock,
        u30: it.totalUnits30d,
        s30: it.totalSales30d,
        cvr: it.conversionRate,
        adSp: it.adSpend30d || undefined,
        adSales: it.adSpend30d ? it.adSales30d : undefined,
        adClk: it.adClicks30d || undefined,
        sampleOk: it.adSpend30d ? it.adSampleSufficient : undefined,
        acos: it.acos,
        acos7d: it.acos7d,
        tAcos: it.targetAcos,
        beAcos: it.breakevenAcos,
        sugBid: it.suggestedBid,
        dos: it.daysOfSupply,
        st: it.healthStatus !== 'healthy' ? it.healthStatus : undefined,
      })
    );
    return JSON.stringify(
      omitEmpty({
        mode: data.connectorMode,
        currency: 'USD',
        adsSyncStatus: data.adsSyncStatus,
        adsSyncNote: data.adsSyncNote,
        trend7dWindow: data.trend7dWindow,
        summary: data.summary,
        items: compactItems,
      })
    );
  },

  check_inventory_risk: (result) => {
    const data = result as {
      coverageNotes?: string[];
      thresholdDays?: number;
      atRiskCount?: number;
      items?: Array<Record<string, unknown>>;
    };
    return JSON.stringify({
      coverageNotes: data.coverageNotes,
      thresholdDays: data.thresholdDays,
      atRiskCount: data.atRiskCount,
      items: (data.items ?? []).map((it) => ({
        sku: it.sku,
        stock: it.fbaStock,
        inb: it.inboundStock,
        daily: it.dailyUnits,
        dos: it.daysOfSupply,
        sev: it.severity,
        restock: it.recommendedRestock,
      })),
    });
  },

  list_ad_campaigns: (result) => {
    const data = result as {
      count?: number;
      campaigns?: Array<Record<string, unknown>>;
    };
    return JSON.stringify({
      count: data.count,
      campaigns: (data.campaigns ?? []).map((c) => ({
        id: c.campaignId,
        name: c.name,
        st: c.state,
        budget: c.dailyBudget,
      })),
    });
  },

  list_campaign_product_ads: (result) => {
    const data = result as {
      count?: number;
      mappings?: Array<Record<string, unknown>>;
    };
    // 按广告活动聚合 SKU，既节省 70% Token，又确保完整覆盖所有投放中活动的 SKU 绑定关系
    const grouped = new Map<
      string,
      { camp: string; campId: string; enabledSkus: string[]; pausedSkus: string[] }
    >();
    for (const m of data.mappings ?? []) {
      const campId = String(m.campaignId ?? '');
      const camp = String(m.campaignName ?? campId);
      const sku = String(m.sku ?? m.asin ?? '');
      const state = String(m.state ?? '');
      if (!campId || !sku) continue;
      let entry = grouped.get(campId);
      if (!entry) {
        entry = { camp, campId, enabledSkus: [], pausedSkus: [] };
        grouped.set(campId, entry);
      }
      if (state === 'ENABLED') {
        if (!entry.enabledSkus.includes(sku)) entry.enabledSkus.push(sku);
      } else {
        if (!entry.pausedSkus.includes(sku)) entry.pausedSkus.push(sku);
      }
    }
    return JSON.stringify({
      count: data.count,
      campaigns: Array.from(grouped.values()).map((g) => ({
        camp: g.camp,
        campId: g.campId,
        enabledSkus: g.enabledSkus,
        ...(g.pausedSkus.length > 0 ? { pausedSkus: g.pausedSkus } : {}),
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
      filteredBy?: string;
      availableCampaigns?: string[];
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
      campaignTopSpendTerms?: Array<{
        campaignName: string;
        searchTerm: string;
        spend: number;
        sales: number;
        clicks: number;
        orders: number;
        acos: number | null;
      }>;
    };
    if (data.status !== 'ready') return JSON.stringify(data);
    return JSON.stringify({
      window: data.window,
      totalRows: data.totalRows,
      ...(data.filteredBy ? { filteredBy: data.filteredBy } : {}),
      ...(data.availableCampaigns?.length
        ? { availableCampaignsWithSpend: data.availableCampaigns }
        : {}),
      wasted: (data.wastedSpendTop15 ?? []).slice(0, 10).map((r) => ({
        t: r.searchTerm,
        c: r.campaignName,
        sp: r.spend,
        ck: r.clicks,
      })),
      conv: (data.topConvertingTop15 ?? []).slice(0, 10).map((r) => ({
        t: r.searchTerm,
        c: r.campaignName,
        sp: r.spend,
        sl: r.sales,
        od: r.orders,
        acos: r.acos,
      })),
      ...(data.campaignTopSpendTerms?.length
        ? {
            campTop: data.campaignTopSpendTerms.slice(0, 12).map((r) => ({
              t: r.searchTerm,
              c: r.campaignName,
              sp: r.spend,
              ck: r.clicks,
              sl: r.sales,
              od: r.orders,
              acos: r.acos,
            })),
          }
        : {}),
    });
  },

  search_knowledge: (result) => {
    const data = result as {
      status?: string;
      retrievalMode?: string;
      instruction?: string;
      error?: string;
      hits?: Array<{
        citationId: string;
        docType: string;
        title: string;
        snippet: string;
        score: number;
      }>;
    };
    if (data.status === 'unavailable') return JSON.stringify({ status: 'unavailable', error: data.error });
    return JSON.stringify({
      status: data.status,
      mode: data.retrievalMode,
      instruction: data.instruction,
      hits: (data.hits ?? []).slice(0, 5).map((h) => ({
        id: h.citationId,
        type: h.docType,
        title: h.title,
        score: h.score,
        text: h.snippet.slice(0, 480),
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
