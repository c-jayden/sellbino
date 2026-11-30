import { getD1 } from '@/lib/db/d1';
import { decryptSecret, encryptSecret } from '@/lib/security/crypto';
import type { MaskedRagConfig, StoredRagConfig } from './types';

/** 工作区 RAG Embedding/Rerank 独立配置仓库（AES 加密落盘，按 user_id 隔离） */

function getDefaultRagConfig(): StoredRagConfig {
  return {
    embeddingBaseUrl: '',
    embeddingApiKey: '',
    embeddingModel: '',
    embeddingDimensions: null,
    rerankBaseUrl: '',
    rerankApiKey: '',
    rerankModel: '',
    enableLlmRerank: true,
    updatedAt: 0,
  };
}

export async function getEffectiveRagConfig(userId: string): Promise<StoredRagConfig> {
  const defaults = getDefaultRagConfig();
  if (!userId) return defaults;
  try {
    const db = await getD1();
    const row = await db
      .prepare('SELECT payload_json FROM user_rag_configs WHERE user_id = ?')
      .bind(userId)
      .first<{ payload_json?: string }>();
    if (!row?.payload_json) return defaults;
    const saved = JSON.parse(row.payload_json) as Partial<StoredRagConfig>;
    return {
      embeddingBaseUrl: saved.embeddingBaseUrl || '',
      embeddingApiKey: decryptSecret(saved.embeddingApiKey),
      embeddingModel: saved.embeddingModel || '',
      embeddingDimensions:
        typeof saved.embeddingDimensions === 'number' && saved.embeddingDimensions > 0
          ? saved.embeddingDimensions
          : null,
      rerankBaseUrl: saved.rerankBaseUrl || '',
      rerankApiKey: decryptSecret(saved.rerankApiKey),
      rerankModel: saved.rerankModel || '',
      enableLlmRerank: saved.enableLlmRerank !== false,
      updatedAt: saved.updatedAt ?? 0,
    };
  } catch {
    return defaults;
  }
}

export async function getMaskedRagConfig(userId: string): Promise<MaskedRagConfig> {
  const c = await getEffectiveRagConfig(userId);
  return {
    embeddingBaseUrl: c.embeddingBaseUrl,
    hasEmbeddingApiKey: Boolean(c.embeddingApiKey),
    embeddingModel: c.embeddingModel,
    embeddingDimensions: c.embeddingDimensions,
    rerankBaseUrl: c.rerankBaseUrl,
    hasRerankApiKey: Boolean(c.rerankApiKey),
    rerankModel: c.rerankModel,
    enableLlmRerank: c.enableLlmRerank,
    updatedAt: c.updatedAt,
  };
}

export async function updateRagConfig(
  userId: string,
  patch: Partial<StoredRagConfig> & {
    clearEmbeddingApiKey?: boolean;
    clearRerankApiKey?: boolean;
  }
): Promise<MaskedRagConfig> {
  const current = await getEffectiveRagConfig(userId);
  const next: StoredRagConfig = {
    embeddingBaseUrl:
      patch.embeddingBaseUrl !== undefined
        ? patch.embeddingBaseUrl.trim()
        : current.embeddingBaseUrl,
    embeddingApiKey: patch.clearEmbeddingApiKey
      ? ''
      : patch.embeddingApiKey?.trim()
        ? patch.embeddingApiKey.trim()
        : current.embeddingApiKey,
    embeddingModel:
      patch.embeddingModel !== undefined ? patch.embeddingModel.trim() : current.embeddingModel,
    embeddingDimensions:
      patch.embeddingDimensions !== undefined
        ? patch.embeddingDimensions && patch.embeddingDimensions > 0
          ? Math.round(patch.embeddingDimensions)
          : null
        : current.embeddingDimensions,
    rerankBaseUrl:
      patch.rerankBaseUrl !== undefined ? patch.rerankBaseUrl.trim() : current.rerankBaseUrl,
    rerankApiKey: patch.clearRerankApiKey
      ? ''
      : patch.rerankApiKey?.trim()
        ? patch.rerankApiKey.trim()
        : current.rerankApiKey,
    rerankModel:
      patch.rerankModel !== undefined ? patch.rerankModel.trim() : current.rerankModel,
    enableLlmRerank:
      patch.enableLlmRerank !== undefined ? Boolean(patch.enableLlmRerank) : current.enableLlmRerank,
    updatedAt: Date.now(),
  };

  const persisted: StoredRagConfig = {
    ...next,
    embeddingApiKey: encryptSecret(next.embeddingApiKey),
    rerankApiKey: encryptSecret(next.rerankApiKey),
  };

  const db = await getD1();
  await db
    .prepare(
      `INSERT INTO user_rag_configs (user_id, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`
    )
    .bind(userId, JSON.stringify(persisted), next.updatedAt)
    .run();

  return getMaskedRagConfig(userId);
}
