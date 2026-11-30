import type { ModelMessage } from 'ai';
import { getD1 } from '@/lib/db/d1';

/**
 * 挂起上下文断点存储（Suspend & Resume Store — Cloudflare D1 持久化）
 */

export interface SuspendedPendingApproval {
  callId: string;
  toolName: string;
  targetKey: string;
  args: Record<string, unknown>;
}

export interface SuspendedRunState {
  resumeToken: string;
  workspaceUserId?: string;
  mode: 'llm' | 'demo';
  stepIndex: number;
  messages: ModelMessage[];
  pendingAssistantParts: Array<
    | { type: 'text'; text: string }
    | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  >;
  /** 服务端权威保存的待审批调用清单，用于审批恢复时核对 callId / toolName / 目标对象 */
  pendingApprovals?: SuspendedPendingApproval[];
  completedToolResults: Array<{
    type: 'tool-result';
    toolCallId: string;
    toolName: string;
    output: { type: 'text'; value: string };
  }>;
  createdAt: number;
}

const SUSPEND_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function saveSuspendedRun(state: SuspendedRunState): Promise<void> {
  const db = await getD1();
  await db
    .prepare('DELETE FROM suspended_runs WHERE created_at < ?')
    .bind(Date.now() - SUSPEND_TTL_MS)
    .run();
  await db
    .prepare(
      `INSERT INTO suspended_runs (resume_token, payload_json, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(resume_token) DO UPDATE SET
         payload_json = excluded.payload_json,
         created_at = excluded.created_at`
    )
    .bind(state.resumeToken, JSON.stringify(state), state.createdAt || Date.now())
    .run();
}

/**
 * 原子消费挂起断点：
 * 使用单条 `DELETE ... RETURNING` 语句严格按 (resume_token, workspace_user_id) 原子领取并删除，
 * 彻底消除“先 SELECT 后 DELETE”并发双执行窗口；缺少 workspaceUserId 的旧快照拒绝消费，要求重新发起审批。
 */
export async function consumeSuspendedRun(
  resumeToken: string,
  workspaceUserId: string
): Promise<SuspendedRunState | undefined> {
  if (!workspaceUserId) return undefined;
  const db = await getD1();
  const row = await db
    .prepare(
      `DELETE FROM suspended_runs
       WHERE resume_token = ?
         AND json_extract(payload_json, '$.workspaceUserId') = ?
       RETURNING payload_json`
    )
    .bind(resumeToken, workspaceUserId)
    .first<{ payload_json?: string }>();

  if (!row?.payload_json) return undefined;
  try {
    return JSON.parse(row.payload_json) as SuspendedRunState;
  } catch {
    return undefined;
  }
}
