-- 为 decision_outcomes 增加可重试的 RAG 知识库同步标记，防止台账已评估但知识库回写失败后永久滞留在「待观察」

ALTER TABLE decision_outcomes ADD COLUMN kb_synced INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_decision_outcomes_kb_sync
  ON decision_outcomes(execution_mode, kb_synced, outcome_status, updated_at);
