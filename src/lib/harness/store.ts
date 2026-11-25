/**
 * SellBino 模拟亚马逊店铺业务数据源（确定性数据层）
 *
 * 结合简历《亚马逊电商 AI 运营中台》真实业务场景：
 * - 区分广告归因销售（Ad Sales）与总销售（Total Sales）
 * - 计算 ACOS、TACOS、ROAS、库存周转天数（Days of Supply）
 * - 支持经由 HITL 人工审批后，真实修改内存中的广告竞价与预算状态
 */

export interface AmazonSkuRecord {
  sku: string;
  asin: string;
  title: string;
  category: string;
  price: number;
  unitCost: number;
  fbaFee: number;
  /** 近 30 天总销量 */
  totalUnits30d: number;
  /** 近 30 天总销售额 ($) */
  totalSales30d: number;
  /** 近 30 天广告归因销售额 ($) */
  adSales30d: number;
  /** 近 30 天广告花费 ($) */
  adSpend30d: number;
  /** FBA 可售库存 */
  fbaStock: number;
  /** 在途库存 */
  inboundStock: number;
  /** 关联的 Sponsored Products 广告活动 */
  campaignId: string;
  campaignName: string;
  campaignStatus: 'enabled' | 'paused';
  currentBid: number;
  dailyBudget: number;
  targetAcos: number;
  /** 标记是否已录入真实采购/FBA成本（为 false 时不输出虚假的 100% 毛利率） */
  hasCostData?: boolean;
  /** 标记是否已同步真实广告报表（为 false 时不输出虚假的 $0 花费与 0x ROAS） */
  hasAdMetrics?: boolean;
  /** 近 30 天商品详情页访客数（来自 SP-API Sales & Traffic 报表） */
  sessions30d?: number;
  /** 近 30 天转化率 %（Unit Session Percentage） */
  conversionRate?: number;
}

const INITIAL_STORE_DATA: AmazonSkuRecord[] = [
  {
    sku: 'SB-ERG-MOUSE-01',
    asin: 'B09X7K2M4P',
    title: '无线人体工学垂直鼠标（静音充电款）',
    category: '3C 办公外设',
    price: 39.99,
    unitCost: 9.8,
    fbaFee: 6.45,
    totalUnits30d: 420,
    totalSales30d: 16795.8,
    adSales30d: 7240.0,
    adSpend30d: 3185.6, // ACOS = 44.0% (严重偏高! 目标 25%)
    fbaStock: 195,
    inboundStock: 600,
    campaignId: 'CMP-SP-8801',
    campaignName: 'SP_Auto_ErgonomicMouse_US',
    campaignStatus: 'enabled',
    currentBid: 1.85,
    dailyBudget: 120,
    targetAcos: 25,
  },
  {
    sku: 'SB-USB-HUB-02',
    asin: 'B0B4T9W1LQ',
    title: '11合1 雷电4 桌面扩展坞（铝合金属）',
    category: '3C 办公外设',
    price: 69.99,
    unitCost: 21.5,
    fbaFee: 8.2,
    totalUnits30d: 310,
    totalSales30d: 21696.9,
    adSales30d: 11280.0,
    adSpend30d: 2143.2, // ACOS = 19.0% (优秀，但库存告急!)
    fbaStock: 86,       // 日均 10.3 单，仅够卖 8.3 天！
    inboundStock: 0,    // 无在途库存！
    campaignId: 'CMP-SP-8802',
    campaignName: 'SP_Exact_ThunderboltHub_US',
    campaignStatus: 'enabled',
    currentBid: 2.1,
    dailyBudget: 95,
    targetAcos: 22,
  },
  {
    sku: 'SB-DESK-MAT-03',
    asin: 'B0C2N5R8VJ',
    title: '羊毛毡超大号防滑桌垫（深灰 90x40cm）',
    category: '桌面美学',
    price: 26.99,
    unitCost: 5.2,
    fbaFee: 5.8,
    totalUnits30d: 580,
    totalSales30d: 15654.2,
    adSales30d: 4980.0,
    adSpend30d: 1145.4, // ACOS = 23.0% (健康)
    fbaStock: 920,
    inboundStock: 300,
    campaignId: 'CMP-SP-8803',
    campaignName: 'SP_Broad_FeltDeskMat_US',
    campaignStatus: 'enabled',
    currentBid: 0.95,
    dailyBudget: 50,
    targetAcos: 24,
  },
];

// 使用 globalThis 保持 Next.js dev HMR 期间内存状态稳定
const globalForStore = globalThis as unknown as {
  sellbinoStore?: AmazonSkuRecord[];
};

function getStore(): AmazonSkuRecord[] {
  if (!globalForStore.sellbinoStore) {
    globalForStore.sellbinoStore = structuredClone(INITIAL_STORE_DATA);
  }
  return globalForStore.sellbinoStore;
}

/** 确定性指标计算：消除大模型算术幻觉（缺失成本或广告报表时返回 null，绝不伪造 0% 或 100%） */
export function computeSkuMetrics(item: AmazonSkuRecord) {
  const adSynced = item.hasAdMetrics !== false;
  const costAvailable =
    item.hasCostData !== false && (item.unitCost > 0 || item.fbaFee > 0);

  const acos = !adSynced
    ? null
    : item.adSales30d > 0
      ? Number(((item.adSpend30d / item.adSales30d) * 100).toFixed(1))
      : 0;
  const tacos = !adSynced
    ? null
    : item.totalSales30d > 0
      ? Number(((item.adSpend30d / item.totalSales30d) * 100).toFixed(1))
      : 0;
  const roas = !adSynced
    ? null
    : item.adSpend30d > 0
      ? Number((item.adSales30d / item.adSpend30d).toFixed(2))
      : 0;

  const dailyUnits = Number((item.totalUnits30d / 30).toFixed(1));
  const daysOfSupply = dailyUnits > 0 ? Number((item.fbaStock / dailyUnits).toFixed(1)) : 999;

  const grossMarginPerUnit =
    costAvailable && item.price > 0
      ? Number((item.price - item.unitCost - item.fbaFee).toFixed(2))
      : null;
  const grossMarginRate =
    grossMarginPerUnit !== null && item.price > 0
      ? Number(((grossMarginPerUnit / item.price) * 100).toFixed(1))
      : null;

  let healthStatus: 'healthy' | 'warning' | 'critical' = 'healthy';
  const issues: string[] = [];

  if (acos !== null && acos > item.targetAcos + 8) {
    healthStatus = 'critical';
    issues.push(`ACOS 严重超标 (${acos}% vs 目标 ${item.targetAcos}%)`);
  }
  if (daysOfSupply < 14) {
    healthStatus = 'critical';
    issues.push(`断货风险极高（仅剩 ${daysOfSupply} 天可售，在途 ${item.inboundStock} 件）`);
  } else if (daysOfSupply < 21) {
    if (healthStatus === 'healthy') healthStatus = 'warning';
    issues.push(`库存偏紧（剩余 ${daysOfSupply} 天可售）`);
  }

  return {
    ...item,
    acos,
    tacos,
    roas,
    dailyUnits,
    daysOfSupply,
    grossMarginPerUnit,
    grossMarginRate,
    healthStatus,
    issues,
  };
}

export function queryAllSkuMetrics(skuFilter?: string) {
  const list = getStore();
  const filtered = skuFilter
    ? list.filter(
        (s) =>
          s.sku.toLowerCase().includes(skuFilter.toLowerCase()) ||
          s.title.includes(skuFilter) ||
          s.campaignId.toLowerCase().includes(skuFilter.toLowerCase())
      )
    : list;

  return filtered.map(computeSkuMetrics);
}

/** 高危写操作：修改广告竞价与日预算（仅在 HITL 审批通过后由 Harness 执行） */
export function updateCampaignBid(params: {
  campaignId: string;
  newBid: number;
  newDailyBudget?: number;
}) {
  const list = getStore();
  const target = list.find((s) => s.campaignId === params.campaignId);
  if (!target) {
    throw new Error(`未找到广告活动 ${params.campaignId}`);
  }

  const before = {
    bid: target.currentBid,
    dailyBudget: target.dailyBudget,
  };

  target.currentBid = Number(params.newBid.toFixed(2));
  if (typeof params.newDailyBudget === 'number') {
    target.dailyBudget = Math.round(params.newDailyBudget);
  }

  return {
    campaignId: target.campaignId,
    campaignName: target.campaignName,
    sku: target.sku,
    before,
    after: {
      bid: target.currentBid,
      dailyBudget: target.dailyBudget,
    },
    updatedAt: new Date().toISOString(),
  };
}

/** 高危写操作：暂停广告活动（防止即将断货的 SKU 继续放量导致断货降权） */
export function pauseCampaign(params: { campaignId: string }) {
  const list = getStore();
  const target = list.find((s) => s.campaignId === params.campaignId);
  if (!target) {
    throw new Error(`未找到广告活动 ${params.campaignId}`);
  }
  const beforeStatus = target.campaignStatus;
  target.campaignStatus = 'paused';
  return {
    campaignId: target.campaignId,
    campaignName: target.campaignName,
    sku: target.sku,
    beforeStatus,
    afterStatus: target.campaignStatus,
    fbaStock: target.fbaStock,
    updatedAt: new Date().toISOString(),
  };
}

export function resetStoreData() {
  globalForStore.sellbinoStore = structuredClone(INITIAL_STORE_DATA);
}
