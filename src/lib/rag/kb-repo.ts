import crypto from 'node:crypto';
import { getD1 } from '@/lib/db/d1';
import type { GeneratedChunk } from './chunker';
import { getEffectiveRagConfig, getMaskedRagConfig, updateRagConfig } from './kb-config-repo';
import {
  DOCUMENT_SCOPE_SQL,
  knowledgeScope,
  listChunksNeedingEmbedding,
  type RawChunkRow,
  safeParseStringArray,
  searchFtsCandidates,
  searchVectorCandidates,
  updateChunkEmbeddings,
} from './kb-search-repo';
import type { KbDocType, KbDocumentRecord } from './types';

export {
  getEffectiveRagConfig,
  getMaskedRagConfig,
  listChunksNeedingEmbedding,
  searchFtsCandidates,
  searchVectorCandidates,
  updateChunkEmbeddings,
  updateRagConfig,
  type RawChunkRow,
};

/**
 * SellBino Cloudflare D1 知识库文档 CRUD 存储层（严格按 user_id / workspaceUserId 隔离）
 * RAG 配置读写与 FTS5/向量检索已拆至 ./kb-config-repo 与 ./kb-search-repo。
 */

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/** 按工作区与来源键（source_ref）查找既有文档及其内容哈希，用于幂等去重跳过未变更文档 */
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

/**
 * 在单次 D1 batch 事务内原子替换文档、切片与 FTS5 倒排索引：
 * 先清旧切片的 FTS5 虚表与 chunks，再 UPSERT 主表并写入新切片，避免出现孤立索引或半更新态。
 */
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

/** 删除知识文档并同步清理关联的 kb_chunks 与 kb_chunks_fts 虚表记录 */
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

/** 按工作区列出最近更新的 80 篇知识库文档（可按 docType 过滤） */
export async function listKnowledgeDocuments(
  userId: string,
  docType?: KbDocType
): Promise<KbDocumentRecord[]> {
  const db = await getD1();
  const scope = await knowledgeScope(userId);
  const sql = `SELECT id, user_id, doc_type, source_ref, title, content, skus_json, content_hash, created_at, updated_at
       FROM kb_documents d WHERE user_id = ? AND ${DOCUMENT_SCOPE_SQL} ${docType ? 'AND doc_type = ?' : ''}
       ORDER BY updated_at DESC LIMIT 80`;
  const stmt = db.prepare(sql).bind(userId, scope, scope, ...(docType ? [docType] : []));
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

/** 统计工作区知识库文档总数、切片数、已向量化切片数及按类型分布 */
export async function getKnowledgeStats(userId: string): Promise<{
  totalDocs: number;
  totalChunks: number;
  embeddedChunks: number;
  byDocType: Record<string, number>;
}> {
  const db = await getD1();
  const scope = await knowledgeScope(userId);
  const [docCounts, chunkStats] = await Promise.all([
    db
      .prepare(`SELECT doc_type, COUNT(*) as cnt FROM kb_documents d WHERE user_id = ? AND ${DOCUMENT_SCOPE_SQL} GROUP BY doc_type`)
      .bind(userId, scope, scope)
      .all<{ doc_type: string; cnt: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) as total,
                SUM(CASE WHEN embedding_json IS NOT NULL THEN 1 ELSE 0 END) as embedded
         FROM kb_chunks c JOIN kb_documents d ON d.id = c.doc_id AND d.user_id = c.user_id
         WHERE c.user_id = ? AND ${DOCUMENT_SCOPE_SQL}`
      )
      .bind(userId, scope, scope)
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
