import { NextRequest, NextResponse } from 'next/server';
import {
  clearSessionCookie,
  getAuthUserFromRequest,
  SESSION_COOKIE_NAME,
} from '@/lib/auth/session';
import { canRegisterMoreUsers } from '@/lib/db/auth-db';

/** GET /api/auth/me — 获取当前登录用户信息及是否开放注册（严禁缓存，防止刷新回退旧演示态） */
export async function GET(req: NextRequest) {
  const hadCookie = Boolean(req.cookies.get(SESSION_COOKIE_NAME)?.value);
  const user = await getAuthUserFromRequest(req);
  const res = NextResponse.json(
    {
      ok: true,
      user,
      registrationOpen: await canRegisterMoreUsers(),
    },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      },
    }
  );
  if (hadCookie && !user) {
    clearSessionCookie(res, req);
  }
  return res;
}
