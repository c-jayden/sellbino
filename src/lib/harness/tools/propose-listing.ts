import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { RegisteredTool } from './types';
import { runListingComplianceCheck } from '../listing-compliance';

/**
 * 高危写工具：发起 Listing 优化审批提案（内置 200 字符 / 违禁词 / 防侵权品牌词三重硬护栏）
 */
export const proposeListingUpdateTool: RegisteredTool = {
  name: 'propose_listing_update',
  description:
    '为明确的 SKU 提交 Listing 审批。提供已核实的原标题、商品属性和需避开的品牌。仅检查长度和已知敏感词，不能保证合规或销量提升。',
  riskLevel: 'require_approval',
  uiComponent: 'listing_updated_receipt',
  parameters: z.object({
    sku: z.string().trim().min(1).describe('目标商品 SKU'),
    asin: z.string().optional().describe('可选：目标商品 ASIN（已知时一并传入，便于后续归因复盘精准关联销量）'),
    currentTitle: z.string().trim().min(1).describe('商品当前原标题'),
    newTitle: z.string().trim().min(1).describe('优化后的原创英文标题（严格 ≤ 200 字符，不含促销违禁词和竞品品牌词）'),
    bulletPoints: z.array(z.string().trim().min(1)).min(3).max(5).describe('优化后的 3~5 条原创英文五点描述'),
    blockedBrands: z.array(z.string()).optional().describe('从竞品调研拿到的禁用竞品品牌列表'),
    rationale: z.string().trim().min(1).describe('本次优化的核心 SEO 思路与转化率提升点'),
  }),
  buildApprovalPreview: (rawArgs) => {
    const args = rawArgs as {
      sku: string;
      currentTitle: string;
      newTitle: string;
      bulletPoints: string[];
      blockedBrands?: string[];
      rationale: string;
    };
    const check = runListingComplianceCheck(args);

    return {
      title: `审批高危操作：发布 Listing 优化 (${args.sku})`,
      description: args.rationale,
      diffPreview: [
        {
          field: '商品标题',
          before: `${args.currentTitle.slice(0, 65)}${args.currentTitle.length > 65 ? '...' : ''}`,
          after: `${args.newTitle.slice(0, 80)}${args.newTitle.length > 80 ? '...' : ''}`,
          impact: `${check.titleLength}/200 字符`,
        },
        {
          field: '五点描述',
          before: '原有五点描述',
          after: `共 ${args.bulletPoints.length} 条原创卖点`,
          impact: '核对商品事实和措辞',
        },
        {
          field: '合规与防侵权护栏',
          before: '待校验',
          after: check.passed ? '未命中已知禁用词' : `拦截警告：${check.violations.join('；')}`,
          impact: check.passed ? '仍需人工核对' : '高风险需修改',
        },
      ],
    };
  },
  execute: async (rawArgs) => {
    const args = rawArgs as {
      sku: string;
      asin?: string;
      currentTitle: string;
      newTitle: string;
      bulletPoints: string[];
      blockedBrands?: string[];
      rationale: string;
    };

    const check = runListingComplianceCheck(args);
    if (!check.passed) {
      throw new Error(`Listing 合规护栏拦截：${check.violations.join('；')}`);
    }

    const connector = await getAmazonConnector();
    const updated = await connector.updateListing({
      sku: args.sku,
      newTitle: args.newTitle,
      bulletPoints: args.bulletPoints,
    });
    const isDryRun = connector.mode === 'mock' || updated.dryRun === true;
    const resolvedAsin = updated.asin || args.asin?.trim() || undefined;
    const applied = isDryRun ? false : updated.applied === true;
    const finalStatus = isDryRun
      ? 'DRY_RUN_VALIDATED'
      : !applied
        ? updated.status || 'REJECTED_BY_SP_API'
        : updated.status || 'PATCHED_TO_SP_API';

    return {
      ...updated,
      asin: resolvedAsin,
      dryRun: isDryRun,
      applied,
      connectorMode: connector.mode,
      status: finalStatus,
      titleLength: check.titleLength,
      compliancePassed: true,
    };
  },
};
