import { NextRequest, NextResponse } from 'next/server';
import { requireOwnerAuth } from '@/lib/auth/session';
import { getWorkspaceUsageOverview, UsageRange } from '@/lib/db/usage-db';

/**
 * GET /api/usage?range=7d|30d|all
 * 获取当前主账号工作空间的本地隐私使用概览（仅主账号可访问，数据 100% 来自私有 D1）
 */
export async function GET(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  const rawRange = req.nextUrl.searchParams.get('range');
  const range: UsageRange = rawRange === '7d' || rawRange === 'all' ? rawRange : '30d';

  try {
    const overview = await getWorkspaceUsageOverview(auth.user.workspaceUserId, range);
    return NextResponse.json({ ok: true, overview });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '加载使用概览失败' },
      { status: 500 }
    );
  }
}
