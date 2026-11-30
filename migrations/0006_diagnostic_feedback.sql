-- 运营试点诊断反馈记录表（记录每条诊断/早检回复的准确度、误报、需修正及理由，支撑真实业务试点复盘）
CREATE TABLE IF NOT EXISTS diagnostic_feedback (
  id TEXT PRIMARY KEY,
  workspace_user_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  session_id TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL,
  rating TEXT NOT NULL, -- 'helpful' | 'needs_edit' | 'false_positive'
  note TEXT NOT NULL DEFAULT '',
  message_excerpt TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(workspace_user_id, actor_user_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_diagnostic_feedback_ws_time
  ON diagnostic_feedback (workspace_user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_diagnostic_feedback_session
  ON diagnostic_feedback (workspace_user_id, actor_user_id, session_id);
