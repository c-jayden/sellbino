import { NextRequest, NextResponse } from 'next/server';
import { requireOwnerAuth } from '@/lib/auth/session';
import {
  createSubAccount,
  deleteSubAccount,
  listSubAccounts,
  resetSubAccountPassword,
  updateSubAccount,
} from '@/lib/db/auth-db';

/**
 * GET /api/team — 列出主账号名下的所有团队子账号（含改密状态与上次登录时间）
 */
export async function GET(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  const members = await listSubAccounts(auth.user.id);
  return NextResponse.json({ ok: true, members });
}

/**
 * POST /api/team — 创建团队子账号：仅需用户名与可选显示名，自动生成随机初始密码并强制首次登录改密
 */
export async function POST(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as {
      username?: string;
      displayName?: string;
      canApproveActions?: boolean;
    };

    const { member, tempPassword } = await createSubAccount(auth.user.id, {
      username: body.username ?? '',
      displayName: body.displayName,
      canApproveActions: Boolean(body.canApproveActions),
    });

    return NextResponse.json({ ok: true, member, tempPassword }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '创建子账号失败' },
      { status: 400 }
    );
  }
}

/**
 * PUT /api/team — 主账号编辑团队子账号的用户名与显示名称
 */
export async function PUT(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as {
      memberId?: string;
      username?: string;
      displayName?: string;
      canApproveActions?: boolean;
    };
    if (!body.memberId) {
      return NextResponse.json({ ok: false, error: '缺少子账号 ID' }, { status: 400 });
    }

    const member = await updateSubAccount(auth.user.id, body.memberId, {
      username: body.username,
      displayName: body.displayName,
      canApproveActions: body.canApproveActions,
    });
    return NextResponse.json({ ok: true, member });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '更新子账号失败' },
      { status: 400 }
    );
  }
}

/**
 * PATCH /api/team — 重置团队子账号密码：自动生成新随机密码、强制重新登录并在登录后改密
 */
export async function PATCH(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as { memberId?: string };
    if (!body.memberId) {
      return NextResponse.json({ ok: false, error: '缺少子账号 ID' }, { status: 400 });
    }

    const { tempPassword } = await resetSubAccountPassword(auth.user.id, body.memberId);
    return NextResponse.json({ ok: true, tempPassword });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '重置密码失败' },
      { status: 400 }
    );
  }
}

/**
 * DELETE /api/team?id=xxx — 移除团队子账号并清理其登录态与会话
 */
export async function DELETE(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  const memberId = req.nextUrl.searchParams.get('id');
  if (!memberId) {
    return NextResponse.json({ ok: false, error: '缺少子账号 ID' }, { status: 400 });
  }

  try {
    await deleteSubAccount(auth.user.id, memberId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '移除子账号失败' },
      { status: 400 }
    );
  }
}
