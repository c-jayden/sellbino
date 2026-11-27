import { NextRequest, NextResponse } from 'next/server';
import { getAmazonConnector } from '@/lib/amazon';
import { requireApproverAuth } from '@/lib/auth/session';
import type { AmazonSkuRecord, SkuLifecycleStage } from '@/lib/harness/store';

export interface StoreSkuSummary {
  sku: string;
  asin: string;
  title: string;
  price: number;
  fbaStock: number;
  inboundStock: number;
  totalUnits30d: number;
  /** 拉取时基于近 30 天销量、广告占比与库存自动推断的一次性推荐阶段 */
  suggestedStage: SkuLifecycleStage;
}

/** 根据近 30 天真实销量、广告依赖度与库存，给新拉取的 SKU 做一次初始阶段匹配 */
function inferInitialStage(r: AmazonSkuRecord): SkuLifecycleStage {
  const adRatio = r.totalSales30d > 0 ? r.adSales30d / r.totalSales30d : 0;

  // 0 在途、可售偏少且近 30 天无出单也无广告投入 → 大概率是待清理尾货
  if (r.inboundStock === 0 && r.totalUnits30d === 0 && r.adSpend30d === 0 && r.fbaStock > 0) {
    return 'clearance';
  }
  // 销量刚起步且广告投入明显 / 高度依赖广告出单 → 新品推广期
  if (r.totalUnits30d < 10 && (r.adSpend30d > 0 || adRatio >= 0.7)) {
    return 'launch';
  }
  // 有一定出单且广告占比偏高（45%~75%）→ 成长爬坡期
  if (r.totalUnits30d >= 10 && r.totalUnits30d < 40 && adRatio >= 0.45) {
    return 'growth';
  }
  return 'mature';
}

/**
 * GET /api/amazon/skus
 * 拉取当前店铺活跃 SKU 列表（已过滤无库存无在途的僵尸 SKU），
 * 按近 30 天销量降序排列（主力款排最前），并附带一次性初始阶段推荐。
 */
export async function GET(req: NextRequest) {
  const auth = await requireApproverAuth(req);
  if (auth.error) return auth.error;

  try {
    const connector = await getAmazonConnector(auth.user.workspaceUserId, auth.user.role);
    const records = await connector.fetchSkuRecords();
    const skus: StoreSkuSummary[] = records
      .filter((r) => r.fbaStock > 0 || r.inboundStock > 0 || r.totalUnits30d > 0)
      .sort((a, b) => {
        if (b.totalUnits30d !== a.totalUnits30d) return b.totalUnits30d - a.totalUnits30d;
        return b.fbaStock + b.inboundStock - (a.fbaStock + a.inboundStock);
      })
      .map((r) => ({
        sku: r.sku,
        asin: r.asin,
        title: r.title,
        price: r.price,
        fbaStock: r.fbaStock,
        inboundStock: r.inboundStock,
        totalUnits30d: r.totalUnits30d,
        suggestedStage: inferInitialStage(r),
      }));

    return NextResponse.json({
      ok: true,
      mode: connector.mode,
      skus,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
