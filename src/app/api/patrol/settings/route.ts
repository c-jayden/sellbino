import { NextRequest, NextResponse } from 'next/server';
import { requireOwnerAuth } from '@/lib/auth/session';
import {
  getMaskedPatrolConfig,
  listRecentPatrolRuns,
  updatePatrolConfig,
} from '@/lib/db/patrol-db';
import { PatrolRulesConfig, WebhookChannelType } from '@/lib/patrol/types';

/** GET /api/patrol/settings — 获取当前主账号的主动巡检配置（脱敏）与最近巡检记录 */
export async function GET(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  const config = await getMaskedPatrolConfig(auth.user.workspaceUserId);
  const runs = await listRecentPatrolRuns(auth.user.id, 10);
  return NextResponse.json({ ok: true, config, runs });
}

/** PUT /api/patrol/settings — 保存主动巡检规则、调度时间与 Webhook 通道配置 */
export async function PUT(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as {
      enabled?: boolean;
      scheduleTime?: string;
      modelId?: string;
      appBaseUrl?: string;
      webhookChannel?: WebhookChannelType;
      webhookUrl?: string;
      webhookSecret?: string;
      clearWebhookUrl?: boolean;
      clearWebhookSecret?: boolean;
      rules?: Partial<PatrolRulesConfig>;
    };

    const config = await updatePatrolConfig(auth.user.workspaceUserId, {
      enabled: body.enabled,
      scheduleTime: body.scheduleTime,
      modelId: body.modelId,
      appBaseUrl: body.appBaseUrl,
      webhookChannel: body.webhookChannel,
      webhookUrl: body.webhookUrl,
      webhookSecret: body.webhookSecret,
      clearWebhookUrl: body.clearWebhookUrl,
      clearWebhookSecret: body.clearWebhookSecret,
      rules: body.rules as PatrolRulesConfig | undefined,
    });

    return NextResponse.json({ ok: true, config });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '保存主动巡检配置失败' },
      { status: 400 }
    );
  }
}
