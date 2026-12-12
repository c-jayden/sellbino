/** 分母缺失或为零时没有可比较的百分比。保留原始金额区分未同步、无花费和零归因。 */
export function adCostPercent(spend?: number | null, sales?: number | null): number | null {
  if (spend == null || sales == null || sales <= 0) return null;
  return Number(((spend / sales) * 100).toFixed(1));
}

export function formatAcos(
  value: number | null,
  spend?: number | null,
  adSales?: number | null
) {
  if (adSales === 0 && spend != null) return spend > 0 ? '无归因销售' : '无花费';
  return value == null ? '—' : `${value}%`;
}
