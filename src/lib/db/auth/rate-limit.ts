import { getAuthDb } from './connection';

const MAX_LOGIN_FAILURES = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000; // 连续输错 5 次锁定 15 分钟

/** 检查登录防爆破锁定状态（同时按用户名与客户端 IP 双重防护） */
export async function checkLoginRateLimit(
  clientIp: string,
  username: string
): Promise<{ allowed: true } | { allowed: false; retryAfterMinutes: number }> {
  const db = await getAuthDb();
  const now = Date.now();
  const keys = [`user:${username.trim().toLowerCase()}`, `ip:${clientIp}`];

  for (const key of keys) {
    const row = await db
      .prepare('SELECT locked_until FROM login_attempts WHERE attempt_key = ?')
      .bind(key)
      .first<{ locked_until?: number }>();

    if (row?.locked_until && row.locked_until > now) {
      const mins = Math.max(1, Math.ceil((row.locked_until - now) / 60_000));
      return { allowed: false, retryAfterMinutes: mins };
    }
  }
  return { allowed: true };
}

/** 记录登录失败次数（达 5 次触发 15 分钟锁定），返回剩余可尝试次数 */
export async function recordLoginFailure(
  clientIp: string,
  username: string
): Promise<{
  locked: boolean;
  remainingAttempts: number;
  lockMinutes: number;
}> {
  const db = await getAuthDb();
  const now = Date.now();
  const keys = [`user:${username.trim().toLowerCase()}`, `ip:${clientIp}`];
  let maxFail = 0;

  for (const key of keys) {
    const row = await db
      .prepare('SELECT fail_count, locked_until FROM login_attempts WHERE attempt_key = ?')
      .bind(key)
      .first<{ fail_count?: number; locked_until?: number }>();

    const prevCount =
      row && (!row.locked_until || row.locked_until <= now)
        ? Number(row.fail_count ?? 0)
        : 0;
    const nextCount = prevCount + 1;
    const lockedUntil = nextCount >= MAX_LOGIN_FAILURES ? now + LOGIN_LOCK_MS : 0;
    maxFail = Math.max(maxFail, nextCount);

    await db
      .prepare(
        `INSERT INTO login_attempts (attempt_key, fail_count, locked_until, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(attempt_key) DO UPDATE SET
           fail_count = excluded.fail_count,
           locked_until = excluded.locked_until,
           updated_at = excluded.updated_at`
      )
      .bind(key, nextCount >= MAX_LOGIN_FAILURES ? 0 : nextCount, lockedUntil, now)
      .run();
  }

  return {
    locked: maxFail >= MAX_LOGIN_FAILURES,
    remainingAttempts: Math.max(0, MAX_LOGIN_FAILURES - maxFail),
    lockMinutes: Math.round(LOGIN_LOCK_MS / 60_000),
  };
}

/** 登录成功时清零失败计数 */
export async function clearLoginFailures(clientIp: string, username: string) {
  const db = await getAuthDb();
  await db
    .prepare('DELETE FROM login_attempts WHERE attempt_key IN (?, ?)')
    .bind(`user:${username.trim().toLowerCase()}`, `ip:${clientIp}`)
    .run();
}
