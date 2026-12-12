import { ADS_ENDPOINTS, getAdsHeaders, parseAdsV3BatchResponse } from './ads-api';
import type {
  AmazonLiveConfig,
  MutationTargetFailure,
  NegativeKeywordMatchType,
} from './types';

const MAX_NEGATIVE_KEYWORDS_PER_CALL = 20;

/**
 * 通过 Amazon Ads API v3 为广告活动批量添加活动级否定词（POST /sp/campaignNegativeKeywords）：
 * - 内置 dryRun 硬安全锁、去重与单次上限 20 词护栏；
 * - 逐词解析 HTTP 200 / 207 Multi-Status 回执，严格区分全部提交 / 部分提交 / 全部失败。
 */
export async function createCampaignNegativeKeywords(
  config: AmazonLiveConfig,
  params: {
    campaignId: string;
    keywords: string[];
    matchType: NegativeKeywordMatchType;
  }
): Promise<{
  dryRun: boolean;
  applied: boolean;
  status:
    | 'DRY_RUN_VALIDATED'
    | 'APPLIED_TO_AMAZON_ADS'
    | 'PARTIALLY_APPLIED'
    | 'STATUS_UNVERIFIED'
    | 'FAILED_UPSTREAM'
    | 'NO_CHANGES_APPLIED';
  keywords: string[];
  requestedTargetCount: number;
  succeededTargetCount: number;
  failedTargetCount: number;
  failedTargets: MutationTargetFailure[];
  unverifiedTargetIds?: string[];
  note: string;
}> {
  const uniqueKeywords = Array.from(
    new Set(params.keywords.map((k) => k.trim()).filter((k) => k.length > 0 && k.length <= 80))
  ).slice(0, MAX_NEGATIVE_KEYWORDS_PER_CALL);

  if (uniqueKeywords.length === 0) {
    return {
      dryRun: config.dryRun !== false,
      applied: false,
      status: 'NO_CHANGES_APPLIED',
      keywords: [],
      requestedTargetCount: 0,
      succeededTargetCount: 0,
      failedTargetCount: 0,
      failedTargets: [],
      note: '待添加否定词列表为空，未向亚马逊发出任何写请求。',
    };
  }

  // 硬安全锁（Fail-Safe）：除非显式关闭 dryRun (=== false)，否则绝不发真实 POST 写请求
  if (config.dryRun !== false) {
    return {
      dryRun: true,
      applied: false,
      status: 'DRY_RUN_VALIDATED',
      keywords: uniqueKeywords,
      requestedTargetCount: uniqueKeywords.length,
      succeededTargetCount: 0,
      failedTargetCount: 0,
      failedTargets: [],
      note: `Dry Run 演练模式已校验 ${uniqueKeywords.length} 个否定词（${params.matchType}），未写入亚马逊`,
    };
  }

  const endpoint = ADS_ENDPOINTS[config.region];
  const headers = await getAdsHeaders(config, 'application/vnd.spCampaignNegativeKeyword.v3+json');

  const res = await fetch(`${endpoint}/sp/campaignNegativeKeywords`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      campaignNegativeKeywords: uniqueKeywords.map((keywordText) => ({
        campaignId: params.campaignId,
        keywordText,
        matchType: params.matchType,
        state: 'ENABLED',
      })),
    }),
  }).catch(() => null);
  const raw = res?.ok ? await res.json().catch(() => null) : null;
  const parsed = parseAdsV3BatchResponse(
    raw,
    'campaignNegativeKeywords',
    uniqueKeywords,
    'negativeKeyword'
  );

  const requestedTargetCount = uniqueKeywords.length;
  const succeededTargetCount = parsed.succeededCount;
  const failedTargets = parsed.failedTargets;
  const failedTargetCount = failedTargets.length;
  const applied = succeededTargetCount > 0;

  let status: 'APPLIED_TO_AMAZON_ADS' | 'PARTIALLY_APPLIED' | 'FAILED_UPSTREAM' | 'STATUS_UNVERIFIED' =
    'APPLIED_TO_AMAZON_ADS';
  let note = `已成功添加 ${succeededTargetCount} 个活动级否定词（${params.matchType}）`;

  if (parsed.unverifiedTargetIds.length > 0) {
    status = applied ? 'PARTIALLY_APPLIED' : 'STATUS_UNVERIFIED';
    note = `已确认提交 ${succeededTargetCount} 个，失败 ${failedTargetCount} 个，${parsed.unverifiedTargetIds.length} 个待核实。请核对广告后台后再操作。`;
  } else if (succeededTargetCount === 0 && failedTargetCount > 0) {
    status = 'FAILED_UPSTREAM';
    note = `全部 ${failedTargetCount} 个否定词提交失败（首条原因：${failedTargets[0].message}）`;
  } else if (succeededTargetCount > 0 && failedTargetCount > 0) {
    status = 'PARTIALLY_APPLIED';
    note = `部分成功：${succeededTargetCount}/${requestedTargetCount} 个否定词已提交，${failedTargetCount} 个失败（首条原因：${failedTargets[0].message}）`;
  }

  return {
    dryRun: false,
    applied,
    status,
    keywords: uniqueKeywords,
    requestedTargetCount,
    succeededTargetCount,
    failedTargetCount,
    failedTargets,
    unverifiedTargetIds: parsed.unverifiedTargetIds,
    note,
  };
}
