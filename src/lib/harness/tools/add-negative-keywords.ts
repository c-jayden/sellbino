import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { SearchTermRow } from '../../db/reports-cache-db';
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
    '向运营人员发起一条亚马逊 Sponsored Products 广告活动添加否定词的审批提案（用于封堵烧钱 0 出单的不相关废词）。先调用 analyze_search_terms 取得同一广告活动的有效搜索词报表。默认使用精准否定（NEGATIVE_EXACT），单次最多 20 个词；严禁将高相关核心大词或已有出单的词加入否定列表。不会直接生效，会在前端弹出审批卡片等待运营勾选确认。',
  riskLevel: 'require_approval',
  uiComponent: 'negative_keywords_receipt',
  parameters: z.object({
    campaignId: z.string().trim().min(1).describe('目标广告活动 ID'),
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
    reason: z.string().trim().min(1).describe('否定依据（如近 30 天点击数、花费及 0 出单表现）'),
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
          before: '未核对已有否定词',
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

export interface SearchTermEvidence {
  status: string;
  isStale?: boolean;
  wastedSpendTop15?: SearchTermRow[];
  topConvertingTop15?: SearchTermRow[];
  campaignTopSpendTerms?: SearchTermRow[];
}

/** 模糊检索会混入其他活动；合并同一轮不同查询的证据，避免晚到的部分结果掩盖已有订单。 */
export function negativeKeywordEvidence(
  args: Record<string, unknown>,
  reports: SearchTermEvidence[]
) {
  const fresh = reports.filter((r) => r.status === 'ready' && !r.isStale);
  if (!fresh.length) return '需先查询该活动的有效搜索词报表。';
  const rows = fresh.flatMap((r) => [
    ...(r.wastedSpendTop15 ?? []),
    ...(r.topConvertingTop15 ?? []),
    ...(r.campaignTopSpendTerms ?? []),
  ]).filter((row) => row.campaignId === args.campaignId);
  if (!rows.length) return '未取得该活动的搜索词数据，请按准确活动 ID 查询。';
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const term of args.keywords as string[]) {
    const key = normalize(term);
    const matches = rows.filter((row) => {
      const value = normalize(row.searchTerm);
      return value === key || (args.matchType === 'NEGATIVE_PHRASE' && (' ' + value + ' ').includes(' ' + key + ' '));
    });
    if (matches.some((row) => row.orders > 0 || row.sales > 0)) return '候选词命中已有订单或销售的搜索词，请先移除。';
    if (!matches.some((row) => row.clicks >= 15 && row.orders === 0 && row.sales === 0 && row.spend > 0)) {
      return '缺少同一活动下至少 15 次点击且零订单的有效证据，不能提交该词。';
    }
  }
}
