import type {
  MaskedPatrolConfig,
  PatrolRulesConfig,
  PatrolRunRecord,
  StoredPatrolConfig,
  WebhookChannelType,
} from '@/lib/patrol/types';
import { decryptSecret, encryptSecret } from '@/lib/security/crypto';
import { getD1 } from './d1';

/**
 * 主动巡检配置与巡检历史 Cloudflare D1 仓库（按 user_id 隔离）
 */

const DEFAULT_RULES: PatrolRulesConfig = {
  minDaysOfSupply: 14,
  maxAcosPercent: 35,
  minRoas: 2.0,
  minWastedTermSpend: 15,
  minAdSpendForAlert: 50,
  minClicksForNegative: 15,
};

function getDefaultPatrolConfig(): StoredPatrolConfig {
  return {
    enabled: false,
    scheduleTime: '09:00',
    modelId: '',
    appBaseUrl: process.env.NEXT_PUBLIC_APP_URL?.trim() || 'http://localhost:3000',
    webhookChannel: 'wecom',
    webhookUrl: '',
    webhookSecret: '',
    rules: { ...DEFAULT_RULES },
    lastRunAt: null,
    lastRunDate: null,
    updatedAt: 0,
  };
}

function maskWebhookUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const tail = trimmed.length > 8 ? trimmed.slice(-4) : '****';
    return `${u.origin}${u.pathname.slice(0, 18)}...${tail}`;
  } catch {
    return '已保存（留空保持不变）';
  }
}

function normalizeScheduleTime(raw?: string): string {
  if (!raw) return '09:00';
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw.trim());
  return m ? `${m[1]}:${m[2]}` : '09:00';
}

function normalizeChannel(raw?: string): WebhookChannelType {
  if (raw === 'feishu' || raw === 'dingtalk' || raw === 'wecom') return raw;
  return 'wecom';
}

function normalizeRules(raw?: Partial<PatrolRulesConfig>): PatrolRulesConfig {
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };
  return {
    minDaysOfSupply: Math.round(num(raw?.minDaysOfSupply, DEFAULT_RULES.minDaysOfSupply, 1, 180)),
    maxAcosPercent: Number(num(raw?.maxAcosPercent, DEFAULT_RULES.maxAcosPercent, 5, 300).toFixed(1)),
    minRoas: Number(num(raw?.minRoas, DEFAULT_RULES.minRoas, 0.2, 20).toFixed(2)),
    minWastedTermSpend: Number(
      num(raw?.minWastedTermSpend, DEFAULT_RULES.minWastedTermSpend, 1, 1000).toFixed(1)
    ),
    minAdSpendForAlert: Number(
      num(raw?.minAdSpendForAlert, DEFAULT_RULES.minAdSpendForAlert, 0, 5000).toFixed(1)
    ),
    minClicksForNegative: Math.round(
      num(raw?.minClicksForNegative, DEFAULT_RULES.minClicksForNegative, 1, 200)
    ),
  };
}

export async function getEffectivePatrolConfig(userId: string): Promise<StoredPatrolConfig> {
  const defaults = getDefaultPatrolConfig();
  if (!userId) return defaults;
  try {
    const db = await getD1();
    const row = await db
      .prepare('SELECT payload_json FROM user_patrol_configs WHERE user_id = ?')
      .bind(userId)
      .first<{ payload_json?: string }>();
    if (!row?.payload_json) return defaults;
    const saved = JSON.parse(row.payload_json) as Partial<StoredPatrolConfig>;
    return {
      enabled: Boolean(saved.enabled),
      scheduleTime: normalizeScheduleTime(saved.scheduleTime),
      modelId: saved.modelId || '',
      appBaseUrl: saved.appBaseUrl?.trim() || defaults.appBaseUrl,
      webhookChannel: normalizeChannel(saved.webhookChannel),
      webhookUrl: decryptSecret(saved.webhookUrl),
      webhookSecret: decryptSecret(saved.webhookSecret),
      rules: normalizeRules(saved.rules),
      lastRunAt: typeof saved.lastRunAt === 'number' ? saved.lastRunAt : null,
      lastRunDate: typeof saved.lastRunDate === 'string' ? saved.lastRunDate : null,
      updatedAt: saved.updatedAt ?? 0,
    };
  } catch {
    return defaults;
  }
}

export async function getMaskedPatrolConfig(userId: string): Promise<MaskedPatrolConfig> {
  const c = await getEffectivePatrolConfig(userId);
  return {
    enabled: c.enabled,
    scheduleTime: c.scheduleTime,
    modelId: c.modelId,
    appBaseUrl: c.appBaseUrl,
    webhookChannel: c.webhookChannel,
    hasWebhookUrl: Boolean(c.webhookUrl),
    webhookUrlPreview: maskWebhookUrl(c.webhookUrl),
    hasWebhookSecret: Boolean(c.webhookSecret),
    rules: c.rules,
    lastRunAt: c.lastRunAt,
    lastRunDate: c.lastRunDate,
    updatedAt: c.updatedAt,
  };
}

export async function updatePatrolConfig(
  userId: string,
  patch: Partial<StoredPatrolConfig> & { clearWebhookUrl?: boolean; clearWebhookSecret?: boolean }
): Promise<MaskedPatrolConfig> {
  const current = await getEffectivePatrolConfig(userId);
  const next: StoredPatrolConfig = {
    enabled: patch.enabled ?? current.enabled,
    scheduleTime:
      patch.scheduleTime !== undefined
        ? normalizeScheduleTime(patch.scheduleTime)
        : current.scheduleTime,
    modelId: patch.modelId !== undefined ? patch.modelId.trim() : current.modelId,
    appBaseUrl:
      patch.appBaseUrl !== undefined
        ? patch.appBaseUrl.trim().replace(/\/+$/, '') || current.appBaseUrl
        : current.appBaseUrl,
    webhookChannel:
      patch.webhookChannel !== undefined
        ? normalizeChannel(patch.webhookChannel)
        : current.webhookChannel,
    webhookUrl: patch.clearWebhookUrl
      ? ''
      : patch.webhookUrl?.trim()
        ? patch.webhookUrl.trim()
        : current.webhookUrl,
    webhookSecret: patch.clearWebhookSecret
      ? ''
      : patch.webhookSecret?.trim()
        ? patch.webhookSecret.trim()
        : current.webhookSecret,
    rules: patch.rules ? normalizeRules({ ...current.rules, ...patch.rules }) : current.rules,
    lastRunAt: patch.lastRunAt !== undefined ? patch.lastRunAt : current.lastRunAt,
    lastRunDate: patch.lastRunDate !== undefined ? patch.lastRunDate : current.lastRunDate,
    updatedAt: Date.now(),
  };

  const persisted: StoredPatrolConfig = {
    ...next,
    webhookUrl: encryptSecret(next.webhookUrl),
    webhookSecret: encryptSecret(next.webhookSecret),
  };

  const db = await getD1();
  await db
    .prepare(
      `INSERT INTO user_patrol_configs (user_id, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`
    )
    .bind(userId, JSON.stringify(persisted), next.updatedAt)
    .run();

  return getMaskedPatrolConfig(userId);
}

export async function listEnabledPatrolUserIds(): Promise<string[]> {
  const db = await getD1();
  const { results } = await db
    .prepare('SELECT user_id, payload_json FROM user_patrol_configs')
    .all<{ user_id: string; payload_json: string }>();

  const result: string[] = [];
  for (const row of results ?? []) {
    try {
      const parsed = JSON.parse(row.payload_json) as { enabled?: boolean };
      if (parsed.enabled) {
        result.push(row.user_id);
      }
    } catch {
      // ignore corrupted row
    }
  }
  return result;
}

export async function recordPatrolRun(run: PatrolRunRecord): Promise<void> {
  const db = await getD1();
  await db
    .prepare(
      `INSERT INTO patrol_runs (
        id, user_id, trigger, status, anomaly_count, session_id,
        webhook_sent, webhook_error, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      run.id,
      run.userId,
      run.trigger,
      run.status,
      run.anomalyCount,
      run.sessionId,
      run.webhookSent ? 1 : 0,
      run.webhookError,
      run.summary,
      run.createdAt
    )
    .run();
}

export async function listRecentPatrolRuns(userId: string, limit = 10): Promise<PatrolRunRecord[]> {
  const db = await getD1();
  const { results } = await db
    .prepare(
      `SELECT id, user_id, trigger, status, anomaly_count, session_id,
              webhook_sent, webhook_error, summary, created_at
       FROM patrol_runs
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .bind(userId, Math.max(1, Math.min(30, limit)))
    .all<{
      id: string;
      user_id: string;
      trigger: 'cron' | 'manual';
      status: 'healthy' | 'anomalies_found' | 'error';
      anomaly_count: number;
      session_id: string | null;
      webhook_sent: number;
      webhook_error: string | null;
      summary: string;
      created_at: number;
    }>();

  return (results ?? []).map((r) => ({
    id: r.id,
    userId: r.user_id,
    trigger: r.trigger,
    status: r.status,
    anomalyCount: r.anomaly_count,
    sessionId: r.session_id,
    webhookSent: Boolean(r.webhook_sent),
    webhookError: r.webhook_error,
    summary: r.summary,
    createdAt: r.created_at,
  }));
}
