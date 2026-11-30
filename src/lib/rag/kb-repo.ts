import crypto from 'node:crypto';
import { getD1 } from '@/lib/db/d1';
import { decryptSecret, encryptSecret } from '@/lib/security/crypto';
import type { GeneratedChunk } from './chunker';
import { cosineSimilarity } from './fusion';
import { buildFtsMatchQuery } from './tokenizer';
import type {
  KbChunkRecord,
  KbDocType,
  KbDocumentRecord,
  MaskedRagConfig,
  StoredRagConfig,
} from './types';

/**
 * SellBino Cloudflare D1 知识库与 RAG 配置存储层（严格按 user_id / workspaceUserId 隔离）
 */

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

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

export async function findDocumentBySourceRef(
  userId: string,
  sourceRef: string
): Promise<{ id: string; contentHash: string } | null> {
  const db = await getD1();
  const row = await db
    .prepare('SELECT id, content_hash FROM kb_documents WHERE user_id = ? AND source_ref = ?')
    .bind(userId, sourceRef)
    .first<{ id: string; content_hash: string }>();
  if (!row) return null;
  return { id: row.id, contentHash: row.content_hash };
}

export async function upsertDocumentWithChunks(params: {
  userId: string;
  docType: KbDocType;
  sourceRef: string;
  title: string;
  content: string;
  skus: string[];
  contentHash: string;
  chunks: GeneratedChunk[];
  vectors: Array<number[] | null>;
  embeddingModel: string | null;
  embeddingDim: number | null;
  createdAt?: number;
}): Promise<{ docId: string; chunkCount: number }> {
  const db = await getD1();
  const existing = await findDocumentBySourceRef(params.userId, params.sourceRef);
  const now = params.createdAt ?? Date.now();
  const docId = existing?.id ?? `kbd-${crypto.randomUUID().slice(0, 12)}`;

  // 查出旧 chunk IDs，确保 FTS5 索引表同步清理无残留
  const oldChunksRes = existing
    ? await db
        .prepare('SELECT id FROM kb_chunks WHERE doc_id = ? AND user_id = ?')
        .bind(docId, params.userId)
        .all<{ id: string }>()
    : { results: [] };

  const statements = [];

  for (const old of oldChunksRes.results ?? []) {
    statements.push(db.prepare('DELETE FROM kb_chunks_fts WHERE chunk_id = ?').bind(old.id));
  }
  if (existing) {
    statements.push(
      db.prepare('DELETE FROM kb_chunks WHERE doc_id = ? AND user_id = ?').bind(docId, params.userId)
    );
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO kb_documents (
          id, user_id, doc_type, source_ref, title, content, skus_json, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, source_ref) DO UPDATE SET
          doc_type = excluded.doc_type,
          title = excluded.title,
          content = excluded.content,
          skus_json = excluded.skus_json,
          content_hash = excluded.content_hash,
          updated_at = excluded.updated_at`
      )
      .bind(
        docId,
        params.userId,
        params.docType,
        params.sourceRef,
        params.title,
        params.content,
        JSON.stringify(params.skus),
        params.contentHash,
        now,
        Date.now()
      )
  );

  for (let i = 0; i < params.chunks.length; i++) {
    const ch = params.chunks[i];
    const vec = params.vectors[i] ?? null;
    const chunkId = `${docId}#${ch.chunkIndex}`;

    statements.push(
      db
        .prepare(
          `INSERT INTO kb_chunks (
            id, doc_id, user_id, doc_type, chunk_index, heading, content, fts_tokens,
            skus_json, embedding_json, embedding_model, embedding_dim, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          chunkId,
          docId,
          params.userId,
          params.docType,
          ch.chunkIndex,
          ch.heading,
          ch.content,
          ch.ftsTokens,
          JSON.stringify(ch.skus),
          vec ? JSON.stringify(vec) : null,
          vec ? params.embeddingModel : null,
          vec ? params.embeddingDim : null,
          now
        )
    );

    statements.push(
      db
        .prepare(
          `INSERT INTO kb_chunks_fts (chunk_id, user_id, doc_type, fts_tokens)
           VALUES (?, ?, ?, ?)`
        )
        .bind(chunkId, params.userId, params.docType, ch.ftsTokens)
    );
  }

  await db.batch(statements);
  return { docId, chunkCount: params.chunks.length };
}

export async function deleteKnowledgeDocument(userId: string, docId: string): Promise<boolean> {
  const db = await getD1();
  const chunks = await db
    .prepare('SELECT id FROM kb_chunks WHERE doc_id = ? AND user_id = ?')
    .bind(docId, userId)
    .all<{ id: string }>();

  const stmts = (chunks.results ?? []).map((c) =>
    db.prepare('DELETE FROM kb_chunks_fts WHERE chunk_id = ?').bind(c.id)
  );
  stmts.push(
    db.prepare('DELETE FROM kb_chunks WHERE doc_id = ? AND user_id = ?').bind(docId, userId),
    db.prepare('DELETE FROM kb_documents WHERE id = ? AND user_id = ?').bind(docId, userId)
  );

  await db.batch(stmts);
  return true;
}

export async function deleteDocumentBySourceRef(userId: string, sourceRef: string): Promise<boolean> {
  const existing = await findDocumentBySourceRef(userId, sourceRef);
  if (!existing) return false;
  return deleteKnowledgeDocument(userId, existing.id);
}

export async function listKnowledgeDocuments(
  userId: string,
  docType?: KbDocType
): Promise<KbDocumentRecord[]> {
  const db = await getD1();
  const sql = docType
    ? `SELECT id, user_id, doc_type, source_ref, title, content, skus_json, content_hash, created_at, updated_at
       FROM kb_documents WHERE user_id = ? AND doc_type = ? ORDER BY updated_at DESC LIMIT 80`
    : `SELECT id, user_id, doc_type, source_ref, title, content, skus_json, content_hash, created_at, updated_at
       FROM kb_documents WHERE user_id = ? ORDER BY updated_at DESC LIMIT 80`;

  const stmt = docType ? db.prepare(sql).bind(userId, docType) : db.prepare(sql).bind(userId);
  const { results } = await stmt.all<{
    id: string;
    user_id: string;
    doc_type: KbDocType;
    source_ref: string;
    title: string;
    content: string;
    skus_json: string;
    content_hash: string;
    created_at: number;
    updated_at: number;
  }>();

  return (results ?? []).map((r) => ({
    id: r.id,
    userId: r.user_id,
    docType: r.doc_type,
    sourceRef: r.source_ref,
    title: r.title,
    content: r.content,
    skus: safeParseStringArray(r.skus_json),
    contentHash: r.content_hash,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function getKnowledgeStats(userId: string): Promise<{
  totalDocs: number;
  totalChunks: number;
  embeddedChunks: number;
  byDocType: Record<string, number>;
}> {
  const db = await getD1();
  const [docCounts, chunkStats] = await Promise.all([
    db
      .prepare('SELECT doc_type, COUNT(*) as cnt FROM kb_documents WHERE user_id = ? GROUP BY doc_type')
      .bind(userId)
      .all<{ doc_type: string; cnt: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) as total,
                SUM(CASE WHEN embedding_json IS NOT NULL THEN 1 ELSE 0 END) as embedded
         FROM kb_chunks WHERE user_id = ?`
      )
      .bind(userId)
      .first<{ total?: number; embedded?: number }>(),
  ]);

  const byDocType: Record<string, number> = {};
  let totalDocs = 0;
  for (const row of docCounts.results ?? []) {
    byDocType[row.doc_type] = Number(row.cnt || 0);
    totalDocs += Number(row.cnt || 0);
  }

  return {
    totalDocs,
    totalChunks: Number(chunkStats?.total || 0),
    embeddedChunks: Number(chunkStats?.embedded || 0),
    byDocType,
  };
}

export interface RawChunkRow {
  chunk: KbChunkRecord;
  docTitle: string;
  score: number;
}

function safeParseStringArray(jsonStr?: string): string[] {
  if (!jsonStr) return [];
  try {
    const arr = JSON.parse(jsonStr);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

function safeParseVector(jsonStr?: string | null): number[] | null {
  if (!jsonStr) return null;
  try {
    const arr = JSON.parse(jsonStr);
    return Array.isArray(arr) && arr.length > 0 ? arr : null;
  } catch {
    return null;
  }
}

function matchesSkuFilter(skus: string[], content: string, skuFilter?: string): boolean {
  if (!skuFilter?.trim()) return true;
  const target = skuFilter.trim().toLowerCase();
  if (skus.some((s) => s.toLowerCase().includes(target))) return true;
  return content.toLowerCase().includes(target);
}

/**
 * 第 1 路：Cloudflare D1 SQLite FTS5 BM25 关键词检索
 */
export async function searchFtsCandidates(params: {
  userId: string;
  query: string;
  docTypes?: KbDocType[];
  skuFilter?: string;
  limit?: number;
}): Promise<RawChunkRow[]> {
  const { matchExpr } = buildFtsMatchQuery(params.query);
  if (!matchExpr) return [];

  const db = await getD1();
  const limit = Math.max(5, Math.min(40, params.limit ?? 20));
  const typeList = params.docTypes?.filter(Boolean) ?? [];

  const typeClause =
    typeList.length > 0 ? `AND c.doc_type IN (${typeList.map(() => '?').join(',')})` : '';

  const sql = `
    SELECT c.id, c.doc_id, c.user_id, c.doc_type, c.chunk_index, c.heading,
           c.content, c.fts_tokens, c.skus_json, c.embedding_model, c.embedding_dim,
           c.created_at, d.title AS doc_title, bm25(kb_chunks_fts) AS bm25_rank
    FROM kb_chunks_fts f
    JOIN kb_chunks c ON c.id = f.chunk_id
    JOIN kb_documents d ON d.id = c.doc_id
    WHERE f.fts_tokens MATCH ?
      AND c.user_id = ?
      ${typeClause}
    ORDER BY bm25_rank ASC
    LIMIT ?
  `;

  try {
    const { results } = await db
      .prepare(sql)
      .bind(matchExpr, params.userId, ...typeList, limit * 2)
      .all<{
        id: string;
        doc_id: string;
        user_id: string;
        doc_type: KbDocType;
        chunk_index: number;
        heading: string;
        content: string;
        fts_tokens: string;
        skus_json: string;
        embedding_model: string | null;
        embedding_dim: number | null;
        created_at: number;
        doc_title: string;
        bm25_rank: number;
      }>();

    const rows: RawChunkRow[] = [];
    for (const r of results ?? []) {
      const skus = safeParseStringArray(r.skus_json);
      if (!matchesSkuFilter(skus, r.content, params.skuFilter)) continue;
      // SQLite bm25() 越小（越负）越相关，转成正向得分便于观察
      const positiveScore = Math.max(0, -Number(r.bm25_rank || 0));
      rows.push({
        docTitle: r.doc_title,
        score: positiveScore,
        chunk: {
          id: r.id,
          docId: r.doc_id,
          userId: r.user_id,
          docType: r.doc_type,
          chunkIndex: r.chunk_index,
          heading: r.heading,
          content: r.content,
          ftsTokens: r.fts_tokens,
          skus,
          embedding: null,
          embeddingModel: r.embedding_model,
          embeddingDim: r.embedding_dim,
          createdAt: r.created_at,
        },
      });
      if (rows.length >= limit) break;
    }
    return rows;
  } catch {
    return [];
  }
}

/**
 * 第 2 路：向量语义检索（严格按 embedding_model + embedding_dim 过滤，杜绝跨模型维度污染）
 */
export async function searchVectorCandidates(params: {
  userId: string;
  queryVector: number[];
  embeddingModel: string;
  embeddingDim: number;
  docTypes?: KbDocType[];
  skuFilter?: string;
  limit?: number;
}): Promise<RawChunkRow[]> {
  if (params.queryVector.length !== params.embeddingDim) return [];

  const db = await getD1();
  const limit = Math.max(5, Math.min(40, params.limit ?? 20));
  const typeList = params.docTypes?.filter(Boolean) ?? [];
  const typeClause =
    typeList.length > 0 ? `AND c.doc_type IN (${typeList.map(() => '?').join(',')})` : '';

  const sql = `
    SELECT c.id, c.doc_id, c.user_id, c.doc_type, c.chunk_index, c.heading,
           c.content, c.fts_tokens, c.skus_json, c.embedding_json, c.embedding_model,
           c.embedding_dim, c.created_at, d.title AS doc_title
    FROM kb_chunks c
    JOIN kb_documents d ON d.id = c.doc_id
    WHERE c.user_id = ?
      AND c.embedding_model = ?
      AND c.embedding_dim = ?
      AND c.embedding_json IS NOT NULL
      ${typeClause}
    ORDER BY c.created_at DESC
    LIMIT 600
  `;

  try {
    const { results } = await db
      .prepare(sql)
      .bind(params.userId, params.embeddingModel, params.embeddingDim, ...typeList)
      .all<{
        id: string;
        doc_id: string;
        user_id: string;
        doc_type: KbDocType;
        chunk_index: number;
        heading: string;
        content: string;
        fts_tokens: string;
        skus_json: string;
        embedding_json: string | null;
        embedding_model: string | null;
        embedding_dim: number | null;
        created_at: number;
        doc_title: string;
      }>();

    const scored: RawChunkRow[] = [];
    for (const r of results ?? []) {
      const skus = safeParseStringArray(r.skus_json);
      if (!matchesSkuFilter(skus, r.content, params.skuFilter)) continue;
      const vec = safeParseVector(r.embedding_json);
      if (!vec) continue;
      const sim = cosineSimilarity(params.queryVector, vec);
      if (sim <= 0.15) continue;
      scored.push({
        docTitle: r.doc_title,
        score: sim,
        chunk: {
          id: r.id,
          docId: r.doc_id,
          userId: r.user_id,
          docType: r.doc_type,
          chunkIndex: r.chunk_index,
          heading: r.heading,
          content: r.content,
          ftsTokens: r.fts_tokens,
          skus,
          embedding: null,
          embeddingModel: r.embedding_model,
          embeddingDim: r.embedding_dim,
          createdAt: r.created_at,
        },
      });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit);
  } catch {
    return [];
  }
}

/** 找出尚未计算向量、或向量模型已过期的切片（用于补算/切换服务商后重建索引） */
export async function listChunksNeedingEmbedding(
  userId: string,
  targetModelKey: string,
  limit = 64
): Promise<Array<{ id: string; content: string }>> {
  const db = await getD1();
  const { results } = await db
    .prepare(
      `SELECT id, content FROM kb_chunks
       WHERE user_id = ?
         AND (embedding_json IS NULL OR embedding_model IS NULL OR embedding_model != ?)
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .bind(userId, targetModelKey, limit)
    .all<{ id: string; content: string }>();
  return results ?? [];
}

export async function updateChunkEmbeddings(
  updates: Array<{ id: string; vector: number[]; modelKey: string; dim: number }>
): Promise<void> {
  if (updates.length === 0) return;
  const db = await getD1();
  const stmts = updates.map((u) =>
    db
      .prepare(
        `UPDATE kb_chunks
         SET embedding_json = ?, embedding_model = ?, embedding_dim = ?
         WHERE id = ?`
      )
      .bind(JSON.stringify(u.vector), u.modelKey, u.dim, u.id)
  );
  await db.batch(stmts);
}
