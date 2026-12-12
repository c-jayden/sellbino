import type { ProviderCapability, ProviderKind, RagRuntimeCredentials } from './types';

/**
 * 主流 AI 服务商 Embedding / Rerank 能力表与端点解析器（2026）
 * - OpenAI / DashScope / SiliconFlow / BigModel / Gemini(OpenAI兼容) / OpenRouter / Ark：支持 `/embeddings`
 * - DeepSeek / Moonshot(Kimi) / Anthropic(Claude)：无官方 `/embeddings`，直接零延迟降级至 FTS5
 * - SiliconFlow 原生支持 `/rerank`，其余自动降级至 LLM Listwise Rerank 或 RRF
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
    defaultEmbeddingModel: null,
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

/** 根据 Base URL 域名识别服务商的 Embedding / Rerank 能力，避免向不支持向量的厂商发无效请求 */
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

export function normalizeEndpoint(baseUrl: string, suffix: string): string {
  const clean = (baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  if (clean.endsWith(suffix)) return clean;
  return `${clean}${suffix}`;
}

export interface EmbeddingResolution {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  modelKey: string;
  dimensions?: number;
  capability: ProviderCapability;
  skipReason?: string;
}

/** 解析最终生效的 Embedding 调用配置（显式覆盖优先于对话模型复用，无 Key 或厂商不支持时返回降级原因） */
export function resolveEmbeddingTarget(creds?: RagRuntimeCredentials): EmbeddingResolution {
  const explicitKey = creds?.embeddingApiKey?.trim() || '';
  const explicitUrl = creds?.embeddingBaseUrl?.trim() || '';
  const explicitModel = creds?.embeddingModel?.trim() || '';
  const hasExplicitOverride = Boolean(explicitKey || explicitUrl || explicitModel);

  const chatBase = creds?.chatBaseUrl?.trim() || 'https://api.openai.com/v1';
  const baseUrl = explicitUrl || chatBase;
  const sameEndpoint = normalizeEndpoint(baseUrl, '/embeddings') === normalizeEndpoint(chatBase, '/embeddings');
  const apiKey = explicitKey || (sameEndpoint ? creds?.chatApiKey?.trim() || '' : '');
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
