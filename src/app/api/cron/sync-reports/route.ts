import { NextRequest, NextResponse } from 'next/server';
import { runScheduledSyncTick } from '@/lib/cron/sync-runner';
import { runScheduledOutcomeEvaluationTick } from '@/lib/outcomes/outcome-evaluator';
import { runScheduledPatrolTick } from '@/lib/patrol/patrol-runner';

/**
 * GET / POST /api/cron/sync-reports
 * 无状态定时调度端点：
 * - Cloudflare Workers Cron Triggers / 服务器 crontab 每 5 分钟触发一次
 * - 统一推进：① 亚马逊慢报表同步任务；② 主动巡检规则扫描与异常早报推送
 * - 若配置了环境变量 CRON_SECRET，则校验 Authorization: Bearer <CRON_SECRET>
 */
function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (secret) {
    const authHeader = req.headers.get('authorization') || '';
    return authHeader === `Bearer ${secret}`;
  }

  // 未配置 CRON_SECRET 时，严禁公网/Cloudflare Tunnel 访问，仅放行本机回环调试
  if (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for')) {
    return false;
  }
  const host = (req.headers.get('host') || '').toLowerCase();
  return host.startsWith('localhost:') || host === 'localhost' || host.startsWith('127.0.0.1');
}

async function handleTick(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized cron trigger' }, { status: 401 });
  }
  try {
    const report = await runScheduledSyncTick();
    const patrol = await runScheduledPatrolTick();
    const outcomes = await runScheduledOutcomeEvaluationTick();
    return NextResponse.json({ ok: true, ...report, patrol, outcomes });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleTick(req);
}

export async function POST(req: NextRequest) {
  return handleTick(req);
}
