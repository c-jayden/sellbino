import { NextRequest, NextResponse } from 'next/server';
import { setSessionCookie } from '@/lib/auth/session';
import { canRegisterMoreUsers, createAuthSession, registerUser } from '@/lib/db/auth-db';

/** POST /api/auth/register — 注册新用户（受 MAX_REGISTERED_USERS 上限保护） */
export async function POST(req: NextRequest) {
  if (!(await canRegisterMoreUsers())) {
    return NextResponse.json(
      { ok: false, error: '当前实例注册用户数已达上限，暂不开放新账号注册（可体验演示账号）' },
      { status: 403 }
    );
  }

  try {
    const body = (await req.json()) as {
      username?: string;
      password?: string;
      displayName?: string;
    };
    const user = await registerUser({
      username: body.username || '',
      password: body.password || '',
      displayName: body.displayName,
    });
    const token = await createAuthSession(user.id);
    const res = NextResponse.json({ ok: true, user });
    setSessionCookie(res, token, req);
    return res;
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '注册失败' },
      { status: 400 }
    );
  }
}
