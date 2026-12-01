import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { RegisteredTool } from './types';

/**
 * 精准查询广告活动下推广的商品（ASIN / SKU）映射关系
 * 解决“现有广告针对了哪些商品”的精准溯源需求（Amazon Ads API v3 /sp/productAds/list）
 */
export const listCampaignProductAdsTool: RegisteredTool = {
  name: 'list_campaign_product_ads',
  description:
    '精准查询亚马逊广告活动底下绑定投放的具体商品（ASIN 与 SKU 映射关系）。【重要：禁止 N+1 逐个调用！查询多个活动时必须一次性传入包含全部 ID 的 campaignIds 数组，或直接传空对象 {} 一次拉取全量映射，绝不要拆成多次单条调用！】',
  riskLevel: 'safe_read',
  parameters: z.object({
    campaignIds: z
      .array(z.string())
      .optional()
      .describe('一次性传入所有需要查询的广告活动 ID 数组，或不传以一次拉取全部'),
  }),
  execute: async (rawArgs) => {
    const { campaignIds } = rawArgs as { campaignIds?: string[] };
    const connector = await getAmazonConnector();
    const mappings = await connector.fetchProductAds(campaignIds);
    // 优先把 ENABLED 投放中的商品映射排在前面，并放宽上限避免多变体店铺被截断
    const sorted = [...mappings].sort(
      (a, b) => (a.state === 'ENABLED' ? 0 : 1) - (b.state === 'ENABLED' ? 0 : 1)
    );
    return {
      connectorMode: connector.mode,
      count: sorted.length,
      mappings: sorted.slice(0, 200),
    };
  },
};
