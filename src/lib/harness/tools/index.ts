import { getCurrentRequestUser } from '@/lib/auth/session';
import type { CampaignBaseline } from '@/lib/amazon/types';
import { recordUsageEvent } from '@/lib/db/usage-db';
import { addNegativeKeywordsTool } from './add-negative-keywords';
import { analyzeSearchTermsTool } from './analyze-search-terms';
import { checkInboundShipmentsTool } from './check-inbound-shipments';
import { checkInventoryRiskTool } from './check-inventory';
import { diagnoseStoreMetricsTool } from './diagnose-metrics';
import { listAdCampaignsTool } from './list-campaigns';
import { listCampaignProductAdsTool } from './list-product-ads';
import { mutateAdCampaignTool } from './mutate-campaign';
import { proposeListingUpdateTool } from './propose-listing';
import { renameCurrentSessionTool } from './rename-session';
import { renderCustomDashboardTool } from './render-dashboard';
import { researchCompetitorKeywordsTool } from './research-competitors';
import { searchKnowledgeTool } from './search-knowledge';
import type { RegisteredTool } from './types';

export type { RegisteredTool } from './types';

/**
 * 统一工具注册表（覆盖读/研/知识检索/改/沙盒全闭环）
 * 新增工具只需在此注册，自动接入 Zod 校验与权限网关。
 */
export const TOOL_REGISTRY: Record<string, RegisteredTool> = {
  diagnose_store_metrics: diagnoseStoreMetricsTool,
  check_inventory_risk: checkInventoryRiskTool,
  check_inbound_shipments: checkInboundShipmentsTool,
  list_ad_campaigns: listAdCampaignsTool,
  list_campaign_product_ads: listCampaignProductAdsTool,
  analyze_search_terms: analyzeSearchTermsTool,
  research_competitor_keywords: researchCompetitorKeywordsTool,
  search_knowledge: searchKnowledgeTool,
  mutate_ad_campaign: mutateAdCampaignTool,
  add_negative_keywords: addNegativeKeywordsTool,
  propose_listing_update: proposeListingUpdateTool,
  render_custom_dashboard: renderCustomDashboardTool,
  rename_current_session: renameCurrentSessionTool,
};

/**
 * Tool Gateway 统一工具执行入口
 *
 * 为什么所有工具都要经过网关，而不直接调用？
 * 1. 白名单拦截：防止模型幻觉编造不存在的工具名。
 * 2. Zod 确定性校验：模型传参经常类型错乱（如把数字传成字符串），网关在执行前统一拦下。
 * 3. 统一观测耗时（durationMs）与 Generative UI 组件契约返回。
 */
export async function executeToolViaGateway(
  toolName: string,
  rawArgs: Record<string, unknown>,
  campaignBaseline?: CampaignBaseline
) {
  const tool = TOOL_REGISTRY[toolName];
  if (!Object.hasOwn(TOOL_REGISTRY, toolName) || !tool) {
    throw new Error(`Tool Gateway 拒绝：未注册的工具 "${toolName}"`);
  }

  const reqUser = getCurrentRequestUser();
  if (tool.riskLevel === 'require_approval' && reqUser?.canApproveActions === false) {
    throw new Error('当前账号没有变更权限。');
  }
  const parsed = tool.parameters.safeParse(rawArgs);
  if (!parsed.success) {
    throw new Error(`Tool Gateway 参数校验失败 (${toolName}): ${parsed.error.message}`);
  }

  const start = Date.now();
  const result = await tool.execute(parsed.data, campaignBaseline);
  const durationMs = Date.now() - start;

  if (reqUser && reqUser.role !== 'demo') {
    await recordUsageEvent({
      workspaceUserId: reqUser.workspaceUserId,
      actorUserId: reqUser.id,
      eventType: 'tool_call',
      eventKey: toolName,
      valueNum: 1,
    });
  }

  return {
    result,
    durationMs,
    uiComponent: tool.uiComponent,
  };
}
