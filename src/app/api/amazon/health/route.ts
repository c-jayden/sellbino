import { NextRequest, NextResponse } from 'next/server';
import { getAmazonConnector } from '@/lib/amazon';
import { requireOwnerAuth } from '@/lib/auth/session';
import { getEffectiveAmazonSettings } from '@/lib/db/amazon-settings-db';

/**
 * GET /api/amazon/health
 * 只读连通性探针：验证当前用户配置的 SP-API 与 Amazon Ads API 凭证是否连通（演示账号强制 403）
 */
export async function GET(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  const settings = await getEffectiveAmazonSettings(auth.user.id, auth.user.role);
  const connector = await getAmazonConnector(auth.user.id, auth.user.role);

  try {
    const records = await connector.fetchSkuRecords();
    return NextResponse.json({
      ok: true,
      mode: connector.mode,
      dryRun: settings.dryRun,
      region: settings.region,
      marketplaceId: settings.marketplaceId,
      skuCount: records.length,
      sampleSkus: records.slice(0, 5).map((r) => ({
        sku: r.sku,
        asin: r.asin,
        fbaStock: r.fbaStock,
        inboundStock: r.inboundStock,
        totalUnits30d: r.totalUnits30d,
        totalSales30d: r.totalSales30d,
        campaignId: r.campaignId,
        campaignStatus: r.campaignStatus,
        dailyBudget: r.dailyBudget,
      })),
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        mode: connector.mode,
        dryRun: settings.dryRun,
        error: err instanceof Error ? err.message : String(err),
      },
      { status: 500 }
    );
  }
}
