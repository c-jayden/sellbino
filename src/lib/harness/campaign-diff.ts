import type { CampaignBaseline, CampaignChange } from '../amazon/types';

export const MIN_CAMPAIGN_BID = 0.1;
export const MAX_CAMPAIGN_BID = 10;
export const MIN_DAILY_BUDGET = 10;
export const MAX_DAILY_BUDGET = 5000;

/** 审批预览与编辑中的草稿共用同一基线和风险阈值。 */
export function campaignImpact(field: string, before: number, after: number): string {
  if (!Number.isFinite(before) || before <= 0 || !Number.isFinite(after)) return '无法计算调幅';
  if (before === after) return '保持不变';
  const delta = ((after - before) / before) * 100;
  const threshold = field === 'CPC 默认竞价' ? 25 : 35;
  const change = `${delta > 0 ? '+' : ''}${delta.toFixed(1)}%`;
  return Math.abs(delta) > threshold + 1e-8 ? `${change} · 调幅超过 ${threshold}%` : change;
}

/** 当前动作只支持统一出价，不能以单一旧价覆盖多个不同的默认竞价。 */
export function campaignBlockReason(change: CampaignChange, baseline?: CampaignBaseline) {
  if (!baseline || change.campaignId !== baseline.campaignId) return '无法核对广告活动原值，请刷新数据后重新发起。';
  const { newBid, newDailyBudget } = change;
  if (change.action !== 'adjust_budget_bid') {
    if (newBid !== undefined || newDailyBudget !== undefined) return '投放状态与金额需要分开确认。';
    const nextState = change.action === 'pause' ? 'PAUSED' : 'ENABLED';
    if (nextState === baseline.state) return '广告活动已处于目标状态。';
    return;
  }
  if (newBid === undefined && newDailyBudget === undefined) return '未提供需调整的竞价或预算。';
  if (newDailyBudget !== undefined && !baseline.dailyBudget) return '未取得原日预算，请重新核对。';
  if (newBid !== undefined) {
    const groups = baseline.adGroups;
    if (!groups?.length) return '未找到可核对默认竞价的启用广告组。';
    if (groups.some((group) => group.defaultBid !== groups[0].defaultBid)) {
      return `此活动的 ${groups.length} 个广告组出价不同，不能统一覆盖。请分组调整或单独发起预算变更。`;
    }
  }
}
