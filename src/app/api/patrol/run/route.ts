import { NextRequest, NextResponse } from 'next/server';
import { requireOwnerAuth } from '@/lib/auth/session';
import { listRecentPatrolRuns } from '@/lib/db/patrol-db';
import { runProactivePatrolForUser } from '@/lib/patrol/patrol-runner';

/** POST /api/patrol/run — 手动立即执行一次混合主动巡检 */
export async function POST(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json().catch(() => ({}))) as { forceBriefing?: boolean };
    const result = await runProactivePatrolForUser({
      user: auth.user,
      trigger: 'manual',
      forceBriefing: Boolean(body.forceBriefing),
    });
    const runs = await listRecentPatrolRuns(auth.user.id, 10);

    return NextResponse.json({
      ok: true,
      run: result.run,
      anomalies: result.anomalies,
      sessionId: result.sessionId,
      runs,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '执行主动巡检失败' },
      { status: 500 }
    );
  }
}
