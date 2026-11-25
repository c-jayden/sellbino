import { NextRequest, NextResponse } from 'next/server';
import { setSessionCookie } from '@/lib/auth/session';
import {
  authenticateUser,
  checkLoginRateLimit,
  clearLoginFailures,
  createAuthSession,
  recordLoginFailure,
} from '@/lib/db/auth-db';

function getClientIp(req: NextRequest): string {
  const cfIp = req.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff) return xff;
  return 'local';
}

/** POST /api/auth/login — 用户名密码登录（带连续 5 次输错锁定 15 分钟防爆破保护） */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { username?: string; password?: string };
    const username = (body.username || '').trim();
    const password = body.password || '';
    const clientIp = getClientIp(req);

    const limit = await checkLoginRateLimit(clientIp, username);
    if (!limit.allowed) {
      return NextResponse.json(
        {
          ok: false,
          error: `密码连续错误次数过多，账号与当前 IP 已临时锁定，请 ${limit.retryAfterMinutes} 分钟后再试`,
        },
        { status: 429 }
      );
    }

    const user = await authenticateUser({ username, password });
    if (!user) {
      const fail = await recordLoginFailure(clientIp, username);
      if (fail.locked) {
        return NextResponse.json(
          {
            ok: false,
            error: `密码连续错误 5 次，已触发安全锁定，请 ${fail.lockMinutes} 分钟后再试`,
          },
          { status: 429 }
        );
      }
      const hint =
        fail.remainingAttempts <= 2
          ? `（还剩 ${fail.remainingAttempts} 次尝试机会）`
          : '';
      return NextResponse.json(
        { ok: false, error: `用户名或密码错误${hint}` },
        { status: 401 }
      );
    }

    await clearLoginFailures(clientIp, username);
    const token = await createAuthSession(user.id);
    const res = NextResponse.json({ ok: true, user });
    setSessionCookie(res, token, req);
    return res;
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '登录失败' },
      { status: 500 }
    );
  }
}
