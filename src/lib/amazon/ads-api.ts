import { getLwaAccessToken } from './lwa-auth';
import type { AmazonLiveConfig, AmazonRegion } from './types';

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

/** 真实修改 Sponsored Products 广告活动（日预算、状态，以及广告组默认 CPC 竞价） */
export async function mutateAdsCampaign(
  config: AmazonLiveConfig,
  params: {
    campaignId: string;
    state?: 'ENABLED' | 'PAUSED';
    dailyBudget?: number;
    newBid?: number;
  }
) {
  // 硬安全锁（Fail-Safe）：除非显式关闭 dryRun (=== false)，否则绝不向亚马逊发起任何 PUT 请求
  if (config.dryRun !== false) {
    return {
      dryRun: true,
      applied: false,
      status: 'DRY_RUN_VALIDATED' as const,
      campaignId: params.campaignId,
      updatedAdGroupCount: 0,
      note: 'Dry Run 演练模式已拦截真实 Amazon Ads 写入，仅演练返回成功',
    };
  }

  const endpoint = ADS_ENDPOINTS[config.region];
  let campaignRaw: unknown = null;
  let adGroupRaw: unknown = null;
  let campaignUpdated = false;
  let updatedAdGroupCount = 0;
  let noAdGroupSkipped = false;

  // 1. 广告活动级变更（state / dailyBudget）-> PUT /sp/campaigns
  if (params.state || typeof params.dailyBudget === 'number') {
    const headers = await getAdsHeaders(config, 'application/vnd.spCampaign.v3+json');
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
    campaignRaw = await res.json();
    campaignUpdated = true;
  }

  // 2. 广告组默认 CPC 竞价变更（newBid）-> POST /sp/adGroups/list + PUT /sp/adGroups
  if (typeof params.newBid === 'number') {
    const agHeaders = await getAdsHeaders(config, 'application/vnd.spAdGroup.v3+json');
    const listRes = await fetch(`${endpoint}/sp/adGroups/list`, {
      method: 'POST',
      headers: agHeaders,
      body: JSON.stringify({
        campaignIdFilter: { include: [params.campaignId] },
        stateFilter: { include: ['ENABLED'] },
        maxResults: 50,
      }),
    });

    if (!listRes.ok) {
      const errText = await listRes.text();
      throw new Error(`Amazon Ads API 查询广告组失败 (${listRes.status}): ${errText}`);
    }

    const listJson = (await listRes.json()) as {
      adGroups?: Array<{ adGroupId: string }>;
    };
    const adGroupIds = (listJson.adGroups ?? []).map((g) => g.adGroupId).filter(Boolean);

    if (adGroupIds.length > 0) {
      const putRes = await fetch(`${endpoint}/sp/adGroups`, {
        method: 'PUT',
        headers: agHeaders,
        body: JSON.stringify({
          adGroups: adGroupIds.map((adGroupId) => ({
            adGroupId,
            defaultBid: params.newBid,
          })),
        }),
      });
      if (!putRes.ok) {
        const errText = await putRes.text();
        throw new Error(`Amazon Ads API 修改广告组竞价失败 (${putRes.status}): ${errText}`);
      }
      adGroupRaw = await putRes.json();
      updatedAdGroupCount = adGroupIds.length;
    } else {
      noAdGroupSkipped = true;
    }
  }

  const applied = campaignUpdated || updatedAdGroupCount > 0;
  const status = applied
    ? ('APPLIED_TO_AMAZON_ADS' as const)
    : noAdGroupSkipped
      ? ('NO_ELIGIBLE_AD_GROUPS' as const)
      : ('NO_CHANGES_APPLIED' as const);

  const note = !applied
    ? noAdGroupSkipped
      ? '目标广告活动下没有可更新的启用广告组（ENABLED adGroups 为空），未向亚马逊发出任何写请求'
      : '未包含可执行的状态、预算或竞价变更，未向亚马逊发出写请求'
    : noAdGroupSkipped
      ? '已更新广告活动级配置，但目标活动下没有可更新的启用广告组，竞价部分未执行'
      : undefined;

  return {
    dryRun: false,
    applied,
    status,
    campaignId: params.campaignId,
    updatedAdGroupCount,
    note,
    raw: { campaignRaw, adGroupRaw },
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

/** 查询广告活动下真实绑定的推广商品（Sponsored Products Product Ads，支持自动翻页确保不漏掉活跃 SKU） */
export async function fetchAdsProductAds(
  config: AmazonLiveConfig,
  campaignIds?: string[]
): Promise<AdsProductAdSummary[]> {
  const endpoint = ADS_ENDPOINTS[config.region];
  const headers = await getAdsHeaders(config, 'application/vnd.spProductAd.v3+json');

  const collected: AdsProductAdSummary[] = [];
  let nextToken: string | undefined;

  for (let page = 0; page < 3; page += 1) {
    const body: Record<string, unknown> = {
      // 优先仅拉取投放中（ENABLED）映射，避免历史大量 PAUSED 广告把当前活跃 SKU 映射挤掉
      stateFilter: { include: campaignIds && campaignIds.length > 0 ? ['ENABLED', 'PAUSED'] : ['ENABLED'] },
      maxResults: 500,
    };
    if (campaignIds && campaignIds.length > 0) {
      body.campaignIdFilter = { include: campaignIds };
    }
    if (nextToken) {
      body.nextToken = nextToken;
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
      nextToken?: string;
      productAds?: Array<{
        adId: string;
        campaignId: string;
        adGroupId: string;
        asin?: string;
        sku?: string;
        state: 'ENABLED' | 'PAUSED' | 'ARCHIVED';
      }>;
    };

    for (const p of json.productAds ?? []) {
      collected.push({
        adId: p.adId,
        campaignId: p.campaignId,
        adGroupId: p.adGroupId,
        asin: p.asin ?? 'UNKNOWN',
        sku: p.sku ?? 'UNKNOWN',
        state: p.state,
      });
    }

    if (!json.nextToken) break;
    nextToken = json.nextToken;
  }

  return collected;
}
