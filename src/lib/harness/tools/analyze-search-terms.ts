import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import { RegisteredTool } from './types';

export const analyzeSearchTermsTool: RegisteredTool = {
  name: 'analyze_search_terms',
  description:
    '分析亚马逊近 30 天广告搜索词报表（Search Term Report），精准定位「高花费但 0 出单的烧钱无效词」（建议否定）与「高转化出单核心词」（建议扩量）。重要：不传 campaignFilter 时已一次性完整返回全店 Top 烧钱 0 出单词与 Top 高转化词，只需调用 1 次即可，严禁拿到全量结果后再按单个关键词或活动拆分重复调用！',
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
    return {
      connectorMode: connector.mode,
      status: 'ready',
      window: `${r.startDate} ~ ${r.endDate}`,
      totalRows: r.totalRows,
      wastedSpendTop15: r.wastedTerms.slice(0, 15),
      topConvertingTop15: r.topConvertingTerms.slice(0, 15),
    };
  },
};
