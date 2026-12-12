import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import { adCostPercent } from '../../amazon/ad-metrics';
import { computeSkuMetrics } from '../store';
import type { RegisteredTool } from './types';

export const diagnoseStoreMetricsTool: RegisteredTool = {
  name: 'diagnose_store_metrics',
  description:
    '查询亚马逊店铺 SKU 的确定性财务与广告归因指标（ACOS、TACOS、ROAS、毛利率、健康状态）。若首次未命中广告报表缓存，会自动在后台异步拉取近 30 天 Ads 归因报表而不阻塞本轮回复。',
  riskLevel: 'safe_read',
  uiComponent: 'metrics_dashboard',
  parameters: z.object({
    skuFilter: z.string().optional().describe('可选，按 SKU、商品标题或广告活动 ID 过滤'),
  }),
  execute: async (rawArgs) => {
    const { skuFilter } = rawArgs as { skuFilter?: string };
    const connector = await getAmazonConnector();
    const [snapshot, storeTotalSales30d, storeAdsSummary] = await Promise.all([
      connector.fetchSkuSnapshot(skuFilter),
      !skuFilter && connector.fetchStoreTotalSales30d
        ? connector.fetchStoreTotalSales30d()
        : Promise.resolve(null),
      connector.fetchStoreAdsSummary30d
        ? connector.fetchStoreAdsSummary30d()
        : Promise.resolve(null),
    ]);

    const metrics = snapshot.records.map(computeSkuMetrics);
    const coverageNotes = [...snapshot.inventoryNotes];
    if (snapshot.adsNote) coverageNotes.push(snapshot.adsNote);
    if (skuFilter && !metrics.length) coverageNotes.push('未找到匹配的 SKU');
    const sampleSales = metrics.reduce((acc, m) => acc + m.totalSales30d, 0);
    const totalSales = storeTotalSales30d ?? (metrics.length ? sampleSales : null);

    const adsSyncStatus: 'ready' | 'syncing' | 'not_configured' =
      connector.mode === 'mock'
        ? 'ready'
        : (storeAdsSummary?.status ?? 'not_configured');

    const adMetricsSynced = adsSyncStatus === 'ready';

    const missingAds = !adMetricsSynced ||
      (Boolean(skuFilter) && (!metrics.length || metrics.some((m) => m.hasAdMetrics === false)));
    const totalAdSpend = missingAds
      ? null
      : !skuFilter && storeAdsSummary?.totalAdSpend30d !== undefined
        ? storeAdsSummary.totalAdSpend30d
        : Number(metrics.reduce((acc, m) => acc + m.adSpend30d, 0).toFixed(2));

    const totalAdSales = missingAds
      ? null
      : !skuFilter && storeAdsSummary?.totalAdSales30d !== undefined
        ? storeAdsSummary.totalAdSales30d
        : Number(metrics.reduce((acc, m) => acc + m.adSales30d, 0).toFixed(2));

    const blendedAcos = adCostPercent(totalAdSpend, totalAdSales);
    const blendedTacos = adCostPercent(totalAdSpend, totalSales);
    const totalAdSpend7d =
      adMetricsSynced && !skuFilter ? (storeAdsSummary?.totalAdSpend7d ?? null) : null;
    const totalAdSales7d =
      adMetricsSynced && !skuFilter ? (storeAdsSummary?.totalAdSales7d ?? null) : null;
    const blendedAcos7d = adCostPercent(totalAdSpend7d, totalAdSales7d);

    return {
      connectorMode: connector.mode,
      adMetricsSynced,
      adsSyncStatus,
      reportScope: adsSyncStatus === 'syncing' ? storeAdsSummary?.reportScope : undefined,
      adsSyncNote:
        adsSyncStatus === 'syncing'
          ? '近 30 天亚马逊广告归因报表正在后台异步拉取（首次通常需要 1~3 分钟），请先基于已获取的销量与库存完成分析，并在结尾告知用户：广告数据同步完成后系统会自动发消息提醒。'
          : undefined,
      adsReportWindow:
        storeAdsSummary?.startDate && storeAdsSummary?.endDate
          ? `${storeAdsSummary.startDate} ~ ${storeAdsSummary.endDate}`
          : undefined,
      trend7dWindow: storeAdsSummary?.trend7dWindow,
      summary: {
        coverageNotes,
        skuCount: metrics.length,
        totalSales30d: totalSales === null ? null : Number(totalSales.toFixed(2)),
        totalAdSpend30d: totalAdSpend,
        totalAdSales30d: totalAdSales,
        totalAdSpend7d,
        totalAdSales7d,
        blendedAcos,
        blendedAcos7d,
        blendedTacos,
        criticalCount: metrics.filter((m) => m.healthStatus === 'critical').length,
      },
      items: metrics,
    };
  },
};
