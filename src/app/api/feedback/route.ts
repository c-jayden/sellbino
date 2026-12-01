import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/session';
import {
  type DiagnosticFeedbackRating,
  listSessionFeedback,
  upsertDiagnosticFeedback,
} from '@/lib/db/feedback-db';
import { syncDiagnosticFeedbackToKb } from '@/lib/rag/service';

const VALID_RATINGS = new Set<DiagnosticFeedbackRating>(['helpful', 'needs_edit', 'false_positive']);

/** GET /api/feedback?sessionId=xxx — 加载当前会话已标注的运营反馈 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  if (auth.user.role === 'demo') {
    return NextResponse.json({ ok: true, items: {} });
  }

  const sessionId = req.nextUrl.searchParams.get('sessionId')?.trim() ?? '';
  if (!sessionId) {
    return NextResponse.json({ ok: true, items: {} });
  }

  try {
    const items = await listSessionFeedback(auth.user.workspaceUserId, auth.user.id, sessionId);
    return NextResponse.json({ ok: true, items });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '加载反馈失败' },
      { status: 500 }
    );
  }
}

/** POST /api/feedback — 记录或更新运营对单条诊断/早检回复的试点反馈（主账号与只读子账号均可用） */
export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as {
      sessionId?: string;
      messageId?: string;
      rating?: string;
      note?: string;
      messageExcerpt?: string;
    };

    const messageId = typeof body.messageId === 'string' ? body.messageId.trim() : '';
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const rating = body.rating as DiagnosticFeedbackRating;

    if (!messageId || !VALID_RATINGS.has(rating)) {
      return NextResponse.json({ ok: false, error: '无效的反馈参数' }, { status: 400 });
    }

    if (auth.user.role === 'demo') {
      return NextResponse.json({
        ok: true,
        demo: true,
        item: {
          messageId,
          rating,
          note: typeof body.note === 'string' ? body.note.trim().slice(0, 400) : '',
        },
      });
    }

    const item = await upsertDiagnosticFeedback({
      workspaceUserId: auth.user.workspaceUserId,
      actorUserId: auth.user.id,
      sessionId,
      messageId,
      rating,
      note: typeof body.note === 'string' ? body.note : undefined,
      messageExcerpt: typeof body.messageExcerpt === 'string' ? body.messageExcerpt : undefined,
    });

    // 将「误报 / 需修正」同步写入工作区 RAG（改回 helpful 时自动撤回），不阻断主接口返回
    try {
      await syncDiagnosticFeedbackToKb({
        workspaceUserId: auth.user.workspaceUserId,
        actorUserId: auth.user.id,
        actorName: auth.user.displayName || auth.user.username,
        messageId,
        rating: item.rating,
        note: item.note,
        messageExcerpt: item.messageExcerpt,
        updatedAt: item.updatedAt,
      });
    } catch {
      // 知识库同步失败不影响反馈保存
    }

    return NextResponse.json({ ok: true, item });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '保存反馈失败' },
      { status: 500 }
    );
  }
}
