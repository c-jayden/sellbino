import { NextRequest, NextResponse } from 'next/server';
import { clearSessionCookie, SESSION_COOKIE_NAME } from '@/lib/auth/session';
import { deleteAuthSession } from '@/lib/db/auth-db';

/** POST /api/auth/logout — 退出登录并销毁服务端会话 */
export async function POST(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (token) {
    await deleteAuthSession(token);
  }
  const res = NextResponse.json({ ok: true });
  clearSessionCookie(res, req);
  return res;
}
