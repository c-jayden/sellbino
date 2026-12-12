import { getLwaAccessToken } from './lwa-auth';
import type {
  AmazonLiveConfig,
  AmazonRegion,
  CampaignBaseline,
  CampaignChange,
  CampaignMutationResult,
  MutationTargetFailure,
} from './types';

/**
 * Amazon Ads API v3 客户端（Sponsored Products 广告活动读取、调预算与暂停）
 *
 * 生产安全锁：
 * 1. 当 config.dryRun === true 时，所有写操作仅返回模拟回执，不发出真实 PUT 请求。
 * 2. 真实写操作前强制带 Amazon-Advertising-API-ClientId 与 Amazon-Advertising-API-Scope。
 */

export const ADS_ENDPOINTS: Record<AmazonRegion, string> = {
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

/** 组装 Amazon Ads API v3 必需鉴权头（LWA Bearer + ClientId + Profile Scope + 版本化 MediaType） */
export async function getAdsHeaders(config: AmazonLiveConfig, contentType: string) {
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
  states: Array<'ENABLED' | 'PAUSED'> = ['ENABLED', 'PAUSED'],
  campaignId?: string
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
      ...(campaignId ? { campaignIdFilter: { include: [campaignId] } } : {}),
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

async function fetchEnabledAdGroups(config: AmazonLiveConfig, campaignId: string) {
  const headers = await getAdsHeaders(config, 'application/vnd.spAdGroup.v3+json');
  const res = await fetch(`${ADS_ENDPOINTS[config.region]}/sp/adGroups/list`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      campaignIdFilter: { include: [campaignId] },
      stateFilter: { include: ['ENABLED'] },
      maxResults: 50,
    }),
  });
  if (!res.ok) throw new Error(`查询广告组失败 (${res.status})`);
  const json = (await res.json()) as {
    adGroups?: { campaignId?: string; adGroupId: string; defaultBid: number; state?: string }[];
    nextToken?: string;
  };
  const groups = json.adGroups;
  // 限制为可在一批内完整核对和提交的目标，禁止只更新第一页。
  if (
    json.nextToken || !Array.isArray(groups) ||
    groups.some((g) =>
      !g.adGroupId || (g.campaignId !== undefined && g.campaignId !== campaignId) ||
      (g.state !== undefined && g.state !== 'ENABLED')
    ) ||
    new Set(groups.map((g) => g.adGroupId)).size !== groups.length
  ) {
    throw new Error('未取得完整且唯一的启用广告组清单，请分组核对。');
  }
  return groups.map(({ adGroupId, defaultBid }) => ({ adGroupId, defaultBid }));
}

/** 审批前和执行前都从 Ads 读取同一活动、同一目标集合，跳过 SKU 估算和缓存。 */
export async function fetchAdsCampaignBaseline(
  config: AmazonLiveConfig,
  change: CampaignChange
): Promise<CampaignBaseline> {
  const campaigns = await fetchAdsCampaigns(config, ['ENABLED', 'PAUSED'], change.campaignId);
  const target = campaigns.find((c) => c.campaignId === change.campaignId);
  if (!target || (target.state !== 'ENABLED' && target.state !== 'PAUSED')) {
    throw new Error('未找到目标广告活动。');
  }
  const groups = change.newBid === undefined ? undefined : await fetchEnabledAdGroups(config, change.campaignId);
  if (groups?.some((g) => !Number.isFinite(g.defaultBid) || g.defaultBid <= 0)) {
    throw new Error('未取得所有广告组的原竞价。');
  }
  return {
    campaignId: target.campaignId,
    name: target.name,
    state: target.state,
    dailyBudget: Number.isFinite(target.dailyBudget) && target.dailyBudget > 0 ? target.dailyBudget : undefined,
    adGroups: groups?.sort((a, b) => a.adGroupId.localeCompare(b.adGroupId)),
  };
}

/** 兼容 Ads API v3 多种嵌套报错结构（errors[].errorValue / message / details），归一化为目标级失败条目 */
function extractAdsErrorItem(
  item: unknown,
  targetId: string,
  targetType: 'campaign' | 'adGroup' | 'negativeKeyword'
): MutationTargetFailure {
  const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
  const errorsArr = Array.isArray(obj.errors) ? obj.errors : [];
  const firstErr =
    errorsArr[0] && typeof errorsArr[0] === 'object'
      ? (errorsArr[0] as Record<string, unknown>)
      : obj;
  const code =
    (typeof firstErr.errorType === 'string' && firstErr.errorType) ||
    (typeof firstErr.code === 'string' && firstErr.code) ||
    (typeof obj.code === 'string' && obj.code) ||
    undefined;
  const message =
    (typeof firstErr.errorValue === 'object' &&
      firstErr.errorValue !== null &&
      typeof (firstErr.errorValue as Record<string, unknown>).message === 'string' &&
      String((firstErr.errorValue as Record<string, unknown>).message)) ||
    (typeof firstErr.message === 'string' && firstErr.message) ||
    (typeof firstErr.details === 'string' && firstErr.details) ||
    (typeof obj.details === 'string' && obj.details) ||
    code ||
    'Amazon Ads API 返回目标级写入失败';
  return { targetType, targetId, code, message };
}

/**
 * 解析 Amazon Ads API v3 批量写回执（支持 HTTP 200 / 207 Multi-Status）
 * 典型结构：{ campaigns: { success: [...], error: [...] } } 或 { adGroups: { success: [...], error: [...] } }
 */
export function parseAdsV3BatchResponse(
  raw: unknown,
  resourceKey: 'campaigns' | 'adGroups' | 'campaignNegativeKeywords',
  requestedIds: string[],
  targetType: 'campaign' | 'adGroup' | 'negativeKeyword'
) {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const container = obj[resourceKey] && typeof obj[resourceKey] === 'object'
    ? obj[resourceKey] as Record<string, unknown> : obj;
  const successes = new Set<string>();
  const failures = new Map<string, MutationTargetFailure>();
  const ambiguous = new Set<string>();

  for (const kind of ['success', 'error'] as const) {
    const entries = container[kind];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' ||
          (entry.index !== undefined && !Number.isInteger(entry.index))) continue;
      const id = targetType === 'campaign' ? entry.campaignId
        : targetType === 'adGroup' ? entry.adGroupId : entry.keywordText;
      const target = entry.index === undefined ? id : requestedIds[entry.index];
      if (!requestedIds.includes(target)) continue;
      if ((id !== undefined && id !== target) || successes.has(target) || failures.has(target)) {
        ambiguous.add(target);
      } else if (kind === 'success') {
        successes.add(target);
      } else {
        failures.set(target, extractAdsErrorItem(entry, target, targetType));
      }
    }
  }
  for (const target of ambiguous) {
    successes.delete(target);
    failures.delete(target);
  }
  return {
    succeededCount: successes.size,
    failedTargets: [...failures.values()],
    unverifiedTargetIds: requestedIds.filter((id) => !successes.has(id) && !failures.has(id)),
  };
}

/** 每次请求单独核对回执，超时、未知格式与未返回的目标均保留为待核实。 */
async function submitAdsChange(
  config: AmazonLiveConfig,
  resource: 'campaigns' | 'adGroups',
  ids: string[],
  changes: Record<string, unknown>[]
) {
  const campaign = resource === 'campaigns';
  const type = campaign ? 'campaign' : 'adGroup';
  const contentType = campaign ? 'application/vnd.spCampaign.v3+json' : 'application/vnd.spAdGroup.v3+json';
  const headers = await getAdsHeaders(config, contentType);
  const res = await fetch(`${ADS_ENDPOINTS[config.region]}/sp/${resource}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ [resource]: changes }),
  }).catch(() => null);
  const body = res?.ok ? await res.json().catch(() => null) : null;
  return parseAdsV3BatchResponse(body, resource, ids, type);
}

/** 分步提交广告活动与广告组，只有回执逐项确认的目标才计为成功。 */
export async function mutateAdsCampaign(
  config: AmazonLiveConfig,
  params: {
    campaignId: string;
    state?: 'ENABLED' | 'PAUSED';
    dailyBudget?: number;
    newBid?: number;
    verifiedAdGroupIds?: string[];
  }
) {
  const failedTargets: MutationTargetFailure[] = [];
  const unverifiedTargetIds: string[] = [];
  const dryRun = config.dryRun !== false;
  const hasCampaignChange = !!params.state || params.dailyBudget !== undefined;
  let campaignApplied = false;
  let updatedAdGroupCount = 0;
  const steps: string[] = [];

  // 先取完整目标集，再发出第一笔写入。上层已经复核时只操作该次核准的 ID。
  const groupIds = dryRun || params.newBid === undefined ? [] :
    params.verifiedAdGroupIds ?? (await fetchEnabledAdGroups(config, params.campaignId)).map((g) => g.adGroupId);
  const noGroups = params.newBid !== undefined && groupIds.length === 0;
  const requestedTargetCount = dryRun ? 0 : Number(hasCampaignChange) + groupIds.length;
  if (!dryRun && hasCampaignChange && !noGroups) {
    const change: Record<string, unknown> = { campaignId: params.campaignId };
    if (params.state) change.state = params.state;
    if (params.dailyBudget !== undefined) change.budget = { budget: params.dailyBudget, budgetType: 'DAILY' };
    const result = await submitAdsChange(config, 'campaigns', [params.campaignId], [change]);
    campaignApplied = result.succeededCount === 1;
    failedTargets.push(...result.failedTargets);
    unverifiedTargetIds.push(...result.unverifiedTargetIds);
    const action = params.state ? '投放状态' : '日预算';
    steps.push(`${action}${campaignApplied ? '已提交' : result.failedTargets.length ? '被拒绝' : '待核实'}`);
  }

  if (groupIds.length) {
    if (!hasCampaignChange || campaignApplied) {
      const changes = groupIds.map((adGroupId) => ({ adGroupId, defaultBid: params.newBid }));
      const result = await submitAdsChange(config, 'adGroups', groupIds, changes)
        .catch(() => parseAdsV3BatchResponse(null, 'adGroups', groupIds, 'adGroup'));
      updatedAdGroupCount = result.succeededCount;
      failedTargets.push(...result.failedTargets);
      unverifiedTargetIds.push(...result.unverifiedTargetIds);
      steps.push(`广告组竞价已提交 ${updatedAdGroupCount}/${groupIds.length} 个`);
    } else {
      steps.push('竞价未执行');
    }
  }

  const succeededTargetCount = Number(campaignApplied) + updatedAdGroupCount;
  const failedTargetCount = failedTargets.length;
  const applied = succeededTargetCount > 0;
  let status: CampaignMutationResult['status'];
  if (dryRun) status = 'DRY_RUN_VALIDATED';
  else if (noGroups) status = 'NO_ELIGIBLE_AD_GROUPS';
  else if (requestedTargetCount === 0) status = 'NO_CHANGES_APPLIED';
  else if (succeededTargetCount === requestedTargetCount) status = 'APPLIED_TO_AMAZON_ADS';
  else if (applied) status = 'PARTIALLY_APPLIED';
  else if (unverifiedTargetIds.length) status = 'STATUS_UNVERIFIED';
  else status = 'FAILED_UPSTREAM';
  if (unverifiedTargetIds.length) steps.push(`${unverifiedTargetIds.length} 个目标待核实，请先核对广告后台，避免重复提交`);
  const note = dryRun ? '仅演练，未向亚马逊写入'
    : noGroups ? '未找到启用的广告组，未执行本次变更'
    : steps.join('，') || '没有需要提交的变更';

  return {
    dryRun,
    applied,
    status,
    campaignId: params.campaignId,
    campaignApplied,
    requestedTargetCount,
    succeededTargetCount,
    failedTargetCount,
    updatedAdGroupCount,
    failedTargets,
    unverifiedTargetIds,
    note,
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

    if (!json.nextToken) return collected;
    nextToken = json.nextToken;
  }

  // 不将截断的关系表当作一对一映射。保留既有的调用上限。
  throw new Error('广告商品映射超过查询范围，无法确认唯一归属，请按广告活动查询。');
}
