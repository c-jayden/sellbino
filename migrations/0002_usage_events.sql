-- SellBino 本地隐私使用概览表（数据仅存于当前实例的私有 D1，绝不外传）

CREATE TABLE IF NOT EXISTS usage_events (
  id TEXT PRIMARY KEY,
  workspace_user_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_key TEXT NOT NULL DEFAULT '',
  value_num INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_usage_events_ws_created
  ON usage_events(workspace_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_usage_events_ws_type
  ON usage_events(workspace_user_id, event_type, created_at DESC);
