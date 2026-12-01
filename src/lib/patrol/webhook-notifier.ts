import crypto from 'node:crypto';
import type { PatrolAnomaly, WebhookChannelType } from './types';

/**
 * 主动巡检外部通知推送器（支持企业微信 / 飞书 / 钉钉 Webhook）
 * - 企微群机器人可直接在微信中通过「企业微信插件」收消息，无需逆向个人微信，稳定零封号风险。
 * - 内置 SSRF 基础校验，拒绝非 https 及内网回环地址。
 */

/** 校验 Webhook 地址必须为公网 https://，阻断 localhost / 私有网段 SSRF 风险 */
function assertSafeWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Webhook URL 格式无效，请填写完整的 https:// 地址');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('出于安全考虑，Webhook 仅支持 https:// 协议');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new Error('安全策略拦截：Webhook 地址不可指向内网或本机回环地址');
  }
  return parsed;
}

/** 飞书自定义机器人签名：规范要求以 `timestamp + "\n" + secret` 作为 HMAC-SHA256 密钥、对空串签名 */
function buildFeishuSignature(secret: string, timestampSec: string): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
}

/** 钉钉自定义机器人签名：规范要求以 `secret` 作为 HMAC-SHA256 密钥、对 `timestampMs + "\n" + secret` 签名 */
function buildDingTalkSignature(secret: string, timestampMs: number): string {
  const stringToSign = `${timestampMs}\n${secret}`;
  return crypto.createHmac('sha256', secret).update(stringToSign).digest('base64');
}

export interface PatrolNotificationPayload {
  channel: WebhookChannelType;
  webhookUrl: string;
  webhookSecret?: string;
  title: string;
  summary: string;
  anomalies: PatrolAnomaly[];
  sessionUrl?: string;
  pendingApprovalCount?: number;
}

/** 将巡检异常与摘要按渠道（企微 / 飞书 / 钉钉）格式化并推送到外部群机器人 */
export async function sendPatrolWebhookNotification(
  payload: PatrolNotificationPayload
): Promise<void> {
  const safeUrl = assertSafeWebhookUrl(payload.webhookUrl);
  const criticalCount = payload.anomalies.filter((a) => a.severity === 'critical').length;
  const warningCount = payload.anomalies.length - criticalCount;

  const formatLine = (a: PatrolAnomaly) => {
    const badge = a.severity === 'critical' ? '🔴' : '🟡';
    const hasMetricInTitle = a.metricValue && a.title.includes(a.metricValue);
    return hasMetricInTitle
      ? `- ${badge} ${a.title}`
      : `- ${badge} ${a.title}（${a.metricValue}）`;
  };

  // 全量列出异常（最多 25 条，防止超过企微 Markdown 4096 字节限制），并按库存 / 广告分组提升手机端可读性
  const MAX_ITEMS = 25;
  const shown = payload.anomalies.slice(0, MAX_ITEMS);
  const invItems = shown.filter((a) => a.category === 'inventory');
  const adItems = shown.filter((a) => a.category !== 'inventory');

  const sections: string[] = [];
  if (invItems.length > 0) {
    sections.push(`**📦 库存预警（${invItems.length}）**\n${invItems.map(formatLine).join('\n')}`);
  }
  if (adItems.length > 0) {
    sections.push(`**📢 广告与搜索词（${adItems.length}）**\n${adItems.map(formatLine).join('\n')}`);
  }
  if (payload.anomalies.length > MAX_ITEMS) {
    sections.push(`> 另有 ${payload.anomalies.length - MAX_ITEMS} 项异常，请进入工作台查看完整早报`);
  }
  const detailBlock = sections.join('\n\n');

  const approvalLine =
    payload.pendingApprovalCount && payload.pendingApprovalCount > 0
      ? `\n🛡️ **已生成 ${payload.pendingApprovalCount} 项待审批建议**（需人工确认后才会执行）。`
      : '';

  const linkLine = payload.sessionUrl
    ? `\n👉 [点击直达 SellBino 早报会话处理](${payload.sessionUrl})`
    : '';

  const markdownBody = [
    `### ${payload.title}`,
    `${payload.summary}（🔴 严重 ${criticalCount} / 🟡 警告 ${warningCount}）`,
    detailBlock ? `\n${detailBlock}` : '',
    approvalLine,
    linkLine,
  ]
    .filter(Boolean)
    .join('\n');

  let targetUrl = safeUrl.toString();
  let body: Record<string, unknown>;

  if (payload.channel === 'wecom') {
    body = {
      msgtype: 'markdown',
      markdown: {
        content: markdownBody,
      },
    };
  } else if (payload.channel === 'feishu') {
    const headerTemplate = criticalCount > 0 ? 'red' : warningCount > 0 ? 'orange' : 'blue';
    const card: Record<string, unknown> = {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: payload.title },
        template: headerTemplate,
      },
      elements: [
        {
          tag: 'markdown',
          content: [
            payload.summary,
            detailBlock ? `\n${detailBlock}` : '',
            approvalLine,
          ]
            .filter(Boolean)
            .join('\n'),
        },
        ...(payload.sessionUrl
          ? [
              {
                tag: 'action',
                actions: [
                  {
                    tag: 'button',
                    text: { tag: 'plain_text', content: '打开 SellBino 巡检早报' },
                    type: 'primary',
                    url: payload.sessionUrl,
                  },
                ],
              },
            ]
          : []),
      ],
    };

    body = {
      msgtype: 'interactive',
      card,
    };

    if (payload.webhookSecret?.trim()) {
      const ts = String(Math.floor(Date.now() / 1000));
      body.timestamp = ts;
      body.sign = buildFeishuSignature(payload.webhookSecret.trim(), ts);
    }
  } else {
    // dingtalk
    if (payload.webhookSecret?.trim()) {
      const ts = Date.now();
      const sign = buildDingTalkSignature(payload.webhookSecret.trim(), ts);
      const u = new URL(targetUrl);
      u.searchParams.set('timestamp', String(ts));
      u.searchParams.set('sign', sign);
      targetUrl = u.toString();
    }
    body = {
      msgtype: 'markdown',
      markdown: {
        title: payload.title,
        text: markdownBody,
      },
    };
  }

  const res = await fetch(targetUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

  const text = await res.text().catch(() => '');
  if (!res.ok) {
    throw new Error(`Webhook 返回 HTTP ${res.status}: ${text.slice(0, 180)}`);
  }

  // 企微/飞书/钉钉业务错误通常 HTTP 200 但 JSON 带 errcode / code != 0
  try {
    const parsed = JSON.parse(text) as { errcode?: number; errmsg?: string; code?: number; msg?: string };
    if (typeof parsed.errcode === 'number' && parsed.errcode !== 0) {
      throw new Error(`Webhook 推送失败 (${parsed.errcode}): ${parsed.errmsg || '未知错误'}`);
    }
    if (typeof parsed.code === 'number' && parsed.code !== 0) {
      throw new Error(`Webhook 推送失败 (${parsed.code}): ${parsed.msg || '未知错误'}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Webhook 推送失败')) {
      throw err;
    }
  }
}

export async function sendPatrolTestNotification(params: {
  channel: WebhookChannelType;
  webhookUrl: string;
  webhookSecret?: string;
  appBaseUrl: string;
}): Promise<void> {
  await sendPatrolWebhookNotification({
    channel: params.channel,
    webhookUrl: params.webhookUrl,
    webhookSecret: params.webhookSecret,
    title: '🛰️ SellBino 主动巡检通道测试成功',
    summary:
      '这是一条来自 SellBino Agent Harness 的连通性测试消息。当店铺出现断货风险、ACOS 超标或烧钱搜索词时，系统将自动生成早报会话并推送到此群。',
    anomalies: [
      {
        id: 'test-1',
        severity: 'warning',
        category: 'inventory',
        title: '示例告警：通道已就绪',
        detail: '后续真实异常将附带一键直达早报与人工审批卡片链接。',
        metricValue: '测试通过',
        thresholdValue: '实时连通',
      },
    ],
    sessionUrl: params.appBaseUrl,
  });
}
