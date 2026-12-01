import type { AmazonSkuRecord, SkuStrategyProfile } from '../harness/store';
import { type AdsReportMetrics30d, getAdsMetricsCacheEntry } from '../db/ads-metrics-db';
import { getEffectiveAmazonSettings } from '../db/amazon-settings-db';
import {
  type AdsSearchTermsReport30d,
  getAdsSearchTermsCacheEntry,
  getSpSalesTrafficCacheEntry,
} from '../db/reports-cache-db';
import { ensureUserSyncJob } from '../db/sync-jobs-db';
import { fetchAdsCampaigns, fetchAdsProductAds, mutateAdsCampaign } from './ads-api';
import { createCampaignNegativeKeywords } from './ads-negatives';
import { getAmazonCacheMaps, triggerBackgroundAdsSync } from './ads-sync';
import {
  fetchSpAsinSales30d,
  fetchSpFbaInventory,
  fetchSpInboundShipments,
  patchSpListingItem,
  searchCompetitorCatalog,
} from './sp-api';
import type {
  AmazonConnector,
  AmazonLiveConfig,
  CampaignListItem,
  CampaignMutationResult,
  CompetitorItem,
  InboundShipmentRecord,
  ListingMutationResult,
  NegativeKeywordMatchType,
  NegativeKeywordMutationResult,
  ProductAdMapping,
} from './types';

const SKU_CACHE_TTL_MS = 60_000;

/** 真实亚马逊连接器（SP-API 实时库存/销量 + Ads API v3 + 60 秒并发去重缓存 + SWR 报表） */
export class LiveAmazonConnector implements AmazonConnector {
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
   * - 过期缓存（>6h）：先用上次真实数据渲染，同时后台静默刷新；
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
        totalAdSpend7d: report.totalAdSpend7d,
        totalAdSales7d: report.totalAdSales7d,
        trend7dWindow: report.trend7dWindow,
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
    const [{ report: adsMetrics }, userSettings] = await Promise.all([
      this.getCachedOrTriggerAdsMetrics30d(),
      getEffectiveAmazonSettings(this.userId, 'user'),
    ]);
    const profileMap = new Map<string, SkuStrategyProfile>(
      (userSettings.skuProfiles ?? []).map((p) => [p.sku.toLowerCase(), p])
    );

    if (this.config.spRefreshToken) {
      await ensureUserSyncJob(this.userId, 'sp_sales_traffic_30d');
    }
    const spTrafficEntry = await getSpSalesTrafficCacheEntry(this.userId);

    const [inventory, campaigns] = await Promise.all([
      this.config.spRefreshToken ? fetchSpFbaInventory(this.config) : Promise.resolve([]),
      this.config.adsRefreshToken
        ? fetchAdsCampaigns(this.config, ['ENABLED', 'PAUSED'])
        : Promise.resolve([]),
    ]);

    const allActiveInventory = inventory
      .filter((inv) => inv.fulfillableQuantity > 0 || inv.inboundQuantity > 0)
      .sort(
        (a, b) =>
          b.fulfillableQuantity + b.inboundQuantity - (a.fulfillableQuantity + a.inboundQuantity)
      );

    const buildProfileFields = (sku: string) => {
      const prof = profileMap.get(sku.toLowerCase());
      const unitCost = prof?.unitCost ?? 0;
      const fbaFee = prof?.fbaFee ?? 0;
      return {
        unitCost,
        fbaFee,
        inboundShippingCost: prof?.inboundShippingCost ?? 0,
        referralFeeRate: prof?.referralFeeRate ?? 0.15,
        refundRate: prof?.refundRate ?? 0.03,
        lifecycleStage: prof?.lifecycleStage ?? ('mature' as const),
        targetAcos: prof?.targetAcos ?? 25,
        hasCostData: Boolean(prof && (unitCost > 0 || fbaFee > 0)),
      };
    };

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
        const pf = buildProfileFields(inv.sellerSku);

        return {
          sku: inv.sellerSku,
          asin: inv.asin,
          title: inv.productName,
          category: 'Amazon Live',
          price: estPrice,
          unitCost: pf.unitCost,
          fbaFee: pf.fbaFee,
          inboundShippingCost: pf.inboundShippingCost,
          referralFeeRate: pf.referralFeeRate,
          refundRate: pf.refundRate,
          lifecycleStage: pf.lifecycleStage,
          totalUnits30d,
          totalSales30d,
          adSales30d: adStat?.sales ?? 0,
          adSpend30d: adStat?.spend ?? 0,
          adClicks30d: adStat?.clicks,
          adImpressions30d: adStat?.impressions,
          adSpend7d: adStat?.spend7d,
          adSales7d: adStat?.sales7d,
          hasCostData: pf.hasCostData,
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
          targetAcos: pf.targetAcos,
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
      const pf = buildProfileFields(inv.sellerSku);

      return {
        sku: inv.sellerSku,
        asin: inv.asin,
        title: inv.productName,
        category: 'Amazon Live',
        price: estPrice,
        unitCost: pf.unitCost,
        fbaFee: pf.fbaFee,
        inboundShippingCost: pf.inboundShippingCost,
        referralFeeRate: pf.referralFeeRate,
        refundRate: pf.refundRate,
        lifecycleStage: pf.lifecycleStage,
        totalUnits30d,
        totalSales30d,
        adSales30d: adStat?.sales ?? 0,
        adSpend30d: adStat?.spend ?? 0,
        adClicks30d: adStat?.clicks,
        adImpressions30d: adStat?.impressions,
        adSpend7d: adStat?.spend7d,
        adSales7d: adStat?.sales7d,
        hasCostData: pf.hasCostData,
        hasAdMetrics: Boolean(adsMetrics),
        fbaStock: inv.fulfillableQuantity,
        inboundStock: inv.inboundQuantity,
        campaignId: matchedCamp?.campaignId ?? `UNLINKED-${idx + 1}`,
        campaignName: matchedCamp?.name ?? '未匹配广告活动',
        campaignStatus: matchedCamp?.state === 'PAUSED' ? 'paused' : 'enabled',
        currentBid: 1.0,
        dailyBudget: matchedCamp?.dailyBudget ?? 0,
        targetAcos: pf.targetAcos,
      };
    });
  }

  /** 带 60 秒 TTL 缓存 + 并发 Promise 复用的 SKU 拉取（按 userId 隔离） */
  async fetchSkuRecords(skuFilter?: string): Promise<AmazonSkuRecord[]> {
    const { cacheMap, inFlightMap } = getAmazonCacheMaps();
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
      sku: '',
      before: { bid: 0, dailyBudget: 0, status: params.action === 'enable' ? 'paused' : 'enabled' },
      after: {
        bid: params.newBid ?? 0,
        dailyBudget: params.newDailyBudget ?? 0,
        status: nextState ? nextState.toLowerCase() : 'enabled',
      },
      dryRun: res.dryRun,
      applied: res.applied,
      status: res.status,
      requestedTargetCount: res.requestedTargetCount,
      succeededTargetCount: res.succeededTargetCount,
      failedTargetCount: res.failedTargetCount,
      updatedAdGroupCount: res.updatedAdGroupCount,
      failedTargets: res.failedTargets.length > 0 ? res.failedTargets : undefined,
      note: res.note,
      connectorMode: 'live',
      updatedAt: new Date().toISOString(),
    };
  }

  async updateListing(params: {
    sku: string;
    newTitle: string;
    bulletPoints: string[];
  }): Promise<ListingMutationResult> {
    const res = await patchSpListingItem(this.config, params);

    // 解析已核实的 SKU -> ASIN 映射，供归因效果复盘按 ASIN 匹配 SP-API 销售流量报表
    let resolvedAsin: string | undefined;
    try {
      const adsEntry = await getAdsMetricsCacheEntry(this.userId);
      const map = adsEntry?.metrics.skuToAsin;
      if (map) {
        resolvedAsin =
          map[params.sku] ??
          map[params.sku.toUpperCase()] ??
          Object.entries(map).find(([k]) => k.toLowerCase() === params.sku.toLowerCase())?.[1];
      }
      if (!resolvedAsin) {
        const skuRecords = await this.fetchSkuRecords(params.sku);
        const exact = skuRecords.find((r) => r.sku.toLowerCase() === params.sku.toLowerCase());
        resolvedAsin = exact?.asin;
      }
    } catch {
      // ASIN 解析失败不阻塞 Listing 提交
    }

    const finalStatus = res.dryRun
      ? ('DRY_RUN_VALIDATED' as const)
      : !res.applied
        ? ('REJECTED_BY_SP_API' as const)
        : res.upstreamStatus === 'ACCEPTED'
          ? ('ACCEPTED_BY_SP_API' as const)
          : ('PATCHED_TO_SP_API' as const);

    return {
      sku: params.sku,
      asin: resolvedAsin,
      newTitle: params.newTitle,
      bulletPointsCount: params.bulletPoints.length,
      dryRun: res.dryRun,
      applied: res.dryRun ? false : res.applied,
      status: finalStatus,
      upstreamStatus: res.upstreamStatus,
      issues: res.issues,
      connectorMode: 'live',
      submissionId: res.submissionId,
      note: res.note,
      updatedAt: new Date().toISOString(),
    };
  }

  async addNegativeKeywords(params: {
    campaignId: string;
    campaignName?: string;
    keywords: string[];
    matchType: NegativeKeywordMatchType;
  }): Promise<NegativeKeywordMutationResult> {
    const res = await createCampaignNegativeKeywords(this.config, {
      campaignId: params.campaignId,
      keywords: params.keywords,
      matchType: params.matchType,
    });

    return {
      campaignId: params.campaignId,
      campaignName: params.campaignName || params.campaignId,
      matchType: params.matchType,
      keywords: res.keywords,
      dryRun: res.dryRun,
      applied: res.applied,
      status: res.status,
      requestedTargetCount: res.requestedTargetCount,
      succeededTargetCount: res.succeededTargetCount,
      failedTargetCount: res.failedTargetCount,
      failedTargets: res.failedTargets.length > 0 ? res.failedTargets : undefined,
      note: res.note,
      connectorMode: 'live',
      updatedAt: new Date().toISOString(),
    };
  }
}
