import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { NegativeKeywordMatchType } from '../../amazon/types';
import type { RegisteredTool } from './types';

/**
 * 高危写工具：向指定广告活动批量添加否定词（Campaign-Level Negative Keywords）
 * - 固定绑定 riskLevel: 'require_approval'，强制经由 HITL 审批卡片审核，支持审批前剔除单个否词；
 * - 默认精准否定（NEGATIVE_EXACT），单次最多 20 词，防误杀核心出单词；
 * - 底层复用 Ads v3 HTTP 207 逐词回执与 dryRun 隔离，真实生效后自动进入决策台账与 T+10 观察。
 */
export const addNegativeKeywordsTool: RegisteredTool = {
  name: 'add_negative_keywords',
  description:
    '向运营人员发起一条亚马逊 Sponsored Products 广告活动添加否定词的审批提案（用于封堵烧钱 0 出单的不相关废词）。默认使用精准否定（NEGATIVE_EXACT），单次最多 20 个词；严禁将高相关核心大词或已有出单的词加入否定列表。不会直接生效，会在前端弹出审批卡片等待运营勾选确认。',
  riskLevel: 'require_approval',
  uiComponent: 'negative_keywords_receipt',
  parameters: z.object({
    campaignId: z.string().min(1).describe('目标广告活动 ID'),
    campaignName: z.string().optional().describe('目标广告活动名称（便于运营核对）'),
    matchType: z
      .enum(['NEGATIVE_EXACT', 'NEGATIVE_PHRASE'])
      .default('NEGATIVE_EXACT')
      .describe('否定匹配方式：优先 NEGATIVE_EXACT（精准否定），仅对明确无关词根使用 NEGATIVE_PHRASE'),
    keywords: z
      .array(z.string().trim().min(1).max(80))
      .min(1)
      .max(20)
      .describe('待添加的否定关键词列表（1~20 个，严禁放入已有出单的高转化词）'),
    reason: z.string().describe('否定依据（如近 30 天点击数、花费及 0 出单表现）'),
  }),
  buildApprovalPreview: (rawArgs) => {
    const args = rawArgs as {
      campaignId: string;
      campaignName?: string;
      matchType?: NegativeKeywordMatchType;
      keywords?: string[];
      reason?: string;
    };
    const matchType = args.matchType === 'NEGATIVE_PHRASE' ? 'NEGATIVE_PHRASE' : 'NEGATIVE_EXACT';
    const uniqueWords = Array.from(
      new Set((args.keywords ?? []).map((k) => k.trim()).filter(Boolean))
    );
    const campLabel = args.campaignName ? `${args.campaignName} (${args.campaignId})` : args.campaignId;
    const previewWords =
      uniqueWords.length > 5
        ? `${uniqueWords.slice(0, 5).join('、')} 等 ${uniqueWords.length} 个词`
        : uniqueWords.join('、') || '(空)';

    return {
      title: `审批高危操作：添加广告否定词 (${uniqueWords.length} 个)`,
      description: args.reason || '封堵高花费 0 出单搜索词，减少无效广告浪费。',
      diffPreview: [
        {
          field: '目标广告活动',
          before: campLabel,
          after: matchType === 'NEGATIVE_EXACT' ? '精准否定 (Exact)' : '词组否定 (Phrase)',
          impact:
            matchType === 'NEGATIVE_PHRASE'
              ? '⚠️ 词组否定影响范围较广，请确认不含核心出单词根'
              : '仅精确拦截所列搜索词，不误伤长尾词',
        },
        {
          field: '拟否定词清单',
          before: '当前未否定',
          after: previewWords,
          impact: '可在下方审批区取消勾选任意单个词后再批准',
        },
      ],
    };
  },
  execute: async (rawArgs) => {
    const args = rawArgs as {
      campaignId: string;
      campaignName?: string;
      matchType?: NegativeKeywordMatchType;
      keywords: string[];
      reason: string;
    };
    const matchType: NegativeKeywordMatchType =
      args.matchType === 'NEGATIVE_PHRASE' ? 'NEGATIVE_PHRASE' : 'NEGATIVE_EXACT';
    const connector = await getAmazonConnector();
    const res = await connector.addNegativeKeywords({
      campaignId: args.campaignId,
      campaignName: args.campaignName,
      keywords: args.keywords,
      matchType,
    });
    const isDryRun = connector.mode === 'mock' || res.dryRun === true;
    return {
      ...res,
      dryRun: isDryRun,
      applied: isDryRun ? false : res.applied,
      connectorMode: connector.mode,
      reason: args.reason,
      status: isDryRun ? 'DRY_RUN_VALIDATED' : res.status,
    };
  },
};
