import type { D1Database } from '@cloudflare/workers-types';
import { getD1 } from '../d1';
import { hashPassword } from './password';
import type { AuthUser, UserAuthRow } from './types';

export const DEMO_USER_ID = 'user-demo';

let demoSeeded = false;

/** 获取 D1 数据库实例并确保内置 demo 演示账号存在 */
export async function getAuthDb(): Promise<D1Database> {
  const db = await getD1();
  if (!demoSeeded) {
    const existingDemo = await db
      .prepare('SELECT id FROM users WHERE id = ?')
      .bind(DEMO_USER_ID)
      .first<{ id?: string }>();

    if (!existingDemo) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, role, parent_user_id, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?)`
        )
        .bind(DEMO_USER_ID, 'demo', '演示账号', hashPassword('demo1234'), 'demo', Date.now())
        .run();
    }
    demoSeeded = true;
  }
  return db;
}

export function toAuthUser(row: UserAuthRow): AuthUser {
  const parentUserId = row.parent_user_id ?? null;
  const isOwner = row.role !== 'demo' && !parentUserId;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    parentUserId,
    workspaceUserId: parentUserId || row.id,
    isOwner,
    mustChangePassword: Boolean(row.must_change_password),
    canApproveActions: isOwner || row.role === 'demo' || Boolean(row.can_approve_actions),
  };
}
