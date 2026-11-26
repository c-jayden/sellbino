import { getLwaAccessToken } from './lwa-auth';
import { AmazonLiveConfig, AmazonRegion } from './types';

/**
 * Amazon SP-API 实时只读客户端（无需 AWS SigV4，直接携带 x-amz-access-token）
 */

const SP_ENDPOINTS: Record<AmazonRegion, string> = {
  NA: 'https://sellingpartnerapi-na.amazon.com',
  EU: 'https://sellingpartnerapi-eu.amazon.com',
  FE: 'https://sellingpartnerapi-fe.amazon.com',
};

export interface SpInventorySummary {
  asin: string;
  sellerSku: string;
  productName: string;
  fulfillableQuantity: number;
  inboundQuantity: number;
}

export async function fetchSpFbaInventory(
  config: AmazonLiveConfig
): Promise<SpInventorySummary[]> {
  if (!config.spClientId || !config.spClientSecret || !config.spRefreshToken) {
    throw new Error('缺少 SP-API LWA 环境变量（AMAZON_SP_CLIENT_ID / SECRET / REFRESH_TOKEN）');
  }

  const accessToken = await getLwaAccessToken({
    cacheKey: `sp:${config.spClientId}`,
    clientId: config.spClientId,
    clientSecret: config.spClientSecret,
    refreshToken: config.spRefreshToken,
  });

  const endpoint = SP_ENDPOINTS[config.region];
  const url = new URL(`${endpoint}/fba/inventory/v1/summaries`);
  url.searchParams.set('details', 'true');
  url.searchParams.set('granularityType', 'Marketplace');
  url.searchParams.set('granularityId', config.marketplaceId);
  url.searchParams.set('marketplaceIds', config.marketplaceId);

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'x-amz-access-token': accessToken,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`SP-API FBA 库存拉取失败 (${res.status}): ${errText}`);
  }

  const json = (await res.json()) as {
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

  const summaries = json.payload?.inventorySummaries ?? [];
  return summaries.map((item) => {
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
}

export interface SpAsinSales30d {
  asin: string;
  units30d: number;
  sales30d: number;
}

/**
 * 拉取近 30 天真实销量与销售额（SP-API Sales API）
 * - 传入 asin：查询单个 ASIN 的 30 天销量与销售额
 * - 不传 asin：查询全店（全量 SKU）的 30 天真实总销量与总销售额
 */
export async function fetchSpAsinSales30d(
  config: AmazonLiveConfig,
  asin?: string
): Promise<SpAsinSales30d> {
  if (!config.spClientId || !config.spClientSecret || !config.spRefreshToken) {
    return { asin: asin ?? 'STORE_TOTAL', units30d: 0, sales30d: 0 };
  }

  const accessToken = await getLwaAccessToken({
    cacheKey: `sp:${config.spClientId}`,
    clientId: config.spClientId,
    clientSecret: config.spClientSecret,
    refreshToken: config.spRefreshToken,
  });

  const end = new Date();
  const start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const interval = `${start.toISOString()}--${end.toISOString()}`;

  const endpoint = SP_ENDPOINTS[config.region];
  const url = new URL(`${endpoint}/sales/v1/orderMetrics`);
  url.searchParams.set('marketplaceIds', config.marketplaceId);
  url.searchParams.set('interval', interval);
  url.searchParams.set('granularity', 'Total');
  if (asin) {
    url.searchParams.set('asin', asin);
  }

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'x-amz-access-token': accessToken,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    return { asin: asin ?? 'STORE_TOTAL', units30d: 0, sales30d: 0 };
  }

  const json = (await res.json()) as {
    payload?: Array<{
      unitCount?: number;
      totalSales?: { amount?: number };
    }>;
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

/**
 * 通过 SP-API Catalog Items API 检索类目竞品（用于提炼通用高频词根 + 构建防侵权品牌黑名单）
 */
export async function searchCompetitorCatalog(
  config: AmazonLiveConfig,
  keywords: string
): Promise<CompetitorCatalogItem[]> {
  if (!config.spClientId || !config.spClientSecret || !config.spRefreshToken) {
    return [];
  }

  const accessToken = await getLwaAccessToken({
    cacheKey: `sp:${config.spClientId}`,
    clientId: config.spClientId,
    clientSecret: config.spClientSecret,
    refreshToken: config.spRefreshToken,
  });

  const endpoint = SP_ENDPOINTS[config.region];
  const url = new URL(`${endpoint}/catalog/2022-04-01/items`);
  url.searchParams.set('marketplaceIds', config.marketplaceId);
  url.searchParams.set('keywords', keywords);
  url.searchParams.set('includedData', 'summaries');
  url.searchParams.set('pageSize', '8');

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'x-amz-access-token': accessToken,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    return [];
  }

  const json = (await res.json()) as {
    items?: Array<{
      asin: string;
      summaries?: Array<{ brand?: string; itemName?: string }>;
    }>;
  };

  return (json.items ?? []).map((item) => ({
    asin: item.asin,
    brand: item.summaries?.[0]?.brand ?? 'Unknown',
    title: item.summaries?.[0]?.itemName ?? '',
  }));
}

const SHIPMENT_STATUS_LABELS: Record<string, string> = {
  WORKING: '备货中 (WORKING)',
  READY_TO_SHIP: '待发货 (READY_TO_SHIP)',
  SHIPPED: '已发货 (SHIPPED)',
  IN_TRANSIT: '运输中 (IN_TRANSIT)',
  DELIVERED: '已送达仓库 (DELIVERED)',
  CHECKED_IN: '仓库已登记 (CHECKED_IN)',
  RECEIVING: '正在拆箱接收上架 (RECEIVING)',
  CLOSED: '已完成入仓 (CLOSED)',
};

export interface SpInboundShipmentResult {
  shipmentId: string;
  shipmentName: string;
  status: string;
  statusLabel: string;
  destinationFc: string;
  deliveryWindow?: string;
  items: Array<{
    sku: string;
    quantityShipped: number;
    quantityReceived: number;
    remainingToReceive: number;
  }>;
}

function formatMmDd(iso?: string): string {
  if (!iso || iso.length < 10) return '';
  return `${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
}

/**
 * 补充调用 SP-API Fulfillment Inbound v2024-03-20 获取近期已发货计划的预计送达时间窗（Delivery Window）
 * 以 shipmentConfirmationId (FBA19...) 为键映射到 v0 货件列表；失败时静默降级不影响主流程。
 */
async function fetchV2024DeliveryWindows(
  endpoint: string,
  accessToken: string
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const planListRes = await fetch(
      `${endpoint}/inbound/fba/2024-03-20/inboundPlans?status=SHIPPED&sortBy=LAST_UPDATED_TIME&sortOrder=DESC&pageSize=3`,
      {
        method: 'GET',
        headers: {
          'x-amz-access-token': accessToken,
          Accept: 'application/json',
        },
      }
    );
    if (!planListRes.ok) return map;
    const planListJson = (await planListRes.json()) as {
      inboundPlans?: Array<{ inboundPlanId: string }>;
    };
    const plans = (planListJson.inboundPlans ?? []).slice(0, 3);

    await Promise.all(
      plans.map(async (p) => {
        const planRes = await fetch(
          `${endpoint}/inbound/fba/2024-03-20/inboundPlans/${encodeURIComponent(p.inboundPlanId)}`,
          {
            method: 'GET',
            headers: {
              'x-amz-access-token': accessToken,
              Accept: 'application/json',
            },
          }
        );
        if (!planRes.ok) return;
        const planJson = (await planRes.json()) as {
          shipments?: Array<{ shipmentId: string }>;
        };
        await Promise.all(
          (planJson.shipments ?? []).slice(0, 8).map(async (sh) => {
            const detailRes = await fetch(
              `${endpoint}/inbound/fba/2024-03-20/inboundPlans/${encodeURIComponent(p.inboundPlanId)}/shipments/${encodeURIComponent(sh.shipmentId)}`,
              {
                method: 'GET',
                headers: {
                  'x-amz-access-token': accessToken,
                  Accept: 'application/json',
                },
              }
            );
            if (!detailRes.ok) return;
            const detail = (await detailRes.json()) as {
              shipmentConfirmationId?: string;
              selectedDeliveryWindow?: { startDate?: string; endDate?: string };
            };
            const confId = detail.shipmentConfirmationId?.trim();
            const start = formatMmDd(detail.selectedDeliveryWindow?.startDate);
            const end = formatMmDd(detail.selectedDeliveryWindow?.endDate);
            if (confId && start && end) {
              map.set(confId, `${start}~${end}`);
            }
          })
        );
      })
    );
  } catch {
    // 静默降级
  }
  return map;
}

/**
 * 通过 SP-API Fulfillment Inbound v0 查询所有在途/接收中的 FBA 货件及 SKU 接收进度
 */
export async function fetchSpInboundShipments(
  config: AmazonLiveConfig,
  skuFilter?: string
): Promise<SpInboundShipmentResult[]> {
  if (!config.spClientId || !config.spClientSecret || !config.spRefreshToken) {
    throw new Error('缺少 SP-API 凭证');
  }

  const accessToken = await getLwaAccessToken({
    cacheKey: `sp:${config.spClientId}`,
    clientId: config.spClientId,
    clientSecret: config.spClientSecret,
    refreshToken: config.spRefreshToken,
  });

  const endpoint = SP_ENDPOINTS[config.region];
  const listUrl = new URL(`${endpoint}/fba/inbound/v0/shipments`);
  listUrl.searchParams.set('QueryType', 'SHIPMENT');
  listUrl.searchParams.set('MarketplaceId', config.marketplaceId);
  listUrl.searchParams.set(
    'ShipmentStatusList',
    'WORKING,READY_TO_SHIP,SHIPPED,IN_TRANSIT,DELIVERED,CHECKED_IN,RECEIVING'
  );

  const listRes = await fetch(listUrl.toString(), {
    method: 'GET',
    headers: {
      'x-amz-access-token': accessToken,
      Accept: 'application/json',
    },
  });

  if (!listRes.ok) {
    const errText = await listRes.text();
    throw new Error(`SP-API 入仓货件查询失败 (${listRes.status}): ${errText.slice(0, 240)}`);
  }

  const listJson = (await listRes.json()) as {
    payload?: {
      ShipmentData?: Array<{
        ShipmentId?: string;
        ShipmentName?: string;
        ShipmentStatus?: string;
        DestinationFulfillmentCenterId?: string;
      }>;
    };
  };

  const shipments = (listJson.payload?.ShipmentData ?? []).slice(0, 15);
  if (shipments.length === 0) return [];

  // 并行拉取：每票货件的 SKU 明细 + v2024 预计送达时间窗（Delivery Window）
  const [deliveryWindowMap, results] = await Promise.all([
    fetchV2024DeliveryWindows(endpoint, accessToken),
    Promise.all(
      shipments.map(async (sh) => {
        const shipmentId = sh.ShipmentId ?? '';
        const status = sh.ShipmentStatus ?? 'UNKNOWN';
        let items: SpInboundShipmentResult['items'] = [];

        if (shipmentId) {
          const itemsUrl = new URL(`${endpoint}/fba/inbound/v0/shipments/${encodeURIComponent(shipmentId)}/items`);
          itemsUrl.searchParams.set('MarketplaceId', config.marketplaceId);
          const itemsRes = await fetch(itemsUrl.toString(), {
            method: 'GET',
            headers: {
              'x-amz-access-token': accessToken,
              Accept: 'application/json',
            },
          });
          if (itemsRes.ok) {
            const itemsJson = (await itemsRes.json()) as {
              payload?: {
                ItemData?: Array<{
                  SellerSKU?: string;
                  QuantityShipped?: number;
                  QuantityReceived?: number;
                }>;
              };
            };
            items = (itemsJson.payload?.ItemData ?? []).map((it) => {
              const shipped = it.QuantityShipped ?? 0;
              const received = it.QuantityReceived ?? 0;
              return {
                sku: it.SellerSKU ?? '',
                quantityShipped: shipped,
                quantityReceived: received,
                remainingToReceive: Math.max(0, shipped - received),
              };
            });
          }
        }

        return {
          shipmentId,
          shipmentName: sh.ShipmentName ?? shipmentId,
          status,
          statusLabel: SHIPMENT_STATUS_LABELS[status] ?? status,
          destinationFc: sh.DestinationFulfillmentCenterId ?? '待分配',
          items,
        };
      })
    ),
  ]);

  const enriched = results.map((sh) => ({
    ...sh,
    deliveryWindow: deliveryWindowMap.get(sh.shipmentId),
  }));

  if (!skuFilter?.trim()) return enriched;
  const kw = skuFilter.trim().toLowerCase();
  return enriched.filter(
    (sh) =>
      sh.shipmentId.toLowerCase().includes(kw) ||
      sh.shipmentName.toLowerCase().includes(kw) ||
      sh.items.some((it) => it.sku.toLowerCase().includes(kw))
  );
}

const MARKETPLACE_LANGUAGE_TAGS: Record<string, string> = {
  ATVPDKIKX0DER: 'en_US',
  A2EUQ1WTGCTBG2: 'en_CA',
  A1AM78C64UM0Y8: 'es_MX',
  A1F83G8C2ARO7P: 'en_GB',
  A1PA6795UKMFR9: 'de_DE',
  A13V1IB3VIYZZH: 'fr_FR',
  APJ6JRA9NG5V4: 'it_IT',
  A1RKKUPIHCS9HS: 'es_ES',
  A1VC38T7YXB528: 'ja_JP',
  A39IBJ37TRP1C6: 'en_AU',
};

/**
 * 通过 SP-API Listings Items API (v2021-08-01) 局部更新商品标题与五点描述
 *
 * 生产安全锁（Fail-Safe）：
 * 仅当 config.dryRun === false 时才会发出真实 PATCH 请求；
 * 只要 dryRun 为 true 或未显式关闭，第一行直接拦截并返回演练回执，绝不触碰线上 Listing。
 */
export async function patchSpListingItem(
  config: AmazonLiveConfig,
  params: {
    sku: string;
    newTitle: string;
    bulletPoints: string[];
  }
): Promise<{
  dryRun: boolean;
  sku: string;
  submissionId?: string;
  note?: string;
}> {
  // 硬安全锁：除非显式关闭 dryRun (=== false)，否则绝不向 SP-API 发起任何写入
  if (config.dryRun !== false) {
    return {
      dryRun: true,
      sku: params.sku,
      note: 'Dry Run 演练模式已拦截真实 SP-API Listing 写入，仅返回演练校验成功',
    };
  }

  if (!config.spClientId || !config.spClientSecret || !config.spRefreshToken) {
    throw new Error('缺少 SP-API 凭证，无法提交 Listing 更新');
  }

  const accessToken = await getLwaAccessToken({
    cacheKey: `sp:${config.spClientId}`,
    clientId: config.spClientId,
    clientSecret: config.spClientSecret,
    refreshToken: config.spRefreshToken,
  });

  const endpoint = SP_ENDPOINTS[config.region];
  const baseHeaders = {
    'x-amz-access-token': accessToken,
    Accept: 'application/json',
  };

  // Step 1：查询当前授权店铺的 sellerId（SP-API Sellers v1）
  const accountRes = await fetch(`${endpoint}/sellers/v1/account`, {
    method: 'GET',
    headers: baseHeaders,
  });
  if (!accountRes.ok) {
    const errText = await accountRes.text();
    throw new Error(`SP-API 获取店铺 SellerId 失败 (${accountRes.status}): ${errText.slice(0, 240)}`);
  }
  const accountJson = (await accountRes.json()) as {
    payload?: {
      sellingPartnerId?: string;
      sellerId?: string;
    };
    sellingPartnerId?: string;
  };
  const sellerId =
    accountJson.payload?.sellingPartnerId ||
    accountJson.payload?.sellerId ||
    accountJson.sellingPartnerId;
  if (!sellerId) {
    throw new Error('无法从 SP-API /sellers/v1/account 解析 SellerId，已中止 Listing 写入');
  }

  // Step 2：读取现有 SKU 的 productType（Listings Items PATCH 必填字段）
  const itemUrl = new URL(
    `${endpoint}/listings/2021-08-01/items/${encodeURIComponent(sellerId)}/${encodeURIComponent(params.sku)}`
  );
  itemUrl.searchParams.set('marketplaceIds', config.marketplaceId);
  itemUrl.searchParams.set('includedData', 'summaries');

  const itemRes = await fetch(itemUrl.toString(), {
    method: 'GET',
    headers: baseHeaders,
  });
  if (!itemRes.ok) {
    const errText = await itemRes.text();
    throw new Error(`SP-API 查询 SKU (${params.sku}) 商品类型失败 (${itemRes.status}): ${errText.slice(0, 240)}`);
  }
  const itemJson = (await itemRes.json()) as {
    summaries?: Array<{ productType?: string }>;
  };
  const productType = itemJson.summaries?.[0]?.productType || 'PRODUCT';
  const languageTag = MARKETPLACE_LANGUAGE_TAGS[config.marketplaceId] ?? 'en_US';

  // Step 3：发起 PATCH /listings/2021-08-01/items/{sellerId}/{sku}
  const patchUrl = new URL(
    `${endpoint}/listings/2021-08-01/items/${encodeURIComponent(sellerId)}/${encodeURIComponent(params.sku)}`
  );
  patchUrl.searchParams.set('marketplaceIds', config.marketplaceId);

  const patchRes = await fetch(patchUrl.toString(), {
    method: 'PATCH',
    headers: {
      ...baseHeaders,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      productType,
      patches: [
        {
          op: 'replace',
          path: '/attributes/item_name',
          value: [
            {
              value: params.newTitle,
              language_tag: languageTag,
              marketplace_id: config.marketplaceId,
            },
          ],
        },
        {
          op: 'replace',
          path: '/attributes/bullet_point',
          value: params.bulletPoints.map((bp) => ({
            value: bp,
            language_tag: languageTag,
            marketplace_id: config.marketplaceId,
          })),
        },
      ],
    }),
  });

  if (!patchRes.ok) {
    const errText = await patchRes.text();
    throw new Error(`SP-API Listing 更新失败 (${patchRes.status}): ${errText.slice(0, 260)}`);
  }

  const patchJson = (await patchRes.json()) as {
    submissionId?: string;
    status?: string;
  };
  return {
    dryRun: false,
    sku: params.sku,
    submissionId: patchJson.submissionId,
    note: patchJson.status ? `SP-API 状态：${patchJson.status}` : undefined,
  };
}
