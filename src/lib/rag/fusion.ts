import type { KbDocType, ScoredChunkCandidate } from './types';

/**
 * 向量余弦相似度、RRF 倒数排名融合（Reciprocal Rank Fusion）与轻量时效加权
 * 纯无状态计算模块，便于单元测试与离线评测直接复用。
 */

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

export interface RankedIdItem {
  id: string;
  score: number;
}

export interface FusedRankEntry {
  id: string;
  rrfScore: number;
  ranks: Record<string, number>;
  scores: Record<string, number>;
}

/**
 * RRF（Reciprocal Rank Fusion）：
 *   RRF(d) = Σ weight_i / (k + rank_i(d))
 * 默认 k = 60，不依赖不同召回源原始分数量纲，天然抗异常分数干扰。
 */
export function reciprocalRankFusion(
  rankedLists: Array<{ source: string; items: RankedIdItem[]; weight?: number }>,
  k = 60
): FusedRankEntry[] {
  const map = new Map<string, FusedRankEntry>();

  for (const list of rankedLists) {
    const weight = list.weight ?? 1.0;
    list.items.forEach((item, idx) => {
      const rank = idx + 1;
      const contrib = weight / (k + rank);
      let entry = map.get(item.id);
      if (!entry) {
        entry = { id: item.id, rrfScore: 0, ranks: {}, scores: {} };
        map.set(item.id, entry);
      }
      entry.rrfScore += contrib;
      entry.ranks[list.source] = rank;
      entry.scores[list.source] = item.score;
    });
  }

  return Array.from(map.values()).sort((a, b) => b.rrfScore - a.rrfScore);
}

/**
 * 轻量时效加成（仅作用于早检/审批等时序记忆，SOP/Playbook 保持常青不衰减）
 * 近期 7 天内复盘略微加权（最高 +8%），避免旧早检完全淹没最新变更，同时不盖过相关性差距。
 */
export function computeRecencyMultiplier(createdAt: number, docType: KbDocType, now = Date.now()): number {
  if (docType === 'playbook' || docType === 'sop') return 1.0;
  const ageDays = Math.max(0, (now - createdAt) / (1000 * 60 * 60 * 24));
  // 0 天 -> 1.08，30 天 -> 1.01，90 天 -> 1.00
  return 1 + 0.08 * Math.exp(-ageDays / 21);
}


/** 两路同时入围并不代表匹配可靠。离线评估与线上使用相同的证据门槛。 */
export function isWeakEvidence(top: ScoredChunkCandidate | undefined, reranked: boolean) {
  if (!top) return true;
  if (reranked) return (top.rerankScore ?? 0) < 0.45;
  return (top.ftsScore ?? 0) < 2.8 && (top.vectorScore ?? 0) < 0.42;
}
