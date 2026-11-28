import { AMAZON_OPERATIONS_PLAYBOOK } from '@/lib/harness/engine/amazon-playbook';
import { PatrolAnomaly } from '@/lib/patrol/types';
import { chunkDocument } from './chunker';
import { computeRecencyMultiplier, reciprocalRankFusion } from './fusion';
import {
  deleteDocumentBySourceRef,
  findDocumentBySourceRef,
  getEffectiveRagConfig,
  listChunksNeedingEmbedding,
  RawChunkRow,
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
import {
  KbDocType,
  RagRetrievalMode,
  RagRuntimeCredentials,
  RagSearchCitation,
  RagSearchResult,
  ScoredChunkCandidate,
} from './types';

/**
 * SellBino Agentic RAG 统一编排服务
 *
 * 覆盖：
 * 1. 自动切片入库（内置 Playbook、店铺 SOP、历史早检复盘、HITL 审批变更记录）
 * 2. 四级优雅降级混合检索（FTS5 + Embedding -> RRF -> L1/L2/L3 Rerank）
 * 3. 低置信度拒答提示与 [KB-n] 证据溯源
 */

/** 扩展版内置运营手册（按章节结构化切片入库，替代把大段长文本硬塞进 System Prompt） */
export const BUILTIN_PLAYBOOK_MARKDOWN = `# 亚马逊老运营实操知识手册

## 样本量守门与归因延迟规则
${AMAZON_OPERATIONS_PLAYBOOK.split('\n').slice(1, 2).join('\n')}
补充实操：若 7 日窗口 ACOS（acos7d）明显优于 30 日窗口（acos30d），说明近期调整已在起效，应继续观察 3~5 天，避免因旧数据拉高 30d 均值而重复降价。

## 商品生命周期分层打法（新品 / 成长 / 成熟 / 清仓）
${AMAZON_OPERATIONS_PLAYBOOK.split('\n').slice(2, 3).join('\n')}
- 新品推广期（launch）：核心目标是拿曝光、积攒出单权重与评论，可接受高于保本线的 ACOS，重点盯紧点击高且完全不相关的废词；严禁直接关停主推词广告。
- 成长爬坡期（growth）：关注全店 TACOS（广告费 / 全店总销售额）是否稳步下降，自然单占比抬升即可适度放量。
- 成熟利润期（mature）：严格锚定真实保本 ACOS（售价减去成本、FBA 费、头程、约 15% 佣金与退货损耗）和目标 ACOS。
- 尾货清仓期（clearance）：忽略断货报警，优先清库存避免长期仓储费。

## 高 ACOS 漏斗归因与温和调价原则
${AMAZON_OPERATIONS_PLAYBOOK.split('\n').slice(3, 5).join('\n')}
- 曝光低：检查竞价是否低于建议出价、预算是否过早花完或核心词未埋入标题前 80 字符。
- 点击率 CTR 偏低：优先看主图差异化、价格竞争力与评分星级，而非盲目加价。
- 转化率 CVR 偏低：检查五点卖点、A+、差评痛点及搜索词相关性，不要靠降竞价解决 Listing 转化问题。
- 温和调价：单次降竞价控制在 10%~20%，单次降幅严禁超过 25% 以免直接断流掉坑位。

## 广告搜索词否定分层（精准否定 vs 词组否定）
- 完全不相关词且 30 天点击 >= 15 次、0 出单：建议添加精准否定（Negative Exact）。
- 核心高相关大词即使暂时 0 出单或 ACOS 偏高：严禁直接否定！应改为拆出独立活动控预算、小幅降出价或优化 Listing 转化。
- 高转化长尾出单词（ACOS 低于目标线且出单 >= 2 单）：应反哺埋入 Listing 标题前 80 字符与五点开头，并考虑单独拉出精准匹配活动扩量。

## FBA 防断货控速与海运在途物流实操
${AMAZON_OPERATIONS_PLAYBOOK.split('\n').slice(5).join('\n')}
- 可售天数 10~21 天且在途海运来不及接上：优先小幅涨价（3%~8%）或温和降广告预算/竞价 15%~25% 控速保排名。
- 可售天数 < 5 天且确认短期无货可上架（非清仓期）：再评估暂停高消耗广告并提示权重损失风险。
- 已送达或接收中（DELIVERED / CHECKED_IN / RECEIVING）超过 7 天仍未转可售：检查货件差异或开 Case 催亚马逊上架。
`;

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
    title: '当前店铺专属运营 SOP（最高优先级）',
    content: `# 店铺专属运营 SOP\n\n${trimmed}`,
    creds: params.creds,
    forceReindex: params.forceReindex,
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

/** 自动沉淀历史早检复盘报告至知识库 */
export async function ingestPatrolReportToKb(params: {
  userId: string;
  runId: string;
  dateLabel: string;
  anomalies: PatrolAnomaly[];
  reportMarkdown: string;
  creds?: RagRuntimeCredentials;
}): Promise<void> {
  const anomalySection =
    params.anomalies.length > 0
      ? `## 触发异常清单\n${params.anomalies
          .map((a) => `- [${a.severity}] ${a.title}：${a.detail}`)
          .join('\n')}`
      : '## 扫描状态\n全店未触发异常阈值。';

  const fullMarkdown = `# 巡检早报复盘 · ${params.dateLabel}\n\n${anomalySection}\n\n## AI 运营诊断结论\n${params.reportMarkdown.trim()}`;
  const extraSkus = params.anomalies.map((a) => a.sku).filter((s): s is string => Boolean(s));

  await ingestDocumentToKb({
    userId: params.userId,
    docType: 'patrol',
    sourceRef: `patrol:${params.runId}`,
    title: `早检复盘 ${params.dateLabel}（${params.anomalies.length} 项异常）`,
    content: fullMarkdown,
    extraSkus,
    creds: params.creds,
  });
}

/** 自动沉淀运营已批准的 HITL 调价 / 改状态 / Listing 修改记录至知识库 */
export async function ingestApprovalDecisionToKb(params: {
  userId: string;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  creds?: RagRuntimeCredentials;
}): Promise<void> {
  const dateStr = new Date().toISOString().slice(0, 10);
  const skuHint = typeof params.args.sku === 'string' ? params.args.sku : '';
  const campaignHint =
    typeof params.args.campaignName === 'string'
      ? params.args.campaignName
      : typeof params.args.campaignId === 'string'
        ? params.args.campaignId
        : '';

  const label = [skuHint, campaignHint].filter(Boolean).join(' / ') || params.toolName;
  const content = [
    `# HITL 人工审批执行记录 · ${dateStr}`,
    `- 执行日期：${dateStr}`,
    `- 写操作工具：${params.toolName}`,
    `- 关联对象：${label}`,
    `- 审批确认参数：${JSON.stringify(params.args)}`,
    `- 执行回执：${JSON.stringify(params.result).slice(0, 600)}`,
  ].join('\n');

  await ingestDocumentToKb({
    userId: params.userId,
    docType: 'approval',
    sourceRef: `approval:${params.callId}`,
    title: `审批变更记录 · ${label} (${dateStr})`,
    content,
    extraSkus: skuHint ? [skuHint] : [],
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

  const mergedCreds = await mergeRuntimeRagCredentials(params.userId, params.creds);

  // 并行启动：第 1 路 FTS5 检索 + 查询文本向量化
  const [ftsRows, queryEmbed] = await Promise.all([
    searchFtsCandidates({
      userId: params.userId,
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

  // RRF (k=60) 融合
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

  // 三级重排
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

  // 低置信度判定（用于防幻觉拒答）：精排最高分 < 0.45 或合法返回空数组均判定低置信度
  const topCandidate = rerankRes.candidates[0];
  const lowConfidence =
    !topCandidate ||
    (rerankRes.mode !== 'rrf_fallback' && (topCandidate.rerankScore ?? 0) < 0.45) ||
    (rerankRes.mode === 'rrf_fallback' &&
      (topCandidate.ftsScore ?? 0) < 2.8 &&
      (topCandidate.vectorScore ?? 0) < 0.42);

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
