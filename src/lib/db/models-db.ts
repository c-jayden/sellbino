import { DEFAULT_CONTEXT_WINDOW } from '@/lib/harness/protocol';
import { decryptSecret, encryptSecret } from '@/lib/security/crypto';
import type { UserRole } from './auth-db';
import { getD1 } from './d1';

/**
 * 服务端 Cloudflare D1 多模型配置仓库（按 user_id 隔离，API Key 永不下发至前端）
 */

export interface StoredModelProfile {
  id: string;
  label: string;
  mode: 'demo' | 'llm';
  baseUrl: string;
  modelName: string;
  apiKey: string;
  maxSteps: number;
  tokenBudget: number;
  contextWindow?: number;
}

export interface MaskedModelProfile {
  id: string;
  label: string;
  mode: 'demo' | 'llm';
  baseUrl: string;
  modelName: string;
  hasApiKey: boolean;
  maxSteps: number;
  tokenBudget: number;
  contextWindow?: number;
}

export interface StoredModelRegistry {
  defaultModelId: string;
  models: StoredModelProfile[];
}

export interface MaskedModelRegistry {
  defaultModelId: string;
  models: MaskedModelProfile[];
}

export interface ModelRegistrySaveInput {
  defaultModelId: string;
  models: Array<
    Omit<MaskedModelProfile, 'hasApiKey'> & {
      apiKey?: string;
    }
  >;
}

export const BUILTIN_DEMO_MODEL: StoredModelProfile = {
  id: 'demo-builtin',
  label: 'Demo 引擎',
  mode: 'demo',
  baseUrl: '',
  modelName: 'demo-harness',
  apiKey: '',
  maxSteps: 6,
  tokenBudget: 60000,
  contextWindow: DEFAULT_CONTEXT_WINDOW,
};

export class ModelRegistryInputError extends Error {}

function isValidWindow(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function toMasked(registry: StoredModelRegistry): MaskedModelRegistry {
  return {
    defaultModelId: registry.defaultModelId,
    models: registry.models.map((m) => ({
      id: m.id,
      label: m.label,
      mode: m.mode,
      baseUrl: m.baseUrl,
      modelName: m.modelName,
      hasApiKey: Boolean(m.apiKey?.trim()),
      maxSteps: m.maxSteps,
      tokenBudget: m.tokenBudget,
      contextWindow: m.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    })),
  };
}

async function getStoredModelRegistry(userId: string): Promise<StoredModelRegistry> {
  const db = await getD1();
  const row = await db
    .prepare('SELECT payload_json FROM user_models WHERE user_id = ?')
    .bind(userId)
    .first<{ payload_json?: string }>();

  if (!row?.payload_json) {
    return {
      defaultModelId: BUILTIN_DEMO_MODEL.id,
      models: [BUILTIN_DEMO_MODEL],
    };
  }

  try {
    const parsed = JSON.parse(row.payload_json) as Partial<StoredModelRegistry>;
    const rawModels = (Array.isArray(parsed.models) ? parsed.models : []).map((m) => ({
      ...m,
      contextWindow: isValidWindow(m.contextWindow) ? m.contextWindow : DEFAULT_CONTEXT_WINDOW,
      apiKey: m.apiKey ? decryptSecret(m.apiKey) : '',
    }));
    const hasBuiltin = rawModels.some((m) => m.id === BUILTIN_DEMO_MODEL.id);
    const models = hasBuiltin ? rawModels : [BUILTIN_DEMO_MODEL, ...rawModels];
    const defaultModelId =
      parsed.defaultModelId && models.some((m) => m.id === parsed.defaultModelId)
        ? parsed.defaultModelId
        : BUILTIN_DEMO_MODEL.id;
    return { defaultModelId, models };
  } catch {
    return {
      defaultModelId: BUILTIN_DEMO_MODEL.id,
      models: [BUILTIN_DEMO_MODEL],
    };
  }
}

/** 返回脱敏后的用户模型列表（绝不包含明文 apiKey） */
export async function getMaskedModelRegistry(
  userId: string,
  role: UserRole
): Promise<MaskedModelRegistry> {
  if (role === 'demo') {
    return toMasked({
      defaultModelId: BUILTIN_DEMO_MODEL.id,
      models: [BUILTIN_DEMO_MODEL],
    });
  }
  return toMasked(await getStoredModelRegistry(userId));
}

/** 保存用户的模型列表（空 apiKey 自动保留服务端已存密钥） */
export async function saveModelRegistry(
  userId: string,
  input: ModelRegistrySaveInput
): Promise<MaskedModelRegistry> {
  if (!Array.isArray(input?.models) || input.models.some((m) => !m || typeof m.id !== 'string')) {
    throw new ModelRegistryInputError('请提供有效的模型列表');
  }
  if (input.models.some((m) => m.contextWindow !== undefined && !isValidWindow(m.contextWindow))) {
    throw new ModelRegistryInputError('上下文窗口必须是正整数');
  }
  const existing = await getStoredModelRegistry(userId);
  const existingMap = new Map(existing.models.map((m) => [m.id, m]));

  const mergedModels: StoredModelProfile[] = input.models.map((m) => {
    const prev = existingMap.get(m.id);
    const isDemo = m.id === BUILTIN_DEMO_MODEL.id || m.mode === 'demo';
    return {
      id: m.id,
      label: (m.label || '未命名模型').trim(),
      mode: isDemo ? 'demo' : 'llm',
      baseUrl: isDemo ? '' : (m.baseUrl || '').trim(),
      modelName: isDemo ? 'demo-harness' : (m.modelName || '').trim(),
      apiKey: isDemo ? '' : m.apiKey?.trim() ? m.apiKey.trim() : prev?.apiKey || '',
      maxSteps: Math.max(2, Math.min(20, Number(m.maxSteps) || 6)),
      tokenBudget: Math.max(1000, Math.min(200000, Number(m.tokenBudget) || 60000)),
      // 旧客户端保存其他字段时不应覆盖已配置的模型窗口。
      contextWindow: m.contextWindow ?? prev?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    };
  });

  if (!mergedModels.some((m) => m.id === BUILTIN_DEMO_MODEL.id)) {
    mergedModels.unshift(BUILTIN_DEMO_MODEL);
  }

  const defaultModelId = mergedModels.some((m) => m.id === input.defaultModelId)
    ? input.defaultModelId
    : BUILTIN_DEMO_MODEL.id;

  const next: StoredModelRegistry = { defaultModelId, models: mergedModels };
  const persisted: StoredModelRegistry = {
    defaultModelId,
    models: mergedModels.map((m) => ({
      ...m,
      apiKey: m.apiKey ? encryptSecret(m.apiKey) : '',
    })),
  };

  const db = await getD1();
  await db
    .prepare(
      `INSERT INTO user_models (user_id, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`
    )
    .bind(userId, JSON.stringify(persisted), Date.now())
    .run();

  return toMasked(next);
}

/** 仅限服务端执行引擎调用：根据 modelId 解析完整模型配置（含真实 apiKey） */
export async function resolveModelForExecution(
  userId: string,
  role: UserRole,
  modelId?: string
): Promise<StoredModelProfile> {
  if (role === 'demo') {
    return BUILTIN_DEMO_MODEL;
  }
  const registry = await getStoredModelRegistry(userId);
  const found =
    (modelId ? registry.models.find((m) => m.id === modelId) : undefined) ??
    registry.models.find((m) => m.id === registry.defaultModelId) ??
    BUILTIN_DEMO_MODEL;
  return found;
}
