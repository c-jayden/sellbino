import {
  checkAdsReportJobOnce,
  checkAdsSearchTermsJobOnce,
  createAds30dReportJob,
  createAdsSearchTerms30dJob,
} from '@/lib/amazon/ads-reporting';
import {
  checkSpSalesTrafficJobOnce,
  createSpSalesTraffic30dJob,
} from '@/lib/amazon/sp-reporting';
import type { AmazonLiveConfig } from '@/lib/amazon/types';
import {
  clearPendingAdsReportJob,
  saveCachedAdsMetrics30d,
  savePendingAdsReportJob,
} from '@/lib/db/ads-metrics-db';
import { amazonReportScope, getEffectiveAmazonSettings, verifiedAmazonConfig } from '@/lib/db/amazon-settings-db';
import {
  saveAdsSearchTermsCache,
  saveSpSalesTrafficCache,
} from '@/lib/db/reports-cache-db';
import {
  listDueOrPendingSyncJobs,
  markSyncJobCompleted,
  markSyncJobFailed,
  markSyncJobPending,
  type ScheduledSyncJob,
} from '@/lib/db/sync-jobs-db';

export interface SyncTickReport {
  checked: number;
  completed: number;
  pending: number;
  failed: number;
  skipped: number;
  details: Array<{ jobId: string; status: string; note?: string }>;
}

const PENDING_EXPIRE_MS = 45 * 60 * 1000;

function parsePendingMeta(job: ScheduledSyncJob): {
  scope?: string;
  startDate: string;
  endDate: string;
  createdAt: number;
} {
  const raw = job.pendingMetaJson
    ? (JSON.parse(job.pendingMetaJson) as {
        scope?: string;
        startDate?: string;
        endDate?: string;
        createdAt?: number;
      })
    : {};
  return {
    scope: raw.scope,
    startDate: raw.startDate || '',
    endDate: raw.endDate || '',
    createdAt: raw.createdAt || Date.now(),
  };
}

/** 推进单条 30 日广告报表异步任务：未创建则提交生成，排队中则单次轮询，超 45 分钟自动重置 */
async function processAdsReportJob(
  job: ScheduledSyncJob,
  liveConfig: AmazonLiveConfig,
  scope: string
): Promise<{ status: 'completed' | 'pending' | 'failed'; note?: string }> {
  if (job.status === 'pending_external' && job.pendingExternalId) {
    const meta = parsePendingMeta(job);
    const res = await checkAdsReportJobOnce(liveConfig, {
      reportId: job.pendingExternalId,
      ...meta,
    });
    if (res.status === 'ready') {
      await saveCachedAdsMetrics30d(job.userId, res.metrics, scope);
      await markSyncJobCompleted(job);
      return {
        status: 'completed',
        note: `spend=$${res.metrics.totalAdSpend30d}, sales=$${res.metrics.totalAdSales30d}`,
      };
    }
    if (res.status === 'failed') {
      await clearPendingAdsReportJob(job.userId, scope);
      await markSyncJobFailed(job, res.error);
      return { status: 'failed', note: res.error };
    }
    if (Date.now() - meta.createdAt > PENDING_EXPIRE_MS) {
      await clearPendingAdsReportJob(job.userId, scope);
      await markSyncJobFailed(job, '亚马逊异步报表排队超过 45 分钟，已重置等待重试');
      return { status: 'failed', note: 'pending_expired' };
    }
    return { status: 'pending', note: `waiting ads report ${job.pendingExternalId}` };
  }

  const created = await createAds30dReportJob(liveConfig);
  await savePendingAdsReportJob(job.userId, created, scope);
  await markSyncJobPending(job, created.reportId, {
    scope,
    startDate: created.startDate,
    endDate: created.endDate,
    createdAt: created.createdAt,
  });
  return { status: 'pending', note: `created ads report ${created.reportId}` };
}

/** 推进单条 SP-API 销量流量报表异步任务（单次非阻塞轮询，适配 Cloudflare Workers 短执行时限） */
async function processSpSalesTrafficJob(
  job: ScheduledSyncJob,
  liveConfig: AmazonLiveConfig,
  scope: string
): Promise<{ status: 'completed' | 'pending' | 'failed'; note?: string }> {
  if (job.status === 'pending_external' && job.pendingExternalId) {
    const meta = parsePendingMeta(job);
    if (Date.now() - meta.createdAt > PENDING_EXPIRE_MS) {
      await markSyncJobFailed(job, 'SP-API 销量流量报表排队超过 45 分钟，已重置等待重试');
      return { status: 'failed', note: 'pending_expired' };
    }

    const res = await checkSpSalesTrafficJobOnce(liveConfig, {
      reportId: job.pendingExternalId,
      ...meta,
    });
    if (res.status === 'ready') {
      await saveSpSalesTrafficCache(job.userId, res.report, scope);
      await markSyncJobCompleted(job);
      return {
        status: 'completed',
        note: `asins=${Object.keys(res.report.byAsin).length}, sales=$${res.report.storeTotalSales30d}`,
      };
    }
    if (res.status === 'failed') {
      await markSyncJobFailed(job, res.error);
      return { status: 'failed', note: res.error };
    }
    return { status: 'pending', note: `waiting sp report ${job.pendingExternalId}` };
  }

  const created = await createSpSalesTraffic30dJob(liveConfig);
  await markSyncJobPending(job, created.reportId, {
    scope,
    startDate: created.startDate,
    endDate: created.endDate,
    createdAt: created.createdAt,
  });
  return { status: 'pending', note: `created sp report ${created.reportId}` };
}

/** 推进单条广告搜索词 30 日报表异步任务，就绪后写入缓存供废词排查与巡检复用 */
async function processAdsSearchTermsJob(
  job: ScheduledSyncJob,
  liveConfig: AmazonLiveConfig,
  scope: string
): Promise<{ status: 'completed' | 'pending' | 'failed'; note?: string }> {
  if (job.status === 'pending_external' && job.pendingExternalId) {
    const meta = parsePendingMeta(job);
    const res = await checkAdsSearchTermsJobOnce(liveConfig, {
      reportId: job.pendingExternalId,
      ...meta,
    });
    if (res.status === 'ready') {
      await saveAdsSearchTermsCache(job.userId, res.report, scope);
      await markSyncJobCompleted(job);
      return {
        status: 'completed',
        note: `terms=${res.report.totalRows}, wasted=${res.report.wastedTerms.length}`,
      };
    }
    if (res.status === 'failed') {
      await markSyncJobFailed(job, res.error);
      return { status: 'failed', note: res.error };
    }
    if (Date.now() - meta.createdAt > PENDING_EXPIRE_MS) {
      await markSyncJobFailed(job, 'Ads 搜索词报表排队超过 45 分钟，已重置等待重试');
      return { status: 'failed', note: 'pending_expired' };
    }
    return { status: 'pending', note: `waiting search-terms ${job.pendingExternalId}` };
  }

  const created = await createAdsSearchTerms30dJob(liveConfig);
  await markSyncJobPending(job, created.reportId, {
    scope,
    startDate: created.startDate,
    endDate: created.endDate,
    createdAt: created.createdAt,
  });
  return { status: 'pending', note: `created search-terms ${created.reportId}` };
}

/**
 * 无状态定时任务推进器（单次 Tick）
 * 统一调度三类慢报表：
 * 1. ads_report_30d（30 天商品广告归因）
 * 2. sp_sales_traffic_30d（30 天全店 SKU 销量、访客数与转化率）
 * 3. ads_search_terms_30d（30 天广告搜索词烧钱词与高转化词）
 */
export async function runScheduledSyncTick(): Promise<SyncTickReport> {
  const jobs = await listDueOrPendingSyncJobs(Date.now());
  const report: SyncTickReport = {
    checked: jobs.length,
    completed: 0,
    pending: 0,
    failed: 0,
    skipped: 0,
    details: [],
  };

  for (const job of jobs) {
    const s = await getEffectiveAmazonSettings(job.userId, 'user');
    if (s.connectorMode !== 'live') {
      report.skipped += 1;
      report.details.push({ jobId: job.id, status: 'skipped', note: 'mock_mode' });
      continue;
    }

    const liveConfig = verifiedAmazonConfig(s);
    const scope = amazonReportScope(liveConfig);
    const needsAds = job.jobType === 'ads_report_30d' || job.jobType === 'ads_search_terms_30d';
    const needsSp = job.jobType === 'sp_sales_traffic_30d';
    if (needsAds && (!liveConfig.adsRefreshToken || !liveConfig.adsProfileId)) {
      report.skipped += 1;
      report.details.push({ jobId: job.id, status: 'skipped', note: 'ads_unconfigured' });
      continue;
    }
    if (needsSp && !liveConfig.spRefreshToken) {
      report.skipped += 1;
      report.details.push({ jobId: job.id, status: 'skipped', note: 'sp_unconfigured' });
      continue;
    }

    try {
      // 旧站或没有归属信息的历史报表 ID 不得在当前站点下轮询。
      if (job.status === 'pending_external' && parsePendingMeta(job).scope !== scope) {
        await markSyncJobFailed(job, '授权或站点已变更，将重新创建报表', 0);
        report.skipped += 1;
        report.details.push({ jobId: job.id, status: 'skipped', note: 'scope_changed' });
        continue;
      }
      const outcome =
        job.jobType === 'sp_sales_traffic_30d'
          ? await processSpSalesTrafficJob(job, liveConfig, scope)
          : job.jobType === 'ads_search_terms_30d'
            ? await processAdsSearchTermsJob(job, liveConfig, scope)
            : await processAdsReportJob(job, liveConfig, scope);

      report[outcome.status] += 1;
      report.details.push({ jobId: job.id, status: outcome.status, note: outcome.note });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await markSyncJobFailed(job, msg);
      report.failed += 1;
      report.details.push({ jobId: job.id, status: 'failed', note: msg });
    }
  }

  return report;
}
