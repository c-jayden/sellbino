import { NextRequest, NextResponse } from 'next/server';
import { getAmazonConnector } from '@/lib/amazon';
import { requireOwnerAuth } from '@/lib/auth/session';

export interface StoreSkuSummary {
  sku: string;
  asin: string;
  title: string;
  price: number;
  fbaStock: number;
  inboundStock: number;
  totalUnits30d: number;
}

/**
 * GET /api/amazon/skus
 * 拉取当前店铺的活跃 SKU 列表（Live 模式走 SP-API，Mock 模式返回演示 SKU），
 * 供「运营策略与 SKU 成本档案」一键导入，免去手动输入 Seller SKU。
 */
export async function GET(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const connector = await getAmazonConnector(auth.user.workspaceUserId, auth.user.role);
    const records = await connector.fetchSkuRecords();
    const skus: StoreSkuSummary[] = records.map((r) => ({
      sku: r.sku,
      asin: r.asin,
      title: r.title,
      price: r.price,
      fbaStock: r.fbaStock,
      inboundStock: r.inboundStock,
      totalUnits30d: r.totalUnits30d,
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
