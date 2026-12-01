import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from '@/lib/security/crypto';
import { getAuthDb } from './connection';
import { generateTempPassword, hashPassword } from './password';
import type { TeamMemberSummary, UserRole } from './types';

/** 列出主账号名下的所有团队子账号（含改密状态、权限、上次登录时间与待改密期的临时密码） */
export async function listSubAccounts(ownerId: string): Promise<TeamMemberSummary[]> {
  const db = await getAuthDb();
  const { results } = await db
    .prepare(
      `SELECT id, username, display_name, created_at, must_change_password, last_login_at, can_approve_actions, temp_password
       FROM users
       WHERE parent_user_id = ?
       ORDER BY created_at DESC`
    )
    .bind(ownerId)
    .all<{
      id: string;
      username: string;
      display_name: string;
      created_at: number;
      must_change_password: number;
      last_login_at: number | null;
      can_approve_actions: number;
      temp_password: string | null;
    }>();

  return (results ?? []).map((r) => ({
    id: r.id,
    username: r.username,
    displayName: r.display_name,
    createdAt: r.created_at,
    mustChangePassword: Boolean(r.must_change_password),
    lastLoginAt: r.last_login_at ?? null,
    canApproveActions: Boolean(r.can_approve_actions),
    tempPassword: r.must_change_password ? decryptSecret(r.temp_password) || null : null,
  }));
}

/** 由主账号创建团队子账号：自动生成随机初始密码并标记首次登录强制改密（默认仅查看权限） */
export async function createSubAccount(
  ownerId: string,
  params: { username: string; displayName?: string; canApproveActions?: boolean }
): Promise<{ member: TeamMemberSummary; tempPassword: string }> {
  const db = await getAuthDb();
  const owner = await db
    .prepare('SELECT id, role, parent_user_id FROM users WHERE id = ?')
    .bind(ownerId)
    .first<{ id?: string; role?: UserRole; parent_user_id?: string | null }>();

  if (!owner || owner.role === 'demo' || owner.parent_user_id) {
    throw new Error('仅主账号可创建团队子账号');
  }

  const username = params.username.trim().toLowerCase();
  const displayName = (params.displayName?.trim() || params.username.trim()).slice(0, 32);
  const canApprove = params.canApproveActions ? 1 : 0;

  if (!/^[a-z0-9_-]{3,24}$/.test(username)) {
    throw new Error('用户名需为 3~24 位字母、数字、下划线或连字符');
  }
  if (username === 'demo') {
    throw new Error('demo 为系统保留演示账号，请更换其他用户名');
  }

  const dup = await db
    .prepare('SELECT id FROM users WHERE username = ?')
    .bind(username)
    .first<{ id?: string }>();

  if (dup) {
    throw new Error('该用户名已存在，请更换其他用户名');
  }

  const id = `user-${crypto.randomUUID()}`;
  const createdAt = Date.now();
  const tempPassword = generateTempPassword(10);
  const passwordHash = hashPassword(tempPassword);
  const encryptedTemp = encryptSecret(tempPassword);

  await db
    .prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, parent_user_id, must_change_password, last_login_at, can_approve_actions, temp_password, created_at)
       VALUES (?, ?, ?, ?, 'user', ?, 1, NULL, ?, ?, ?)`
    )
    .bind(id, username, displayName, passwordHash, ownerId, canApprove, encryptedTemp, createdAt)
    .run();

  return {
    member: {
      id,
      username,
      displayName,
      createdAt,
      mustChangePassword: true,
      lastLoginAt: null,
      canApproveActions: Boolean(canApprove),
      tempPassword,
    },
    tempPassword,
  };
}

/** 主账号编辑团队子账号的用户名、显示名称与操作审批权限 */
export async function updateSubAccount(
  ownerId: string,
  memberId: string,
  params: { username?: string; displayName?: string; canApproveActions?: boolean }
): Promise<TeamMemberSummary> {
  const db = await getAuthDb();
  const row = await db
    .prepare(
      `SELECT id, username, display_name, created_at, must_change_password, last_login_at, can_approve_actions, temp_password
       FROM users
       WHERE id = ? AND parent_user_id = ?`
    )
    .bind(memberId, ownerId)
    .first<{
      id: string;
      username: string;
      display_name: string;
      created_at: number;
      must_change_password: number;
      last_login_at: number | null;
      can_approve_actions: number;
      temp_password: string | null;
    }>();

  if (!row) {
    throw new Error('未找到该团队子账号或无权操作');
  }

  let nextUsername = row.username;
  if (params.username !== undefined) {
    const candidate = params.username.trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,24}$/.test(candidate)) {
      throw new Error('用户名需为 3~24 位字母、数字、下划线或连字符');
    }
    if (candidate === 'demo') {
      throw new Error('demo 为系统保留演示账号，请更换其他用户名');
    }
    if (candidate !== row.username) {
      const dup = await db
        .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
        .bind(candidate, memberId)
        .first<{ id?: string }>();
      if (dup) {
        throw new Error('该用户名已被占用，请更换其他用户名');
      }
      nextUsername = candidate;
    }
  }

  const nextDisplayName =
    params.displayName !== undefined
      ? (params.displayName.trim() || nextUsername).slice(0, 32)
      : row.display_name;

  const nextCanApprove =
    params.canApproveActions !== undefined
      ? params.canApproveActions
        ? 1
        : 0
      : row.can_approve_actions;

  await db
    .prepare('UPDATE users SET username = ?, display_name = ?, can_approve_actions = ? WHERE id = ?')
    .bind(nextUsername, nextDisplayName, nextCanApprove, memberId)
    .run();

  return {
    id: row.id,
    username: nextUsername,
    displayName: nextDisplayName,
    createdAt: row.created_at,
    mustChangePassword: Boolean(row.must_change_password),
    lastLoginAt: row.last_login_at ?? null,
    canApproveActions: Boolean(nextCanApprove),
    tempPassword: row.must_change_password ? decryptSecret(row.temp_password) || null : null,
  };
}

/** 重置团队子账号密码：自动生成新随机密码、标记强制改密并强制其重新登录 */
export async function resetSubAccountPassword(
  ownerId: string,
  memberId: string
): Promise<{ tempPassword: string }> {
  const db = await getAuthDb();
  const member = await db
    .prepare('SELECT id FROM users WHERE id = ? AND parent_user_id = ?')
    .bind(memberId, ownerId)
    .first<{ id?: string }>();

  if (!member) {
    throw new Error('未找到该团队子账号或无权操作');
  }

  const tempPassword = generateTempPassword(10);
  await db
    .prepare(
      'UPDATE users SET password_hash = ?, must_change_password = 1, temp_password = ? WHERE id = ?'
    )
    .bind(hashPassword(tempPassword), encryptSecret(tempPassword), memberId)
    .run();
  await db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(memberId).run();
  return { tempPassword };
}

/** 删除团队子账号并清理其登录态与独立会话 */
export async function deleteSubAccount(ownerId: string, memberId: string): Promise<void> {
  const db = await getAuthDb();
  const member = await db
    .prepare('SELECT id FROM users WHERE id = ? AND parent_user_id = ?')
    .bind(memberId, ownerId)
    .first<{ id?: string }>();

  if (!member) {
    throw new Error('未找到该团队子账号或无权操作');
  }

  await db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(memberId).run();
  try {
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(memberId).run();
  } catch {
    // ignore
  }
  await db.prepare('DELETE FROM users WHERE id = ?').bind(memberId).run();
}
