/**
 * SellBino Agentic RAG 核心类型定义
 */

export type KbDocType = 'playbook' | 'sop' | 'patrol' | 'approval';

export type ProviderKind =
  | 'openai'
  | 'deepseek'
  | 'moonshot'
  | 'anthropic'
  | 'dashscope'
  | 'siliconflow'
  | 'bigmodel'
  | 'gemini'
  | 'openrouter'
  | 'ark'
  | 'generic';

export interface ProviderCapability {
  provider: ProviderKind;
  supportsEmbeddings: boolean;
  defaultEmbeddingModel: string | null;
  supportsDimensionsParam: boolean;
  defaultDimensions?: number;
  supportsNativeRerank: boolean;
  defaultRerankModel: string | null;
  note: string;
}

export interface RagRuntimeCredentials {
  /** 主对话模型凭证（用于回退复用 Embedding 与 L2 LLM Listwise Rerank） */
  chatBaseUrl?: string;
  chatApiKey?: string;
  chatModel?: string;
  /** 可选独立 Embedding 服务凭证（当主模型为 DeepSeek/Kimi/Claude 时可单独挂载） */
  embeddingBaseUrl?: string;
  embeddingApiKey?: string;
  embeddingModel?: string;
  embeddingDimensions?: number;
  /** 可选独立 Cross-Encoder Rerank 服务凭证（兼容 SiliconFlow / Jina / Cohere `/rerank`） */
  rerankBaseUrl?: string;
  rerankApiKey?: string;
  rerankModel?: string;
  /** 是否允许在无专业 Rerank API 时走 L2 LLM Listwise Rerank（默认 true） */
  enableLlmRerank?: boolean;
}

export interface StoredRagConfig {
  embeddingBaseUrl: string;
  embeddingApiKey: string;
  embeddingModel: string;
  embeddingDimensions: number | null;
  rerankBaseUrl: string;
  rerankApiKey: string;
  rerankModel: string;
  enableLlmRerank: boolean;
  updatedAt: number;
}

export interface MaskedRagConfig {
  embeddingBaseUrl: string;
  hasEmbeddingApiKey: boolean;
  embeddingModel: string;
  embeddingDimensions: number | null;
  rerankBaseUrl: string;
  hasRerankApiKey: boolean;
  rerankModel: string;
  enableLlmRerank: boolean;
  updatedAt: number;
}

export interface KbDocumentRecord {
  id: string;
  userId: string;
  docType: KbDocType;
  sourceRef: string;
  title: string;
  content: string;
  skus: string[];
  contentHash: string;
  createdAt: number;
  updatedAt: number;
}

export interface KbChunkRecord {
  id: string;
  docId: string;
  userId: string;
  docType: KbDocType;
  chunkIndex: number;
  heading: string;
  content: string;
  ftsTokens: string;
  skus: string[];
  embedding: number[] | null;
  embeddingModel: string | null;
  embeddingDim: number | null;
  createdAt: number;
}

export interface ScoredChunkCandidate {
  chunk: KbChunkRecord;
  docTitle: string;
  ftsRank?: number;
  ftsScore?: number;
  vectorRank?: number;
  vectorScore?: number;
  rrfScore: number;
  rerankScore?: number;
  finalScore: number;
}

export type RagRetrievalMode =
  | 'hybrid+cross_encoder'
  | 'hybrid+llm_rerank'
  | 'hybrid+rrf'
  | 'fts5+cross_encoder'
  | 'fts5+llm_rerank'
  | 'fts5_only';

export interface RagSearchCitation {
  citationId: string; // e.g. KB-1
  chunkId: string;
  docId: string;
  docType: KbDocType;
  title: string;
  heading: string;
  snippet: string;
  skus: string[];
  createdAt: number;
  score: number;
  matchedBy: Array<'fts5' | 'vector' | 'rerank'>;
}

export interface RagSearchResult {
  query: string;
  retrievalMode: RagRetrievalMode;
  degradedReasons: string[];
  embeddingModelUsed: string | null;
  rerankModelUsed: string | null;
  candidateStats: {
    ftsHits: number;
    vectorHits: number;
    fusedCount: number;
    returnedCount: number;
  };
  lowConfidence: boolean;
  latencyMs: number;
  hits: RagSearchCitation[];
}
