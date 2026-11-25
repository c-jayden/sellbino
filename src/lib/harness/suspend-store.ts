import { ModelMessage } from 'ai';
import { getD1 } from '@/lib/db/d1';

/**
 * 挂起上下文断点存储（Suspend & Resume Store — Cloudflare D1 持久化）
 */

export interface SuspendedRunState {
  resumeToken: string;
  mode: 'llm' | 'demo';
  stepIndex: number;
  messages: ModelMessage[];
  pendingAssistantParts: Array<
    | { type: 'text'; text: string }
    | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  >;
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

export async function consumeSuspendedRun(
  resumeToken: string
): Promise<SuspendedRunState | undefined> {
  const db = await getD1();
  const row = await db
    .prepare('SELECT payload_json FROM suspended_runs WHERE resume_token = ?')
    .bind(resumeToken)
    .first<{ payload_json?: string }>();
  if (!row?.payload_json) return undefined;
  await db.prepare('DELETE FROM suspended_runs WHERE resume_token = ?').bind(resumeToken).run();
  try {
    return JSON.parse(row.payload_json) as SuspendedRunState;
  } catch {
    return undefined;
  }
}
