import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import { queryAllSkuMetrics } from '../store';
import type { RegisteredTool } from './types';

/**
 * 统一广告变更工具（合并原 adjust_ad_campaign_bid 与 pause_sku_campaign）
 *
 * 设计亮点：
 * 底层均操作 Amazon Ads PUT /sp/campaigns，通过 action 枚举统一收口：
 * - adjust_budget_bid: 调整 CPC 竞价 / 每日预算
 * - pause: 暂停广告（防断货降权或止血）
 * - enable: 重新启用广告
 * 统一绑定 riskLevel: 'require_approval'，由 HITL 批量网关集中审批与审计。
 */
export const mutateAdCampaignTool: RegisteredTool = {
  name: 'mutate_ad_campaign',
  description:
    '向运营人员发起一条亚马逊 Sponsored Products 广告变更审批提案，支持三种动作：adjust_budget_bid（调整竞价/日预算）、pause（暂停广告）、enable（重新启用广告）。注意：不会直接生效，权限网关会自动在前端弹出审批卡片等待确认或微调。',
  riskLevel: 'require_approval',
  uiComponent: 'bid_approval_diff',
  parameters: z.object({
    action: z
      .enum(['adjust_budget_bid', 'pause', 'enable'])
      .describe('变更动作：adjust_budget_bid（调价/调预算）| pause（暂停）| enable（启用）'),
    campaignId: z.string().describe('目标广告活动 ID'),
    newBid: z.number().min(0.1).max(20).optional().describe('当 action=adjust_budget_bid 时的目标 CPC 竞价（美元）'),
    newDailyBudget: z.number().min(10).max(5000).optional().describe('目标每日预算（美元）'),
    reason: z.string().describe('本次变更的经营/库存依据与预期收益'),
  }),
  buildApprovalPreview: (rawArgs) => {
    const args = rawArgs as {
      action: 'adjust_budget_bid' | 'pause' | 'enable';
      campaignId: string;
      newBid?: number;
      newDailyBudget?: number;
      reason: string;
    };
    const [target] = queryAllSkuMetrics(args.campaignId);
    const oldBid = target?.currentBid ?? 1.85;
    const oldBudget = target?.dailyBudget ?? 120;

    if (args.action === 'pause' || args.action === 'enable') {
      const toPaused = args.action === 'pause';
      return {
        title: `审批高危操作：${toPaused ? '暂停' : '启用'}广告活动 (${args.campaignId})`,
        description: args.reason,
        diffPreview: [
          {
            field: '广告投放状态',
            before: toPaused ? '投放中 (Enabled)' : '已暂停 (Paused)',
            after: toPaused ? '已暂停 (Paused)' : '投放中 (Enabled)',
            impact: toPaused ? '停止曝光保库存' : '恢复广告流量',
          },
          {
            field: '关联 SKU',
            before: target ? `${target.sku} (${target.daysOfSupply} 天可售)` : args.campaignId,
            after: toPaused ? '防断货降权保护' : '恢复推广',
            impact: '高风险状态变更',
          },
        ],
      };
    }

    const nextBid = args.newBid ?? oldBid;
    const bidDeltaNum = ((nextBid - oldBid) / oldBid) * 100;
    const bidDeltaPct = bidDeltaNum.toFixed(1);
    const isAggressiveBid = Math.abs(bidDeltaNum) > 25;
    const bidImpact = isAggressiveBid
      ? `${bidDeltaNum > 0 ? '+' : ''}${bidDeltaPct}% ⚠️ 调幅超 25%，可能断流或剧烈波动，建议微调 10%~20%`
      : `${bidDeltaNum > 0 ? '+' : ''}${bidDeltaPct}%（温和安全区间）`;

    const nextBudget = args.newDailyBudget ?? oldBudget;
    const budgetDeltaNum = oldBudget > 0 ? ((nextBudget - oldBudget) / oldBudget) * 100 : 0;
    const budgetImpact =
      args.newDailyBudget && args.newDailyBudget !== oldBudget
        ? Math.abs(budgetDeltaNum) > 35
          ? `${budgetDeltaNum > 0 ? '+' : ''}${budgetDeltaNum.toFixed(0)}% ⚠️ 预算变动较大`
          : `${budgetDeltaNum > 0 ? '+' : ''}${budgetDeltaNum.toFixed(0)}%`
        : '保持不变';

    return {
      title: `审批高危操作：调整广告竞价/预算 (${args.campaignId})`,
      description: args.reason,
      diffPreview: [
        {
          field: 'CPC 默认竞价',
          before: `$${oldBid.toFixed(2)}`,
          after: `$${nextBid.toFixed(2)}`,
          impact: bidImpact,
        },
        {
          field: '每日广告预算',
          before: `$${oldBudget}`,
          after: `$${nextBudget}`,
          impact: budgetImpact,
        },
      ],
    };
  },
  execute: async (rawArgs) => {
    const args = rawArgs as {
      action: 'adjust_budget_bid' | 'pause' | 'enable';
      campaignId: string;
      newBid?: number;
      newDailyBudget?: number;
      reason: string;
    };
    const connector = await getAmazonConnector();
    const updated = await connector.mutateCampaign({
      action: args.action,
      campaignId: args.campaignId,
      newBid: args.newBid,
      newDailyBudget: args.newDailyBudget,
    });
    const isDryRun = connector.mode === 'mock' || updated.dryRun === true;
    const finalStatus = isDryRun
      ? 'DRY_RUN_VALIDATED'
      : updated.applied === false
        ? updated.status || 'NO_CHANGES_APPLIED'
        : updated.status || 'APPLIED_TO_AMAZON_ADS';

    return {
      ...updated,
      dryRun: isDryRun,
      applied: isDryRun ? false : updated.applied !== false,
      connectorMode: connector.mode,
      reason: args.reason,
      status: finalStatus,
    };
  },
};
