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
    '检索亚马逊类目排名前列的竞品（含 BSR 畅销榜排名、标题与五点卖点），同时融合自家店铺近 30 天真实出单高转化搜索词，提炼通用高频词根、爆款核心卖点与必须避开的竞品品牌黑名单，防止商标侵权和照抄封店。',
  riskLevel: 'safe_read',
  parameters: z.object({
    keywords: z.string().describe('核心英文类目关键词，例如 ergonomic wireless mouse'),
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

    // 提取 BSR 排名最靠前的 4 个头部竞品核心卖点结构（去品牌、精简长度省 Token）
    const topCompetitorHighlights = competitors.slice(0, 4).map((c) => ({
      asin: c.asin,
      ...(c.bsrRank !== undefined ? { bsrRank: c.bsrRank, bsrCategory: c.bsrCategory } : {}),
      bullets: (c.bulletPoints ?? []).slice(0, 3),
    }));

    // 融合自家店铺近 30 天真实出单高转化词（真金白银验证过转化的黄金埋词）
    const ownStoreConvertingTerms =
      searchTermsRes.status === 'ready' && 'report' in searchTermsRes && searchTermsRes.report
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
      ownStoreConvertingTerms,
      topKeywords,
      topCompetitorHighlights,
      blockedBrands,
      antiPlagiarismRule:
        '严禁照抄竞品整句标题或五点描述，严禁在文案中出现 blockedBrands 中的任何竞品品牌名；优先把 ownStoreConvertingTerms 中自家已验证出单的高转化词自然埋入标题前 80 字符和五点开头，再结合 topKeywords 与头部卖点差异化 100% 原创撰写。',
    };
  },
};
