-- 0007: T+10 指标回落（regressed）纠偏告警与复盘会话防重记录
ALTER TABLE decision_outcomes ADD COLUMN remediation_notified_at INTEGER;
ALTER TABLE decision_outcomes ADD COLUMN remediation_session_id TEXT;
