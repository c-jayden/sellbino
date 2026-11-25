import { NextRequest, NextResponse } from 'next/server';
import { requireOwnerAuth } from '@/lib/auth/session';
import { getEffectivePatrolConfig } from '@/lib/db/patrol-db';
import { WebhookChannelType } from '@/lib/patrol/types';
import { sendPatrolTestNotification } from '@/lib/patrol/webhook-notifier';

/** POST /api/patrol/test-webhook — 发送一条连通性测试消息到企微/飞书/钉钉群 */
export async function POST(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json().catch(() => ({}))) as {
      webhookChannel?: WebhookChannelType;
      webhookUrl?: string;
      webhookSecret?: string;
      appBaseUrl?: string;
    };

    const saved = await getEffectivePatrolConfig(auth.user.workspaceUserId);
    const channel = body.webhookChannel || saved.webhookChannel;
    const webhookUrl = body.webhookUrl?.trim() || saved.webhookUrl;
    const webhookSecret =
      body.webhookSecret !== undefined && body.webhookSecret.trim()
        ? body.webhookSecret.trim()
        : saved.webhookSecret;
    const appBaseUrl = body.appBaseUrl?.trim() || saved.appBaseUrl;

    if (!webhookUrl) {
      return NextResponse.json(
        { ok: false, error: '请先填写并保存 Webhook 地址后再测试推送' },
        { status: 400 }
      );
    }

    await sendPatrolTestNotification({
      channel,
      webhookUrl,
      webhookSecret: webhookSecret || undefined,
      appBaseUrl,
    });

    return NextResponse.json({ ok: true, message: '测试消息已发送，请检查群机器人通知' });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : '测试推送失败' },
      { status: 400 }
    );
  }
}
