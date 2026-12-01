import { getD1 } from './d1';

/**
 * HITL 审批调用原子领取与幂等回执仓库（按 call_id 主键保证同一写操作绝不重复送入工具层）
 */

export type ApprovalExecutionMode =
  | 'applied'
  | 'dry_run'
  | 'not_applied'
  | 'unverified'
  | 'rejected'
  | 'pending';

export interface ApprovalExecutionRecord {
  callId: string;
  resumeToken: string;
  workspaceUserId: string;
  actorUserId: string;
  toolName: string;
  targetKey: string;
  decision: 'approved' | 'rejected';
  executionMode: ApprovalExecutionMode;
  executionStatus: string;
  args: Record<string, unknown>;
  result?: unknown;
  errorMessage?: string | null;
  createdAt: number;
  updatedAt: number;
}

interface RawExecutionRow {
  call_id: string;
  resume_token: string;
  workspace_user_id: string;
  actor_user_id: string;
  tool_name: string;
  target_key: string;
  decision: 'approved' | 'rejected';
  execution_mode: ApprovalExecutionMode;
  execution_status: string;
  args_json: string;
  result_json: string | null;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

function mapRow(row: RawExecutionRow): ApprovalExecutionRecord {
  let args: Record<string, unknown> = {};
  let result: unknown = undefined;
  try {
    args = JSON.parse(row.args_json) as Record<string, unknown>;
  } catch {
    args = {};
  }
  if (row.result_json) {
    try {
      result = JSON.parse(row.result_json) as unknown;
    } catch {
      result = undefined;
    }
  }
  return {
    callId: row.call_id,
    resumeToken: row.resume_token,
    workspaceUserId: row.workspace_user_id,
    actorUserId: row.actor_user_id,
    toolName: row.tool_name,
    targetKey: row.target_key,
    decision: row.decision,
    executionMode: row.execution_mode,
    executionStatus: row.execution_status,
    args,
    result,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 构造工具调用的规范对象键，用于核对服务端挂起目标与审计记录 */
export function extractApprovalTargetKey(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'mutate_ad_campaign') {
    const action = typeof args.action === 'string' ? args.action : 'unknown';
    const campaignId = typeof args.campaignId === 'string' ? args.campaignId.trim() : '';
    return `campaign:${campaignId || 'unknown'}:${action}`;
  }
  if (toolName === 'add_negative_keywords') {
    const campaignId = typeof args.campaignId === 'string' ? args.campaignId.trim() : '';
    const matchType = typeof args.matchType === 'string' ? args.matchType : 'NEGATIVE_EXACT';
    return `campaign:${campaignId || 'unknown'}:neg_kw:${matchType}`;
  }
  if (toolName === 'propose_listing_update') {
    const sku = typeof args.sku === 'string' ? args.sku.trim() : '';
    return `sku:${sku || 'unknown'}:listing`;
  }
  const fallback =
    (typeof args.campaignId === 'string' && args.campaignId.trim()) ||
    (typeof args.sku === 'string' && args.sku.trim()) ||
    'unknown';
  return `${toolName}:${fallback}`;
}

/**
 * 按 callId 原子领取执行权：
 * - 返回 `{ claimed: true }` 表示当前请求独占该 callId 的执行权；
 * - 返回 `{ claimed: false, existing }` 表示该 callId 已被处理或正在并发执行中，严禁再次送入工具层。
 */
export async function claimApprovalCallExecution(params: {
  callId: string;
  resumeToken: string;
  workspaceUserId: string;
  actorUserId: string;
  toolName: string;
  targetKey: string;
  decision: 'approved' | 'rejected';
  args: Record<string, unknown>;
}): Promise<{ claimed: true } | { claimed: false; existing: ApprovalExecutionRecord | null }> {
  const db = await getD1();
  const now = Date.now();
  // 借助 call_id 主键 + INSERT OR IGNORE 实现跨并发请求的原子抢锁：仅 changes === 1 的请求获得执行权
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO approval_call_executions (
         call_id, resume_token, workspace_user_id, actor_user_id,
         tool_name, target_key, decision, execution_mode, execution_status,
         args_json, result_json, error_message, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`
    )
    .bind(
      params.callId,
      params.resumeToken,
      params.workspaceUserId,
      params.actorUserId,
      params.toolName,
      params.targetKey,
      params.decision,
      params.decision === 'rejected' ? 'rejected' : 'pending',
      params.decision === 'rejected' ? 'REJECTED_BY_HUMAN' : 'claiming',
      JSON.stringify(params.args),
      now,
      now
    )
    .run();

  if ((res.meta?.changes ?? 0) === 1) {
    return { claimed: true };
  }

  const existing = await getApprovalCallExecution(params.callId, params.workspaceUserId);
  return { claimed: false, existing };
}

/** 将已领取执行权的审批调用更新为最终状态（applied / dry_run / not_applied / unverified / FAILED）与回执 */
export async function finalizeApprovalCallExecution(params: {
  callId: string;
  workspaceUserId: string;
  executionMode: ApprovalExecutionMode;
  executionStatus: string;
  result?: unknown;
  errorMessage?: string | null;
}): Promise<void> {
  const db = await getD1();
  await db
    .prepare(
      `UPDATE approval_call_executions
       SET execution_mode = ?,
           execution_status = ?,
           result_json = ?,
           error_message = ?,
           updated_at = ?
       WHERE call_id = ? AND workspace_user_id = ?`
    )
    .bind(
      params.executionMode,
      params.executionStatus,
      params.result !== undefined ? JSON.stringify(params.result) : null,
      params.errorMessage ?? null,
      Date.now(),
      params.callId,
      params.workspaceUserId
    )
    .run();
}

/** 按 callId 与工作区查询已有审批执行记录（用于并发重复提交时回显既有结论） */
export async function getApprovalCallExecution(
  callId: string,
  workspaceUserId: string
): Promise<ApprovalExecutionRecord | null> {
  try {
    const db = await getD1();
    const row = await db
      .prepare(
        `SELECT * FROM approval_call_executions
         WHERE call_id = ? AND workspace_user_id = ?`
      )
      .bind(callId, workspaceUserId)
      .first<RawExecutionRow>();
    return row ? mapRow(row) : null;
  } catch {
    return null;
  }
}

/** 查询同一次挂起审批令牌（resumeToken）下的全部已执行/已拒绝调用记录 */
export async function listApprovalExecutionsByToken(
  workspaceUserId: string,
  resumeToken: string
): Promise<ApprovalExecutionRecord[]> {
  try {
    const db = await getD1();
    const res = await db
      .prepare(
        `SELECT * FROM approval_call_executions
         WHERE workspace_user_id = ? AND resume_token = ?
         ORDER BY created_at ASC`
      )
      .bind(workspaceUserId, resumeToken)
      .all<RawExecutionRow>();
    return (res.results ?? []).map(mapRow);
  } catch {
    return [];
  }
}
