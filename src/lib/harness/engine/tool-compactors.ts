/**
 * Strategy Registry 模式：工具观测结果压缩注册表（Context Engineering）
 *
 * UI 渲染层仍接收完整原始 JSON；喂给 LLM 的 tool-result 按工具名查找对应压缩策略，
 * 只折叠重复字段，保留来源、范围和能影响决策的标识。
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
        asin: it.asin,
        title: it.title,
        stage: it.lifecycleStage,
        campaignId: it.campaignId,
        hasCostData: it.hasCostData,
        hasAdMetrics: it.hasAdMetrics,
        price: it.price,
        stock: it.fbaStock,
        inb: it.inboundStock,
        u30: it.totalUnits30d,
        s30: it.totalSales30d,
        cvr: it.conversionRate,
        adSp: it.hasAdMetrics === false ? undefined : it.adSpend30d,
        adSales: it.hasAdMetrics === false ? undefined : it.adSales30d,
        adClk: it.adClicks30d,
        adImpressions: it.adImpressions30d,
        sampleOk: it.adSampleSufficient,
        tacos: it.tacos,
        roas: it.roas,
        acos: it.acos,
        acos7d: it.acos7d,
        tAcos: it.targetAcos,
        beAcos: it.breakevenAcos,
        sugBid: it.suggestedBid,
        dos: it.totalUnits30d === 0 ? undefined : it.daysOfSupply,
        st: it.healthStatus !== 'healthy' ? it.healthStatus : undefined,
      })
    );
    return JSON.stringify(
      omitEmpty({
        mode: data.connectorMode,
        currency: result.currency,
        salesStale: result.salesStale,
        adsStale: result.adsStale,
        salesScope: result.salesScope,
        adsReportWindow: result.adsReportWindow,
        filteredBy: result.filteredBy,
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
      mode: result.connectorMode,
      salesStale: result.salesStale,
      coverageNotes: data.coverageNotes,
      thresholdDays: data.thresholdDays,
      atRiskCount: data.atRiskCount,
      items: (data.items ?? []).map((it) => ({
        sku: it.sku,
        asin: it.asin,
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
      mode: result.connectorMode,
      onlyEnabled: result.onlyEnabled,
      count: data.count,
      truncated: (data.count ?? 0) > (data.campaigns?.length ?? 0),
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
    // 同一活动常有多行投放，只传一次名称和活动状态。商品标识和投放状态逐行保留。
    const rows = data.mappings ?? [];
    const campaigns = new Map<string, {
      campaignId: unknown;
      name: unknown;
      campaignStatus: unknown;
      products: unknown[][];
    }>();
    for (const { campaignId, campaignName: name, campaignStatus, sku, asin, state } of rows) {
      const key = JSON.stringify([campaignId, name, campaignStatus]);
      let group = campaigns.get(key);
      if (!group) {
        group = { campaignId, name, campaignStatus, products: [] };
        campaigns.set(key, group);
      }
      group.products.push([sku, asin, state]);
    }
    return JSON.stringify({
      mode: result.connectorMode,
      count: data.count,
      truncated: (data.count ?? 0) > rows.length,
      productColumns: ['sku', 'asin', 'state'],
      campaigns: [...campaigns.values()],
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
      mode: result.connectorMode,
      filteredBy: result.filteredBy,
      totalShipments: data.shipmentCount,
      itemColumns: ['sku', 'received', 'shipped'],
      shipments: (data.shipments ?? []).map((sh) => ({
        id: sh.shipmentId,
        name: sh.shipmentName,
        st: sh.status,
        fc: sh.destinationFc,
        ...(sh.deliveryWindow ? { eta: sh.deliveryWindow } : {}),
        items: sh.items.map((it) => [it.sku, it.quantityReceived, it.quantityShipped]),
      })),
    });
  },

  analyze_search_terms: (result) => {
    if (result.status !== 'ready') return JSON.stringify(result);
    const rows = (key: string, limit: number) => {
      const items = result[key] as Array<Record<string, unknown>> | undefined;
      return items?.slice(0, limit).map((row) => ({
        campaignId: row.campaignId, campaign: row.campaignName, term: row.searchTerm,
        spend: row.spend, clicks: row.clicks, orders: row.orders, sales: row.sales, acos: row.acos,
      }));
    };
    return JSON.stringify({
      mode: result.connectorMode,
      status: result.status,
      isStale: result.isStale,
      window: result.window,
      reportTotalRows: result.totalRows,
      filteredBy: result.filteredBy,
      scope: '按花费或销售额截取的 Top 样本，非完整报表',
      availableCampaignsWithSpend: result.availableCampaigns,
      wasted: rows('wastedSpendTop15', 10),
      converting: rows('topConvertingTop15', 10),
      campaignTop: rows('campaignTopSpendTerms', 12),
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
      degradedReasons: result.degradedReasons,
      hits: (data.status === 'ok' ? data.hits ?? [] : []).slice(0, 5).map((h) => ({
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
  if (result && typeof result === 'object' && Object.hasOwn(TOOL_RESULT_COMPACTORS, toolName)) {
    const compactor = TOOL_RESULT_COMPACTORS[toolName];
    try {
      return compactor(result as Record<string, unknown>);
    } catch {
      // 浏览器可能带回旧版或不完整的工具缓存。
      return JSON.stringify({ status: 'unavailable', error: '结果结构不完整，请重新核实' });
    }
  }
  const raw = JSON.stringify(result) ?? 'null';
  return raw.length > 3500 ? JSON.stringify({ truncated: true, excerpt: raw.slice(0, 3500) }) : raw;
}
