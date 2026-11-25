import { NextRequest, NextResponse } from 'next/server';
import { getAuthUserFromRequest } from '@/lib/auth/session';
import { canRegisterMoreUsers } from '@/lib/db/auth-db';

/** GET /api/auth/me — 获取当前登录用户信息及是否开放注册 */
export async function GET(req: NextRequest) {
  const user = await getAuthUserFromRequest(req);
  return NextResponse.json({
    ok: true,
    user,
    registrationOpen: await canRegisterMoreUsers(),
  });
}
