import { z } from 'zod';
import { getCurrentRequestUser } from '@/lib/auth/session';
import { getEffectiveAmazonSettings } from '@/lib/db/amazon-settings-db';
import { getCurrentRagCredentials } from '@/lib/rag/context';
import {
  backfillWorkspaceEmbeddings,
  ensureWorkspaceKnowledgeSeeded,
  hybridSearchKnowledge,
} from '@/lib/rag/service';
import type { KbDocType } from '@/lib/rag/types';
import type { RegisteredTool } from './types';

const searchKnowledgeParams = z.object({
  query: z
    .string()
    .min(1)
    .max(300)
    .describe('检索问题或关键词，例如某 SKU 上周调价原因、历史早检记录、海运断货或新品期运营 SOP'),
  docTypes: z
    .array(z.enum(['playbook', 'sop', 'patrol', 'approval']))
    .optional()
    .describe('可选：按知识来源类型过滤（playbook=内置手册，sop=店铺专属SOP，patrol=历史早检复盘，approval=历史审批变更）'),
  skuFilter: z
    .string()
    .max(64)
    .optional()
    .describe('可选：按特定 SKU 或 ASIN 精确过滤（如 KRAFT-01）'),
  topK: z
    .number()
    .int()
    .min(1)
    .max(8)
    .optional()
    .describe('返回最相关证据片段数，默认 5'),
});

/**
 * Agentic RAG 工具：混合检索（D1 FTS5 + Embedding）+ RRF 融合 + 三级重排
 * 严格按当前工作区隔离，自动优雅降级并返回 [KB-n] 溯源编号。
 */
export const searchKnowledgeTool: RegisteredTool<typeof searchKnowledgeParams> = {
  name: 'search_knowledge',
  description:
    '检索店铺知识库（含亚马逊运营 SOP、历史早检复盘报告、过往 HITL 人工调价/变更审批记录）。当用户询问以往调价效果、历史巡检结论、特定 SKU 历史决策或细分运营规范时优先调用，并在回答中引用 [KB-n] 来源。',
  riskLevel: 'safe_read',
  parameters: searchKnowledgeParams,
  execute: async (args) => {
    const reqUser = getCurrentRequestUser();
    const workspaceUserId = reqUser?.workspaceUserId ?? reqUser?.id ?? 'user-demo';
    const creds = getCurrentRagCredentials();

    try {
      const settings =
        reqUser && reqUser.role !== 'demo'
          ? await getEffectiveAmazonSettings(workspaceUserId, reqUser.role)
          : null;

      await ensureWorkspaceKnowledgeSeeded({
        userId: workspaceUserId,
        customSop: settings?.customSop,
        creds,
      });

      // 当用户刚从无 Embedding 服务商（如 DeepSeek）切回 OpenAI 时，按小批量自愈补算缺失向量
      await backfillWorkspaceEmbeddings(workspaceUserId, creds, 16).catch(() => undefined);

      const res = await hybridSearchKnowledge({
        userId: workspaceUserId,
        query: args.query,
        docTypes: args.docTypes as KbDocType[] | undefined,
        skuFilter: args.skuFilter,
        topK: args.topK ?? 5,
        creds,
      });

      return {
        status: res.lowConfidence ? 'low_confidence' : 'ok',
        query: res.query,
        retrievalMode: res.retrievalMode,
        degradedReasons: res.degradedReasons,
        embeddingModel: res.embeddingModelUsed,
        rerankModel: res.rerankModelUsed,
        stats: res.candidateStats,
        latencyMs: res.latencyMs,
        instruction: res.lowConfidence
          ? '知识库未检索到高置信度依据，请如实告知用户暂无相关历史记录或明确规则，严禁编造。'
          : '请优先基于以下证据作答并在关键结论后标注 [KB-n] 来源；务必严格区分三层事实：① 执行事实：「[演练未生效] / [未执行] / [上游失败未生效]」均未生效；[状态待确认] 暂无明确成败证据，需先核实；PARTIALLY_APPLIED 需如实区分已提交、失败和待核实的目标；② 建议与待观察：「[巡检建议]」仅是当时诊断，「[已生效·待观察] / [已生效·样本不足待观察] / [已生效·无法比较]」均不能下效果定论；③ 自动观察：「[已生效·后窗观察]」仅代表同对象前后指标变化（受大盘、同期操作及 Listing 30 日窗口重叠影响），引用时应表述为“随后观察到指标变化”而非“已证实必然有效”。',
        hits: res.hits,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        status: 'unavailable',
        query: args.query,
        error: `知识库检索暂不可用（请确认已执行 0003_knowledge_rag.sql 迁移）：${msg}`,
        hits: [],
      };
    }
  },
};
