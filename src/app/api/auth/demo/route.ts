import { NextRequest, NextResponse } from 'next/server';
import { setSessionCookie } from '@/lib/auth/session';
import { createAuthSession, getDemoUser } from '@/lib/db/auth-db';

/** POST /api/auth/demo — 一键登录受限演示账号（屏蔽设置与真实外部凭证） */
export async function POST(req: NextRequest) {
  try {
    const user = await getDemoUser();
    const token = await createAuthSession(user.id);
    const res = NextResponse.json({ ok: true, user });
    setSessionCookie(res, token, req);
    return res;
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '无法启动演示账号' },
      { status: 500 }
    );
  }
}
