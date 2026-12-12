import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireOwnerAuth } from '@/lib/auth/session';
import {
  getMaskedModelRegistry,
  ModelRegistryInputError,
  type ModelRegistrySaveInput,
  saveModelRegistry,
} from '@/lib/db/models-db';

/** GET /api/models — 获取当前用户（或子账号所属主账号）的脱敏模型列表（绝不返回明文 API Key） */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const registry = await getMaskedModelRegistry(auth.user.workspaceUserId, auth.user.role);
    return NextResponse.json({ ok: true, registry });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/** PUT /api/models — 保存模型配置至服务端 D1（仅主账号可修改，演示与子账号强制 403 拒绝） */
export async function PUT(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json().catch(() => null)) as ModelRegistrySaveInput;
    const registry = await saveModelRegistry(auth.user.id, body);
    return NextResponse.json({ ok: true, registry });
  } catch (err) {
    if (err instanceof ModelRegistryInputError) {
      return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
