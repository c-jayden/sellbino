import { getD1 } from '@/lib/db/d1';
import { cosineSimilarity } from './fusion';
import { buildFtsMatchQuery } from './tokenizer';
import type { KbChunkRecord, KbDocType } from './types';

/** 知识库 FTS5 关键词召回、向量语义召回与缺失向量补算仓库 */

export interface RawChunkRow {
  chunk: KbChunkRecord;
  docTitle: string;
  score: number;
}

export function safeParseStringArray(jsonStr?: string): string[] {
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

/** 第 1 路：Cloudflare D1 SQLite FTS5 BM25 关键词检索 */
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

/** 第 2 路：向量语义检索（严格按 embedding_model + embedding_dim 过滤，杜绝跨模型维度污染） */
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
