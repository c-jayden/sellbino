import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { RegisteredTool } from './types';

/**
 * 第 6 个工具：直接查询 Amazon Ads Sponsored Products 广告活动列表
 */
export const listAdCampaignsTool: RegisteredTool = {
  name: 'list_ad_campaigns',
  description:
    '直接查询亚马逊 Sponsored Products 广告活动列表（包含真实的活动名称、活动 ID、投放状态 ENABLED/PAUSED 与每日预算）。默认只查询正在投放中（ENABLED）的广告活动。',
  riskLevel: 'safe_read',
  parameters: z.object({
    onlyEnabled: z.boolean().default(true).describe('是否仅返回正在投放中(ENABLED)的广告活动，默认 true'),
  }),
  execute: async (rawArgs) => {
    const { onlyEnabled = true } = rawArgs as { onlyEnabled?: boolean };
    const connector = await getAmazonConnector();
    const campaigns = await connector.fetchCampaigns(onlyEnabled);
    return {
      connectorMode: connector.mode,
      onlyEnabled,
      count: campaigns.length,
      campaigns: campaigns.slice(0, 30),
    };
  },
};
