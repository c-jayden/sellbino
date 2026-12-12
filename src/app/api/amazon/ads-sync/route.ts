import { NextRequest, NextResponse } from 'next/server';
import { pollAdsSyncStatusForUser } from '@/lib/amazon';
import { requireAuth } from '@/lib/auth/session';

/**
 * GET /api/amazon/ads-sync
 * 无状态轮询当前用户的后台 Amazon Ads 30 天归因报表任务（基于 SQLite 持久化 reportId），
 * 报表完成后自动落库缓存，供前端自主 Agent 推送提醒消息。
 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  // 无站点标识的旧版监听无法确认归属，停止通知。
  const expectedScope = req.headers.get('X-SellBino-Report-Scope');
  if (auth.user.role === 'demo' || !expectedScope) {
    return NextResponse.json({ ok: true, status: 'idle' });
  }

  const state = await pollAdsSyncStatusForUser(auth.user.workspaceUserId, expectedScope);
  return NextResponse.json({ ok: true, ...state });
}
