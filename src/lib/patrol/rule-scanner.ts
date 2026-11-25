import { getAmazonConnector } from '@/lib/amazon';
import { UserRole } from '@/lib/db/auth-db';
import { PatrolAnomaly, PatrolRulesConfig, PatrolScanResult } from './types';

/**
 * 主动巡检第一阶段：确定性规则扫描器（零 Token 消耗）
 *
 * 设计理念（Hybrid Proactive Agent）：
 * 1. 先用纯代码规则扫描库存、ACOS、ROAS、烧钱搜索词，避免无异常时空烧 LLM Token。
 * 2. 只有扫出实质异常时，才唤醒 LLM Harness 引擎生成早报会话与 HITL 审批建议卡片。
 */
export async function scanStoreAnomalies(params: {
  userId: string;
  role: UserRole;
  rules: PatrolRulesConfig;
}): Promise<PatrolScanResult> {
  const connector = await getAmazonConnector(params.userId, params.role);
  const { rules } = params;
  const anomalies: PatrolAnomaly[] = [];

  const skus = await connector.fetchSkuRecords();

  for (const sku of skus) {
    // 1. FBA 可售天数断货预警
    const dailyUnits = sku.totalUnits30d / 30;
    const daysOfSupply = dailyUnits > 0 ? Math.round(sku.fbaStock / dailyUnits) : 999;

    if (dailyUnits > 0 && daysOfSupply < rules.minDaysOfSupply) {
      const isCritical = daysOfSupply <= Math.max(5, Math.floor(rules.minDaysOfSupply / 2));
      anomalies.push({
        id: `inv-${sku.sku}`,
        severity: isCritical ? 'critical' : 'warning',
        category: 'inventory',
        title: `断货风险：${sku.sku} 仅剩 ${daysOfSupply} 天可售`,
        detail: `${sku.title} 当前 FBA 可售 ${sku.fbaStock} 件（在途 ${sku.inboundStock} 件），近 30 天日均出单 ${dailyUnits.toFixed(1)} 件，低于预警线 ${rules.minDaysOfSupply} 天。`,
        sku: sku.sku,
        campaignId: sku.campaignId || undefined,
        metricValue: `${daysOfSupply} 天`,
        thresholdValue: `< ${rules.minDaysOfSupply} 天`,
      });
    }

    // 2. 广告 ACOS 与 ROAS 预警（仅在已有真实广告归因数据且存在广告花费时触发，避免同步未完成误报）
    const hasAdData = sku.hasAdMetrics !== false && sku.adSpend30d > 0;
    if (hasAdData) {
      const acosPercent =
        sku.adSales30d > 0 ? Number(((sku.adSpend30d / sku.adSales30d) * 100).toFixed(1)) : 999;
      const roas = sku.adSpend30d > 0 ? Number((sku.adSales30d / sku.adSpend30d).toFixed(2)) : 0;

      if (acosPercent > rules.maxAcosPercent) {
        const isCritical = acosPercent >= rules.maxAcosPercent * 1.4 || sku.adSales30d === 0;
        anomalies.push({
          id: `acos-${sku.sku}`,
          severity: isCritical ? 'critical' : 'warning',
          category: 'acos',
          title:
            sku.adSales30d === 0
              ? `零转化广告：${sku.sku} 花费 $${sku.adSpend30d.toFixed(1)} 无归因出单`
              : `ACOS 超标：${sku.sku} 达 ${acosPercent}%`,
          detail: `广告活动 ${sku.campaignName || sku.campaignId || '未命名'} 近 30 天广告花费 $${sku.adSpend30d.toFixed(2)}，广告销售 $${sku.adSales30d.toFixed(2)}，超过设定阈值 ${rules.maxAcosPercent}%。`,
          sku: sku.sku,
          campaignId: sku.campaignId || undefined,
          metricValue: sku.adSales30d === 0 ? '∞ (0 归因)' : `${acosPercent}%`,
          thresholdValue: `> ${rules.maxAcosPercent}%`,
        });
      } else if (roas < rules.minRoas) {
        anomalies.push({
          id: `roas-${sku.sku}`,
          severity: 'warning',
          category: 'roas',
          title: `ROAS 偏低：${sku.sku} 仅 ${roas}x`,
          detail: `广告活动 ${sku.campaignName || sku.campaignId || '未命名'} 近 30 天广告投入产出比 ${roas}x，低于目标下限 ${rules.minRoas}x。`,
          sku: sku.sku,
          campaignId: sku.campaignId || undefined,
          metricValue: `${roas}x`,
          thresholdValue: `< ${rules.minRoas}x`,
        });
      }
    }
  }

  // 3. 30 天广告烧钱搜索词预警
  try {
    const searchRes = await connector.fetchSearchTerms30d();
    if (searchRes.status === 'ready' && searchRes.report?.wastedTerms?.length) {
      const topWasted = searchRes.report.wastedTerms
        .filter((t) => t.spend >= rules.minWastedTermSpend && t.orders === 0)
        .sort((a, b) => b.spend - a.spend)
        .slice(0, 5);

      for (const term of topWasted) {
        anomalies.push({
          id: `term-${term.campaignName}-${term.searchTerm}`,
          severity: term.spend >= rules.minWastedTermSpend * 2 ? 'critical' : 'warning',
          category: 'wasted_search_term',
          title: `烧钱搜索词：「${term.searchTerm}」花费 $${term.spend.toFixed(2)} 零转化`,
          detail: `位于广告活动 ${term.campaignName}，近 30 天点击 ${term.clicks} 次、花费 $${term.spend.toFixed(2)}，0 订单，建议评估添加否定精准词。`,
          metricValue: `$${term.spend.toFixed(2)} / ${term.clicks} 点击`,
          thresholdValue: `>= $${rules.minWastedTermSpend} 且 0 单`,
        });
      }
    }
  } catch {
    // 搜索词报表未就绪时不阻塞其他维度巡检
  }

  // 按严重程度排序：critical 优先
  anomalies.sort((a, b) => {
    if (a.severity === b.severity) return 0;
    return a.severity === 'critical' ? -1 : 1;
  });

  return {
    connectorMode: connector.mode,
    skuCount: skus.length,
    anomalies,
    scannedAt: Date.now(),
  };
}
