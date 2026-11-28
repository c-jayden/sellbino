-- SellBino Agentic RAG 知识库与混合检索 Schema（Cloudflare D1 + SQLite FTS5）

CREATE TABLE IF NOT EXISTS kb_documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  doc_type TEXT NOT NULL, -- 'playbook' | 'sop' | 'patrol' | 'approval'
  source_ref TEXT NOT NULL, -- 幂等来源标识，如 'playbook:builtin' / 'sop:custom' / 'patrol:<id>'
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  skus_json TEXT NOT NULL DEFAULT '[]',
  content_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id, source_ref)
);
CREATE INDEX IF NOT EXISTS idx_kb_docs_user_type ON kb_documents(user_id, doc_type, updated_at DESC);

CREATE TABLE IF NOT EXISTS kb_chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  fts_tokens TEXT NOT NULL,
  skus_json TEXT NOT NULL DEFAULT '[]',
  embedding_json TEXT,
  embedding_model TEXT,
  embedding_dim INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_user_doc ON kb_chunks(user_id, doc_id);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_user_type_model ON kb_chunks(user_id, doc_type, embedding_model, embedding_dim);

-- 独立 FTS5 倒排索引表（fts_tokens 预写入英文精确词元 + 中文 2-gram 词元，无需外部 C 分词扩展）
CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
  chunk_id UNINDEXED,
  user_id UNINDEXED,
  doc_type UNINDEXED,
  fts_tokens,
  tokenize='unicode61 remove_diacritics 2'
);

-- 可选独立 Embedding / Rerank 覆盖配置（未配置时自动复用当前激活模型的 baseUrl / apiKey）
CREATE TABLE IF NOT EXISTS user_rag_configs (
  user_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
