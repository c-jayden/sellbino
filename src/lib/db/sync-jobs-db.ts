import { getD1 } from './d1';

/**
 * 服务端 Cloudflare D1 通用定时同步任务表（scheduled_sync_jobs）
 */

export type SyncJobType = 'ads_report_30d' | 'sp_sales_traffic_30d' | 'ads_search_terms_30d';
export type SyncJobStatus = 'idle' | 'pending_external' | 'failed';

export interface ScheduledSyncJob {
  id: string;
  userId: string;
  jobType: SyncJobType;
  intervalMs: number;
  status: SyncJobStatus;
  pendingExternalId: string | null;
  pendingMetaJson: string | null;
  lastRunAt: number | null;
  nextRunAt: number;
  lastError: string | null;
  updatedAt: number;
}

export const DEFAULT_ADS_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 小时

function mapRow(row: Record<string, unknown>): ScheduledSyncJob {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    jobType: row.job_type as SyncJobType,
    intervalMs: Number(row.interval_ms),
    status: row.status as SyncJobStatus,
    pendingExternalId: row.pending_external_id ? String(row.pending_external_id) : null,
    pendingMetaJson: row.pending_meta_json ? String(row.pending_meta_json) : null,
    lastRunAt: row.last_run_at ? Number(row.last_run_at) : null,
    nextRunAt: Number(row.next_run_at),
    lastError: row.last_error ? String(row.last_error) : null,
    updatedAt: Number(row.updated_at),
  };
}

/** 幂等注册某个用户的定时同步任务 */
export async function ensureUserSyncJob(
  userId: string,
  jobType: SyncJobType,
  intervalMs = DEFAULT_ADS_SYNC_INTERVAL_MS
): Promise<void> {
  const id = `${userId}:${jobType}`;
  const now = Date.now();
  const db = await getD1();
  await db
    .prepare(
      `INSERT INTO scheduled_sync_jobs (
         id, user_id, job_type, interval_ms, status, next_run_at, updated_at
       ) VALUES (?, ?, ?, ?, 'idle', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         interval_ms = excluded.interval_ms,
         updated_at = MAX(scheduled_sync_jobs.updated_at + 1, excluded.updated_at)
       WHERE interval_ms <> excluded.interval_ms`
    )
    .bind(id, userId, jobType, intervalMs, now, now)
    .run();
}

/** 查询所有待推进任务（正在亚马逊排队的 pending_external 或已到达 next_run_at 的到期任务） */
export async function listDueOrPendingSyncJobs(now = Date.now()): Promise<ScheduledSyncJob[]> {
  const db = await getD1();
  const { results } = await db
    .prepare(
      `SELECT * FROM scheduled_sync_jobs
       WHERE status = 'pending_external' OR next_run_at <= ?
       ORDER BY next_run_at ASC
       LIMIT 20`
    )
    .bind(now)
    .all<Record<string, unknown>>();
  return (results ?? []).map(mapRow);
}

// 轮询和站点变更可能并发。旧任务只能更新自己领取时的调度版本。
export async function markSyncJobPending(
  job: ScheduledSyncJob,
  externalId: string,
  meta: Record<string, unknown>
): Promise<void> {
  const now = Date.now();
  const db = await getD1();
  await db
    .prepare(
      `UPDATE scheduled_sync_jobs
       SET status = 'pending_external',
           pending_external_id = ?,
           pending_meta_json = ?,
           last_error = NULL,
           updated_at = MAX(updated_at + 1, ?)
       WHERE id = ? AND updated_at = ?`
    )
    .bind(externalId, JSON.stringify(meta), now, job.id, job.updatedAt)
    .run();
}

export async function markSyncJobCompleted(job: ScheduledSyncJob): Promise<void> {
  const now = Date.now();
  const db = await getD1();
  await db
    .prepare(
      `UPDATE scheduled_sync_jobs
       SET status = 'idle',
           pending_external_id = NULL,
           pending_meta_json = NULL,
           last_run_at = ?,
           next_run_at = ?,
           last_error = NULL,
           updated_at = MAX(updated_at + 1, ?)
       WHERE id = ? AND updated_at = ?`
    )
    .bind(now, now + job.intervalMs, now, job.id, job.updatedAt)
    .run();
}

export async function markSyncJobFailed(
  job: ScheduledSyncJob,
  error: string,
  retryDelayMs = 15 * 60 * 1000
): Promise<void> {
  const now = Date.now();
  const db = await getD1();
  await db
    .prepare(
      `UPDATE scheduled_sync_jobs
       SET status = 'failed',
           pending_external_id = NULL,
           pending_meta_json = NULL,
           next_run_at = ?,
           last_error = ?,
           updated_at = MAX(updated_at + 1, ?)
       WHERE id = ? AND updated_at = ?`
    )
    .bind(now + retryDelayMs, error.slice(0, 300), now, job.id, job.updatedAt)
    .run();
}
