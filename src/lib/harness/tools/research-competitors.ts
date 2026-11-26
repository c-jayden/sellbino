import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import { RegisteredTool } from './types';

const STOP_WORDS = new Set([
  'for', 'and', 'with', 'the', 'of', 'in', 'to', 'a', 'an', 'pack', 'pcs', 'set', 'by', 'on',
]);

/**
 * 竞品词根洞察工具（只输出通用高频词根 + 必须避开的竞品品牌黑名单，严防侵权抄袭）
 */
export const researchCompetitorKeywordsTool: RegisteredTool = {
  name: 'research_competitor_keywords',
  description:
    '检索亚马逊类目排名前列的竞品标题，自动提炼通用高频搜索词根（供原创 Listing 参考）并提取必须严禁使用的竞品品牌名黑名单，防止商标侵权和照抄封店。',
  riskLevel: 'safe_read',
  parameters: z.object({
    keywords: z.string().describe('核心英文类目关键词，例如 ergonomic wireless mouse'),
    ownBrand: z.string().optional().describe('自有品牌名（用于从品牌黑名单中排除），例如 SellBino'),
  }),
  execute: async (rawArgs) => {
    const { keywords, ownBrand } = rawArgs as { keywords: string; ownBrand?: string };
    const connector = await getAmazonConnector();
    const competitors = await connector.searchCompetitors(keywords);

    const ownLower = (ownBrand ?? '').toLowerCase();
    const blockedBrands = Array.from(
      new Set(
        competitors
          .map((c) => c.brand.trim())
          .filter((b) => b && b.toLowerCase() !== 'unknown' && b.toLowerCase() !== ownLower)
      )
    );

    // 统计去除竞品品牌词和停用词后的通用高频词根
    const blockedLowerSet = new Set(blockedBrands.map((b) => b.toLowerCase()));
    const freq = new Map<string, number>();

    for (const c of competitors) {
      const tokens = c.title
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !blockedLowerSet.has(w));
      for (const t of tokens) {
        freq.set(t, (freq.get(t) ?? 0) + 1);
      }
    }

    const topKeywords = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 14)
      .map(([word, count]) => ({ word, count }));

    return {
      connectorMode: connector.mode,
      searchedKeywords: keywords,
      competitorSampleCount: competitors.length,
      topKeywords,
      blockedBrands,
      antiPlagiarismRule:
        '严禁照抄竞品整句标题或五点描述，严禁在文案中出现 blockedBrands 中的任何竞品品牌名；请基于 topKeywords 结合自有商品卖点 100% 原创撰写。',
    };
  },
};
