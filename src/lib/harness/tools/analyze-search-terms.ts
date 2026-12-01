import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { RegisteredTool } from './types';

export const analyzeSearchTermsTool: RegisteredTool = {
  name: 'analyze_search_terms',
  description:
    '分析亚马逊近 30 天广告搜索词报表（Search Term Report），精准定位「高花费但 0 出单的烧钱无效词」（建议否定）与「高转化出单核心词」（建议扩量）。不传 campaignFilter 返回全店 Top 烧钱词与高转化词；当需要针对某个高 ACOS SKU 对应的具体广告活动下钻排查烧钱词时，可传入该活动名/活动 ID 作为 campaignFilter 精准过滤。',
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
