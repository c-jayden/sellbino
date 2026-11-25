import { NextRequest, NextResponse } from 'next/server';
import { requireNonDemoAuth, SESSION_COOKIE_NAME } from '@/lib/auth/session';
import { revokeOtherAuthSessions, updateOwnAccount } from '@/lib/db/auth-db';

/**
 * PATCH /api/auth/account
 * 个人账户设置：主账号可修改用户名、显示名称与密码；子账号仅可修改显示名称与密码
 */
export async function PATCH(req: NextRequest) {
  const auth = await requireNonDemoAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as {
      username?: string;
      displayName?: string;
      currentPassword?: string;
      newPassword?: string;
    };

    const user = await updateOwnAccount(auth.user.id, body);
    if (body.newPassword && body.newPassword.length > 0) {
      const currentToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
      await revokeOtherAuthSessions(auth.user.id, currentToken);
    }
    return NextResponse.json({ ok: true, user });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '更新个人账户失败' },
      { status: 400 }
    );
  }
}
