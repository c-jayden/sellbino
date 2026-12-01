import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { RegisteredTool } from './types';

/** 亚马逊 Listing 常见促销/夸大违禁词黑名单 */
const PROHIBITED_TERMS = [
  'best seller',
  'bestseller',
  '#1',
  'free shipping',
  '100% guarantee',
  'money back',
  'cheap',
  'cheapest',
  'hot sale',
  'promo',
  'fda approved',
];

/** Listing 上架前硬护栏校验：拦截超长标题/五点、亚马逊违禁促销词与竞品商标侵权词 */
function runListingComplianceCheck(params: {
  newTitle: string;
  bulletPoints: string[];
  blockedBrands?: string[];
}) {
  const violations: string[] = [];
  const fullTextLower = `${params.newTitle} ${params.bulletPoints.join(' ')}`.toLowerCase();

  if (params.newTitle.length > 200) {
    violations.push(`标题长度 ${params.newTitle.length} 字符，超出亚马逊 200 字符上限`);
  }

  params.bulletPoints.forEach((bp, idx) => {
    if (bp.length > 500) {
      violations.push(`五点描述第 ${idx + 1} 条长度为 ${bp.length} 字符，超出 500 字符上限`);
    }
  });

  for (const term of PROHIBITED_TERMS) {
    if (fullTextLower.includes(term)) {
      violations.push(`命中亚马逊违禁/夸大词："${term}"`);
    }
  }

  for (const brand of params.blockedBrands ?? []) {
    if (brand.length >= 2 && fullTextLower.includes(brand.toLowerCase())) {
      violations.push(`疑似包含竞品品牌商标词："${brand}"（高侵权封店风险）`);
    }
  }

  return {
    passed: violations.length === 0,
    titleLength: params.newTitle.length,
    violations,
  };
}

/**
 * 高危写工具：发起 Listing 优化审批提案（内置 200 字符 / 违禁词 / 防侵权品牌词三重硬护栏）
 */
export const proposeListingUpdateTool: RegisteredTool = {
  name: 'propose_listing_update',
  description:
    '向运营人员发起一条原创 Listing（标题 + 五点描述）优化审批提案。内置亚马逊 200 字符限制、违禁词与竞品商标侵权硬校验；不会直接发布，会在前端弹出 Diff 审批卡片供运营核对或编辑后再提交。',
  riskLevel: 'require_approval',
  uiComponent: 'listing_updated_receipt',
  parameters: z.object({
    sku: z.string().describe('目标商品 SKU'),
    asin: z.string().optional().describe('可选：目标商品 ASIN（已知时一并传入，便于后续归因复盘精准关联销量）'),
    currentTitle: z.string().describe('商品当前原标题'),
    newTitle: z.string().describe('优化后的原创英文标题（严格 ≤ 200 字符，不含促销违禁词和竞品品牌词）'),
    bulletPoints: z.array(z.string()).min(3).max(5).describe('优化后的 3~5 条原创英文五点描述'),
    blockedBrands: z.array(z.string()).optional().describe('从竞品调研拿到的禁用竞品品牌列表'),
    rationale: z.string().describe('本次优化的核心 SEO 思路与转化率提升点'),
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
          impact: 'SEO + 转化优化',
        },
        {
          field: '合规与防侵权护栏',
          before: '待校验',
          after: check.passed ? '通过（无违禁词/无竞品商标）' : `拦截警告：${check.violations.join('；')}`,
          impact: check.passed ? '合规绿灯' : '高风险需修改',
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
    const applied = isDryRun ? false : updated.applied !== false;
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
