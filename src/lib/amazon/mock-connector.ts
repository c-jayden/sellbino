import {
  type AmazonSkuRecord,
  pauseCampaign as mockPauseCampaign,
  queryAllSkuMetrics,
  updateCampaignBid as mockUpdateBid,
} from '../harness/store';
import type { AdsSearchTermsReport30d } from '../db/reports-cache-db';
import type {
  AmazonConnector,
  CampaignListItem,
  CampaignMutationResult,
  CompetitorItem,
  InboundShipmentRecord,
  ListingMutationResult,
  NegativeKeywordMatchType,
  NegativeKeywordMutationResult,
  ProductAdMapping,
} from './types';

/** 模拟连接器（公开 Demo 账号 / 未配置亚马逊凭证时默认启用，零外部调用、零隐私泄露） */
export class MockAmazonConnector implements AmazonConnector {
  readonly mode = 'mock' as const;

  async fetchSkuRecords(skuFilter?: string): Promise<AmazonSkuRecord[]> {
    return queryAllSkuMetrics(skuFilter);
  }

  async fetchSkuSnapshot(skuFilter?: string) {
    return { records: await this.fetchSkuRecords(skuFilter), inventoryNotes: [] };
  }

  async fetchInboundShipments(skuFilter?: string): Promise<InboundShipmentRecord[]> {
    const mockShipments: InboundShipmentRecord[] = [
      {
        shipmentId: 'FBA18MOCK001',
        shipmentName: 'STA_US_Mouse_Restock_Nov',
        status: 'RECEIVING',
        statusLabel: '正在拆箱接收上架 (RECEIVING)',
        destinationFc: 'ONT8',
        deliveryWindow: '11/25~11/29',
        items: [
          {
            sku: 'SB-ERG-MOUSE-01',
            quantityShipped: 600,
            quantityReceived: 240,
            remainingToReceive: 360,
          },
        ],
      },
      {
        shipmentId: 'FBA18MOCK002',
        shipmentName: 'STA_US_DeskMat_Restock_Nov',
        status: 'IN_TRANSIT',
        statusLabel: '运输中 (IN_TRANSIT)',
        destinationFc: 'LAX9',
        deliveryWindow: '12/05~12/11',
        items: [
          {
            sku: 'SB-DESK-MAT-03',
            quantityShipped: 300,
            quantityReceived: 0,
            remainingToReceive: 300,
          },
        ],
      },
    ];
    if (!skuFilter?.trim()) return mockShipments;
    const kw = skuFilter.trim().toLowerCase();
    return mockShipments.filter(
      (sh) =>
        sh.shipmentId.toLowerCase().includes(kw) ||
        sh.items.some((it) => it.sku.toLowerCase().includes(kw))
    );
  }

  async fetchCampaigns(onlyEnabled = false): Promise<CampaignListItem[]> {
    const list = queryAllSkuMetrics().map((m) => ({
      campaignId: m.campaignId,
      name: m.campaignName,
      state: (m.campaignStatus === 'paused' ? 'PAUSED' : 'ENABLED') as 'ENABLED' | 'PAUSED',
      dailyBudget: m.dailyBudget,
    }));
    return onlyEnabled ? list.filter((c) => c.state === 'ENABLED') : list;
  }

  async fetchSearchTerms30d(campaignFilter?: string): Promise<{
    status: 'ready' | 'syncing' | 'not_configured';
    report?: AdsSearchTermsReport30d;
  }> {
    const wasted = [
      {
        campaignId: 'CMP-SP-8801',
        campaignName: 'SP_Auto_ErgonomicMouse_US',
        searchTerm: 'gaming mouse wireless rgb',
        spend: 86.4,
        sales: 0,
        clicks: 48,
        impressions: 3200,
        orders: 0,
        acos: null,
      },
      {
        campaignId: 'CMP-SP-8801',
        campaignName: 'SP_Auto_ErgonomicMouse_US',
        searchTerm: 'cheap usb mouse',
        spend: 54.2,
        sales: 0,
        clicks: 36,
        impressions: 2400,
        orders: 0,
        acos: null,
      },
    ];
    const converting = [
      {
        campaignId: 'CMP-SP-8801',
        campaignName: 'SP_Auto_ErgonomicMouse_US',
        searchTerm: 'ergonomic vertical mouse silent',
        spend: 120.5,
        sales: 680.0,
        clicks: 65,
        impressions: 4100,
        orders: 17,
        acos: 17.7,
      },
    ];
    const kw = campaignFilter?.trim().toLowerCase();
    const match = (r: { campaignId: string; campaignName: string; searchTerm: string }) =>
      !kw ||
      r.campaignId.toLowerCase().includes(kw) ||
      r.campaignName.toLowerCase().includes(kw) ||
      r.searchTerm.toLowerCase().includes(kw);

    return {
      status: 'ready',
      report: {
        startDate: '2026-10-25',
        endDate: '2026-11-23',
        totalRows: 3,
        wastedTerms: wasted.filter(match),
        topConvertingTerms: converting.filter(match),
        allTopSpendTerms: [...wasted, ...converting].filter(match),
        fetchedAt: Date.now(),
      },
    };
  }

  async fetchProductAds(campaignIds?: string[]): Promise<ProductAdMapping[]> {
    const all = queryAllSkuMetrics().map((m, idx) => ({
      adId: `MOCK-AD-${idx + 1}`,
      campaignId: m.campaignId,
      campaignName: m.campaignName,
      asin: m.asin,
      sku: m.sku,
      state: (m.campaignStatus === 'paused' ? 'PAUSED' : 'ENABLED') as 'ENABLED' | 'PAUSED',
    }));
    if (!campaignIds || campaignIds.length === 0) return all;
    const set = new Set(campaignIds);
    return all.filter((item) => set.has(item.campaignId));
  }

  async searchCompetitors(keywords: string): Promise<CompetitorItem[]> {
    return [
      {
        asin: 'B0COMP0001',
        brand: 'ErgoPro',
        title: `ErgoPro Vertical ${keywords} Silent Click Rechargeable Optical Mouse for Laptop & Office`,
      },
      {
        asin: 'B0COMP0002',
        brand: 'DeskLuxe',
        title: `DeskLuxe Adjustable DPI ${keywords} Bluetooth 2.4G Dual Mode Ergonomic Desk Accessories`,
      },
    ];
  }

  async mutateCampaign(params: {
    action: 'adjust_budget_bid' | 'pause' | 'enable';
    campaignId: string;
    newBid?: number;
    newDailyBudget?: number;
  }): Promise<CampaignMutationResult> {
    if (params.action === 'pause') {
      const res = mockPauseCampaign({ campaignId: params.campaignId });
      return {
        action: 'pause',
        campaignId: res.campaignId,
        campaignName: res.campaignName,
        sku: res.sku,
        before: { bid: 0, dailyBudget: 0, status: res.beforeStatus },
        after: { bid: 0, dailyBudget: 0, status: res.afterStatus },
        dryRun: true,
        applied: false,
        status: 'DRY_RUN_VALIDATED',
        connectorMode: 'mock',
        updatedAt: res.updatedAt,
      };
    }

    const [target] = queryAllSkuMetrics(params.campaignId);
    const updated = mockUpdateBid({
      campaignId: params.campaignId,
      newBid: params.newBid ?? target?.currentBid ?? 1.35,
      newDailyBudget: params.newDailyBudget ?? target?.dailyBudget ?? 95,
    });
    return {
      action: params.action,
      campaignId: updated.campaignId,
      campaignName: updated.campaignName,
      sku: updated.sku,
      before: { ...updated.before, status: target?.campaignStatus ?? 'enabled' },
      after: {
        ...updated.after,
        status: params.action === 'enable' ? 'enabled' : (target?.campaignStatus ?? 'enabled'),
      },
      dryRun: true,
      applied: false,
      status: 'DRY_RUN_VALIDATED',
      connectorMode: 'mock',
      updatedAt: updated.updatedAt,
    };
  }

  async updateListing(params: {
    sku: string;
    newTitle: string;
    bulletPoints: string[];
  }): Promise<ListingMutationResult> {
    const [matched] = queryAllSkuMetrics(params.sku);
    return {
      sku: params.sku,
      asin: matched?.asin,
      newTitle: params.newTitle,
      bulletPointsCount: params.bulletPoints.length,
      dryRun: true,
      applied: false,
      status: 'DRY_RUN_VALIDATED',
      connectorMode: 'mock',
      note: 'Mock 演练模式：已校验合规，未触碰真实店铺',
      updatedAt: new Date().toISOString(),
    };
  }

  async addNegativeKeywords(params: {
    campaignId: string;
    campaignName?: string;
    keywords: string[];
    matchType: NegativeKeywordMatchType;
  }): Promise<NegativeKeywordMutationResult> {
    const clean = Array.from(new Set(params.keywords.map((k) => k.trim()).filter(Boolean))).slice(
      0,
      20
    );
    return {
      campaignId: params.campaignId,
      campaignName: params.campaignName || params.campaignId,
      matchType: params.matchType,
      keywords: clean,
      dryRun: true,
      applied: false,
      status: 'DRY_RUN_VALIDATED',
      requestedTargetCount: clean.length,
      succeededTargetCount: 0,
      failedTargetCount: 0,
      note: `Mock 演练模式：已校验 ${clean.length} 个否定词（${params.matchType}），未触碰真实店铺`,
      connectorMode: 'mock',
      updatedAt: new Date().toISOString(),
    };
  }
}
