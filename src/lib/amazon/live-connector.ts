import { campaignBlockReason, MAX_CAMPAIGN_BID } from '../harness/campaign-diff';
import type { AmazonSkuRecord, SkuStrategyProfile } from '../harness/store';
import { type AdsReportMetrics30d, getAdsMetricsCacheEntry } from '../db/ads-metrics-db';
import { amazonReportScope, getEffectiveAmazonSettings } from '../db/amazon-settings-db';
import {
  type AdsSearchTermsReport30d,
  getAdsSearchTermsCacheEntry,
  getSpSalesTrafficCacheEntry,
} from '../db/reports-cache-db';
import { ensureUserSyncJob } from '../db/sync-jobs-db';
import { fetchAdsCampaignBaseline, fetchAdsCampaigns, fetchAdsProductAds, mutateAdsCampaign } from './ads-api';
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
  CampaignBaseline,
  CampaignChange,
  CampaignListItem,
  CampaignMutationResult,
  CompetitorItem,
  InboundShipmentRecord,
  ListingMutationResult,
  NegativeKeywordMatchType,
  NegativeKeywordMutationResult,
  ProductAdMapping,
  SkuSnapshot,
} from './types';

const SKU_CACHE_TTL_MS = 60_000;

/** 真实亚马逊连接器（SP-API 实时库存/销量 + Ads API v3 + 60 秒并发去重缓存 + SWR 报表） */
export class LiveAmazonConnector implements AmazonConnector {
  readonly mode = 'live' as const;
  private readonly userId: string;
  private readonly config: AmazonLiveConfig;
  private readonly reportScope: string;

  constructor(userId: string, config: AmazonLiveConfig) {
    this.userId = userId;
    this.config = config;
    this.reportScope = amazonReportScope(config);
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
    isStale?: boolean;
  }> {
    if (!this.config.adsRefreshToken || !this.config.adsProfileId) {
      return { status: 'not_configured' };
    }
    await ensureUserSyncJob(this.userId, 'ads_search_terms_30d');
    const entry = await getAdsSearchTermsCacheEntry(this.userId, this.reportScope);
    if (!entry) {
      return { status: 'syncing' };
    }
    const kw = campaignFilter?.trim().toLowerCase();
    if (!kw) {
      return { status: 'ready', report: entry.data, isStale: entry.isStale };
    }
    const match = (r: { campaignId: string; campaignName: string; searchTerm: string }) =>
      r.campaignId.toLowerCase().includes(kw) ||
      r.campaignName.toLowerCase().includes(kw) ||
      r.searchTerm.toLowerCase().includes(kw);

    return {
      status: 'ready',
      isStale: entry.isStale,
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
    isStale?: boolean;
  }> {
    const entry = await getAdsMetricsCacheEntry(this.userId, this.reportScope);
    if (entry) {
      if (entry.isStale) {
        await triggerBackgroundAdsSync(this.userId, this.config);
      }
      return { status: 'ready', report: entry.metrics, isStale: entry.isStale };
    }
    const status = await triggerBackgroundAdsSync(this.userId, this.config);
    return { status, report: null };
  }

  async fetchStoreAdsSummary30d() {
    const { status, report, isStale } = await this.getCachedOrTriggerAdsMetrics30d();
    if (status === 'ready' && report) {
      return {
        status: 'ready' as const,
        isStale,
        totalAdSpend30d: report.totalAdSpend30d,
        totalAdSales30d: report.totalAdSales30d,
        totalAdSpend7d: report.totalAdSpend7d,
        totalAdSales7d: report.totalAdSales7d,
        trend7dWindow: report.trend7dWindow,
        startDate: report.startDate,
        endDate: report.endDate,
      };
    }
    return { status, reportScope: this.reportScope };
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
    const byId = new Map(campaigns.map((c) => [c.campaignId, c]));
    return productAds.map((p) => {
      const campaign = byId.get(p.campaignId);
      return {
        ...p,
        campaignName: campaign?.name ?? p.campaignId,
        campaignStatus: campaign?.state === 'ENABLED' ? 'enabled' : campaign?.state === 'PAUSED' ? 'paused' : undefined,
        dailyBudget: campaign && campaign.dailyBudget > 0 ? campaign.dailyBudget : undefined,
      };
    });
  }

  async searchCompetitors(keywords: string): Promise<CompetitorItem[]> {
    if (!this.config.spRefreshToken) return [];
    return searchCompetitorCatalog(this.config, keywords);
  }

  private async loadLiveSkuRecordsUncached(): Promise<SkuSnapshot> {
    if (!this.config.spRefreshToken) {
      return { records: [], inventoryNotes: ['库存未连接，无法检查 SKU'] };
    }
    await ensureUserSyncJob(this.userId, 'sp_sales_traffic_30d');
    const [ads, userSettings, traffic, inventory, productAds] = await Promise.all([
      this.getCachedOrTriggerAdsMetrics30d(),
      getEffectiveAmazonSettings(this.userId, 'user'),
      getSpSalesTrafficCacheEntry(this.userId, this.reportScope),
      fetchSpFbaInventory(this.config),
      // 商品映射只作查询参考。缺失或多对多时，不以名称或返回顺序推断归属。
      this.fetchProductAds().catch(() => []),
    ]);
    const profileMap = new Map<string, SkuStrategyProfile>(
      userSettings.skuProfiles.map((p) => [p.sku.toLowerCase(), p])
    );
    const uniqueAds = new Map<string, ProductAdMapping | null>();
    const owners = new Map<string, string>();
    for (const ad of productAds) {
      const prior = uniqueAds.get(ad.sku);
      uniqueAds.set(ad.sku, prior === undefined || prior?.campaignId === ad.campaignId ? ad : null);
      const owner = owners.get(ad.campaignId);
      owners.set(ad.campaignId, owner === undefined || owner === ad.sku ? ad.sku : '');
    }

    const inventoryNotes: string[] = [];
    if (inventory.hasMore) inventoryNotes.push('库存仅覆盖第一页');
    if (traffic?.isStale) inventoryNotes.push('销量报表已过期');
    const { report: adsMetrics } = ads;
    let adsNote = !adsMetrics
      ? ads.status === 'syncing' ? '广告报表同步中' : '广告报表未连接'
      : ads.isStale ? '广告报表已过期' : undefined;

    // 报表初次同步前仍限制为 8 次实时销量查询，优先核对低库存，明确标注取样范围。
    const stock = inventory.items;
    const selected = traffic
      ? stock
      : stock.toSorted((a, b) => a.fulfillableQuantity - b.fulfillableQuantity).slice(0, 8);
    const salesByAsin = new Map<string, { units30d: number; sales30d: number }>();
    if (!traffic && stock.length) {
      inventoryNotes.push(`销量报表待同步，已抽查 ${selected.length}/${stock.length} 个 SKU`);
      const asins = [...new Set(selected.map((inv) => inv.asin))];
      const sales = await Promise.all(asins.map((asin) => fetchSpAsinSales30d(this.config, asin)));
      for (const row of sales) salesByAsin.set(row.asin, row);
    }
    const records: AmazonSkuRecord[] = [];
    for (const inv of selected) {
      const sku = inv.sellerSku;
      const st = traffic?.data.byAsin[inv.asin];
      const sales = st ?? salesByAsin.get(inv.asin);
      const totalUnits30d = sales?.units30d ?? 0;
      const totalSales30d = sales?.sales30d ?? 0;
      // 广告按 SKU 汇总，不将整个 ASIN 的花费重复分摊到多个 SKU。
      const adStat = adsMetrics?.bySku[sku];
      const ambiguousAd = !adStat && Boolean(adsMetrics?.byAsin[inv.asin]?.spend);
      if (ambiguousAd) adsNote ??= '部分 ASIN 的广告花费无法归到具体 SKU';
      if (!inv.fulfillableQuantity && !inv.inboundQuantity && !totalUnits30d && !adStat?.spend) {
        continue;
      }
      const prof = profileMap.get(sku.toLowerCase());
      const unitCost = prof?.unitCost ?? 0;
      const fbaFee = prof?.fbaFee ?? 0;
      const mapping = uniqueAds.get(sku);
      const campaign = mapping && owners.get(mapping.campaignId) === sku &&
        (mapping.asin === 'UNKNOWN' || mapping.asin === inv.asin) && sku !== 'UNKNOWN'
        ? mapping : null;
      records.push({
        sku,
        asin: inv.asin,
        title: inv.productName,
        category: 'Amazon Live',
        price: totalUnits30d > 0 ? Number((totalSales30d / totalUnits30d).toFixed(2)) : 0,
        unitCost,
        fbaFee,
        inboundShippingCost: prof?.inboundShippingCost ?? 0,
        referralFeeRate: prof?.referralFeeRate ?? 0.15,
        refundRate: prof?.refundRate ?? 0.03,
        lifecycleStage: prof?.lifecycleStage ?? 'mature',
        targetAcos: prof?.targetAcos ?? 25,
        hasCostData: unitCost > 0 || fbaFee > 0,
        totalUnits30d,
        totalSales30d,
        sessions30d: st?.sessions30d,
        conversionRate: st?.conversionRate,
        adSales30d: adStat?.sales ?? 0,
        adSpend30d: adStat?.spend ?? 0,
        adClicks30d: adStat?.clicks,
        adImpressions30d: adStat?.impressions,
        adSpend7d: adStat?.spend7d,
        adSales7d: adStat?.sales7d,
        hasAdMetrics: Boolean(adsMetrics) && !ambiguousAd,
        fbaStock: inv.fulfillableQuantity,
        inboundStock: inv.inboundQuantity,
        campaignId: campaign?.campaignId ?? '',
        campaignName: campaign?.campaignName ?? '',
        campaignStatus: campaign?.campaignStatus,
        dailyBudget: campaign?.dailyBudget,
      });
    }

    if (!records.length) inventoryNotes.push('没有可核对的库存与销量记录');
    return { records, inventoryNotes, adsNote, salesStale: traffic?.isStale, adsStale: ads.isStale };
  }

  async fetchSkuRecords(skuFilter?: string): Promise<AmazonSkuRecord[]> {
    return (await this.fetchSkuSnapshot(skuFilter)).records;
  }

  /** 数据与覆盖说明同时缓存，避免复用子集时误报全店健康。 */
  async fetchSkuSnapshot(skuFilter?: string): Promise<SkuSnapshot> {
    const { cacheMap, inFlightMap } = getAmazonCacheMaps();
    const key = `${this.userId}:${this.reportScope}`;
    const cached = cacheMap.get(key);
    let snapshot: SkuSnapshot;

    if (cached && cached.expiresAt > Date.now()) {
      snapshot = cached.data;
    } else {
      let inFlight = inFlightMap.get(key);
      if (!inFlight) {
        inFlight = this.loadLiveSkuRecordsUncached().finally(() => {
          inFlightMap.delete(key);
        });
        inFlightMap.set(key, inFlight);
      }
      snapshot = await inFlight;
      cacheMap.set(key, {
        data: snapshot,
        expiresAt: Date.now() + SKU_CACHE_TTL_MS,
      });
    }

    if (!skuFilter) return snapshot;
    const kw = skuFilter.toLowerCase();
    const records = snapshot.records.filter(
      (r) =>
        r.sku.toLowerCase().includes(kw) ||
        r.title.toLowerCase().includes(kw) ||
        r.asin.toLowerCase().includes(kw) ||
        r.campaignId.toLowerCase().includes(kw)
    );
    return { ...snapshot, records };
  }

  async fetchCampaignBaseline(params: CampaignChange) {
    return fetchAdsCampaignBaseline(this.config, params);
  }

  async mutateCampaign(params: CampaignChange, baseline?: CampaignBaseline): Promise<CampaignMutationResult> {
    if (params.newBid !== undefined && params.newBid > MAX_CAMPAIGN_BID) {
      throw new Error(`目标 CPC 超过上限 $${MAX_CAMPAIGN_BID.toFixed(2)}`);
    }
    const common = {
      action: params.action,
      campaignId: params.campaignId,
      campaignName: baseline?.name || params.campaignId,
      sku: '',
      connectorMode: this.mode,
    };
    const skipped = (note: string): CampaignMutationResult => ({
      ...common,
      before: { status: baseline?.state.toLowerCase() ?? 'unknown' },
      after: {},
      dryRun: this.config.dryRun !== false,
      applied: false,
      status: 'NO_CHANGES_APPLIED',
      note,
      updatedAt: new Date().toISOString(),
    });

    if (!baseline) return skipped('缺少已核对的活动原值，未执行。请重新发起审批。');
    const reason = campaignBlockReason(params, baseline);
    if (reason) return skipped(reason);
    const adGroupIds = baseline.adGroups?.map((g) => g.adGroupId);
    const oldBid = baseline.adGroups?.[0]?.defaultBid;
    if (this.config.dryRun === false) {
      const current = await this.fetchCampaignBaseline(params).catch(() => null);
      if (!current || current.state !== baseline.state ||
          (params.newDailyBudget !== undefined && current.dailyBudget !== baseline.dailyBudget) ||
          (params.newBid !== undefined && JSON.stringify(current.adGroups) !== JSON.stringify(baseline.adGroups))) {
        return skipped('原值或广告组清单已变化，或暂时无法核对。未执行，请重新发起审批。');
      }
    }
    const state = params.action === 'pause' ? 'PAUSED' : params.action === 'enable' ? 'ENABLED' : undefined;
    const newBid = params.newBid === oldBid ? undefined : params.newBid;
    const dailyBudget = params.newDailyBudget === baseline.dailyBudget ? undefined : params.newDailyBudget;
    const res = await mutateAdsCampaign(this.config, {
      campaignId: params.campaignId, state, dailyBudget, newBid, verifiedAdGroupIds: adGroupIds,
    });

    return {
      ...common,
      before: {
        status: baseline.state.toLowerCase(),
        ...(newBid !== undefined ? { bid: oldBid, adGroupIds } : {}),
        ...(dailyBudget !== undefined ? { dailyBudget: baseline.dailyBudget } : {}),
      },
      after: {
        bid: res.dryRun || res.updatedAdGroupCount > 0 ? newBid : undefined,
        dailyBudget: res.dryRun || res.campaignApplied ? dailyBudget : undefined,
        status: res.dryRun || res.campaignApplied ? state?.toLowerCase() : undefined,
      },
      dryRun: res.dryRun,
      applied: res.applied,
      status: res.status,
      requestedTargetCount: res.requestedTargetCount,
      succeededTargetCount: res.succeededTargetCount,
      failedTargetCount: res.failedTargetCount,
      updatedAdGroupCount: res.updatedAdGroupCount,
      failedTargets: res.failedTargets.length > 0 ? res.failedTargets : undefined,
      unverifiedTargetIds: res.unverifiedTargetIds,
      note: res.note,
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
      const adsEntry = await getAdsMetricsCacheEntry(this.userId, this.reportScope);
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
      unverifiedTargetIds: res.unverifiedTargetIds,
      note: res.note,
      connectorMode: 'live',
      updatedAt: new Date().toISOString(),
    };
  }
}
