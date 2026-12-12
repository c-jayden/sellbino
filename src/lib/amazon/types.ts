import type { AdsSearchTermsReport30d } from '../db/reports-cache-db';
import type { AmazonSkuRecord } from '../harness/store';

export type AmazonRegion = 'NA' | 'EU' | 'FE';

export interface AmazonLiveConfig {
  region: AmazonRegion;
  marketplaceId: string;
  dryRun: boolean;
  /** SP-API LWA 凭证 */
  spClientId?: string;
  spClientSecret?: string;
  spRefreshToken?: string;
  /** Amazon Ads API LWA 凭证 */
  adsClientId?: string;
  adsClientSecret?: string;
  adsRefreshToken?: string;
  adsProfileId?: string;
}

export interface BidUpdateResult {
  campaignId: string;
  campaignName: string;
  sku: string;
  before: { bid: number; dailyBudget: number };
  after: { bid: number; dailyBudget: number };
  dryRun: boolean;
  updatedAt: string;
}

export interface CampaignPauseResult {
  campaignId: string;
  campaignName: string;
  sku: string;
  beforeStatus: string;
  afterStatus: string;
  fbaStock: number;
  dryRun: boolean;
  updatedAt: string;
}

/**
 * AmazonConnector — 平台数据源与执行层统一适配器接口
 *
 * 架构解耦：
 * 上层 Agent Harness、Tool Gateway、HITL、Generative UI 只依赖此接口，
 * 底层可在 Mock / Live (SP-API + Ads API) / CSV Bulk 模式间零代码改动热切换。
 */
export interface CampaignListItem {
  campaignId: string;
  name: string;
  state: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
  dailyBudget: number;
}

export interface CompetitorItem {
  asin: string;
  brand: string;
  title: string;
  /** 类目畅销榜 BSR 排名（越小卖得越火） */
  bsrRank?: number;
  bsrCategory?: string;
  /** 竞品五点卖点摘要（供提炼通用卖点与差异化痛点，严禁照抄） */
  bulletPoints?: string[];
}

export interface ProductAdMapping {
  adId: string;
  campaignId: string;
  campaignName?: string;
  campaignStatus?: 'enabled' | 'paused';
  dailyBudget?: number;
  asin: string;
  sku: string;
  state: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
}

export interface MutationTargetFailure {
  targetType: 'campaign' | 'adGroup' | 'listing' | 'negativeKeyword';
  targetId: string;
  code?: string;
  message: string;
}

export type NegativeKeywordMatchType = 'NEGATIVE_EXACT' | 'NEGATIVE_PHRASE';

export interface NegativeKeywordMutationResult {
  campaignId: string;
  campaignName?: string;
  matchType: NegativeKeywordMatchType;
  keywords: string[];
  dryRun: boolean;
  applied: boolean;
  status:
    | 'DRY_RUN_VALIDATED'
    | 'APPLIED_TO_AMAZON_ADS'
    | 'PARTIALLY_APPLIED'
    | 'STATUS_UNVERIFIED'
    | 'FAILED_UPSTREAM'
    | 'NO_CHANGES_APPLIED';
  requestedTargetCount: number;
  succeededTargetCount: number;
  failedTargetCount: number;
  failedTargets?: MutationTargetFailure[];
  unverifiedTargetIds?: string[];
  note?: string;
  connectorMode?: 'mock' | 'live';
  updatedAt: string;
}

export interface ListingIssueItem {
  code?: string;
  severity?: string;
  message: string;
  attributeNames?: string[];
}

export interface CampaignBaseline {
  campaignId: string;
  name: string;
  state: 'ENABLED' | 'PAUSED';
  dailyBudget?: number;
  adGroups?: { adGroupId: string; defaultBid: number }[];
}

export interface CampaignChange {
  action: 'adjust_budget_bid' | 'pause' | 'enable';
  campaignId: string;
  newBid?: number;
  newDailyBudget?: number;
}

export interface CampaignMutationResult {
  action: 'adjust_budget_bid' | 'pause' | 'enable';
  campaignId: string;
  campaignName: string;
  sku: string;
  before: { bid?: number; dailyBudget?: number; status: string; adGroupIds?: string[] };
  after: { bid?: number; dailyBudget?: number; status?: string };
  dryRun: boolean;
  /** 底层是否至少有 1 个目标成功写入亚马逊（空广告组或上游全失败时必须为 false） */
  applied?: boolean;
  status?:
    | 'DRY_RUN_VALIDATED'
    | 'APPLIED_TO_AMAZON_ADS'
    | 'PARTIALLY_APPLIED'
    | 'STATUS_UNVERIFIED'
    | 'FAILED_UPSTREAM'
    | 'NO_ELIGIBLE_AD_GROUPS'
    | 'NO_CHANGES_APPLIED';
  requestedTargetCount?: number;
  succeededTargetCount?: number;
  failedTargetCount?: number;
  updatedAdGroupCount?: number;
  failedTargets?: MutationTargetFailure[];
  unverifiedTargetIds?: string[];
  note?: string;
  connectorMode?: 'mock' | 'live';
  updatedAt: string;
}

export interface InboundShipmentItem {
  sku: string;
  quantityShipped: number;
  quantityReceived: number;
  remainingToReceive: number;
}

export interface InboundShipmentRecord {
  shipmentId: string;
  shipmentName: string;
  status: string;
  statusLabel: string;
  destinationFc: string;
  /** 预计送达时间窗（来自 SP-API v2024-03-20 selectedDeliveryWindow，如 12/13~12/19） */
  deliveryWindow?: string;
  items: InboundShipmentItem[];
}

export interface ListingMutationResult {
  sku: string;
  asin?: string;
  newTitle: string;
  bulletPointsCount: number;
  dryRun: boolean;
  applied?: boolean;
  status: 'DRY_RUN_VALIDATED' | 'PATCHED_TO_SP_API' | 'ACCEPTED_BY_SP_API' | 'REJECTED_BY_SP_API';
  upstreamStatus?: string;
  issues?: ListingIssueItem[];
  connectorMode?: 'mock' | 'live';
  submissionId?: string;
  note?: string;
  updatedAt: string;
}

export interface SkuSnapshot {
  records: AmazonSkuRecord[];
  inventoryNotes: string[];
  adsNote?: string;
  /** 过期报表可供回顾，不参与当次预警。缺失或正在同步的报表另见覆盖说明。 */
  salesStale?: boolean;
  adsStale?: boolean;
}

export interface AmazonConnector {
  readonly mode: 'mock' | 'live';
  fetchSkuSnapshot(skuFilter?: string): Promise<SkuSnapshot>;
  fetchSkuRecords(skuFilter?: string): Promise<AmazonSkuRecord[]>;
  fetchStoreTotalSales30d?(): Promise<number | null>;
  fetchStoreAdsSummary30d?(): Promise<{
    reportScope?: string;
    isStale?: boolean;
    status: 'ready' | 'syncing' | 'not_configured';
    totalAdSpend30d?: number;
    totalAdSales30d?: number;
    totalAdSpend7d?: number;
    totalAdSales7d?: number;
    trend7dWindow?: string;
    startDate?: string;
    endDate?: string;
  }>;
  fetchInboundShipments(skuFilter?: string): Promise<InboundShipmentRecord[]>;
  fetchSearchTerms30d(campaignFilter?: string): Promise<{
    status: 'ready' | 'syncing' | 'not_configured';
    report?: AdsSearchTermsReport30d;
    isStale?: boolean;
  }>;
  fetchCampaigns(onlyEnabled?: boolean): Promise<CampaignListItem[]>;
  fetchProductAds(campaignIds?: string[]): Promise<ProductAdMapping[]>;
  searchCompetitors(keywords: string): Promise<CompetitorItem[]>;
  fetchCampaignBaseline?(params: CampaignChange): Promise<CampaignBaseline>;
  mutateCampaign(params: CampaignChange, baseline?: CampaignBaseline): Promise<CampaignMutationResult>;
  updateListing(params: {
    sku: string;
    newTitle: string;
    bulletPoints: string[];
  }): Promise<ListingMutationResult>;
  addNegativeKeywords(params: {
    campaignId: string;
    campaignName?: string;
    keywords: string[];
    matchType: NegativeKeywordMatchType;
  }): Promise<NegativeKeywordMutationResult>;
}
