import { hasSpCredentials, spFetch } from './sp-client';
import { fetchSpInboundShipments, type SpInboundShipmentResult } from './sp-inbound';
import { patchSpListingItem } from './sp-listings';
import type { AmazonLiveConfig } from './types';

export { fetchSpInboundShipments, patchSpListingItem, type SpInboundShipmentResult };

/**
 * Amazon SP-API 业务查询入口（库存、30 天销量、竞品目录）
 * 底层鉴权/请求、入仓货件与 Listing 写入已分别拆至 ./sp-client、./sp-inbound 与 ./sp-listings。
 */

export interface SpInventorySummary {
  asin: string;
  sellerSku: string;
  productName: string;
  fulfillableQuantity: number;
  inboundQuantity: number;
}

/** 拉取店铺 FBA 库存汇总（合并 working / shipped / receiving 三段在途数量） */
export async function fetchSpFbaInventory(
  config: AmazonLiveConfig
): Promise<{ items: SpInventorySummary[]; hasMore: boolean }> {
  const res = await spFetch(config, '/fba/inventory/v1/summaries', {
    query: {
      details: 'true',
      granularityType: 'Marketplace',
      granularityId: config.marketplaceId,
      marketplaceIds: config.marketplaceId,
    },
  });

  if (!res.ok) {
    throw new Error(`SP-API FBA 库存拉取失败 (${res.status}): ${await res.text()}`);
  }

  const json = (await res.json()) as {
    pagination?: { nextToken?: string };
    payload?: {
      inventorySummaries?: Array<{
        asin?: string;
        sellerSku?: string;
        productName?: string;
        inventoryDetails?: {
          fulfillableQuantity?: number;
          inboundWorkingQuantity?: number;
          inboundShippedQuantity?: number;
          inboundReceivingQuantity?: number;
        };
      }>;
    };
  };

  const items = (json.payload?.inventorySummaries ?? []).map((item) => {
    const d = item.inventoryDetails;
    const inbound =
      (d?.inboundWorkingQuantity ?? 0) +
      (d?.inboundShippedQuantity ?? 0) +
      (d?.inboundReceivingQuantity ?? 0);

    return {
      asin: item.asin ?? 'UNKNOWN',
      sellerSku: item.sellerSku ?? 'UNKNOWN',
      productName: item.productName ?? item.sellerSku ?? 'Unnamed SKU',
      fulfillableQuantity: d?.fulfillableQuantity ?? 0,
      inboundQuantity: inbound,
    };
  });
  return { items, hasMore: Boolean(json.pagination?.nextToken) };
}

export interface SpAsinSales30d {
  asin: string;
  units30d: number;
  sales30d: number;
}

/** 拉取近 30 天真实销量与销售额（传 asin 查单品，不传查全店） */
export async function fetchSpAsinSales30d(
  config: AmazonLiveConfig,
  asin?: string
): Promise<SpAsinSales30d> {
  if (!hasSpCredentials(config)) {
    return { asin: asin ?? 'STORE_TOTAL', units30d: 0, sales30d: 0 };
  }

  const end = new Date();
  const start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const res = await spFetch(config, '/sales/v1/orderMetrics', {
    query: {
      marketplaceIds: config.marketplaceId,
      interval: `${start.toISOString()}--${end.toISOString()}`,
      granularity: 'Total',
      asin,
    },
  });

  if (!res.ok) {
    return { asin: asin ?? 'STORE_TOTAL', units30d: 0, sales30d: 0 };
  }

  const json = (await res.json()) as {
    payload?: Array<{ unitCount?: number; totalSales?: { amount?: number } }>;
  };
  const first = json.payload?.[0];
  return {
    asin: asin ?? 'STORE_TOTAL',
    units30d: first?.unitCount ?? 0,
    sales30d: Number((first?.totalSales?.amount ?? 0).toFixed(2)),
  };
}

export interface CompetitorCatalogItem {
  asin: string;
  brand: string;
  title: string;
}

/** 通过 SP-API Catalog Items API 检索类目竞品（提取通用词根 + 构建防侵权品牌黑名单） */
export async function searchCompetitorCatalog(
  config: AmazonLiveConfig,
  keywords: string
): Promise<CompetitorCatalogItem[]> {
  if (!hasSpCredentials(config)) return [];

  const res = await spFetch(config, '/catalog/2022-04-01/items', {
    query: {
      marketplaceIds: config.marketplaceId,
      keywords,
      includedData: 'summaries,attributes,salesRanks',
      pageSize: '15',
    },
  });
  if (!res.ok) return [];

  const json = (await res.json()) as {
    items?: Array<{
      asin: string;
      summaries?: Array<{ brand?: string; itemName?: string }>;
      attributes?: {
        bullet_point?: Array<{ value?: string }>;
      };
      salesRanks?: Array<{
        displayGroupRanks?: Array<{ title?: string; rank?: number }>;
        classificationRanks?: Array<{ title?: string; rank?: number }>;
      }>;
    }>;
  };

  const list = (json.items ?? []).map((item) => {
    const rankGroup = item.salesRanks?.[0];
    const bestRank =
      rankGroup?.classificationRanks?.[0] ?? rankGroup?.displayGroupRanks?.[0];
    const bullets = (item.attributes?.bullet_point ?? [])
      .map((b) => String(b.value ?? '').trim())
      .filter(Boolean)
      .slice(0, 5)
      .map((s) => (s.length > 180 ? `${s.slice(0, 180)}...` : s));

    return {
      asin: item.asin,
      brand: item.summaries?.[0]?.brand ?? 'Unknown',
      title: item.summaries?.[0]?.itemName ?? '',
      ...(typeof bestRank?.rank === 'number'
        ? { bsrRank: bestRank.rank, bsrCategory: bestRank.title }
        : {}),
      ...(bullets.length > 0 ? { bulletPoints: bullets } : {}),
    };
  });

  return list.sort((a, b) => (a.bsrRank ?? 9_999_999) - (b.bsrRank ?? 9_999_999));
}
