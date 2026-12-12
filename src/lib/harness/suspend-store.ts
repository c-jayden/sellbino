import type { ModelMessage } from 'ai';
import { z } from 'zod';
import { getD1 } from '@/lib/db/d1';
import { amazonApprovalScope, getEffectiveAmazonSettings } from '@/lib/db/amazon-settings-db';

/**
 * 挂起上下文断点存储（Suspend & Resume Store — Cloudflare D1 持久化）
 */

export const approvalBatchSchema = z.object({
  resumeToken: z.string().trim().min(1),
  decisions: z.array(z.object({
    callId: z.string().trim().min(1),
    toolName: z.string().trim().min(1),
    approved: z.boolean(),
    modifiedArgs: z.record(z.string(), z.unknown()).optional(),
  })).min(1).refine((items) => new Set(items.map((item) => item.callId)).size === items.length),
});

export interface SuspendedPendingApproval {
  callId: string;
  campaignBaseline?: import('../amazon/types').CampaignBaseline;
  toolName: string;
  targetKey: string;
  args: Record<string, unknown>;
}

export interface SuspendedRunState {
  resumeToken: string;
  workspaceUserId?: string;
  approvalScope?: string;
  mode: 'llm' | 'demo';
  stepIndex: number;
  totalTokens?: number;
  tokenBudget?: number;
  maxSteps?: number;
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
  const approvalScope = state.approvalScope ??
    amazonApprovalScope(await getEffectiveAmazonSettings(state.workspaceUserId, 'user'));
  await db
    .prepare('DELETE FROM suspended_runs WHERE created_at < ?')
    .bind(Date.now() - SUSPEND_TTL_MS)
    .run();
  await db
    .prepare(
      `INSERT INTO suspended_runs (resume_token, payload_json, created_at)
       VALUES (?, ?, ?)`
    )
    .bind(state.resumeToken, JSON.stringify({ ...state, approvalScope }), state.createdAt || Date.now())
    .run();
}

/**
 * 原子消费挂起断点：
 * 先在同一工作区、站点、授权和执行模式下校验整批决策，校验失败不消耗断点。
 * 只有原子删除相同快照成功的请求才可执行。缺少绑定信息的历史提案需重新发起。
 */
export async function consumeSuspendedRun(
  resumeToken: string,
  workspaceUserId: string,
  validate?: (state: SuspendedRunState) => boolean
): Promise<SuspendedRunState | undefined> {
  if (!workspaceUserId) return undefined;
  const db = await getD1();
  const scope = amazonApprovalScope(await getEffectiveAmazonSettings(workspaceUserId, 'user'));
  const row = await db
    .prepare(
      `SELECT payload_json FROM suspended_runs
       WHERE resume_token = ?
         AND json_extract(payload_json, '$.workspaceUserId') = ?
         AND json_extract(payload_json, '$.approvalScope') = ?
         AND created_at >= ?`
    )
    .bind(resumeToken, workspaceUserId, scope, Date.now() - SUSPEND_TTL_MS)
    .first<{ payload_json?: string }>();

  if (!row?.payload_json) return undefined;
  let state: SuspendedRunState;
  try {
    state = JSON.parse(row.payload_json) as SuspendedRunState;
  } catch {
    return undefined;
  }
  if (state.resumeToken !== resumeToken || (validate && !validate(state))) return undefined;
  const deleted = await db
    .prepare('DELETE FROM suspended_runs WHERE resume_token = ? AND payload_json = ? AND created_at >= ?')
    .bind(resumeToken, row.payload_json, Date.now() - SUSPEND_TTL_MS)
    .run();
  return deleted.meta?.changes === 1 ? state : undefined;
}
