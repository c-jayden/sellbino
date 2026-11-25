import { NextRequest, NextResponse } from 'next/server';
import { requireNonDemoAuth, SESSION_COOKIE_NAME } from '@/lib/auth/session';
import { changeOwnPassword, revokeOtherAuthSessions } from '@/lib/db/auth-db';

/**
 * POST /api/auth/change-password
 * 用户修改自身密码（用于子账号首次登录 / 被重置密码后的强制改密，也兼容常规改密）
 */
export async function POST(req: NextRequest) {
  const auth = await requireNonDemoAuth(req, { allowPendingPassword: true });
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as {
      newPassword?: string;
      currentPassword?: string;
    };

    const updatedUser = await changeOwnPassword(auth.user.id, {
      newPassword: body.newPassword ?? '',
      currentPassword: body.currentPassword,
    });

    const currentToken = req.cookies.get(SESSION_COOKIE_NAME)?.value;
    await revokeOtherAuthSessions(auth.user.id, currentToken);

    return NextResponse.json({ ok: true, user: updatedUser });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '修改密码失败' },
      { status: 400 }
    );
  }
}
