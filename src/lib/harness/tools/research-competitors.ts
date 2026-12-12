import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { RegisteredTool } from './types';

const STOP_WORDS = new Set([
  'for', 'and', 'with', 'the', 'of', 'in', 'to', 'a', 'an', 'pack', 'pcs', 'set', 'by', 'on',
]);

/**
 * 竞品词根洞察工具（只输出通用高频词根 + 必须避开的竞品品牌黑名单，严防侵权抄袭）
 */
export const researchCompetitorKeywordsTool: RegisteredTool = {
  name: 'research_competitor_keywords',
  description:
    '查询类目商品样本及其高频词、需避开的品牌，附全店广告出单词。缺失 BSR 或卖点时不可编造。竞品描述不能用来证明自家商品属性。',
  riskLevel: 'safe_read',
  parameters: z.object({
    keywords: z.string().trim().min(1).describe('核心英文类目关键词，例如 ergonomic wireless mouse'),
    ownBrand: z.string().optional().describe('自有品牌名（用于从品牌黑名单中排除），例如 SellBino'),
  }),
  execute: async (rawArgs) => {
    const { keywords, ownBrand } = rawArgs as { keywords: string; ownBrand?: string };
    const connector = await getAmazonConnector();
    const [competitors, searchTermsRes] = await Promise.all([
      connector.searchCompetitors(keywords),
      connector.fetchSearchTerms30d().catch(() => ({ status: 'not_configured' as const })),
    ]);

    const ownLower = (ownBrand ?? '').toLowerCase();
    const blockedBrands = Array.from(
      new Set(
        competitors
          .map((c) => c.brand.trim())
          .filter((b) => b && b.toLowerCase() !== 'unknown' && b.toLowerCase() !== ownLower)
      )
    );

    // 统计去除竞品品牌词和停用词后的通用高频词根（覆盖标题 + 五点）
    const blockedLowerSet = new Set(blockedBrands.map((b) => b.toLowerCase()));
    const freq = new Map<string, number>();

    for (const c of competitors) {
      const combined = [c.title, ...(c.bulletPoints ?? []).slice(0, 3)].join(' ');
      const tokens = combined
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
      .slice(0, 16)
      .map(([word, count]) => ({ word, count }));

    // 仅展示前四个样本，部分数据源不包含 BSR。
    const topCompetitorHighlights = competitors.slice(0, 4).map((c) => ({
      asin: c.asin,
      ...(c.bsrRank !== undefined ? { bsrRank: c.bsrRank, bsrCategory: c.bsrCategory } : {}),
      bullets: (c.bulletPoints ?? []).slice(0, 3),
    }));

    // 全店转化词只提供选词线索，不代表当前目标商品自身的转化。
    const searchTermsStale = 'isStale' in searchTermsRes && searchTermsRes.isStale === true;
    const ownStoreConvertingTerms =
      !searchTermsStale && searchTermsRes.status === 'ready' && 'report' in searchTermsRes && searchTermsRes.report
        ? searchTermsRes.report.topConvertingTerms.slice(0, 10).map((t) => ({
            term: t.searchTerm,
            orders: t.orders,
            acos: t.acos,
          }))
        : [];

    return {
      connectorMode: connector.mode,
      searchedKeywords: keywords,
      competitorSampleCount: competitors.length,
      blockedBrands,
      searchTermsStatus: searchTermsStale ? 'stale' : searchTermsRes.status,
      ownStoreConvertingTerms,
      topKeywords,
      topCompetitorHighlights,
    };
  },
};
