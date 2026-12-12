import type {
  DecisionExecutionMode,
  DecisionMetricSnapshot,
  DecisionOutcomeEvaluation,
  DecisionOutcomeStatus,
} from '@/lib/db/decision-outcomes-db';
import type { PatrolAnomaly } from '@/lib/patrol/types';
import { chunkDocument } from './chunker';
import { knowledgeScope } from './kb-search-repo';
import {
  buildApprovalDecisionDoc,
  buildPatrolReportDoc,
  BUILTIN_PLAYBOOK_MARKDOWN,
} from './doc-builders';
import { computeRecencyMultiplier, isWeakEvidence, reciprocalRankFusion } from './fusion';
import {
  deleteDocumentBySourceRef,
  findDocumentBySourceRef,
  getEffectiveRagConfig,
  listChunksNeedingEmbedding,
  type RawChunkRow,
  searchFtsCandidates,
  searchVectorCandidates,
  sha256Hex,
  updateChunkEmbeddings,
  upsertDocumentWithChunks,
} from './kb-repo';
import {
  embedTextsWithFallback,
  rerankWithFallback,
  resolveEmbeddingTarget,
} from './provider-adapter';
import { extractSkusAndAsins } from './tokenizer';
import type {
  KbDocType,
  RagRetrievalMode,
  RagRuntimeCredentials,
  RagSearchCitation,
  RagSearchResult,
  ScoredChunkCandidate,
} from './types';

export { BUILTIN_PLAYBOOK_MARKDOWN };

/**
 * SellBino Agentic RAG 统一编排服务
 *
 * 覆盖：
 * 1. 自动切片入库（内置 Playbook、店铺 SOP、历史早检复盘、HITL 审批变更记录）
 * 2. 四级优雅降级混合检索（FTS5 + Embedding -> RRF -> L1/L2/L3 Rerank）
 * 3. 低置信度拒答提示与 [KB-n] 证据溯源
 * 文档 Markdown 模板拼装逻辑已拆至 ./doc-builders。
 */

/** 合并工作区保存的可选独立 Embedding/Rerank 配置与当前请求激活的模型凭证 */
export async function mergeRuntimeRagCredentials(
  workspaceUserId: string,
  runtimeCreds?: RagRuntimeCredentials
): Promise<RagRuntimeCredentials> {
  const saved = await getEffectiveRagConfig(workspaceUserId);
  return {
    chatBaseUrl: runtimeCreds?.chatBaseUrl,
    chatApiKey: runtimeCreds?.chatApiKey,
    chatModel: runtimeCreds?.chatModel,
    embeddingBaseUrl: runtimeCreds?.embeddingBaseUrl || saved.embeddingBaseUrl || undefined,
    embeddingApiKey: runtimeCreds?.embeddingApiKey || saved.embeddingApiKey || undefined,
    embeddingModel: runtimeCreds?.embeddingModel || saved.embeddingModel || undefined,
    embeddingDimensions:
      runtimeCreds?.embeddingDimensions ?? saved.embeddingDimensions ?? undefined,
    rerankBaseUrl: runtimeCreds?.rerankBaseUrl || saved.rerankBaseUrl || undefined,
    rerankApiKey: runtimeCreds?.rerankApiKey || saved.rerankApiKey || undefined,
    rerankModel: runtimeCreds?.rerankModel || saved.rerankModel || undefined,
    enableLlmRerank: runtimeCreds?.enableLlmRerank ?? saved.enableLlmRerank,
  };
}

/** 通用文档切片与写入入口（内容未变自动跳过；Embedding 失败时优雅降级为纯 FTS5 入库） */
export async function ingestDocumentToKb(params: {
  userId: string;
  docType: KbDocType;
  sourceRef: string;
  title: string;
  content: string;
  extraSkus?: string[];
  creds?: RagRuntimeCredentials;
  createdAt?: number;
  forceReindex?: boolean;
}): Promise<{
  skipped: boolean;
  docId: string;
  chunkCount: number;
  embedded: boolean;
  degradedReason?: string;
}> {
  const cleanContent = params.content.trim();
  if (!cleanContent) {
    return { skipped: true, docId: '', chunkCount: 0, embedded: false };
  }

  const contentHash = sha256Hex(`${params.title}\n${cleanContent}`);
  if (!params.forceReindex) {
    const existing = await findDocumentBySourceRef(params.userId, params.sourceRef);
    if (existing && existing.contentHash === contentHash) {
      return { skipped: true, docId: existing.id, chunkCount: 0, embedded: true };
    }
  }

  const chunks = chunkDocument(params.title, cleanContent);
  if (chunks.length === 0) {
    return { skipped: true, docId: '', chunkCount: 0, embedded: false };
  }

  const mergedCreds = await mergeRuntimeRagCredentials(params.userId, params.creds);
  const embedRes = await embedTextsWithFallback(
    chunks.map((c) => c.content),
    mergedCreds
  );

  const skuSet = new Set<string>([
    ...(params.extraSkus ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean),
    ...extractSkusAndAsins(`${params.title}\n${cleanContent}`),
  ]);

  const saved = await upsertDocumentWithChunks({
    userId: params.userId,
    docType: params.docType,
    sourceRef: params.sourceRef,
    title: params.title,
    content: cleanContent,
    skus: Array.from(skuSet),
    contentHash,
    chunks,
    vectors: embedRes.ok ? embedRes.vectors : chunks.map(() => null),
    embeddingModel: embedRes.ok ? embedRes.modelKey : null,
    embeddingDim: embedRes.ok ? embedRes.dim : null,
    createdAt: params.createdAt,
  });

  return {
    skipped: false,
    docId: saved.docId,
    chunkCount: saved.chunkCount,
    embedded: embedRes.ok,
    degradedReason: embedRes.degradedReason,
  };
}

/** 将手工来源与系统归档分开，自定义来源键只在各自命名空间内幂等更新。 */
export async function ingestManualDocumentToKb(params: Parameters<typeof ingestDocumentToKb>[0]) {
  const history = params.docType === 'approval' || params.docType === 'patrol';
  const prefix = history
    ? `archive:${await knowledgeScope(params.userId)}:manual:${params.docType}:`
    : `manual:${params.docType}:`;
  const sourceRef = params.sourceRef.startsWith(prefix) ? params.sourceRef : prefix + params.sourceRef;
  const tag = history ? '[人工录入·非执行回执]' : '[人工录入]';
  return ingestDocumentToKb({
    ...params,
    sourceRef,
    title: params.title.startsWith(tag) ? params.title : `${tag} ${params.title}`,
  });
}

/** 同步店铺专属 SOP 到知识库：非空则切片重索引，清空则同步删除旧索引防脏召回 */
export async function syncCustomSopInKb(params: {
  userId: string;
  customSop?: string;
  creds?: RagRuntimeCredentials;
  forceReindex?: boolean;
}): Promise<void> {
  const trimmed = params.customSop?.trim() || '';
  if (!trimmed) {
    await deleteDocumentBySourceRef(params.userId, 'sop:workspace-custom');
    return;
  }
  await ingestDocumentToKb({
    userId: params.userId,
    docType: 'sop',
    sourceRef: 'sop:workspace-custom',
    title: '当前店铺专属运营 SOP',
    content: `# 店铺专属运营 SOP\n\n${trimmed}`,
    creds: params.creds,
    forceReindex: params.forceReindex,
  });
}

/**
 * 将运营对诊断结论的「误报 / 需修正」反馈同步写入知识库（归类于 sop 以获得最高检索权重）：
 * - 标注为 false_positive / needs_edit 时按固定 sourceRef 原地更新，供后续排查与早检召回；
 * - 若操作人改回 helpful，自动删除该条纠偏索引防脏召回。
 */
export async function syncDiagnosticFeedbackToKb(params: {
  workspaceUserId: string;
  actorUserId: string;
  actorName?: string;
  messageId: string;
  rating: 'helpful' | 'needs_edit' | 'false_positive';
  note?: string;
  messageExcerpt?: string;
  updatedAt?: number;
  creds?: RagRuntimeCredentials;
}): Promise<void> {
  const sourceRef = `feedback:${params.actorUserId}:${params.messageId}`;
  const cleanNote = (params.note ?? '').trim();
  const cleanExcerpt = (params.messageExcerpt ?? '').trim();

  if (params.rating === 'helpful' || (!cleanNote && !cleanExcerpt)) {
    await deleteDocumentBySourceRef(params.workspaceUserId, sourceRef);
    return;
  }

  const label = params.rating === 'false_positive' ? '误报纠正' : '结论需修正';
  const dateStr = new Date(params.updatedAt ?? Date.now()).toISOString().slice(0, 10);
  const title = `[运营纠偏·${label}] ${dateStr}${cleanNote ? ` · ${cleanNote.slice(0, 28)}` : ''}`;
  const content = [
    `# 运营人工诊断纠偏记录（${label}）`,
    `- 标注日期：${dateStr}`,
    `- 标注人：${params.actorName || '运营成员'}`,
    '- 记录性质：工作区成员反馈，未绑定站点，需结合当次数据核对。',
    ...(cleanNote ? [`- 运营纠偏说明：${cleanNote}`] : []),
    ...(cleanExcerpt ? [`- 原诊断摘要：${cleanExcerpt}`] : []),
  ].join('\n');

  await ingestDocumentToKb({
    userId: params.workspaceUserId,
    docType: 'sop',
    sourceRef,
    title,
    content,
    creds: params.creds,
    createdAt: params.updatedAt,
  });
}

/** 懒加载同步内置亚马逊运营手册 + 店铺自定义 SOP（哈希未变几乎零开销） */
export async function ensureWorkspaceKnowledgeSeeded(params: {
  userId: string;
  customSop?: string;
  creds?: RagRuntimeCredentials;
}): Promise<void> {
  await ingestDocumentToKb({
    userId: params.userId,
    docType: 'playbook',
    sourceRef: 'playbook:builtin-v1',
    title: '亚马逊老运营实操手册（内置规则库）',
    content: BUILTIN_PLAYBOOK_MARKDOWN,
    creds: params.creds,
  });

  await syncCustomSopInKb({
    userId: params.userId,
    customSop: params.customSop,
    creds: params.creds,
  });
}

/** 自动沉淀历史早检复盘报告至知识库（显式标注为历史诊断建议，未验证采纳后效果） */
export async function ingestPatrolReportToKb(params: {
  userId: string;
  reportScope: string;
  runId: string;
  dateLabel: string;
  anomalies: PatrolAnomaly[];
  reportMarkdown: string;
  creds?: RagRuntimeCredentials;
}): Promise<void> {
  const doc = buildPatrolReportDoc({
    dateLabel: params.dateLabel,
    anomalies: params.anomalies,
    reportMarkdown: params.reportMarkdown,
  });
  await ingestDocumentToKb({
    userId: params.userId,
    docType: 'patrol',
    sourceRef: `archive:${params.reportScope}:patrol:${params.runId}`,
    title: doc.title,
    content: doc.content,
    extraSkus: doc.extraSkus,
    creds: params.creds,
  });
}

/** 自动沉淀运营已批准的 HITL 审批记录及后窗观察至知识库（支持按同一 sourceRef 原地更新） */
export async function ingestApprovalDecisionToKb(params: {
  userId: string;
  decisionId?: string;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  executionMode?: DecisionExecutionMode;
  executionStatus?: string;
  baseline?: DecisionMetricSnapshot | null;
  outcomeStatus?: DecisionOutcomeStatus;
  outcome?: DecisionOutcomeEvaluation | null;
  outcomeSummary?: string;
  evalDueAt?: number | null;
  createdAt?: number;
  creds?: RagRuntimeCredentials;
}): Promise<void> {
  const doc = buildApprovalDecisionDoc(params);
  await ingestDocumentToKb({
    userId: params.userId,
    docType: 'approval',
    sourceRef: `approval:${params.callId}`,
    title: doc.title,
    content: doc.content,
    extraSkus: doc.extraSkus,
    createdAt: doc.createdAt,
    creds: params.creds,
  });
}

/** 一键为当前工作区补算缺失或过期模型的向量（当用户刚从 DeepSeek 切到 OpenAI 时自动自愈） */
export async function backfillWorkspaceEmbeddings(
  userId: string,
  creds?: RagRuntimeCredentials,
  batchLimit = 64
): Promise<{ updated: number; modelKey: string | null; degradedReason?: string }> {
  const merged = await mergeRuntimeRagCredentials(userId, creds);
  const target = resolveEmbeddingTarget(merged);
  if (!target.enabled) {
    return { updated: 0, modelKey: null, degradedReason: target.skipReason };
  }

  const pending = await listChunksNeedingEmbedding(userId, target.modelKey, batchLimit);
  if (pending.length === 0) {
    return { updated: 0, modelKey: target.modelKey };
  }

  const embedRes = await embedTextsWithFallback(
    pending.map((p) => p.content),
    merged
  );
  if (!embedRes.ok || !embedRes.modelKey || !embedRes.dim) {
    return { updated: 0, modelKey: null, degradedReason: embedRes.degradedReason };
  }

  await updateChunkEmbeddings(
    pending.map((p, idx) => ({
      id: p.id,
      vector: embedRes.vectors[idx],
      modelKey: embedRes.modelKey!,
      dim: embedRes.dim!,
    }))
  );

  return { updated: pending.length, modelKey: embedRes.modelKey };
}

/**
 * 核心混合检索引擎：
 *   FTS5 (BM25) + Vector (Cosine) -> RRF (k=60) + 轻量时效加权 -> 三级 Rerank -> [KB-n] 溯源输出
 */
export async function hybridSearchKnowledge(params: {
  userId: string;
  query: string;
  docTypes?: KbDocType[];
  skuFilter?: string;
  topK?: number;
  creds?: RagRuntimeCredentials;
}): Promise<RagSearchResult> {
  const startedAt = Date.now();
  const topK = Math.max(1, Math.min(8, params.topK ?? 5));
  const degradedReasons: string[] = [];

  const [mergedCreds, reportScope] = await Promise.all([
    mergeRuntimeRagCredentials(params.userId, params.creds),
    knowledgeScope(params.userId),
  ]);
  const [ftsRows, queryEmbed] = await Promise.all([
    searchFtsCandidates({
      userId: params.userId,
      reportScope,
      query: params.query,
      docTypes: params.docTypes,
      skuFilter: params.skuFilter,
      limit: 20,
    }),
    embedTextsWithFallback([params.query], mergedCreds, 6000),
  ]);

  let vectorRows: RawChunkRow[] = [];
  if (queryEmbed.ok && queryEmbed.vectors[0] && queryEmbed.modelKey && queryEmbed.dim) {
    vectorRows = await searchVectorCandidates({
      userId: params.userId,
      reportScope,
      queryVector: queryEmbed.vectors[0],
      embeddingModel: queryEmbed.modelKey,
      embeddingDim: queryEmbed.dim,
      docTypes: params.docTypes,
      skuFilter: params.skuFilter,
      limit: 20,
    });
    if (vectorRows.length === 0) {
      degradedReasons.push('vector_no_matching_chunks');
    }
  } else if (queryEmbed.degradedReason) {
    degradedReasons.push(queryEmbed.degradedReason);
  }

  const chunkMetaMap = new Map<string, RawChunkRow>();
  for (const r of ftsRows) chunkMetaMap.set(r.chunk.id, r);
  for (const r of vectorRows) {
    if (!chunkMetaMap.has(r.chunk.id)) chunkMetaMap.set(r.chunk.id, r);
  }

  const rankedLists = [];
  if (ftsRows.length > 0) {
    rankedLists.push({
      source: 'fts5',
      items: ftsRows.map((r) => ({ id: r.chunk.id, score: r.score })),
      weight: 1.0,
    });
  }
  if (vectorRows.length > 0) {
    rankedLists.push({
      source: 'vector',
      items: vectorRows.map((r) => ({ id: r.chunk.id, score: r.score })),
      weight: 1.0,
    });
  }

  const fused = reciprocalRankFusion(rankedLists, 60);
  const now = Date.now();
  const candidates: ScoredChunkCandidate[] = fused
    .map((entry) => {
      const meta = chunkMetaMap.get(entry.id);
      if (!meta) return null;
      const recencyMult = computeRecencyMultiplier(meta.chunk.createdAt, meta.chunk.docType, now);
      const rrfWithRecency = entry.rrfScore * recencyMult;
      return {
        chunk: meta.chunk,
        docTitle: meta.docTitle,
        ftsRank: entry.ranks.fts5,
        ftsScore: entry.scores.fts5,
        vectorRank: entry.ranks.vector,
        vectorScore: entry.scores.vector,
        rrfScore: rrfWithRecency,
        finalScore: rrfWithRecency,
      } as ScoredChunkCandidate;
    })
    .filter((c): c is ScoredChunkCandidate => Boolean(c))
    .sort((a, b) => b.rrfScore - a.rrfScore);

  if (candidates.length === 0) {
    return {
      query: params.query,
      retrievalMode: vectorRows.length > 0 ? 'hybrid+rrf' : 'fts5_only',
      degradedReasons,
      embeddingModelUsed: queryEmbed.modelKey,
      rerankModelUsed: null,
      candidateStats: {
        ftsHits: ftsRows.length,
        vectorHits: vectorRows.length,
        fusedCount: 0,
        returnedCount: 0,
      },
      lowConfidence: true,
      latencyMs: Date.now() - startedAt,
      hits: [],
    };
  }

  const rerankRes = await rerankWithFallback({
    query: params.query,
    candidates,
    creds: mergedCreds,
    topK,
  });
  if (rerankRes.degradedReason) {
    degradedReasons.push(rerankRes.degradedReason);
  }

  const usedHybrid = vectorRows.length > 0;
  let retrievalMode: RagRetrievalMode;
  if (usedHybrid) {
    retrievalMode =
      rerankRes.mode === 'cross_encoder'
        ? 'hybrid+cross_encoder'
        : rerankRes.mode === 'llm_rerank'
          ? 'hybrid+llm_rerank'
          : 'hybrid+rrf';
  } else {
    retrievalMode =
      rerankRes.mode === 'cross_encoder'
        ? 'fts5+cross_encoder'
        : rerankRes.mode === 'llm_rerank'
          ? 'fts5+llm_rerank'
          : 'fts5_only';
  }

  const lowConfidence = isWeakEvidence(rerankRes.candidates[0], rerankRes.mode !== 'rrf_fallback');

  const filtered =
    rerankRes.mode !== 'rrf_fallback'
      ? rerankRes.candidates.filter((c) => (c.rerankScore ?? 0) >= 0.45)
      : rerankRes.candidates;

  const hits: RagSearchCitation[] = filtered.map((c, i) => {
    const matchedBy: Array<'fts5' | 'vector' | 'rerank'> = [];
    if (c.ftsRank) matchedBy.push('fts5');
    if (c.vectorRank) matchedBy.push('vector');
    if (c.rerankScore !== undefined) matchedBy.push('rerank');
    return {
      citationId: `KB-${i + 1}`,
      chunkId: c.chunk.id,
      docId: c.chunk.docId,
      docType: c.chunk.docType,
      title: c.docTitle,
      heading: c.chunk.heading,
      snippet: c.chunk.content,
      skus: c.chunk.skus,
      createdAt: c.chunk.createdAt,
      score: Number(c.finalScore.toFixed(4)),
      matchedBy,
    };
  });

  return {
    query: params.query,
    retrievalMode,
    degradedReasons,
    embeddingModelUsed: queryEmbed.modelKey,
    rerankModelUsed: rerankRes.modelUsed,
    candidateStats: {
      ftsHits: ftsRows.length,
      vectorHits: vectorRows.length,
      fusedCount: candidates.length,
      returnedCount: hits.length,
    },
    lowConfidence: lowConfidence || hits.length === 0,
    latencyMs: Date.now() - startedAt,
    hits,
  };
}
