import { AsyncLocalStorage } from 'node:async_hooks';
import { type NextRequest, NextResponse } from 'next/server';
import { type AuthUser, getUserBySessionToken } from '@/lib/db/auth-db';

export const SESSION_COOKIE_NAME = 'sellbino_sid';
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

/**
 * 请求级用户上下文（AsyncLocalStorage）
 * 让深层 Agent Tool（如 getAmazonConnector）在当前 SSE/API 请求内自动获取当前登录用户，
 * 实现严格的多租户凭证隔离，无需修改所有 Tool 函数签名。
 */
const requestUserStorage = new AsyncLocalStorage<AuthUser>();

export function runWithRequestUser<T>(user: AuthUser, fn: () => Promise<T>): Promise<T> {
  return requestUserStorage.run(user, fn);
}

export function getCurrentRequestUser(): AuthUser | null {
  return requestUserStorage.getStore() ?? null;
}

export async function getAuthUserFromRequest(req: NextRequest): Promise<AuthUser | null> {
  const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  return getUserBySessionToken(token);
}

function shouldUseSecureCookie(req?: NextRequest): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  if (!req) return false;
  const proto = req.headers.get('x-forwarded-proto')?.toLowerCase() ?? '';
  return proto.includes('https') || req.nextUrl.protocol === 'https:';
}

export function setSessionCookie(res: NextResponse, token: string, req?: NextRequest) {
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie(req),
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(res: NextResponse, req?: NextRequest) {
  res.cookies.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: shouldUseSecureCookie(req),
    path: '/',
    maxAge: 0,
  });
}

/** 校验已登录态（默认阻断未完成首次改密的账号，防止绕过前端直接调业务 API） */
export async function requireAuth(
  req: NextRequest,
  options?: { allowPendingPassword?: boolean }
): Promise<{ user: AuthUser; error?: never } | { user?: never; error: NextResponse }> {
  const user = await getAuthUserFromRequest(req);
  if (!user) {
    return {
      error: NextResponse.json({ ok: false, error: '请先登录后再继续操作' }, { status: 401 }),
    };
  }
  if (!options?.allowPendingPassword && user.mustChangePassword) {
    return {
      error: NextResponse.json(
        { ok: false, error: '首次登录请先修改初始密码后再继续使用' },
        { status: 403 }
      ),
    };
  }
  return { user };
}

/** 校验非演示账号（彻底屏蔽演示账号的所有设置读取与写入 API） */
export async function requireNonDemoAuth(
  req: NextRequest,
  options?: { allowPendingPassword?: boolean }
): Promise<{ user: AuthUser; error?: never } | { user?: never; error: NextResponse }> {
  const auth = await requireAuth(req, options);
  if (auth.error) return auth;
  if (auth.user.role === 'demo') {
    return {
      error: NextResponse.json(
        { ok: false, error: '演示账号为只读体验模式，不支持访问或修改模型与店铺设置' },
        { status: 403 }
      ),
    };
  }
  return auth;
}

/** 校验主账号权限（子账号仅共享主账号配置，不可查看/修改设置或管理团队） */
export async function requireOwnerAuth(
  req: NextRequest
): Promise<{ user: AuthUser; error?: never } | { user?: never; error: NextResponse }> {
  const auth = await requireNonDemoAuth(req);
  if (auth.error) return auth;
  if (!auth.user.isOwner) {
    return {
      error: NextResponse.json(
        { ok: false, error: '当前为团队子账号，仅主账号可修改模型、店铺授权或管理团队成员' },
        { status: 403 }
      ),
    };
  }
  return auth;
}

/** 校验可审批运营权限（主账号或具备审批权限的运营子账号，用于读写 SKU 成本档案与店铺 SOP） */
export async function requireApproverAuth(
  req: NextRequest
): Promise<{ user: AuthUser; error?: never } | { user?: never; error: NextResponse }> {
  const auth = await requireNonDemoAuth(req);
  if (auth.error) return auth;
  if (!auth.user.isOwner && !auth.user.canApproveActions) {
    return {
      error: NextResponse.json(
        { ok: false, error: '当前账号为仅查看权限，仅主账号或可审批运营账号可维护 SKU 成本与 SOP' },
        { status: 403 }
      ),
    };
  }
  return auth;
}
