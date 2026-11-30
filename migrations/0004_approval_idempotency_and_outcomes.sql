-- SellBino HITL 审批幂等执行台账 + 真实变更决策效果归因追踪表（Cloudflare D1）

-- 1. 按 call_id 原子领取执行权与幂等回执缓存，防止审批重复提交/网络重试导致写工具二次执行
CREATE TABLE IF NOT EXISTS approval_call_executions (
  call_id TEXT PRIMARY KEY,
  resume_token TEXT NOT NULL,
  workspace_user_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  target_key TEXT NOT NULL,
  decision TEXT NOT NULL, -- 'approved' | 'rejected'
  execution_mode TEXT NOT NULL, -- 'applied' | 'dry_run' | 'rejected' | 'pending'
  execution_status TEXT NOT NULL, -- 'claiming' | 'APPLIED_TO_AMAZON_ADS' | 'PATCHED_TO_SP_API' | 'DRY_RUN_VALIDATED' | 'REJECTED_BY_HUMAN' | 'FAILED'
  args_json TEXT NOT NULL,
  result_json TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approval_exec_workspace_token
  ON approval_call_executions(workspace_user_id, resume_token);

-- 2. 真实变更决策与归因窗口效果复盘台账（仅实际生效变更进入归因观测，演练记录显式隔离）
CREATE TABLE IF NOT EXISTS decision_outcomes (
  decision_id TEXT PRIMARY KEY,
  workspace_user_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  call_id TEXT NOT NULL UNIQUE,
  tool_name TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL, -- 'campaign' | 'sku'
  target_id TEXT NOT NULL,
  sku TEXT,
  asin TEXT,
  campaign_id TEXT,
  campaign_name TEXT,
  execution_mode TEXT NOT NULL, -- 'applied' | 'dry_run'
  execution_status TEXT NOT NULL,
  args_json TEXT NOT NULL,
  baseline_json TEXT,
  outcome_status TEXT NOT NULL, -- 'not_applicable' | 'pending_observation' | 'insufficient_sample' | 'evaluated'
  eval_due_at INTEGER,
  evaluated_at INTEGER,
  outcome_json TEXT,
  outcome_verdict TEXT, -- 'improved' | 'neutral' | 'regressed' | 'insufficient_sample'
  outcome_summary TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_decision_outcomes_due
  ON decision_outcomes(outcome_status, eval_due_at);
CREATE INDEX IF NOT EXISTS idx_decision_outcomes_workspace
  ON decision_outcomes(workspace_user_id, created_at DESC);
