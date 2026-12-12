import { BUILTIN_DEMO_MODEL, type HarnessSessionRecord, type ModelRegistryState } from './types';

/**
 * Storage Adapter：集中管理浏览器 URL ?session= 参数与 localStorage 本地记忆
 * （所有方法均做 SSR 守卫与 try/catch 容错，避免隐身模式或 Safari 禁用存储时崩溃）
 */

const LAST_FIRST_MSG_MODEL_PREFIX = 'sellbino_last_session_model_v1';
const PENDING_ADS_SYNC_SESSION_PREFIX = 'sellbino_pending_ads_sync_session_v1';
const PENDING_ADS_SYNC_TTL_MS = 60 * 60 * 1000; // 60 分钟有效期，避免后台 Cron 自动同步误向历史旧会话发通知

/** 无刷新同步浏览器地址栏 ?session=xxx，支持分享与刷新定位 */
export function syncSessionIdToUrl(sessionId: string | null) {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (sessionId) {
    url.searchParams.set('session', sessionId);
  } else {
    url.searchParams.delete('session');
  }
  window.history.replaceState({}, '', `${url.pathname}${url.search}`);
}

export function readSessionIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('session');
}

function lastSessionModelStorageKey(userId: string | null): string {
  return userId ? `${LAST_FIRST_MSG_MODEL_PREFIX}_${userId}` : LAST_FIRST_MSG_MODEL_PREFIX;
}

export function loadLastSessionFirstModelId(userId: string | null): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(lastSessionModelStorageKey(userId));
    return val && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}

export function saveLastSessionFirstModelId(userId: string | null, modelId: string) {
  if (typeof window === 'undefined' || !modelId) return;
  try {
    window.localStorage.setItem(lastSessionModelStorageKey(userId), modelId);
  } catch {
    // ignore
  }
}

function pendingAdsSyncStorageKey(userId: string | null): string {
  return userId
    ? `${PENDING_ADS_SYNC_SESSION_PREFIX}_${userId}`
    : PENDING_ADS_SYNC_SESSION_PREFIX;
}

export interface PendingAdsSync {
  sessionId: string;
  reportScope: string;
  createdAt: number;
}

/** 刷新后仅恢复仍能确认站点和会话的监听。 */
export function loadPendingAdsSync(userId: string | null): PendingAdsSync | null {
  if (typeof window === 'undefined' || !userId) return null;
  try {
    const raw = window.localStorage.getItem(pendingAdsSyncStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingAdsSync;
    if (
      !parsed?.sessionId ||
      typeof parsed.reportScope !== 'string' || !parsed.reportScope ||
      typeof parsed.createdAt !== 'number' ||
      Date.now() - parsed.createdAt > PENDING_ADS_SYNC_TTL_MS
    ) {
      window.localStorage.removeItem(pendingAdsSyncStorageKey(userId));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function savePendingAdsSync(userId: string | null, binding: PendingAdsSync) {
  if (typeof window === 'undefined' || !userId || !binding.sessionId || !binding.reportScope) return;
  try {
    window.localStorage.setItem(
      pendingAdsSyncStorageKey(userId),
      JSON.stringify(binding)
    );
  } catch {
    // ignore
  }
}

export function clearPendingAdsSync(userId: string | null, binding: PendingAdsSync) {
  if (typeof window === 'undefined' || !userId) return;
  try {
    const current = loadPendingAdsSync(userId);
    if (current?.sessionId !== binding.sessionId || current.reportScope !== binding.reportScope ||
        current.createdAt !== binding.createdAt) return;
    window.localStorage.removeItem(pendingAdsSyncStorageKey(userId));
  } catch {
    // ignore
  }
}

/** 一次性清理早期无登录版本遗留在浏览器的本地缓存，避免残留明文 API Key */
export function clearLegacyLocalCaches() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem('sellbino_harness_config_v1');
    window.localStorage.removeItem('sellbino_model_profiles_v2');
    window.localStorage.removeItem('sellbino_sessions_v1');
  } catch {
    // ignore
  }
}

/**
 * 解析新建会话的默认模型：
 * 1. 优先沿用上次会话第一条消息所使用的模型（按用户隔离持久化）
 * 2. 回退到最近一条历史会话绑定的模型
 * 3. 回退到第一个已配置 API Key 的真实模型或内置 Demo 引擎
 */
export function resolvePreferredNewSessionModelId(
  registry: ModelRegistryState,
  sessionList: HarnessSessionRecord[],
  userId: string | null
): string {
  const validIds = new Set(registry.models.map((m) => m.id));
  const remembered = loadLastSessionFirstModelId(userId);
  if (remembered && validIds.has(remembered)) return remembered;

  const latestSessionModel = sessionList[0]?.modelId;
  if (latestSessionModel && validIds.has(latestSessionModel)) return latestSessionModel;

  const firstLive = registry.models.find((m) => m.mode === 'llm' && m.hasApiKey);
  if (firstLive) return firstLive.id;

  return registry.models[0]?.id ?? BUILTIN_DEMO_MODEL.id;
}
