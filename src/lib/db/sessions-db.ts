import { getD1 } from './d1';

/**
 * 服务端 Cloudflare D1 多会话持久化仓库（按 user_id 隔离）
 */

export interface PersistedSession {
  id: string;
  title: string;
  modelId?: string;
  updatedAt: number;
  messages: unknown[];
  traces: unknown[];
  checkpoints: unknown[];
  artifact: unknown | null;
  pendingApprovalBatch?: unknown | null;
  totalTokens: number;
  /** 标记是否为工作区共享的主账号巡检早报（子账号可查看、不可篡改或删除） */
  isSharedPatrol?: boolean;
}

export async function listSessionsFromDb(
  userId: string,
  workspaceUserId?: string,
  canApproveActions = true
): Promise<PersistedSession[]> {
  const db = await getD1();
  const isSubAccount = Boolean(workspaceUserId && workspaceUserId !== userId);

  const { results } = isSubAccount
    ? await db
        .prepare(
          `SELECT user_id, payload_json FROM sessions
           WHERE user_id = ? OR (user_id = ? AND id LIKE 'patrol-%')
           ORDER BY updated_at DESC LIMIT 30`
        )
        .bind(userId, workspaceUserId)
        .all<{ user_id: string; payload_json: string }>()
    : await db
        .prepare(
          'SELECT user_id, payload_json FROM sessions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 30'
        )
        .bind(userId)
        .all<{ user_id: string; payload_json: string }>();

  return (results ?? [])
    .map((row) => {
      try {
        const parsed = JSON.parse(row.payload_json) as PersistedSession;
        const isShared = row.user_id !== userId;
        if (!isShared) return parsed;
        return {
          ...parsed,
          isSharedPatrol: true,
          // 仅查看权限子账号严禁下发待审批队列，彻底防越权
          pendingApprovalBatch: canApproveActions ? parsed.pendingApprovalBatch : null,
        };
      } catch {
        return null;
      }
    })
    .filter((item): item is PersistedSession => item !== null);
}

export async function upsertSessionToDb(userId: string, session: PersistedSession): Promise<void> {
  const db = await getD1();
  // 防止跨用户覆盖同 ID 会话
  const existing = await db
    .prepare('SELECT user_id FROM sessions WHERE id = ?')
    .bind(session.id)
    .first<{ user_id?: string }>();
  if (existing && existing.user_id !== userId) {
    return;
  }

  await db
    .prepare(
      `INSERT INTO sessions (id, user_id, title, updated_at, payload_json)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         updated_at = excluded.updated_at,
         payload_json = excluded.payload_json`
    )
    .bind(session.id, userId, session.title, session.updatedAt, JSON.stringify(session))
    .run();
}

export async function deleteSessionFromDb(userId: string, id: string): Promise<void> {
  const db = await getD1();
  await db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').bind(id, userId).run();
}
