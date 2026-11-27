import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/session';
import {
  deleteSessionFromDb,
  listSessionsFromDb,
  PersistedSession,
  upsertSessionToDb,
} from '@/lib/db/sessions-db';

/** GET /api/sessions — 获取当前登录用户在服务端 SQLite 中的历史会话（演示账号不共享服务端会话） */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  if (auth.user.role === 'demo') {
    return NextResponse.json({ ok: true, sessions: [] });
  }

  try {
    const sessions = await listSessionsFromDb(
      auth.user.id,
      auth.user.workspaceUserId,
      auth.user.canApproveActions !== false
    );
    return NextResponse.json({ ok: true, sessions });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/** PUT /api/sessions — 新增或更新当前用户的单个会话快照（演示账号仅保留在访客本机内存） */
export async function PUT(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  if (auth.user.role === 'demo') {
    return NextResponse.json({ ok: true });
  }

  try {
    const session = (await req.json()) as PersistedSession;
    if (!session?.id) {
      return NextResponse.json({ ok: false, error: 'Missing session id' }, { status: 400 });
    }
    await upsertSessionToDb(auth.user.id, session);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/** DELETE /api/sessions?id=xxx — 删除当前用户的指定历史会话 */
export async function DELETE(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  if (auth.user.role === 'demo') {
    return NextResponse.json({ ok: true });
  }

  try {
    const id = req.nextUrl.searchParams.get('id');
    if (!id) {
      return NextResponse.json({ ok: false, error: 'Missing id' }, { status: 400 });
    }
    await deleteSessionFromDb(auth.user.id, id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
