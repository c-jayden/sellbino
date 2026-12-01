import zlib from 'node:zlib';
import type {
  AsinSalesTrafficMetric,
  SpSalesTrafficReport30d,
} from '../db/reports-cache-db';
import { getLwaAccessToken } from './lwa-auth';
import type { AmazonLiveConfig, AmazonRegion } from './types';

const SP_ENDPOINTS: Record<AmazonRegion, string> = {
  NA: 'https://sellingpartnerapi-na.amazon.com',
  EU: 'https://sellingpartnerapi-eu.amazon.com',
  FE: 'https://sellingpartnerapi-fe.amazon.com',
};

export interface PendingSpReportJob {
  reportId: string;
  startDate: string;
  endDate: string;
  createdAt: number;
}

async function getSpAccessToken(config: AmazonLiveConfig): Promise<string> {
  if (!config.spClientId || !config.spClientSecret || !config.spRefreshToken) {
    throw new Error('缺少 SP-API 凭证');
  }
  return getLwaAccessToken({
    cacheKey: `sp:${config.spClientId}`,
    clientId: config.spClientId,
    clientSecret: config.spClientSecret,
    refreshToken: config.spRefreshToken,
  });
}

/** Step 1: 向 SP-API 提交近 30 天全店子 ASIN 销量与流量报表（GET_SALES_AND_TRAFFIC_REPORT） */
export async function createSpSalesTraffic30dJob(
  config: AmazonLiveConfig
): Promise<PendingSpReportJob> {
  const accessToken = await getSpAccessToken(config);
  const endpoint = SP_ENDPOINTS[config.region];

  const end = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const start = new Date(end.getTime() - 29 * 24 * 60 * 60 * 1000);
  const startDate = start.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);

  const res = await fetch(`${endpoint}/reports/2021-06-30/reports`, {
    method: 'POST',
    headers: {
      'x-amz-access-token': accessToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      reportType: 'GET_SALES_AND_TRAFFIC_REPORT',
      marketplaceIds: [config.marketplaceId],
      dataStartTime: `${startDate}T00:00:00Z`,
      dataEndTime: `${endDate}T23:59:59Z`,
      reportOptions: {
        dateGranularity: 'DAY',
        asinGranularity: 'CHILD',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`创建 SP-API 销量流量报表失败 (${res.status}): ${errText.slice(0, 240)}`);
  }

  const json = (await res.json()) as { reportId?: string };
  if (!json.reportId) {
    throw new Error('SP-API 未返回有效的 reportId');
  }

  return {
    reportId: json.reportId,
    startDate,
    endDate,
    createdAt: Date.now(),
  };
}

/** Step 2: 单次无状态检查 SP-API 报表状态；若 DONE 则下载解压并汇总全店所有 ASIN 的销量与转化率 */
export async function checkSpSalesTrafficJobOnce(
  config: AmazonLiveConfig,
  job: PendingSpReportJob
): Promise<
  | { status: 'syncing' }
  | { status: 'ready'; report: SpSalesTrafficReport30d }
  | { status: 'failed'; error: string }
> {
  const accessToken = await getSpAccessToken(config);
  const endpoint = SP_ENDPOINTS[config.region];

  const statusRes = await fetch(
    `${endpoint}/reports/2021-06-30/reports/${encodeURIComponent(job.reportId)}`,
    {
      method: 'GET',
      headers: {
        'x-amz-access-token': accessToken,
        Accept: 'application/json',
      },
    }
  );

  if (!statusRes.ok) {
    const errText = await statusRes.text();
    return {
      status: 'failed',
      error: `查询 SP-API 报表状态失败 (${statusRes.status}): ${errText.slice(0, 200)}`,
    };
  }

  const statusJson = (await statusRes.json()) as {
    processingStatus?: string;
    reportDocumentId?: string;
  };

  if (
    statusJson.processingStatus === 'FATAL' ||
    statusJson.processingStatus === 'CANCELLED'
  ) {
    return {
      status: 'failed',
      error: `SP-API 报表生成失败 (${statusJson.processingStatus})`,
    };
  }

  if (statusJson.processingStatus !== 'DONE' || !statusJson.reportDocumentId) {
    return { status: 'syncing' };
  }

  // 获取文档预签名下载地址
  const docRes = await fetch(
    `${endpoint}/reports/2021-06-30/documents/${encodeURIComponent(statusJson.reportDocumentId)}`,
    {
      method: 'GET',
      headers: {
        'x-amz-access-token': accessToken,
        Accept: 'application/json',
      },
    }
  );

  if (!docRes.ok) {
    return { status: 'failed', error: `获取 SP-API 报表文档链接失败 (${docRes.status})` };
  }

  const docJson = (await docRes.json()) as {
    url?: string;
    compressionAlgorithm?: string;
  };

  if (!docJson.url) {
    return { status: 'failed', error: 'SP-API 未返回报表下载 URL' };
  }

  const dlRes = await fetch(docJson.url);
  if (!dlRes.ok) {
    return { status: 'failed', error: `下载 SP-API 报表失败 (${dlRes.status})` };
  }

  const rawBuf = Buffer.from(await dlRes.arrayBuffer());
  const isGzip =
    docJson.compressionAlgorithm === 'GZIP' ||
    (rawBuf[0] === 0x1f && rawBuf[1] === 0x8b);
  const jsonText = isGzip
    ? zlib.gunzipSync(rawBuf).toString('utf-8')
    : rawBuf.toString('utf-8');

  const parsed = JSON.parse(jsonText) as {
    salesAndTrafficByAsin?: Array<{
      childAsin?: string;
      parentAsin?: string;
      salesByAsin?: {
        unitsOrdered?: number;
        orderedProductSales?: { amount?: number };
      };
      trafficByAsin?: {
        sessions?: number;
        unitSessionPercentage?: number;
        buyBoxPercentage?: number;
      };
    }>;
  };

  const byAsin: Record<string, AsinSalesTrafficMetric> = {};
  let storeTotalSales30d = 0;
  let storeTotalUnits30d = 0;

  for (const row of parsed.salesAndTrafficByAsin ?? []) {
    const asin = (row.childAsin || row.parentAsin || '').trim();
    if (!asin) continue;
    const units = Number(row.salesByAsin?.unitsOrdered ?? 0);
    const sales = Number(row.salesByAsin?.orderedProductSales?.amount ?? 0);
    const sessions = Number(row.trafficByAsin?.sessions ?? 0);
    const convRate = Number(
      row.trafficByAsin?.unitSessionPercentage ??
        (sessions > 0 ? (units / sessions) * 100 : 0)
    );
    const buyBoxPct =
      row.trafficByAsin?.buyBoxPercentage !== undefined
        ? Number(row.trafficByAsin.buyBoxPercentage)
        : undefined;

    storeTotalUnits30d += units;
    storeTotalSales30d += sales;

    byAsin[asin] = {
      asin,
      units30d: units,
      sales30d: Number(sales.toFixed(2)),
      sessions30d: sessions,
      conversionRate: Number(convRate.toFixed(1)),
      buyBoxPct,
    };
  }

  return {
    status: 'ready',
    report: {
      startDate: job.startDate,
      endDate: job.endDate,
      storeTotalSales30d: Number(storeTotalSales30d.toFixed(2)),
      storeTotalUnits30d,
      byAsin,
      fetchedAt: Date.now(),
    },
  };
}
