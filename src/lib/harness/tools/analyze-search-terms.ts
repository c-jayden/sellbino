import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { RegisteredTool } from './types';

export const analyzeSearchTermsTool: RegisteredTool = {
  name: 'analyze_search_terms',
  description:
    '查看近 30 天搜索词高花费及出单样本。过滤会模糊匹配活动 ID、活动名或搜索词，须核对行内 ID、销量、订单与相关性。零销售额不等于零订单，榜单里没有不代表不存在。',
  riskLevel: 'safe_read',
  uiComponent: 'search_terms_analysis',
  parameters: z.object({
    campaignFilter: z
      .string()
      .optional()
      .describe('可选，按广告活动 ID、活动名或关键词过滤；留空返回全店 Top 烧钱词与高转化词'),
  }),
  execute: async (rawArgs) => {
    const { campaignFilter } = rawArgs as { campaignFilter?: string };
    const connector = await getAmazonConnector();
    const res = await connector.fetchSearchTerms30d(campaignFilter);

    if (res.status !== 'ready' || !res.report) {
      return {
        connectorMode: connector.mode,
        status: res.status,
        note:
          res.status === 'syncing'
            ? '近 30 天广告搜索词报表已加入后台定时同步队列，待定时任务拉取完成后即可秒级分析。'
            : '尚未配置 Amazon Ads API 凭证，无法获取搜索词报表。',
      };
    }

    const r = res.report;
    const isFilteredEmpty =
      Boolean(campaignFilter) &&
      r.wastedTerms.length === 0 &&
      r.topConvertingTerms.length === 0 &&
      r.allTopSpendTerms.length === 0;

    let availableCampaigns: string[] | undefined;
    if (isFilteredEmpty) {
      const fullRes = await connector.fetchSearchTerms30d();
      if (fullRes.status === 'ready' && fullRes.report) {
        availableCampaigns = Array.from(
          new Set(
            [
              ...fullRes.report.allTopSpendTerms,
              ...fullRes.report.wastedTerms,
              ...fullRes.report.topConvertingTerms,
            ]
              .map((row) => row.campaignName)
              .filter(Boolean)
          )
        ).slice(0, 20);
      }
    }

    return {
      connectorMode: connector.mode,
      status: 'ready',
      isStale: res.isStale,
      window: `${r.startDate} ~ ${r.endDate}`,
      totalRows: r.totalRows,
      filteredBy: campaignFilter || undefined,
      wastedSpendTop15: r.wastedTerms.slice(0, 15),
      topConvertingTop15: r.topConvertingTerms.slice(0, 15),
      ...(campaignFilter
        ? { campaignTopSpendTerms: r.allTopSpendTerms.slice(0, 20) }
        : {}),
      ...(availableCampaigns ? { availableCampaigns } : {}),
    };
  },
};
