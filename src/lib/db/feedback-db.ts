import crypto from 'node:crypto';
import { getD1 } from './d1';

/**
 * 运营试点诊断反馈仓库（Cloudflare D1）
 * - 支持主账号及只读子账号对任意 AI 诊断 / 早检结论标注「准确 / 需修正 / 误报」并补充理由；
 * - 严格按 workspace_user_id + actor_user_id 隔离，主账号可在“使用概览”汇总试点命中率与误报原因。
 */

export type DiagnosticFeedbackRating = 'helpful' | 'needs_edit' | 'false_positive';

export interface DiagnosticFeedbackItem {
  id: string;
  workspaceUserId: string;
  actorUserId: string;
  sessionId: string;
  messageId: string;
  rating: DiagnosticFeedbackRating;
  note: string;
  messageExcerpt: string;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceFeedbackSummary {
  total: number;
  helpful: number;
  needsEdit: number;
  falsePositive: number;
  recentNotes: Array<{
    rating: DiagnosticFeedbackRating;
    note: string;
    messageExcerpt: string;
    actorName: string;
    updatedAt: number;
  }>;
}

/** 幂等保存运营对单条诊断结论的评价与理由（按工作区+操作人+消息唯一；仅改评分时不覆盖已有备注） */
export async function upsertDiagnosticFeedback(params: {
  workspaceUserId: string;
  actorUserId: string;
  sessionId: string;
  messageId: string;
  rating: DiagnosticFeedbackRating;
  note?: string;
  messageExcerpt?: string;
}): Promise<DiagnosticFeedbackItem> {
  const db = await getD1();
  const now = Date.now();
  const id = `fb-${crypto.randomUUID()}`;
  const cleanNote = (params.note ?? '').trim().slice(0, 400);
  const cleanExcerpt = (params.messageExcerpt ?? '').trim().replace(/\s+/g, ' ').slice(0, 140);

  await db
    .prepare(
      `INSERT INTO diagnostic_feedback
         (id, workspace_user_id, actor_user_id, session_id, message_id, rating, note, message_excerpt, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_user_id, actor_user_id, message_id) DO UPDATE SET
         rating = excluded.rating,
         note = CASE WHEN excluded.note <> '' OR ? = 1 THEN excluded.note ELSE diagnostic_feedback.note END,
         message_excerpt = CASE WHEN excluded.message_excerpt <> '' THEN excluded.message_excerpt ELSE diagnostic_feedback.message_excerpt END,
         session_id = CASE WHEN excluded.session_id <> '' THEN excluded.session_id ELSE diagnostic_feedback.session_id END,
         updated_at = excluded.updated_at`
    )
    .bind(
      id,
      params.workspaceUserId,
      params.actorUserId,
      params.sessionId,
      params.messageId,
      params.rating,
      cleanNote,
      cleanExcerpt,
      now,
      now,
      params.note !== undefined ? 1 : 0
    )
    .run();

  const row = await db
    .prepare(
      `SELECT id, workspace_user_id, actor_user_id, session_id, message_id, rating, note, message_excerpt, created_at, updated_at
       FROM diagnostic_feedback
       WHERE workspace_user_id = ? AND actor_user_id = ? AND message_id = ?
       LIMIT 1`
    )
    .bind(params.workspaceUserId, params.actorUserId, params.messageId)
    .first<{
      id: string;
      workspace_user_id: string;
      actor_user_id: string;
      session_id: string;
      message_id: string;
      rating: DiagnosticFeedbackRating;
      note: string;
      message_excerpt: string;
      created_at: number;
      updated_at: number;
    }>();

  return {
    id: row?.id ?? id,
    workspaceUserId: row?.workspace_user_id ?? params.workspaceUserId,
    actorUserId: row?.actor_user_id ?? params.actorUserId,
    sessionId: row?.session_id ?? params.sessionId,
    messageId: row?.message_id ?? params.messageId,
    rating: row?.rating ?? params.rating,
    note: row?.note ?? cleanNote,
    messageExcerpt: row?.message_excerpt ?? cleanExcerpt,
    createdAt: Number(row?.created_at ?? now),
    updatedAt: Number(row?.updated_at ?? now),
  };
}

/** 按会话加载当前操作人已标注的诊断反馈映射，用于刷新/切回会话时回显高亮态 */
export async function listSessionFeedback(
  workspaceUserId: string,
  actorUserId: string,
  sessionId: string
): Promise<Record<string, { rating: DiagnosticFeedbackRating; note: string }>> {
  const db = await getD1();
  const map: Record<string, { rating: DiagnosticFeedbackRating; note: string }> = {};
  try {
    const { results } = await db
      .prepare(
        `SELECT message_id, rating, note
         FROM diagnostic_feedback
         WHERE workspace_user_id = ? AND actor_user_id = ? AND session_id = ?
         ORDER BY updated_at DESC
         LIMIT 200`
      )
      .bind(workspaceUserId, actorUserId, sessionId)
      .all<{ message_id: string; rating: DiagnosticFeedbackRating; note: string }>();

    for (const row of results ?? []) {
      map[row.message_id] = { rating: row.rating, note: row.note ?? '' };
    }
  } catch {
    // 迁移未执行时静默降级
  }
  return map;
}

/** 汇总工作区指定时间窗内的试点采纳率、需修正/误报数及最近人工备注（供使用概览面板展示） */
export async function getWorkspaceFeedbackSummary(
  workspaceUserId: string,
  since: number
): Promise<WorkspaceFeedbackSummary> {
  const empty: WorkspaceFeedbackSummary = {
    total: 0,
    helpful: 0,
    needsEdit: 0,
    falsePositive: 0,
    recentNotes: [],
  };

  try {
    const db = await getD1();
    const { results } = await db
      .prepare(
        `SELECT f.rating, f.note, f.message_excerpt, f.updated_at, COALESCE(u.display_name, u.username, '运营成员') AS actor_name
         FROM diagnostic_feedback f
         LEFT JOIN users u ON u.id = f.actor_user_id
         WHERE f.workspace_user_id = ? AND f.updated_at >= ?
         ORDER BY f.updated_at DESC
         LIMIT 500`
      )
      .bind(workspaceUserId, since)
      .all<{
        rating: DiagnosticFeedbackRating;
        note: string;
        message_excerpt: string;
        updated_at: number;
        actor_name: string;
      }>();

    let helpful = 0;
    let needsEdit = 0;
    let falsePositive = 0;
    const recentNotes: WorkspaceFeedbackSummary['recentNotes'] = [];

    for (const r of results ?? []) {
      if (r.rating === 'helpful') helpful += 1;
      else if (r.rating === 'needs_edit') needsEdit += 1;
      else if (r.rating === 'false_positive') falsePositive += 1;

      if (recentNotes.length < 6 && (r.note || r.rating !== 'helpful')) {
        recentNotes.push({
          rating: r.rating,
          note: r.note ?? '',
          messageExcerpt: r.message_excerpt ?? '',
          actorName: r.actor_name || '运营成员',
          updatedAt: Number(r.updated_at ?? 0),
        });
      }
    }

    return {
      total: helpful + needsEdit + falsePositive,
      helpful,
      needsEdit,
      falsePositive,
      recentNotes,
    };
  } catch {
    return empty;
  }
}

export interface RecentCorrectionFeedback {
  rating: 'needs_edit' | 'false_positive';
  note: string;
  messageExcerpt: string;
  actorName: string;
  updatedAt: number;
}

/** 查询近 N 天内运营标注的「误报 / 需修正」纠偏记录，用于工程级自动注入对话与巡检 Prompt */
export async function listRecentCorrectionFeedback(
  workspaceUserId: string,
  sinceMs: number,
  limit = 5
): Promise<RecentCorrectionFeedback[]> {
  try {
    const db = await getD1();
    const { results } = await db
      .prepare(
        `SELECT f.rating, f.note, f.message_excerpt, f.updated_at, COALESCE(u.display_name, u.username, '运营成员') AS actor_name
         FROM diagnostic_feedback f
         LEFT JOIN users u ON u.id = f.actor_user_id
         WHERE f.workspace_user_id = ?
           AND f.rating IN ('false_positive', 'needs_edit')
           AND f.updated_at >= ?
         ORDER BY CASE WHEN f.note <> '' THEN 0 ELSE 1 END ASC, f.updated_at DESC
         LIMIT ?`
      )
      .bind(workspaceUserId, sinceMs, limit)
      .all<{
        rating: 'needs_edit' | 'false_positive';
        note: string;
        message_excerpt: string;
        updated_at: number;
        actor_name: string;
      }>();

    return (results ?? [])
      .filter((r) => Boolean((r.note ?? '').trim() || (r.message_excerpt ?? '').trim()))
      .map((r) => ({
        rating: r.rating,
        note: (r.note ?? '').trim(),
        messageExcerpt: (r.message_excerpt ?? '').trim(),
        actorName: r.actor_name || '运营成员',
        updatedAt: Number(r.updated_at ?? 0),
      }));
  } catch {
    return [];
  }
}
