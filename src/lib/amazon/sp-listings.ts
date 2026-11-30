import { getSpToken, MARKETPLACE_LANGUAGE_TAGS, spFetch } from './sp-client';
import type { AmazonLiveConfig } from './types';

/**
 * 通过 SP-API Listings Items API (v2021-08-01) 局部更新商品标题与五点描述
 * 生产安全锁：仅当 config.dryRun === false 时才发起真实 PATCH，并完整解析 upstreamStatus 与 issues。
 */
export async function patchSpListingItem(
  config: AmazonLiveConfig,
  params: {
    sku: string;
    newTitle: string;
    bulletPoints: string[];
  }
): Promise<{
  dryRun: boolean;
  applied: boolean;
  sku: string;
  submissionId?: string;
  upstreamStatus?: string;
  issues?: Array<{
    code?: string;
    severity?: string;
    message: string;
    attributeNames?: string[];
  }>;
  note?: string;
}> {
  if (config.dryRun !== false) {
    return {
      dryRun: true,
      applied: false,
      sku: params.sku,
      upstreamStatus: 'DRY_RUN',
      note: 'Dry Run 演练模式已拦截真实 SP-API Listing 写入，仅返回演练校验成功',
    };
  }

  const accessToken = await getSpToken(config);

  const accountRes = await spFetch(config, '/sellers/v1/account', { accessToken });
  if (!accountRes.ok) {
    throw new Error(
      `SP-API 获取店铺 SellerId 失败 (${accountRes.status}): ${(await accountRes.text()).slice(0, 240)}`
    );
  }
  const accountJson = (await accountRes.json()) as {
    payload?: { sellingPartnerId?: string; sellerId?: string };
    sellingPartnerId?: string;
  };
  const sellerId =
    accountJson.payload?.sellingPartnerId ||
    accountJson.payload?.sellerId ||
    accountJson.sellingPartnerId;
  if (!sellerId) {
    throw new Error('无法从 SP-API /sellers/v1/account 解析 SellerId，已中止 Listing 写入');
  }

  const itemPath = `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}/${encodeURIComponent(params.sku)}`;
  const itemRes = await spFetch(config, itemPath, {
    accessToken,
    query: { marketplaceIds: config.marketplaceId, includedData: 'summaries' },
  });
  if (!itemRes.ok) {
    throw new Error(
      `SP-API 查询 SKU (${params.sku}) 商品类型失败 (${itemRes.status}): ${(await itemRes.text()).slice(0, 240)}`
    );
  }
  const itemJson = (await itemRes.json()) as { summaries?: Array<{ productType?: string }> };
  const productType = itemJson.summaries?.[0]?.productType || 'PRODUCT';
  const languageTag = MARKETPLACE_LANGUAGE_TAGS[config.marketplaceId] ?? 'en_US';

  const patchRes = await spFetch(config, itemPath, {
    method: 'PATCH',
    accessToken,
    query: { marketplaceIds: config.marketplaceId },
    body: {
      productType,
      patches: [
        {
          op: 'replace',
          path: '/attributes/item_name',
          value: [
            {
              value: params.newTitle,
              language_tag: languageTag,
              marketplace_id: config.marketplaceId,
            },
          ],
        },
        {
          op: 'replace',
          path: '/attributes/bullet_point',
          value: params.bulletPoints.map((bp) => ({
            value: bp,
            language_tag: languageTag,
            marketplace_id: config.marketplaceId,
          })),
        },
      ],
    },
  });

  if (!patchRes.ok) {
    throw new Error(
      `SP-API Listing 更新失败 (${patchRes.status}): ${(await patchRes.text()).slice(0, 260)}`
    );
  }

  const patchJson = (await patchRes.json()) as {
    submissionId?: string;
    status?: string;
    issues?: Array<{
      code?: string;
      severity?: string;
      message?: string;
      attributeNames?: string[];
    }>;
  };
  const upstreamStatus = patchJson.status?.trim().toUpperCase();
  const issues = (patchJson.issues ?? [])
    .filter((item) => item && (item.message || item.code))
    .map((item) => ({
      code: item.code,
      severity: item.severity?.toUpperCase(),
      message: item.message || item.code || 'SP-API 返回校验提示',
      attributeNames: item.attributeNames,
    }));
  const hasBlockingError = issues.some((i) => i.severity === 'ERROR');
  const isRejected =
    upstreamStatus === 'INVALID' ||
    (hasBlockingError && upstreamStatus !== 'ACCEPTED' && upstreamStatus !== 'VALID');
  const issueSummary = issues
    .slice(0, 3)
    .map((i) => `${i.code ? `[${i.code}] ` : ''}${i.message}`)
    .join('；');

  const note = isRejected
    ? `SP-API 拒绝本次 Listing 修改（${upstreamStatus || 'INVALID'}）${issueSummary ? `：${issueSummary}` : ''}`
    : upstreamStatus === 'ACCEPTED'
      ? `SP-API 已异步受理（ACCEPTED${patchJson.submissionId ? ` · ${patchJson.submissionId}` : ''}，通常数分钟至数小时内在前台生效）${issueSummary ? `；提示：${issueSummary}` : ''}`
      : upstreamStatus
        ? `SP-API 状态：${upstreamStatus}${issueSummary ? `；提示：${issueSummary}` : ''}`
        : undefined;

  return {
    dryRun: false,
    applied: !isRejected,
    sku: params.sku,
    submissionId: patchJson.submissionId,
    upstreamStatus,
    issues: issues.length > 0 ? issues : undefined,
    note,
  };
}
