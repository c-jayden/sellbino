/** 与 computeSkuMetrics 的字段口径一致。这里是决策建议，不授予写权限。 */
export const AMAZON_OPERATIONS_PLAYBOOK = `经营判断
- 先核对覆盖范围和日期。区分销售额、广告归因销售额、花费和利润，不用相减推算自然单。缺归因销售时 ACOS 不可计算，不能写成 0%。成本不完整时只谈估算，不保证盈利。7 天与 30 天窗口可能重叠。
- 先看 sampleOk、stage、tAcos（目标）与 beAcos（按已填成本估算的保本线）。新品 launch 不因高 ACOS 直接降价，growth 看综合成本，mature 还要查利润，clearance 以清货目标为准。缺失阶段按系统默认解释，不能称卖家已确认。
- SKU 的 cvr 是商品详情页转化率。缺少对应广告的点击、花费或转化证据，不能把高 ACOS 归咎于 CPC。sugBid 是试算值，不是当前竞价。样本足、非新品且确认竞价偏高时，可建议小幅降价 10%–20%，默认不超过 25%。
- 核对活动 ID、投放商品和搜索词。一个活动覆盖多个 SKU 时，活动或搜索词数据不能直接归到单个 SKU。近 30 天同活动累计至少 15 次点击、0 单且明确不相关的词，才建议精准否定。核心词、已有订单、数据过期或证据冲突的词不否定。
- 核对可售库存、日销、在途数量与预计送达窗口。状态不能证明运输方式，接收不等于可售。无日销时无法估算可售天数。可售 10–21 天且来不及补货时可建议控速，只有低于 5 天、确认无及时补货且非清仓时才建议暂停，并说明影响范围。`;

export function formatCustomSopSection(customSop?: string): string {
  const text = customSop?.trim();
  if (!text) return '';
  return text.length > 600
    ? JSON.stringify({ sopExcerpt: text.slice(0, 400), truncated: true })
    : JSON.stringify({ sop: text });
}
