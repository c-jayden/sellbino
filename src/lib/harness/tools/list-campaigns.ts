import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { RegisteredTool } from './types';

/**
 * 第 6 个工具：直接查询 Amazon Ads Sponsored Products 广告活动列表
 */
export const listAdCampaignsTool: RegisteredTool = {
  name: 'list_ad_campaigns',
  description:
    '查询 Sponsored Products 广告活动的 ID、名称、投放状态与每日预算。默认只查在投，包含暂停请传 onlyEnabled=false。最多展示前 30 条。',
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
