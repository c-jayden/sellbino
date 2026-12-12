import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { CampaignBaseline, CampaignChange } from '../../amazon/types';
import {
  campaignBlockReason,
  campaignImpact,
  MAX_CAMPAIGN_BID,
  MAX_DAILY_BUDGET,
  MIN_CAMPAIGN_BID,
  MIN_DAILY_BUDGET,
} from '../campaign-diff';
import { queryAllSkuMetrics } from '../store';
import type { RegisteredTool } from './types';

const campaignParameters = z.object({
  action: z.enum(['adjust_budget_bid', 'pause', 'enable'])
    .describe('调价/调预算、暂停或启用广告活动。仅调价/调预算动作可带金额。'),
  campaignId: z.string().trim().min(1).describe('目标广告活动 ID'),
  newBid: z.number().min(MIN_CAMPAIGN_BID).max(MAX_CAMPAIGN_BID).multipleOf(0.01)
    .optional().describe('启用广告组的目标默认竞价（当前广告账户币种）'),
  newDailyBudget: z.number().min(MIN_DAILY_BUDGET).max(MAX_DAILY_BUDGET).multipleOf(0.01)
    .optional().describe('目标每日预算（当前广告账户币种）'),
  reason: z.string().trim().min(1).describe('经营或库存依据，金额与调幅由系统计算'),
});

type CampaignArgs = z.infer<typeof campaignParameters>;

export function buildCampaignPreview(args: CampaignArgs, baseline?: CampaignBaseline) {
  const blockedReason = campaignBlockReason(args, baseline);
  const target = baseline?.name && baseline.name !== args.campaignId
    ? `${baseline.name} (${args.campaignId})`
    : args.campaignId;
  const common = { blockedReason, description: args.reason };
  if (args.action !== 'adjust_budget_bid') {
    const pause = args.action === 'pause';
    return {
      ...common,
      title: `${pause ? '暂停' : '启用'}广告活动 · ${target}`,
      diffPreview: [{
        field: '广告投放状态',
        before: !baseline ? '未取得原值' : baseline.state === 'PAUSED' ? '已暂停' : '投放中',
        after: pause ? '已暂停' : '投放中',
        impact: pause ? '停止此活动投放' : '恢复此活动投放',
      }],
    };
  }

  const groups = baseline?.adGroups ?? [];
  const bids = groups.map((g) => g.defaultBid);
  const mixed = new Set(bids).size > 1;
  const amountRow = (field: string, beforeAmount: number | undefined, next?: number) => ({
    field,
    beforeAmount,
    before: beforeAmount === undefined ? '未取得原值' : `$${beforeAmount.toFixed(2)}`,
    after: next === undefined ? '保持不变' : `$${next.toFixed(2)}`,
    impact: next === undefined ? '不调整' : beforeAmount === undefined
      ? '无法计算调幅'
      : campaignImpact(field, beforeAmount, next),
  });
  const bidRow = amountRow('CPC 默认竞价', mixed ? undefined : bids[0], args.newBid);
  if (mixed) {
    bidRow.before = `$${Math.min(...bids).toFixed(2)} – $${Math.max(...bids).toFixed(2)}`;
  }
  return {
    ...common,
    title: `调整广告${args.newBid === undefined ? '预算' : args.newDailyBudget === undefined ? '竞价' : '竞价与预算'} · ${target}`,
    diffPreview: [
      ...(args.newBid === undefined ? [] : [bidRow]),
      ...(args.newDailyBudget === undefined ? [] : [amountRow('每日广告预算', baseline?.dailyBudget, args.newDailyBudget)]),
      ...(groups.length > 1 ? [{
        field: '启用广告组',
        before: `${groups.length} 个`,
        after: mixed ? '需分别核对' : '统一调整默认竞价',
        impact: '影响全部启用广告组',
      }] : []),
    ],
  };
}

export function buildDemoCampaignPreview(rawArgs: CampaignChange & { reason: string }) {
  const target = queryAllSkuMetrics(rawArgs.campaignId).find((c) => c.campaignId === rawArgs.campaignId);
  return buildCampaignPreview(rawArgs, target ? {
    campaignId: target.campaignId,
    name: target.campaignName,
    state: target.campaignStatus === 'paused' ? 'PAUSED' : 'ENABLED',
    dailyBudget: target.dailyBudget,
    adGroups: target.currentBid ? [{ adGroupId: target.campaignId, defaultBid: target.currentBid }] : [],
  } : undefined);
}

/** 仅服务端获取基线，不接受模型或客户端提供的旧值。 */
export async function prepareCampaignApproval(rawArgs: Record<string, unknown>) {
  const args = campaignParameters.parse(rawArgs);
  const connector = await getAmazonConnector();
  if (connector.mode === 'mock') return { preview: buildDemoCampaignPreview(args) };
  const baseline = await connector.fetchCampaignBaseline?.(args).catch(() => undefined);
  const preview = buildCampaignPreview(args, baseline);
  return { preview, baseline: preview.blockedReason ? undefined : baseline };
}

export const mutateAdCampaignTool: RegisteredTool = {
  name: 'mutate_ad_campaign',
  description:
    '向运营发起 Sponsored Products 变更审批，支持调整默认竞价或日预算、暂停、重新启用。审批通过前不执行。',
  riskLevel: 'require_approval',
  uiComponent: 'bid_approval_diff',
  parameters: campaignParameters,
  buildApprovalPreview: (rawArgs) => buildCampaignPreview(campaignParameters.parse(rawArgs)),
  execute: async (rawArgs, baseline) => {
    const { reason, ...change } = rawArgs as CampaignArgs;
    const connector = await getAmazonConnector();
    const updated = await connector.mutateCampaign(change, baseline);
    const dryRun = connector.mode === 'mock' || updated.dryRun;
    return {
      ...updated,
      dryRun,
      applied: !dryRun && updated.applied === true,
      connectorMode: connector.mode,
      reason,
      status: dryRun ? 'DRY_RUN_VALIDATED' : updated.status ?? 'STATUS_UNVERIFIED',
    };
  },
};
