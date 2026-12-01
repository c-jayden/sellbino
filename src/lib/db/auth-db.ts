import crypto from 'node:crypto';
import { DEMO_USER_ID, getAuthDb, toAuthUser } from './auth/connection';
import { assertStrongPassword, hashPassword, verifyPassword } from './auth/password';
import type { AuthUser, UserRole } from './auth/types';

/**
 * Facade Re-exports（保持外部 @/lib/db/auth-db 导入零破坏）
 */
export type { AuthUser, TeamMemberSummary, UserRole } from './auth/types';
export { assertStrongPassword, generateTempPassword } from './auth/password';
export {
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
} from './auth/rate-limit';
export {
  createSubAccount,
  deleteSubAccount,
  listSubAccounts,
  resetSubAccountPassword,
  updateSubAccount,
} from './auth/team-repo';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天

/** 读取环境变量中的注册用户上限（默认 1，不含内置 demo 演示账号与子账号；设为 0 表示完全关闭注册） */
export function getMaxRegisteredUsers(): number {
  const raw = process.env.MAX_REGISTERED_USERS;
  if (raw === undefined || raw.trim() === '') return 1;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 1;
  return Math.floor(parsed);
}

/** 仅统计自主注册的主账号数量（不含内置 demo 账号及主账号创建的团队子账号） */
export async function countRegisteredUsers(): Promise<number> {
  const db = await getAuthDb();
  const row = await db
    .prepare("SELECT COUNT(*) as c FROM users WHERE role != 'demo' AND parent_user_id IS NULL")
    .first<{ c?: number }>();
  return Number(row?.c ?? 0);
}

export async function canRegisterMoreUsers(): Promise<boolean> {
  return (await countRegisteredUsers()) < getMaxRegisteredUsers();
}

/** 注册自主主账号：校验配额、用户名格式/保留字与密码强度后以加盐哈希入库 */
export async function registerUser(params: {
  username: string;
  password: string;
  displayName?: string;
}): Promise<AuthUser> {
  if (!(await canRegisterMoreUsers())) {
    throw new Error('当前实例注册用户数已达上限，暂不开放新账号注册（可体验演示账号）');
  }

  const username = params.username.trim().toLowerCase();
  const displayName = (params.displayName?.trim() || params.username.trim()).slice(0, 32);

  if (!/^[a-z0-9_-]{3,24}$/.test(username)) {
    throw new Error('用户名需为 3~24 位字母、数字、下划线或连字符');
  }
  if (username === 'demo') {
    throw new Error('demo 为系统保留演示账号，请更换其他用户名');
  }
  assertStrongPassword(params.password, '密码');

  const db = await getAuthDb();
  const dup = await db
    .prepare('SELECT id FROM users WHERE username = ?')
    .bind(username)
    .first<{ id?: string }>();

  if (dup) {
    throw new Error('该用户名已被注册，请直接登录或更换用户名');
  }

  const id = `user-${crypto.randomUUID()}`;
  const passwordHash = hashPassword(params.password);
  await db
    .prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, parent_user_id, created_at)
       VALUES (?, ?, ?, ?, 'user', NULL, ?)`
    )
    .bind(id, username, displayName, passwordHash, Date.now())
    .run();

  return toAuthUser({
    id,
    username,
    display_name: displayName,
    role: 'user',
    parent_user_id: null,
  });
}

/** 校验用户名与密码并刷新最近登录时间，失败统一返回 null 避免暴露账号是否存在 */
export async function authenticateUser(params: {
  username: string;
  password: string;
}): Promise<AuthUser | null> {
  const username = params.username.trim().toLowerCase();
  if (!username || !params.password) return null;

  const db = await getAuthDb();
  const row = await db
    .prepare(
      'SELECT id, username, display_name, password_hash, role, parent_user_id, must_change_password, can_approve_actions FROM users WHERE username = ?'
    )
    .bind(username)
    .first<{
      id: string;
      username: string;
      display_name: string;
      password_hash: string;
      role: UserRole;
      parent_user_id: string | null;
      must_change_password: number;
      can_approve_actions: number;
    }>();

  if (!row) return null;
  if (!verifyPassword(params.password, row.password_hash)) return null;

  await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(Date.now(), row.id).run();
  return toAuthUser(row);
}

export async function getDemoUser(): Promise<AuthUser> {
  const db = await getAuthDb();
  const row = await db
    .prepare(
      'SELECT id, username, display_name, role, parent_user_id, must_change_password, can_approve_actions FROM users WHERE id = ?'
    )
    .bind(DEMO_USER_ID)
    .first<{
      id: string;
      username: string;
      display_name: string;
      role: UserRole;
      parent_user_id: string | null;
      must_change_password: number;
      can_approve_actions: number;
    }>();
  if (!row) {
    throw new Error('演示账号未初始化');
  }
  return toAuthUser(row);
}

/** 服务端内部按 userId 获取完整用户对象（用于定时巡检等后台任务上下文） */
export async function getAuthUserById(userId: string): Promise<AuthUser | null> {
  if (!userId) return null;
  const db = await getAuthDb();
  const row = await db
    .prepare(
      'SELECT id, username, display_name, role, parent_user_id, must_change_password, can_approve_actions FROM users WHERE id = ?'
    )
    .bind(userId)
    .first<{
      id: string;
      username: string;
      display_name: string;
      role: UserRole;
      parent_user_id: string | null;
      must_change_password: number;
      can_approve_actions: number;
    }>();
  return row ? toAuthUser(row) : null;
}

export async function createAuthSession(userId: string): Promise<string> {
  const db = await getAuthDb();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  await db
    .prepare('INSERT INTO auth_sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(token, userId, now + SESSION_TTL_MS, now)
    .run();
  return token;
}

export async function getUserBySessionToken(token: string): Promise<AuthUser | null> {
  if (!token) return null;
  const db = await getAuthDb();
  const row = await db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.parent_user_id, u.must_change_password, u.can_approve_actions, s.expires_at
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .bind(token)
    .first<{
      id: string;
      username: string;
      display_name: string;
      role: UserRole;
      parent_user_id: string | null;
      must_change_password: number;
      can_approve_actions: number;
      expires_at: number;
    }>();

  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await db.prepare('DELETE FROM auth_sessions WHERE token = ?').bind(token).run();
    return null;
  }
  return toAuthUser(row);
}

export async function deleteAuthSession(token: string): Promise<void> {
  if (!token) return;
  const db = await getAuthDb();
  await db.prepare('DELETE FROM auth_sessions WHERE token = ?').bind(token).run();
}

/** 修改密码后吊销该用户在其他设备上的旧登录态（保留当前会话 token） */
export async function revokeOtherAuthSessions(userId: string, keepToken?: string): Promise<void> {
  const db = await getAuthDb();
  if (keepToken) {
    await db
      .prepare('DELETE FROM auth_sessions WHERE user_id = ? AND token != ?')
      .bind(userId, keepToken)
      .run();
  } else {
    await db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(userId).run();
  }
}

/** 用户修改自身密码（首次登录强制改密或常规改密） */
export async function changeOwnPassword(
  userId: string,
  params: { newPassword: string; currentPassword?: string }
): Promise<AuthUser> {
  assertStrongPassword(params.newPassword, '新密码');
  const db = await getAuthDb();
  const row = await db
    .prepare(
      'SELECT id, username, display_name, password_hash, role, parent_user_id, must_change_password, can_approve_actions FROM users WHERE id = ?'
    )
    .bind(userId)
    .first<{
      id: string;
      username: string;
      display_name: string;
      password_hash: string;
      role: UserRole;
      parent_user_id: string | null;
      must_change_password: number;
      can_approve_actions: number;
    }>();

  if (!row || row.role === 'demo') {
    throw new Error('该账号不支持修改密码');
  }

  if (!row.must_change_password) {
    if (!params.currentPassword || !verifyPassword(params.currentPassword, row.password_hash)) {
      throw new Error('当前密码不正确');
    }
  } else if (verifyPassword(params.newPassword, row.password_hash)) {
    throw new Error('新密码不能与系统生成的初始密码相同，请设置一个新的密码');
  }

  await db
    .prepare(
      'UPDATE users SET password_hash = ?, must_change_password = 0, temp_password = NULL WHERE id = ?'
    )
    .bind(hashPassword(params.newPassword), userId)
    .run();

  return toAuthUser({ ...row, must_change_password: 0 });
}

/** 个人账户更新：主账号可修改用户名/显示名称/密码；子账号仅可修改显示名称与密码 */
export async function updateOwnAccount(
  userId: string,
  params: {
    username?: string;
    displayName?: string;
    currentPassword?: string;
    newPassword?: string;
  }
): Promise<AuthUser> {
  const db = await getAuthDb();
  const row = await db
    .prepare(
      'SELECT id, username, display_name, password_hash, role, parent_user_id, must_change_password, can_approve_actions FROM users WHERE id = ?'
    )
    .bind(userId)
    .first<{
      id: string;
      username: string;
      display_name: string;
      password_hash: string;
      role: UserRole;
      parent_user_id: string | null;
      must_change_password: number;
      can_approve_actions: number;
    }>();

  if (!row || row.role === 'demo') {
    throw new Error('演示账号不支持修改个人账户信息');
  }

  const isOwner = !row.parent_user_id;
  let nextUsername = row.username;
  let nextDisplayName = row.display_name;
  let nextPasswordHash = row.password_hash;
  let nextMustChange = row.must_change_password;

  if (params.username !== undefined) {
    const candidate = params.username.trim().toLowerCase();
    if (candidate !== row.username) {
      if (!isOwner) {
        throw new Error('子账号的用户名仅允许主账号在团队管理中修改');
      }
      if (!/^[a-z0-9_-]{3,24}$/.test(candidate)) {
        throw new Error('用户名需为 3~24 位字母、数字、下划线或连字符');
      }
      if (candidate === 'demo') {
        throw new Error('demo 为系统保留演示账号，请更换其他用户名');
      }
      const dup = await db
        .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
        .bind(candidate, userId)
        .first<{ id?: string }>();
      if (dup) {
        throw new Error('该用户名已被占用，请更换其他用户名');
      }
      nextUsername = candidate;
    }
  }

  if (params.displayName !== undefined) {
    const trimmed = params.displayName.trim().slice(0, 32);
    if (trimmed) nextDisplayName = trimmed;
  }

  if (params.newPassword !== undefined && params.newPassword.length > 0) {
    assertStrongPassword(params.newPassword, '新密码');
    if (!params.currentPassword || !verifyPassword(params.currentPassword, row.password_hash)) {
      throw new Error('当前密码不正确');
    }
    nextPasswordHash = hashPassword(params.newPassword);
    nextMustChange = 0;
  }

  await db
    .prepare(
      `UPDATE users
       SET username = ?, display_name = ?, password_hash = ?, must_change_password = ?,
           temp_password = CASE WHEN ? = 0 THEN NULL ELSE temp_password END
       WHERE id = ?`
    )
    .bind(nextUsername, nextDisplayName, nextPasswordHash, nextMustChange, nextMustChange, userId)
    .run();

  return toAuthUser({
    id: row.id,
    username: nextUsername,
    display_name: nextDisplayName,
    role: row.role,
    parent_user_id: row.parent_user_id,
    must_change_password: nextMustChange,
    can_approve_actions: row.can_approve_actions,
  });
}
