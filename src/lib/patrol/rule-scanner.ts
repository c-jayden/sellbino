import { getAmazonConnector } from '@/lib/amazon';
import type { UserRole } from '@/lib/db/auth-db';
import { computeSkuMetrics, SKU_LIFECYCLE_LABELS } from '@/lib/harness/store';
import type { PatrolAnomaly, PatrolRulesConfig, PatrolScanResult } from './types';

/**
 * 主动巡检第一阶段：确定性规则扫描器（零 Token 消耗）
 *
 * 设计理念（Hybrid Proactive Agent + 老运营护栏）：
 * 1. 先用纯代码规则扫描库存、ACOS、ROAS、烧钱搜索词，避免无异常时空烧 LLM Token。
 * 2. 引入「样本量守门」「生命周期分层」「真实保本 ACOS」「点击+花费双门槛否词」，消灭小样本与新品期误报。
 * 3. 只把仍有效的证据交给巡检早报，过期维度计入覆盖说明。
 */
export async function scanStoreAnomalies(params: {
  userId: string;
  role: UserRole;
  rules: PatrolRulesConfig;
}): Promise<PatrolScanResult> {
  const connector = await getAmazonConnector(params.userId, params.role);
  const { rules } = params;
  // 实店报表的金额沿用广告账户币种，当前连接器未提供币种代码。
  const currency = connector.mode === 'mock' ? '$' : '';
  const anomalies: PatrolAnomaly[] = [];

  const snapshot = await connector.fetchSkuSnapshot();
  const skus = snapshot.records.map(computeSkuMetrics);
  const coverageNotes = [...snapshot.inventoryNotes];
  if (!skus.length && !coverageNotes.length) coverageNotes.push('没有可检查的 SKU');
  if (snapshot.adsNote) coverageNotes.push(snapshot.adsNote);

  for (const sku of skus) {
    const stageLabel = SKU_LIFECYCLE_LABELS[sku.lifecycleStage];

    // 1. FBA 可售天数断货预警（尾货清仓期跳过断货报警）
    if (
      !snapshot.salesStale &&
      sku.lifecycleStage !== 'clearance' &&
      sku.dailyUnits > 0 &&
      sku.daysOfSupply < rules.minDaysOfSupply
    ) {
      const isCritical = sku.daysOfSupply <= Math.max(5, Math.floor(rules.minDaysOfSupply / 2));
      anomalies.push({
        id: `inv-${sku.sku}`,
        severity: isCritical ? 'critical' : 'warning',
        category: 'inventory',
        title: sku.fbaStock === 0 ? `已断货：${sku.sku}` : `断货风险：${sku.sku} 仅剩 ${sku.daysOfSupply} 天可售`,
        detail: `${sku.title}（${stageLabel}）当前 FBA 可售 ${sku.fbaStock} 件（在途 ${sku.inboundStock} 件），近 30 天售出 ${sku.totalUnits30d} 件，可售天数低于预警线 ${rules.minDaysOfSupply} 天。请核对补货计划和在途货件。`,
        sku: sku.sku,
        metricValue: `${sku.daysOfSupply} 天`,
        thresholdValue: `< ${rules.minDaysOfSupply} 天`,
      });
    }

    // 2. 广告 ACOS 与 ROAS 预警（样本量守门 + 生命周期分层 + 真实保本 ACOS 锚定）
    const hasAdData = !snapshot.adsStale && sku.hasAdMetrics !== false && sku.adSpend30d > 0;
    // 销量报表过期时不使用其派生的客单价和保本线，但仍可检查独立的新鲜广告数据。
    const breakeven = snapshot.salesStale ? null : sku.breakevenAcos;
    const minSpendGate = Math.max(
      rules.minAdSpendForAlert,
      snapshot.salesStale ? 0 : Number(((sku.price || 0) * 1.5).toFixed(2))
    );
    const hasEnoughSample =
      sku.adSpend30d >= minSpendGate || (sku.adClicks30d ?? 0) >= rules.minClicksForNegative;

    if (hasAdData && hasEnoughSample) {
      const acosPercent = sku.acos;
      const roas = sku.roas ?? 0;

      // 新品推广期大幅放宽 ACOS 报警线（默认 2.5 倍上限或至少 100%）；清仓期放宽至 1.8 倍
      const effectiveMaxAcos =
        sku.lifecycleStage === 'launch'
          ? Math.max(100, rules.maxAcosPercent * 2.5)
          : sku.lifecycleStage === 'clearance'
            ? Math.max(70, rules.maxAcosPercent * 1.8)
            : breakeven !== null && breakeven > 0
              ? Math.min(rules.maxAcosPercent, breakeven)
              : rules.maxAcosPercent;

      if (acosPercent === null || acosPercent > effectiveMaxAcos) {
        const isCritical =
          sku.lifecycleStage !== 'launch' &&
          (acosPercent === null || acosPercent >= effectiveMaxAcos * 1.4);
        const trendNote =
          sku.acos7d !== null ? `（近 7 天稳定窗口 ACOS ${sku.acos7d}%）` : '';
        const breakevenNote =
          breakeven !== null ? `，预估保本 ACOS ${breakeven}%` : '';

        anomalies.push({
          id: `acos-${sku.sku}`,
          severity: isCritical ? 'critical' : 'warning',
          category: 'acos',
          title:
            acosPercent === null
              ? `暂无归因销售：${sku.sku} 花费 ${currency}${sku.adSpend30d.toFixed(2)}`
              : `ACOS 超标：${sku.sku} 达 ${acosPercent}%（${stageLabel}）`,
          detail: `SKU ${sku.sku} 近 30 天广告总花费 ${currency}${sku.adSpend30d.toFixed(2)}，归因销售额 ${currency}${sku.adSales30d.toFixed(2)}${trendNote}${breakevenNote}。单个活动的表现需另行核对。`,
          sku: sku.sku,
          metricValue: acosPercent === null ? '无归因销售' : `${acosPercent}%`,
          thresholdValue: acosPercent === null ? '样本足够但暂无归因销售' : `> ${effectiveMaxAcos.toFixed(1)}%`,
        });
      } else if (sku.lifecycleStage === 'mature' && roas < rules.minRoas) {
        anomalies.push({
          id: `roas-${sku.sku}`,
          severity: 'warning',
          category: 'roas',
          title: `ROAS 偏低：${sku.sku} 仅 ${roas}x`,
          detail: `SKU ${sku.sku}（${stageLabel}）近 30 天广告投入产出比 ${roas}x，低于目标下限 ${rules.minRoas}x。`,
          sku: sku.sku,
          metricValue: `${roas}x`,
          thresholdValue: `< ${rules.minRoas}x`,
        });
      }
    }
  }

  // 3. 30 天广告烧钱搜索词预警（花费 + 点击量双门槛，防止高客单品少量点击误杀）
  try {
    const searchRes = await connector.fetchSearchTerms30d();
    if (searchRes.status !== 'ready' || !searchRes.report) {
      coverageNotes.push(searchRes.status === 'not_configured' ? '搜索词报表未连接' : '搜索词报表待同步');
    } else if (searchRes.isStale) {
      coverageNotes.push('搜索词报表已过期');
    } else if (searchRes.report.wastedTerms?.length) {
      const topWasted = searchRes.report.wastedTerms
        .filter(
          (t) =>
            t.orders === 0 && t.sales === 0 &&
            t.spend >= rules.minWastedTermSpend &&
            t.clicks >= rules.minClicksForNegative
        )
        .sort((a, b) => b.spend - a.spend)
        .slice(0, 5);

      for (const term of topWasted) {
        anomalies.push({
          id: `term-${term.campaignName}-${term.searchTerm}`,
          severity: term.spend >= rules.minWastedTermSpend * 2 ? 'critical' : 'warning',
          category: 'wasted_search_term',
          campaignId: term.campaignId,
          title: `搜索词「${term.searchTerm}」花费 ${currency}${term.spend.toFixed(2)}，暂未出单`,
          detail: `位于广告活动 ${term.campaignName}，近 30 天点击 ${term.clicks} 次、花费 ${currency}${term.spend.toFixed(2)}，0 订单。先核对搜索意图、商品相关性与归因窗口，再判断是否需要调整。`,
          metricValue: `${currency}${term.spend.toFixed(2)} / ${term.clicks} 点击`,
          thresholdValue: `>= ${currency}${rules.minWastedTermSpend} 且 >= ${rules.minClicksForNegative} 点击 0 单`,
        });
      }
    }
  } catch {
    coverageNotes.push('搜索词报表读取失败');
  }

  // 按严重程度排序：critical 优先
  anomalies.sort((a, b) => {
    if (a.severity === b.severity) return 0;
    return a.severity === 'critical' ? -1 : 1;
  });

  return {
    connectorMode: connector.mode,
    skuCount: skus.length,
    coverageNotes,
    anomalies,
    scannedAt: Date.now(),
  };
}
