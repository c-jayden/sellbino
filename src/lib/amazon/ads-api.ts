import { getLwaAccessToken } from './lwa-auth';
import { AmazonLiveConfig, AmazonRegion } from './types';

/**
 * Amazon Ads API v3 客户端（Sponsored Products 广告活动读取、调预算与暂停）
 *
 * 生产安全锁：
 * 1. 当 config.dryRun === true 时，所有写操作仅返回模拟回执，不发出真实 PUT 请求。
 * 2. 真实写操作前强制带 Amazon-Advertising-API-ClientId 与 Amazon-Advertising-API-Scope。
 */

const ADS_ENDPOINTS: Record<AmazonRegion, string> = {
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
};

export interface AdsCampaignSummary {
  campaignId: string;
  name: string;
  state: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
  dailyBudget: number;
}

async function getAdsHeaders(config: AmazonLiveConfig, contentType: string) {
  if (!config.adsClientId || !config.adsClientSecret || !config.adsRefreshToken || !config.adsProfileId) {
    throw new Error(
      '缺少 Amazon Ads API 环境变量（AMAZON_ADS_CLIENT_ID / SECRET / REFRESH_TOKEN / PROFILE_ID）'
    );
  }

  const accessToken = await getLwaAccessToken({
    cacheKey: `ads:${config.adsClientId}`,
    clientId: config.adsClientId,
    clientSecret: config.adsClientSecret,
    refreshToken: config.adsRefreshToken,
  });

  return {
    Authorization: `Bearer ${accessToken}`,
    'Amazon-Advertising-API-ClientId': config.adsClientId,
    'Amazon-Advertising-API-Scope': config.adsProfileId,
    'Content-Type': contentType,
    Accept: contentType,
  };
}

/** 查询 Sponsored Products 广告活动列表（默认优先返回 ENABLED 投放中的活动） */
export async function fetchAdsCampaigns(
  config: AmazonLiveConfig,
  states: Array<'ENABLED' | 'PAUSED'> = ['ENABLED', 'PAUSED']
): Promise<AdsCampaignSummary[]> {
  const endpoint = ADS_ENDPOINTS[config.region];
  const headers = await getAdsHeaders(
    config,
    'application/vnd.spCampaign.v3+json'
  );

  const res = await fetch(`${endpoint}/sp/campaigns/list`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      stateFilter: { include: states },
      maxResults: 100,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Amazon Ads API 广告列表拉取失败 (${res.status}): ${errText}`);
  }

  const json = (await res.json()) as {
    campaigns?: Array<{
      campaignId: string;
      name: string;
      state: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
      budget?: { budget?: number };
    }>;
  };

  return (json.campaigns ?? [])
    .map((c) => ({
      campaignId: c.campaignId,
      name: c.name,
      state: c.state,
      dailyBudget: c.budget?.budget ?? 0,
    }))
    .sort((a, b) => (a.state === 'ENABLED' ? -1 : 1) - (b.state === 'ENABLED' ? -1 : 1));
}

/** 真实修改 Sponsored Products 广告活动（日预算或状态） */
export async function mutateAdsCampaign(
  config: AmazonLiveConfig,
  params: {
    campaignId: string;
    state?: 'ENABLED' | 'PAUSED';
    dailyBudget?: number;
  }
) {
  if (config.dryRun) {
    return {
      dryRun: true,
      campaignId: params.campaignId,
      note: 'AMAZON_DRY_RUN=true 已拦截真实写入，仅演练返回成功',
    };
  }

  const endpoint = ADS_ENDPOINTS[config.region];
  const headers = await getAdsHeaders(
    config,
    'application/vnd.spCampaign.v3+json'
  );

  const updateBody: Record<string, unknown> = {
    campaignId: params.campaignId,
  };
  if (params.state) updateBody.state = params.state;
  if (typeof params.dailyBudget === 'number') {
    updateBody.budget = { budget: params.dailyBudget, budgetType: 'DAILY' };
  }

  const res = await fetch(`${endpoint}/sp/campaigns`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ campaigns: [updateBody] }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Amazon Ads API 修改广告活动失败 (${res.status}): ${errText}`);
  }

  return {
    dryRun: false,
    campaignId: params.campaignId,
    raw: await res.json(),
  };
}

export interface AdsProductAdSummary {
  adId: string;
  campaignId: string;
  adGroupId: string;
  asin: string;
  sku: string;
  state: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
}

/** 查询广告活动下真实绑定的推广商品（Sponsored Products Product Ads） */
export async function fetchAdsProductAds(
  config: AmazonLiveConfig,
  campaignIds?: string[]
): Promise<AdsProductAdSummary[]> {
  const endpoint = ADS_ENDPOINTS[config.region];
  const headers = await getAdsHeaders(config, 'application/vnd.spProductAd.v3+json');

  const body: Record<string, unknown> = {
    stateFilter: { include: ['ENABLED', 'PAUSED'] },
    maxResults: 100,
  };
  if (campaignIds && campaignIds.length > 0) {
    body.campaignIdFilter = { include: campaignIds };
  }

  const res = await fetch(`${endpoint}/sp/productAds/list`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Amazon Ads API 商品广告映射拉取失败 (${res.status}): ${errText}`);
  }

  const json = (await res.json()) as {
    productAds?: Array<{
      adId: string;
      campaignId: string;
      adGroupId: string;
      asin?: string;
      sku?: string;
      state: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
    }>;
  };

  return (json.productAds ?? []).map((p) => ({
    adId: p.adId,
    campaignId: p.campaignId,
    adGroupId: p.adGroupId,
    asin: p.asin ?? 'UNKNOWN',
    sku: p.sku ?? 'UNKNOWN',
    state: p.state,
  }));
}
