import {
  AmazonSkuRecord,
  pauseCampaign as mockPauseCampaign,
  queryAllSkuMetrics,
  updateCampaignBid as mockUpdateBid,
} from '../harness/store';
import { getCurrentRequestUser } from '../auth/session';
import {
  AdsReportMetrics30d,
  clearPendingAdsReportJob,
  getAdsMetricsCacheEntry,
  getCachedAdsMetrics30d,
  getPendingAdsReportJob,
  saveCachedAdsMetrics30d,
  savePendingAdsReportJob,
} from '../db/ads-metrics-db';
import { getEffectiveAmazonSettings } from '../db/amazon-settings-db';
import { UserRole } from '../db/auth-db';
import {
  AdsSearchTermsReport30d,
  getAdsSearchTermsCacheEntry,
  getSpSalesTrafficCacheEntry,
} from '../db/reports-cache-db';
import { ensureUserSyncJob } from '../db/sync-jobs-db';
import { fetchAdsCampaigns, fetchAdsProductAds, mutateAdsCampaign } from './ads-api';
import { checkAdsReportJobOnce, createAds30dReportJob } from './ads-reporting';
import {
  fetchSpAsinSales30d,
  fetchSpFbaInventory,
  fetchSpInboundShipments,
  patchSpListingItem,
  searchCompetitorCatalog,
} from './sp-api';
import {
  AmazonConnector,
  AmazonLiveConfig,
  CampaignListItem,
  CampaignMutationResult,
  CompetitorItem,
  InboundShipmentRecord,
  ListingMutationResult,
  ProductAdMapping,
} from './types';

async function readLiveConfig(userId?: string, role?: UserRole): Promise<{
  mode: 'mock' | 'live';
  liveConfig: AmazonLiveConfig;
}> {
  const s = await getEffectiveAmazonSettings(userId, role);
  return {
    mode: s.connectorMode,
    liveConfig: {
      region: s.region,
      marketplaceId: s.marketplaceId,
      dryRun: s.dryRun,
      spClientId: s.spClientId,
      spClientSecret: s.spClientSecret,
      spRefreshToken: s.spRefreshToken,
      adsClientId: s.adsClientId,
      adsClientSecret: s.adsClientSecret,
      adsRefreshToken: s.adsRefreshToken,
      adsProfileId: s.adsProfileId,
    },
  };
}

/** 按 userId 隔离的 60 秒内存短期缓存 + 并发去重 + 后台广告报表同步状态 */
const SKU_CACHE_TTL_MS = 60_000;

export interface AdsSyncRuntimeState {
  status: 'idle' | 'syncing' | 'ready' | 'error';
  startedAt?: number;
  error?: string;
}

const globalForCache = globalThis as unknown as {
  sellbinoLiveSkuCacheMap?: Map<string, { data: AmazonSkuRecord[]; expiresAt: number }>;
  sellbinoLiveSkuInFlightMap?: Map<string, Promise<AmazonSkuRecord[]>>;
  sellbinoAdsSyncStateMap?: Map<string, AdsSyncRuntimeState>;
};

function getCacheMaps() {
  if (!globalForCache.sellbinoLiveSkuCacheMap) {
    globalForCache.sellbinoLiveSkuCacheMap = new Map();
  }
  if (!globalForCache.sellbinoLiveSkuInFlightMap) {
    globalForCache.sellbinoLiveSkuInFlightMap = new Map();
  }
  if (!globalForCache.sellbinoAdsSyncStateMap) {
    globalForCache.sellbinoAdsSyncStateMap = new Map();
  }
  return {
    cacheMap: globalForCache.sellbinoLiveSkuCacheMap,
    inFlightMap: globalForCache.sellbinoLiveSkuInFlightMap,
    adsSyncStateMap: globalForCache.sellbinoAdsSyncStateMap,
  };
}

/** 非阻塞触发后台 Amazon Ads 30 天归因报表任务（reportId 持久化至 D1，不怕重启/长排队） */
export async function triggerBackgroundAdsSync(
  userId: string,
  config: AmazonLiveConfig
): Promise<'ready' | 'syncing' | 'not_configured'> {
  if (!config.adsRefreshToken || !config.adsProfileId) {
    return 'not_configured';
  }
  await ensureUserSyncJob(userId, 'ads_report_30d');
  if (await getCachedAdsMetrics30d(userId)) return 'ready';
  if (await getPendingAdsReportJob(userId)) return 'syncing';

  const { adsSyncStateMap } = getCacheMaps();
  if (adsSyncStateMap.get(userId)?.status === 'syncing') {
    return 'syncing';
  }

  adsSyncStateMap.set(userId, { status: 'syncing', startedAt: Date.now() });

  void createAds30dReportJob(config)
    .then(async (job) => {
      await savePendingAdsReportJob(userId, job);
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[SellBino] 创建 Ads 报表任务失败:', msg);
      adsSyncStateMap.set(userId, { status: 'error', error: msg });
    });

  return 'syncing';
}

const lastAdsPollAtMap = new Map<string, number>();

/** 无状态检查当前用户的 Ads 报表同步状态（带 10 秒节流，完成后自动落库并清除 SKU 缓存） */
export async function pollAdsSyncStatusForUser(userId: string): Promise<{
  status: 'idle' | 'syncing' | 'ready' | 'error';
  error?: string;
  summary?: {
    totalAdSpend30d: number;
    totalAdSales30d: number;
    blendedAcos: number;
    startDate: string;
    endDate: string;
    fetchedAt: number;
  };
}> {
  const formatSummary = (cached: AdsReportMetrics30d) => ({
    totalAdSpend30d: cached.totalAdSpend30d,
    totalAdSales30d: cached.totalAdSales30d,
    blendedAcos:
      cached.totalAdSales30d > 0
        ? Number(((cached.totalAdSpend30d / cached.totalAdSales30d) * 100).toFixed(1))
        : 0,
    startDate: cached.startDate,
    endDate: cached.endDate,
    fetchedAt: cached.fetchedAt,
  });

  const cached = await getCachedAdsMetrics30d(userId);
  if (cached) {
    return { status: 'ready', summary: formatSummary(cached) };
  }

  const pendingJob = await getPendingAdsReportJob(userId);
  const { cacheMap, adsSyncStateMap } = getCacheMaps();

  if (!pendingJob) {
    const mem = adsSyncStateMap.get(userId);
    if (!mem) return { status: 'idle' };
    return { status: mem.status, error: mem.error };
  }

  // 节流：每 10 秒最多向亚马逊查一次报表状态
  const now = Date.now();
  const lastPoll = lastAdsPollAtMap.get(userId) ?? 0;
  if (now - lastPoll < 10_000) {
    return { status: 'syncing' };
  }
  lastAdsPollAtMap.set(userId, now);

  try {
    const { liveConfig } = await readLiveConfig(userId, 'user');
    const result = await checkAdsReportJobOnce(liveConfig, pendingJob);
    if (result.status === 'ready') {
      await saveCachedAdsMetrics30d(userId, result.metrics);
      cacheMap.delete(userId);
      adsSyncStateMap.set(userId, { status: 'ready' });
      return { status: 'ready', summary: formatSummary(result.metrics) };
    }
    if (result.status === 'failed') {
      await clearPendingAdsReportJob(userId);
      adsSyncStateMap.set(userId, { status: 'error', error: result.error });
      return { status: 'error', error: result.error };
    }
    return { status: 'syncing' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { status: 'syncing', error: msg };
  }
}

/** 模拟连接器（公开 Demo / 无凭证时默认启用） */
class MockAmazonConnector implements AmazonConnector {
  readonly mode = 'mock' as const;

  async fetchSkuRecords(skuFilter?: string): Promise<AmazonSkuRecord[]> {
    return queryAllSkuMetrics(skuFilter);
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
          { sku: 'SB-ERG-MOUSE-01', quantityShipped: 600, quantityReceived: 240, remainingToReceive: 360 },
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
          { sku: 'SB-DESK-MAT-03', quantityShipped: 300, quantityReceived: 0, remainingToReceive: 300 },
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
        dryRun: false,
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
      dryRun: false,
      updatedAt: updated.updatedAt,
    };
  }

  async updateListing(params: {
    sku: string;
    newTitle: string;
    bulletPoints: string[];
  }): Promise<ListingMutationResult> {
    return {
      sku: params.sku,
      newTitle: params.newTitle,
      bulletPointsCount: params.bulletPoints.length,
      dryRun: true,
      status: 'DRY_RUN_VALIDATED',
      note: 'Mock 演练模式：已校验合规，未触碰真实店铺',
      updatedAt: new Date().toISOString(),
    };
  }
}

/** 真实亚马逊连接器（SP-API 实时库存/销量 + Ads API v3 + 60 秒并发去重缓存） */
class LiveAmazonConnector implements AmazonConnector {
  readonly mode = 'live' as const;
  private readonly userId: string;
  private readonly config: AmazonLiveConfig;

  constructor(userId: string, config: AmazonLiveConfig) {
    this.userId = userId;
    this.config = config;
  }

  async fetchStoreTotalSales30d(): Promise<number | null> {
    if (!this.config.spRefreshToken) return null;
    const total = await fetchSpAsinSales30d(this.config);
    return total.sales30d;
  }

  async fetchInboundShipments(skuFilter?: string): Promise<InboundShipmentRecord[]> {
    if (!this.config.spRefreshToken) return [];
    return fetchSpInboundShipments(this.config, skuFilter);
  }

  async fetchSearchTerms30d(campaignFilter?: string): Promise<{
    status: 'ready' | 'syncing' | 'not_configured';
    report?: AdsSearchTermsReport30d;
  }> {
    if (!this.config.adsRefreshToken || !this.config.adsProfileId) {
      return { status: 'not_configured' };
    }
    await ensureUserSyncJob(this.userId, 'ads_search_terms_30d');
    const entry = await getAdsSearchTermsCacheEntry(this.userId);
    if (!entry) {
      return { status: 'syncing' };
    }
    const kw = campaignFilter?.trim().toLowerCase();
    if (!kw) {
      return { status: 'ready', report: entry.data };
    }
    const match = (r: { campaignId: string; campaignName: string; searchTerm: string }) =>
      r.campaignId.toLowerCase().includes(kw) ||
      r.campaignName.toLowerCase().includes(kw) ||
      r.searchTerm.toLowerCase().includes(kw);

    return {
      status: 'ready',
      report: {
        ...entry.data,
        wastedTerms: entry.data.wastedTerms.filter(match),
        topConvertingTerms: entry.data.topConvertingTerms.filter(match),
        allTopSpendTerms: entry.data.allTopSpendTerms.filter(match),
      },
    };
  }

  /**
   * SWR (Stale-While-Revalidate) 读取近 30 天广告归因报表：
   * - 新鲜缓存：直接秒回；
   * - 过期缓存（>6h）：依然立刻用上次真实数据渲染，同时后台静默刷新最新报表，绝不再让用户干等；
   * - 首次无缓存：触发后台异步拉取并告知前端同步中。
   */
  private async getCachedOrTriggerAdsMetrics30d(): Promise<{
    status: 'ready' | 'syncing' | 'not_configured';
    report: AdsReportMetrics30d | null;
  }> {
    const entry = await getAdsMetricsCacheEntry(this.userId);
    if (entry) {
      if (entry.isStale) {
        await triggerBackgroundAdsSync(this.userId, this.config);
      }
      return { status: 'ready', report: entry.metrics };
    }
    const status = await triggerBackgroundAdsSync(this.userId, this.config);
    return { status, report: null };
  }

  async fetchStoreAdsSummary30d() {
    const { status, report } = await this.getCachedOrTriggerAdsMetrics30d();
    if (status === 'ready' && report) {
      return {
        status: 'ready' as const,
        totalAdSpend30d: report.totalAdSpend30d,
        totalAdSales30d: report.totalAdSales30d,
        startDate: report.startDate,
        endDate: report.endDate,
      };
    }
    return { status };
  }

  async fetchCampaigns(onlyEnabled = true): Promise<CampaignListItem[]> {
    if (!this.config.adsRefreshToken) return [];
    const states: Array<'ENABLED' | 'PAUSED'> = onlyEnabled ? ['ENABLED'] : ['ENABLED', 'PAUSED'];
    return fetchAdsCampaigns(this.config, states);
  }

  async fetchProductAds(campaignIds?: string[]): Promise<ProductAdMapping[]> {
    if (!this.config.adsRefreshToken) return [];
    const [campaigns, productAds] = await Promise.all([
      fetchAdsCampaigns(this.config, ['ENABLED', 'PAUSED']),
      fetchAdsProductAds(this.config, campaignIds),
    ]);
    const campNameMap = new Map(campaigns.map((c) => [c.campaignId, c.name]));
    return productAds.map((p) => ({
      ...p,
      campaignName: campNameMap.get(p.campaignId) ?? p.campaignId,
    }));
  }

  async searchCompetitors(keywords: string): Promise<CompetitorItem[]> {
    if (!this.config.spRefreshToken) return [];
    return searchCompetitorCatalog(this.config, keywords);
  }

  private async loadLiveSkuRecordsUncached(): Promise<AmazonSkuRecord[]> {
    const { report: adsMetrics } = await this.getCachedOrTriggerAdsMetrics30d();
    if (this.config.spRefreshToken) {
      await ensureUserSyncJob(this.userId, 'sp_sales_traffic_30d');
    }
    const spTrafficEntry = await getSpSalesTrafficCacheEntry(this.userId);

    const [inventory, campaigns] = await Promise.all([
      this.config.spRefreshToken ? fetchSpFbaInventory(this.config) : Promise.resolve([]),
      this.config.adsRefreshToken ? fetchAdsCampaigns(this.config, ['ENABLED', 'PAUSED']) : Promise.resolve([]),
    ]);

    const allActiveInventory = inventory
      .filter((inv) => inv.fulfillableQuantity > 0 || inv.inboundQuantity > 0)
      .sort((a, b) => b.fulfillableQuantity + b.inboundQuantity - (a.fulfillableQuantity + a.inboundQuantity));

    // 若已命中 SP-API 全店销量流量报表缓存（SWR）：零限流风险，一次性返回全部 23+ 活跃 SKU 与真实转化率！
    if (spTrafficEntry) {
      const byAsin = spTrafficEntry.data.byAsin;
      return allActiveInventory.map((inv, idx) => {
        const matchedCamp =
          campaigns.find((c) => c.name.toLowerCase().includes(inv.sellerSku.toLowerCase())) ??
          campaigns[idx];
        const st = byAsin[inv.asin];
        const totalUnits30d = st?.units30d ?? 0;
        const totalSales30d = st?.sales30d ?? 0;
        const estPrice = totalUnits30d > 0 ? Number((totalSales30d / totalUnits30d).toFixed(2)) : 0;
        const adStat = adsMetrics?.bySku[inv.sellerSku] ?? adsMetrics?.byAsin[inv.asin];

        return {
          sku: inv.sellerSku,
          asin: inv.asin,
          title: inv.productName,
          category: 'Amazon Live',
          price: estPrice,
          unitCost: 0,
          fbaFee: 0,
          totalUnits30d,
          totalSales30d,
          adSales30d: adStat?.sales ?? 0,
          adSpend30d: adStat?.spend ?? 0,
          hasCostData: false,
          hasAdMetrics: Boolean(adsMetrics),
          sessions30d: st?.sessions30d,
          conversionRate: st?.conversionRate,
          fbaStock: inv.fulfillableQuantity,
          inboundStock: inv.inboundQuantity,
          campaignId: matchedCamp?.campaignId ?? `UNLINKED-${idx + 1}`,
          campaignName: matchedCamp?.name ?? '未匹配广告活动',
          campaignStatus: matchedCamp?.state === 'PAUSED' ? 'paused' : 'enabled',
          currentBid: 1.0,
          dailyBudget: matchedCamp?.dailyBudget ?? 0,
          targetAcos: 25,
        };
      });
    }

    // 首次冷启动兜底（定时报表尚未完成前，先快速拉取前 8 个活跃 SKU 的实时销量）
    const activeInventory = allActiveInventory.slice(0, 8);
    const salesList = await Promise.all(
      activeInventory.map((inv) => fetchSpAsinSales30d(this.config, inv.asin))
    );
    const salesMap = new Map(salesList.map((s) => [s.asin, s]));

    return activeInventory.map((inv, idx) => {
      const matchedCamp =
        campaigns.find((c) => c.name.toLowerCase().includes(inv.sellerSku.toLowerCase())) ??
        campaigns[idx];
      const sales = salesMap.get(inv.asin);
      const totalUnits30d = sales?.units30d ?? 0;
      const totalSales30d = sales?.sales30d ?? 0;
      const estPrice = totalUnits30d > 0 ? Number((totalSales30d / totalUnits30d).toFixed(2)) : 0;
      const adStat = adsMetrics?.bySku[inv.sellerSku] ?? adsMetrics?.byAsin[inv.asin];

      return {
        sku: inv.sellerSku,
        asin: inv.asin,
        title: inv.productName,
        category: 'Amazon Live',
        price: estPrice,
        unitCost: 0,
        fbaFee: 0,
        totalUnits30d,
        totalSales30d,
        adSales30d: adStat?.sales ?? 0,
        adSpend30d: adStat?.spend ?? 0,
        hasCostData: false,
        hasAdMetrics: Boolean(adsMetrics),
        fbaStock: inv.fulfillableQuantity,
        inboundStock: inv.inboundQuantity,
        campaignId: matchedCamp?.campaignId ?? `UNLINKED-${idx + 1}`,
        campaignName: matchedCamp?.name ?? '未匹配广告活动',
        campaignStatus: matchedCamp?.state === 'PAUSED' ? 'paused' : 'enabled',
        currentBid: 1.0,
        dailyBudget: matchedCamp?.dailyBudget ?? 0,
        targetAcos: 25,
      };
    });
  }

  /** 带 60 秒 TTL 缓存 + 并发 Promise 复用的 SKU 拉取（按 userId 隔离） */
  async fetchSkuRecords(skuFilter?: string): Promise<AmazonSkuRecord[]> {
    const { cacheMap, inFlightMap } = getCacheMaps();
    const cached = cacheMap.get(this.userId);
    let records: AmazonSkuRecord[];

    if (cached && cached.expiresAt > Date.now()) {
      records = cached.data;
    } else {
      let inFlight = inFlightMap.get(this.userId);
      if (!inFlight) {
        inFlight = this.loadLiveSkuRecordsUncached().finally(() => {
          inFlightMap.delete(this.userId);
        });
        inFlightMap.set(this.userId, inFlight);
      }
      records = await inFlight;
      cacheMap.set(this.userId, {
        data: records,
        expiresAt: Date.now() + SKU_CACHE_TTL_MS,
      });
    }

    if (!skuFilter) return records;
    const kw = skuFilter.toLowerCase();
    return records.filter(
      (r) =>
        r.sku.toLowerCase().includes(kw) ||
        r.title.toLowerCase().includes(kw) ||
        r.campaignId.toLowerCase().includes(kw)
    );
  }

  async mutateCampaign(params: {
    action: 'adjust_budget_bid' | 'pause' | 'enable';
    campaignId: string;
    newBid?: number;
    newDailyBudget?: number;
  }): Promise<CampaignMutationResult> {
    if (params.newBid !== undefined && params.newBid > 10) {
      throw new Error(`安全护栏拒绝：目标 CPC $${params.newBid} 超过安全上限 $10.00`);
    }

    const nextState =
      params.action === 'pause' ? 'PAUSED' : params.action === 'enable' ? 'ENABLED' : undefined;

    const res = await mutateAdsCampaign(this.config, {
      campaignId: params.campaignId,
      state: nextState,
      dailyBudget: params.newDailyBudget,
      newBid: params.newBid,
    });

    return {
      action: params.action,
      campaignId: params.campaignId,
      campaignName: params.campaignId,
      sku: params.campaignId,
      before: { bid: 0, dailyBudget: 0, status: params.action === 'enable' ? 'paused' : 'enabled' },
      after: {
        bid: params.newBid ?? 0,
        dailyBudget: params.newDailyBudget ?? 0,
        status: nextState ? nextState.toLowerCase() : 'enabled',
      },
      dryRun: res.dryRun,
      updatedAt: new Date().toISOString(),
    };
  }

  async updateListing(params: {
    sku: string;
    newTitle: string;
    bulletPoints: string[];
  }): Promise<ListingMutationResult> {
    const res = await patchSpListingItem(this.config, params);
    return {
      sku: params.sku,
      newTitle: params.newTitle,
      bulletPointsCount: params.bulletPoints.length,
      dryRun: res.dryRun,
      status: res.dryRun ? 'DRY_RUN_VALIDATED' : 'PATCHED_TO_SP_API',
      submissionId: res.submissionId,
      note: res.note,
      updatedAt: new Date().toISOString(),
    };
  }
}

export async function getAmazonConnector(
  explicitUserId?: string,
  explicitRole?: UserRole
): Promise<AmazonConnector> {
  const reqUser = getCurrentRequestUser();
  const userId = explicitUserId ?? reqUser?.workspaceUserId ?? reqUser?.id;
  const role = explicitRole ?? reqUser?.role;

  if (!userId || role === 'demo') {
    return new MockAmazonConnector();
  }

  const { mode, liveConfig } = await readLiveConfig(userId, role);
  if (mode === 'live') {
    return new LiveAmazonConnector(userId, liveConfig);
  }
  return new MockAmazonConnector();
}
