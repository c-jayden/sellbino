import { NextRequest, NextResponse } from 'next/server';
import { requireApproverAuth } from '@/lib/auth/session';
import { getMaskedAmazonSettings, updateAmazonSettings } from '@/lib/db/amazon-settings-db';
import type { SkuStrategyProfile } from '@/lib/harness/store';

/**
 * GET /api/amazon/strategy
 * 最小权限读取当前工作区的运营策略（仅返回 skuProfiles 与 customSop，绝不包含任何 API 凭证）。
 * 允许主账号及「可审批」子账号访问；「仅查看」子账号与演示账号返回 403。
 */
export async function GET(req: NextRequest) {
  const auth = await requireApproverAuth(req);
  if (auth.error) return auth.error;

  try {
    const settings = await getMaskedAmazonSettings(auth.user.workspaceUserId);
    return NextResponse.json({
      ok: true,
      skuProfiles: settings.skuProfiles,
      customSop: settings.customSop,
      updatedAt: settings.updatedAt,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/amazon/strategy
 * 最小权限更新当前工作区的 SKU 生命周期/成本档案与店铺专属 SOP（严禁写入任何凭证或安全锁字段）。
 */
export async function PUT(req: NextRequest) {
  const auth = await requireApproverAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as {
      skuProfiles?: SkuStrategyProfile[];
      customSop?: string;
    };
    const updated = await updateAmazonSettings(auth.user.workspaceUserId, {
      ...(body.skuProfiles !== undefined ? { skuProfiles: body.skuProfiles } : {}),
      ...(body.customSop !== undefined ? { customSop: body.customSop } : {}),
    });

    return NextResponse.json({
      ok: true,
      skuProfiles: updated.skuProfiles,
      customSop: updated.customSop,
      updatedAt: updated.updatedAt,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
