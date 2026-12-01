import type { AmazonRegion } from '../amazon/types';
import type { SkuLifecycleStage, SkuStrategyProfile } from '../harness/store';
import { decryptSecret, encryptSecret } from '../security/crypto';
import type { UserRole } from './auth-db';
import { getD1 } from './d1';

/**
 * 服务端 Cloudflare D1 亚马逊 API 凭证与店铺运营策略安全存储仓库（按 user_id 严格隔离）
 */

export interface StoredAmazonSettings {
  connectorMode: 'mock' | 'live';
  dryRun: boolean;
  region: AmazonRegion;
  marketplaceId: string;
  spClientId: string;
  spClientSecret: string;
  spRefreshToken: string;
  adsClientId: string;
  adsClientSecret: string;
  adsRedirectUri: string;
  adsRefreshToken: string;
  adsProfileId: string;
  spVerified: boolean;
  adsVerified: boolean;
  /** SKU 生命周期与真实成本档案（计算真实保本 ACOS 与分层预警） */
  skuProfiles: SkuStrategyProfile[];
  /** 店铺专属运营 SOP（直接注入 Agent System Prompt） */
  customSop: string;
  updatedAt: number;
}

export interface MaskedAmazonSettings {
  connectorMode: 'mock' | 'live';
  dryRun: boolean;
  region: AmazonRegion;
  marketplaceId: string;
  spClientId: string;
  hasSpClientSecret: boolean;
  hasSpRefreshToken: boolean;
  spVerified: boolean;
  adsClientId: string;
  adsRedirectUri: string;
  hasAdsClientSecret: boolean;
  hasAdsRefreshToken: boolean;
  adsProfileId: string;
  adsVerified: boolean;
  skuProfiles: SkuStrategyProfile[];
  customSop: string;
  updatedAt: number;
}

function normalizeLifecycle(raw?: string): SkuLifecycleStage {
  if (raw === 'launch' || raw === 'growth' || raw === 'mature' || raw === 'clearance') {
    return raw;
  }
  return 'mature';
}

function normalizeSkuProfiles(raw?: unknown): SkuStrategyProfile[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SkuStrategyProfile[] = [];
  const optNum = (v: unknown, min: number, max: number): number | undefined => {
    if (v === '' || v === null || v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n)) return undefined;
    return Math.max(min, Math.min(max, n));
  };

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const sku = String(rec.sku ?? '').trim();
    if (!sku) continue;
    const key = sku.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      sku,
      lifecycleStage: normalizeLifecycle(String(rec.lifecycleStage ?? '')),
      unitCost: optNum(rec.unitCost, 0, 10000),
      fbaFee: optNum(rec.fbaFee, 0, 1000),
      inboundShippingCost: optNum(rec.inboundShippingCost, 0, 1000),
      referralFeeRate: optNum(rec.referralFeeRate, 0, 0.5),
      refundRate: optNum(rec.refundRate, 0, 0.3),
      targetAcos: optNum(rec.targetAcos, 1, 300),
    });
    if (out.length >= 100) break;
  }
  return out;
}

function getDefaultMockSettings(): StoredAmazonSettings {
  return {
    connectorMode: 'mock',
    dryRun: true,
    region: 'NA',
    marketplaceId: 'ATVPDKIKX0DER',
    spClientId: '',
    spClientSecret: '',
    spRefreshToken: '',
    adsClientId: '',
    adsClientSecret: '',
    adsRedirectUri: 'http://localhost:3000/callback',
    adsRefreshToken: '',
    adsProfileId: '',
    spVerified: false,
    adsVerified: false,
    skuProfiles: [],
    customSop: '',
    updatedAt: 0,
  };
}

/** 获取指定用户的完整生效配置（仅限服务端内部使用，严禁直接返回前端） */
export async function getEffectiveAmazonSettings(
  userId?: string,
  role?: UserRole
): Promise<StoredAmazonSettings> {
  const defaults = getDefaultMockSettings();
  if (!userId || role === 'demo') {
    return defaults;
  }

  try {
    const db = await getD1();
    const row = await db
      .prepare('SELECT payload_json FROM user_amazon_settings WHERE user_id = ?')
      .bind(userId)
      .first<{ payload_json?: string }>();

    if (!row?.payload_json) return defaults;
    const saved = JSON.parse(row.payload_json) as Partial<StoredAmazonSettings>;
    return {
      connectorMode: saved.connectorMode ?? defaults.connectorMode,
      dryRun: saved.dryRun ?? defaults.dryRun,
      region: saved.region ?? defaults.region,
      marketplaceId: saved.marketplaceId || defaults.marketplaceId,
      spClientId: saved.spClientId || '',
      spClientSecret: decryptSecret(saved.spClientSecret),
      spRefreshToken: decryptSecret(saved.spRefreshToken),
      adsClientId: saved.adsClientId || '',
      adsClientSecret: decryptSecret(saved.adsClientSecret),
      adsRedirectUri: saved.adsRedirectUri || defaults.adsRedirectUri,
      adsRefreshToken: decryptSecret(saved.adsRefreshToken),
      adsProfileId: saved.adsProfileId || '',
      spVerified: Boolean(saved.spVerified),
      adsVerified: Boolean(saved.adsVerified),
      skuProfiles: normalizeSkuProfiles(saved.skuProfiles),
      customSop: typeof saved.customSop === 'string' ? saved.customSop.slice(0, 2000) : '',
      updatedAt: saved.updatedAt ?? 0,
    };
  } catch {
    return defaults;
  }
}

/** 脱敏视图：安全返回给前端渲染设置界面（绝不返回 Secret 与 RefreshToken） */
export async function getMaskedAmazonSettings(userId: string): Promise<MaskedAmazonSettings> {
  const s = await getEffectiveAmazonSettings(userId, 'user');
  return {
    connectorMode: s.connectorMode,
    dryRun: s.dryRun,
    region: s.region,
    marketplaceId: s.marketplaceId,
    spClientId: s.spClientId,
    hasSpClientSecret: Boolean(s.spClientSecret),
    hasSpRefreshToken: Boolean(s.spRefreshToken),
    spVerified: s.spVerified && Boolean(s.spRefreshToken),
    adsClientId: s.adsClientId,
    adsRedirectUri: s.adsRedirectUri,
    hasAdsClientSecret: Boolean(s.adsClientSecret),
    hasAdsRefreshToken: Boolean(s.adsRefreshToken),
    adsProfileId: s.adsProfileId,
    adsVerified: s.adsVerified && Boolean(s.adsRefreshToken),
    skuProfiles: s.skuProfiles,
    customSop: s.customSop,
    updatedAt: s.updatedAt,
  };
}

/**
 * 增量保存指定用户的配置：
 * - 对于敏感字段（Secret / RefreshToken），前端留空则保持服务端原值不变。
 */
export async function updateAmazonSettings(
  userId: string,
  patch: Partial<StoredAmazonSettings>
): Promise<MaskedAmazonSettings> {
  const current = await getEffectiveAmazonSettings(userId, 'user');
  const next: StoredAmazonSettings = {
    connectorMode: patch.connectorMode ?? current.connectorMode,
    dryRun: patch.dryRun ?? current.dryRun,
    region: patch.region ?? current.region,
    marketplaceId:
      patch.marketplaceId !== undefined ? patch.marketplaceId.trim() : current.marketplaceId,
    spClientId: patch.spClientId !== undefined ? patch.spClientId.trim() : current.spClientId,
    spClientSecret: patch.spClientSecret?.trim()
      ? patch.spClientSecret.trim()
      : current.spClientSecret,
    spRefreshToken: patch.spRefreshToken?.trim()
      ? patch.spRefreshToken.trim()
      : current.spRefreshToken,
    adsClientId: patch.adsClientId !== undefined ? patch.adsClientId.trim() : current.adsClientId,
    adsClientSecret: patch.adsClientSecret?.trim()
      ? patch.adsClientSecret.trim()
      : current.adsClientSecret,
    adsRedirectUri:
      patch.adsRedirectUri !== undefined ? patch.adsRedirectUri.trim() : current.adsRedirectUri,
    adsRefreshToken: patch.adsRefreshToken?.trim()
      ? patch.adsRefreshToken.trim()
      : current.adsRefreshToken,
    adsProfileId:
      patch.adsProfileId !== undefined ? patch.adsProfileId.trim() : current.adsProfileId,
    spVerified: patch.spVerified ?? current.spVerified,
    adsVerified: patch.adsVerified ?? current.adsVerified,
    skuProfiles:
      patch.skuProfiles !== undefined
        ? normalizeSkuProfiles(patch.skuProfiles)
        : current.skuProfiles,
    customSop:
      patch.customSop !== undefined ? String(patch.customSop).slice(0, 2000) : current.customSop,
    updatedAt: Date.now(),
  };

  const persisted: StoredAmazonSettings = {
    ...next,
    spClientSecret: encryptSecret(next.spClientSecret),
    spRefreshToken: encryptSecret(next.spRefreshToken),
    adsClientSecret: encryptSecret(next.adsClientSecret),
    adsRefreshToken: encryptSecret(next.adsRefreshToken),
  };

  const db = await getD1();
  await db
    .prepare(
      `INSERT INTO user_amazon_settings (user_id, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`
    )
    .bind(userId, JSON.stringify(persisted), next.updatedAt)
    .run();

  return getMaskedAmazonSettings(userId);
}
