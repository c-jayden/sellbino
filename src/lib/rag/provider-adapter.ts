import { createOpenAI } from '@ai-sdk/openai';
import { generateText } from 'ai';
import { z } from 'zod';
import type {
  ProviderCapability,
  ProviderKind,
  RagRuntimeCredentials,
  ScoredChunkCandidate,
} from './types';

/**
 * 主流 AI 服务商 Embedding / Rerank 能力适配与四级优雅降级引擎
 *
 * 调研覆盖（2026）：
 * - OpenAI / DashScope / SiliconFlow / BigModel / Gemini(OpenAI兼容) / OpenRouter / Ark：支持 `/embeddings`
 * - DeepSeek / Moonshot(Kimi) / Anthropic(Claude)：无官方 `/embeddings`，直接跳过无效网络调用并零延迟降级至 FTS5
 * - 仅 SiliconFlow / Jina / Cohere / Voyage 等支持原生 `/rerank`，其余自动降级至 L2 LLM Listwise Rerank 或 L3 RRF
 */

const PROVIDER_CAPABILITIES: Record<ProviderKind, ProviderCapability> = {
  openai: {
    provider: 'openai',
    supportsEmbeddings: true,
    defaultEmbeddingModel: 'text-embedding-3-small',
    supportsDimensionsParam: true,
    defaultDimensions: 512,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: 'OpenAI 原生支持 /embeddings（支持 Matryoshka 512 维降维），无原生 /rerank，自动走 LLM Listwise Rerank',
  },
  deepseek: {
    provider: 'deepseek',
    supportsEmbeddings: false,
    defaultEmbeddingModel: null,
    supportsDimensionsParam: false,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: 'DeepSeek 官方暂无 /embeddings 与 /rerank，自动跳过向量请求并降级为 FTS5 + LLM Rerank',
  },
  moonshot: {
    provider: 'moonshot',
    supportsEmbeddings: false,
    defaultEmbeddingModel: null,
    supportsDimensionsParam: false,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: 'Moonshot (Kimi) 暂无独立 /embeddings 与 /rerank，自动降级为 FTS5 + LLM Rerank',
  },
  anthropic: {
    provider: 'anthropic',
    supportsEmbeddings: false,
    defaultEmbeddingModel: null,
    supportsDimensionsParam: false,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: 'Anthropic 无原生 /embeddings，建议单独配置 Embedding 覆盖，否则自动降级 FTS5',
  },
  dashscope: {
    provider: 'dashscope',
    supportsEmbeddings: true,
    defaultEmbeddingModel: 'text-embedding-v4',
    supportsDimensionsParam: true,
    defaultDimensions: 512,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: '阿里云百炼兼容模式支持 text-embedding-v4，Rerank 为非标准路径，默认走 LLM Rerank',
  },
  siliconflow: {
    provider: 'siliconflow',
    supportsEmbeddings: true,
    defaultEmbeddingModel: 'BAAI/bge-m3',
    supportsDimensionsParam: false,
    supportsNativeRerank: true,
    defaultRerankModel: 'BAAI/bge-reranker-v2-m3',
    note: '硅基流动同时支持 OpenAI 兼容 /embeddings 与标准 /v1/rerank',
  },
  bigmodel: {
    provider: 'bigmodel',
    supportsEmbeddings: true,
    defaultEmbeddingModel: 'embedding-3',
    supportsDimensionsParam: true,
    defaultDimensions: 512,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: '智谱 BigModel 支持 embedding-3（兼容维度参数），无标准 /rerank',
  },
  gemini: {
    provider: 'gemini',
    supportsEmbeddings: true,
    defaultEmbeddingModel: 'gemini-embedding-2',
    supportsDimensionsParam: true,
    defaultDimensions: 768,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: 'Google Gemini OpenAI 兼容层支持 gemini-embedding-2，无原生 /rerank',
  },
  openrouter: {
    provider: 'openrouter',
    supportsEmbeddings: true,
    defaultEmbeddingModel: 'openai/text-embedding-3-small',
    supportsDimensionsParam: true,
    defaultDimensions: 512,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: 'OpenRouter 聚合路由支持 /api/v1/embeddings，无统一 /rerank',
  },
  ark: {
    provider: 'ark',
    supportsEmbeddings: true,
    defaultEmbeddingModel: null, // 火山方舟需要用户填写自定义接入点 ID
    supportsDimensionsParam: false,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: '火山方舟需配置专属 Embedding 接入点 ID，未配置时降级为 FTS5',
  },
  generic: {
    provider: 'generic',
    supportsEmbeddings: true,
    defaultEmbeddingModel: 'text-embedding-3-small',
    supportsDimensionsParam: true,
    defaultDimensions: 512,
    supportsNativeRerank: false,
    defaultRerankModel: null,
    note: '通用 OpenAI 兼容反代/网关：尝试标准 /embeddings，不支持 dimensions 或 404 时自动降级',
  },
};

export function detectProviderCapabilities(baseUrl?: string): ProviderCapability {
  const url = (baseUrl || '').trim().toLowerCase();
  if (!url || url.includes('api.openai.com')) return PROVIDER_CAPABILITIES.openai;
  if (url.includes('deepseek.com')) return PROVIDER_CAPABILITIES.deepseek;
  if (url.includes('moonshot.cn') || url.includes('moonshot.ai')) return PROVIDER_CAPABILITIES.moonshot;
  if (url.includes('anthropic.com')) return PROVIDER_CAPABILITIES.anthropic;
  if (url.includes('dashscope.aliyuncs.com')) return PROVIDER_CAPABILITIES.dashscope;
  if (url.includes('siliconflow.')) return PROVIDER_CAPABILITIES.siliconflow;
  if (url.includes('bigmodel.cn')) return PROVIDER_CAPABILITIES.bigmodel;
  if (url.includes('generativelanguage.googleapis.com')) return PROVIDER_CAPABILITIES.gemini;
  if (url.includes('openrouter.ai')) return PROVIDER_CAPABILITIES.openrouter;
  if (url.includes('volces.com')) return PROVIDER_CAPABILITIES.ark;
  return PROVIDER_CAPABILITIES.generic;
}

function normalizeEndpoint(baseUrl: string, suffix: string): string {
  const clean = (baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  if (clean.endsWith(suffix)) return clean;
  return `${clean}${suffix}`;
}

export interface EmbeddingResolution {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  modelKey: string; // 写入 DB 的唯一模型标识（避免跨服务商同维度混比）
  dimensions?: number;
  capability: ProviderCapability;
  skipReason?: string;
}

export function resolveEmbeddingTarget(creds?: RagRuntimeCredentials): EmbeddingResolution {
  const explicitKey = creds?.embeddingApiKey?.trim() || '';
  const explicitUrl = creds?.embeddingBaseUrl?.trim() || '';
  const explicitModel = creds?.embeddingModel?.trim() || '';
  const hasExplicitOverride = Boolean(explicitKey || explicitUrl || explicitModel);

  const apiKey = explicitKey || creds?.chatApiKey?.trim() || '';
  const baseUrl = explicitUrl || creds?.chatBaseUrl?.trim() || 'https://api.openai.com/v1';
  const capability = detectProviderCapabilities(baseUrl);

  if (!apiKey) {
    return {
      enabled: false,
      baseUrl,
      apiKey: '',
      model: '',
      modelKey: '',
      capability,
      skipReason: 'no_api_key',
    };
  }

  if (!hasExplicitOverride && !capability.supportsEmbeddings) {
    return {
      enabled: false,
      baseUrl,
      apiKey,
      model: '',
      modelKey: '',
      capability,
      skipReason: `provider_no_embedding:${capability.provider}`,
    };
  }

  const model = explicitModel || capability.defaultEmbeddingModel || '';
  if (!model) {
    return {
      enabled: false,
      baseUrl,
      apiKey,
      model: '',
      modelKey: '',
      capability,
      skipReason: `missing_embedding_model:${capability.provider}`,
    };
  }

  const dimensions =
    creds?.embeddingDimensions ??
    (capability.supportsDimensionsParam ? capability.defaultDimensions : undefined);

  return {
    enabled: true,
    baseUrl,
    apiKey,
    model,
    modelKey: `${capability.provider}:${model}`,
    dimensions,
    capability,
  };
}

export interface EmbedBatchResult {
  ok: boolean;
  vectors: number[][];
  modelKey: string | null;
  dim: number | null;
  degradedReason?: string;
}

async function callEmbeddingEndpoint(params: {
  endpoint: string;
  apiKey: string;
  model: string;
  inputs: string[];
  dimensions?: number;
  timeoutMs: number;
}): Promise<Response> {
  const body: Record<string, unknown> = {
    model: params.model,
    input: params.inputs,
  };
  if (params.dimensions && params.dimensions > 0) {
    body.dimensions = params.dimensions;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    return await fetch(params.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 批量向量化（带 400 dimensions 剥离重试 + 全异常优雅降级，永不抛出中断主流程）
 */
export async function embedTextsWithFallback(
  texts: string[],
  creds?: RagRuntimeCredentials,
  timeoutMs = 9000
): Promise<EmbedBatchResult> {
  if (texts.length === 0) {
    return { ok: true, vectors: [], modelKey: null, dim: null };
  }

  const target = resolveEmbeddingTarget(creds);
  if (!target.enabled) {
    return {
      ok: false,
      vectors: [],
      modelKey: null,
      dim: null,
      degradedReason: target.skipReason || 'embedding_disabled',
    };
  }

  const endpoint = normalizeEndpoint(target.baseUrl, '/embeddings');
  // 每批最多 32 条，防止单次请求体积过大
  const BATCH_SIZE = 32;
  const allVectors: number[][] = [];
  let useDimensions = target.dimensions;

  try {
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const slice = texts.slice(i, i + BATCH_SIZE).map((t) => t.slice(0, 6000));
      let res = await callEmbeddingEndpoint({
        endpoint,
        apiKey: target.apiKey,
        model: target.model,
        inputs: slice,
        dimensions: useDimensions,
        timeoutMs,
      });

      // 兼容不支持 dimensions 参数的开源/第三方模型：遇 400 自动剥离 dimensions 重试 1 次
      if (res.status === 400 && useDimensions !== undefined) {
        useDimensions = undefined;
        res = await callEmbeddingEndpoint({
          endpoint,
          apiKey: target.apiKey,
          model: target.model,
          inputs: slice,
          dimensions: undefined,
          timeoutMs,
        });
      }

      if (!res.ok) {
        const errText = (await res.text().catch(() => '')).slice(0, 160);
        return {
          ok: false,
          vectors: [],
          modelKey: null,
          dim: null,
          degradedReason: `embedding_http_${res.status}${errText ? `:${errText}` : ''}`,
        };
      }

      const json = (await res.json()) as {
        data?: Array<{ index?: number; embedding?: number[] }>;
      };
      const items = Array.isArray(json.data) ? [...json.data] : [];
      items.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

      if (items.length !== slice.length || items.some((it) => !Array.isArray(it.embedding))) {
        return {
          ok: false,
          vectors: [],
          modelKey: null,
          dim: null,
          degradedReason: 'embedding_invalid_payload',
        };
      }

      for (const item of items) {
        allVectors.push(item.embedding!);
      }
    }

    const dim = allVectors[0]?.length ?? null;
    return {
      ok: Boolean(dim && dim > 0),
      vectors: allVectors,
      modelKey: target.modelKey,
      dim,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      vectors: [],
      modelKey: null,
      dim: null,
      degradedReason: `embedding_error:${msg.slice(0, 100)}`,
    };
  }
}

export interface RerankExecutionResult {
  candidates: ScoredChunkCandidate[];
  mode: 'cross_encoder' | 'llm_rerank' | 'rrf_fallback';
  modelUsed: string | null;
  degradedReason?: string;
}

const llmRerankSchema = z.object({
  ranked: z.array(
    z.object({
      idx: z.number().int().min(1),
      score: z.number().min(0).max(1),
    })
  ),
});

/**
 * L1: 标准 Cross-Encoder `/rerank` 接口（兼容 SiliconFlow / Jina / Cohere）
 */
async function tryCrossEncoderRerank(params: {
  query: string;
  candidates: ScoredChunkCandidate[];
  baseUrl: string;
  apiKey: string;
  model: string;
  topK: number;
  timeoutMs: number;
}): Promise<ScoredChunkCandidate[] | null> {
  const endpoint = normalizeEndpoint(params.baseUrl, '/rerank');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        query: params.query,
        documents: params.candidates.map((c) => c.chunk.content.slice(0, 1200)),
        top_n: Math.min(params.topK, params.candidates.length),
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      results?: Array<{ index: number; relevance_score?: number; score?: number }>;
    };
    if (!Array.isArray(json.results)) return null;
    if (json.results.length === 0) return [];

    const reordered: ScoredChunkCandidate[] = [];
    const used = new Set<number>();
    for (const item of json.results) {
      if (
        typeof item.index !== 'number' ||
        item.index < 0 ||
        item.index >= params.candidates.length ||
        used.has(item.index)
      ) {
        continue;
      }
      used.add(item.index);
      const base = params.candidates[item.index];
      const rel = Number(item.relevance_score ?? item.score ?? 0);
      reordered.push({
        ...base,
        rerankScore: rel,
        finalScore: rel,
      });
    }
    return reordered.length > 0 ? reordered.slice(0, params.topK) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * L2: LLM Listwise Rerank（当服务商如 OpenAI / DeepSeek 无原生 /rerank 时使用，结构化 JSON 输出 + 超时兜底）
 */
async function tryLlmListwiseRerank(params: {
  query: string;
  candidates: ScoredChunkCandidate[];
  baseUrl?: string;
  apiKey: string;
  modelName: string;
  topK: number;
  timeoutMs: number;
}): Promise<
  | { ok: true; candidates: ScoredChunkCandidate[]; modelUsed: string }
  | { ok: false; reason: string }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const openai = createOpenAI({
      apiKey: params.apiKey,
      baseURL: params.baseUrl || undefined,
    });
    const provider = detectProviderCapabilities(params.baseUrl).provider;
    // OpenAI 官方或 OpenAI 反代（主模型为 gpt-*/o1/o3/o4）均优先走快且便宜的 gpt-6.1-terra 做精排，避免误调慢速推理模型超时
    const looksLikeOpenAiModel = /^(?:gpt-|o[134]\b)/i.test(params.modelName.trim());
    const rerankModelName =
      provider === 'openai' || (provider === 'generic' && looksLikeOpenAiModel)
        ? 'gpt-6.1-terra'
        : params.modelName || 'gpt-6.1-terra';

    // 推理系列模型不支持 temperature 参数，避免触发 400
    const isReasoningModel = /^(?:o[134]\b|gpt-5)/i.test(rerankModelName);

    const docBlock = params.candidates
      .map((c, i) => `[${i + 1}] (${c.chunk.docType} | ${c.docTitle})\n${c.chunk.content.slice(0, 380)}`)
      .join('\n\n');

    const res = await generateText({
      model: openai(rerankModelName),
      ...(isReasoningModel ? {} : { temperature: 0 }),
      abortSignal: controller.signal,
      system:
        '你是电商知识库检索精排器（Reranker）。根据用户问题，评估候选片段是否能直接提供准确规则、历史数据或复盘依据。' +
        '严格注意精确编号匹配（SKU/ASIN/货件号）与适用前提（如新品期 vs 成熟期，海运 vs 已送达）。' +
        '如果所有候选片段都与用户问题无关或知识库未覆盖该主题，必须直接返回 {"ranked":[]}，切勿硬凑无关片段。' +
        '只返回纯 JSON，格式：{"ranked":[{"idx":1,"score":0.95}]}，score 范围 0~1（>=0.50 表示可支撑作答，<0.45 表示无关），按相关度从高到低最多输出前 ' +
        params.topK +
        ' 条，不要输出任何额外解释或代码块。',
      prompt: `用户问题：${params.query}\n\n候选片段：\n${docBlock}`,
    });

    const raw = res.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const jsonMatch = /\{[\s\S]*\}/.exec(raw);
    if (!jsonMatch) return { ok: false, reason: 'llm_rerank_no_json' };

    const parsed = llmRerankSchema.safeParse(JSON.parse(jsonMatch[0]));
    if (!parsed.success) {
      return { ok: false, reason: 'llm_rerank_schema_invalid' };
    }

    // 区分「合法无相关结果 ranked=[]」与「解析/超时异常」：空数组直接透传给上层触发低置信度拒答，绝不回退复活无关 RRF 片段
    if (parsed.data.ranked.length === 0) {
      return { ok: true, candidates: [], modelUsed: rerankModelName };
    }

    const reordered: ScoredChunkCandidate[] = [];
    const used = new Set<number>();
    for (const item of parsed.data.ranked) {
      const zeroIdx = item.idx - 1;
      if (zeroIdx < 0 || zeroIdx >= params.candidates.length || used.has(zeroIdx)) continue;
      used.add(zeroIdx);
      const base = params.candidates[zeroIdx];
      reordered.push({
        ...base,
        rerankScore: item.score,
        finalScore: item.score,
      });
    }

    return { ok: true, candidates: reordered.slice(0, params.topK), modelUsed: rerankModelName };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: /abort/i.test(msg) ? 'llm_rerank_timeout' : `llm_rerank_error:${msg.slice(0, 80)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 三级重排调度器：L1 Cross-Encoder -> L2 LLM Listwise Rerank -> L3 RRF 优雅降级
 */
export async function rerankWithFallback(params: {
  query: string;
  candidates: ScoredChunkCandidate[];
  creds?: RagRuntimeCredentials;
  topK: number;
}): Promise<RerankExecutionResult> {
  const { query, candidates, creds, topK } = params;
  if (candidates.length <= 1) {
    return { candidates, mode: 'rrf_fallback', modelUsed: null };
  }

  const topForRerank = candidates.slice(0, Math.min(14, candidates.length));

  // L1: 显式配置了 Cross-Encoder Rerank，或主服务商原生支持标准 /rerank（如 SiliconFlow）
  const chatCap = detectProviderCapabilities(creds?.chatBaseUrl);
  const crossBaseUrl =
    creds?.rerankBaseUrl?.trim() ||
    (chatCap.supportsNativeRerank ? creds?.chatBaseUrl?.trim() || '' : '');
  const crossApiKey =
    creds?.rerankApiKey?.trim() ||
    (chatCap.supportsNativeRerank ? creds?.chatApiKey?.trim() || '' : '');
  const crossModel =
    creds?.rerankModel?.trim() ||
    (chatCap.supportsNativeRerank ? chatCap.defaultRerankModel || '' : '');

  if (crossBaseUrl && crossApiKey && crossModel) {
    const crossResult = await tryCrossEncoderRerank({
      query,
      candidates: topForRerank,
      baseUrl: crossBaseUrl,
      apiKey: crossApiKey,
      model: crossModel,
      topK,
      timeoutMs: 5000,
    });
    if (crossResult) {
      return {
        candidates: crossResult,
        mode: 'cross_encoder',
        modelUsed: crossModel,
      };
    }
  }

  // L2: LLM Listwise Rerank（默认启用，复用主模型 API Key）
  if (creds?.enableLlmRerank !== false && creds?.chatApiKey?.trim()) {
    const llmResult = await tryLlmListwiseRerank({
      query,
      candidates: topForRerank,
      baseUrl: creds.chatBaseUrl,
      apiKey: creds.chatApiKey.trim(),
      modelName: creds.chatModel || 'gpt-6.1-terra',
      topK,
      timeoutMs: 10000,
    });
    if (llmResult.ok) {
      return {
        candidates: llmResult.candidates,
        mode: 'llm_rerank',
        modelUsed: llmResult.modelUsed,
      };
    }
    return {
      candidates: candidates.slice(0, topK),
      mode: 'rrf_fallback',
      modelUsed: null,
      degradedReason: llmResult.reason,
    };
  }

  // L3: 无 Key / Demo 模式，直接回退 RRF 排序
  return {
    candidates: candidates.slice(0, topK),
    mode: 'rrf_fallback',
    modelUsed: null,
    degradedReason: 'rerank_no_api_key',
  };
}
