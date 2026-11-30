import { getLwaAccessToken } from './lwa-auth';
import type { AmazonLiveConfig, AmazonRegion } from './types';

/**
 * Amazon SP-API 统一客户端（Template Method / Client Helper 模式）
 * 统一收口 LWA Token 获取、Region Endpoint 路由、鉴权 Header 注入与错误格式化，
 * 避免每个接口函数重复样板代码。
 */

const SP_ENDPOINTS: Record<AmazonRegion, string> = {
  NA: 'https://sellingpartnerapi-na.amazon.com',
  EU: 'https://sellingpartnerapi-eu.amazon.com',
  FE: 'https://sellingpartnerapi-fe.amazon.com',
};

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

function hasSpCredentials(config: AmazonLiveConfig): boolean {
  return Boolean(config.spClientId && config.spClientSecret && config.spRefreshToken);
}

async function getSpToken(config: AmazonLiveConfig): Promise<string> {
  if (!hasSpCredentials(config)) {
    throw new Error('缺少 SP-API 凭证（Client ID / Secret / Refresh Token）');
  }
  return getLwaAccessToken({
    cacheKey: `sp:${config.spClientId}`,
    clientId: config.spClientId!,
    clientSecret: config.spClientSecret!,
    refreshToken: config.spRefreshToken!,
  });
}

/** 统一 SP-API 请求辅助函数 */
async function spFetch(
  config: AmazonLiveConfig,
  path: string,
  opts?: {
    method?: 'GET' | 'POST' | 'PATCH';
    query?: Record<string, string | undefined>;
    body?: unknown;
    accessToken?: string;
  }
): Promise<Response> {
  const token = opts?.accessToken ?? (await getSpToken(config));
  const url = new URL(`${SP_ENDPOINTS[config.region]}${path}`);
  if (opts?.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined) url.searchParams.set(k, v);
    }
  }

  const headers: Record<string, string> = {
    'x-amz-access-token': token,
    Accept: 'application/json',
  };
  if (opts?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  return fetch(url.toString(), {
    method: opts?.method ?? 'GET',
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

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

  return (json.payload?.inventorySummaries ?? []).map((item) => {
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

  // 按 BSR 畅销榜排名升序排列，把头部爆款排在最前面
  return list.sort((a, b) => (a.bsrRank ?? 9_999_999) - (b.bsrRank ?? 9_999_999));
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

function formatYmd(iso?: string): string {
  if (!iso || iso.length < 10) return '';
  return iso.slice(0, 10);
}

/**
 * 补充调用 SP-API Fulfillment Inbound v2024-03-20 获取近期已发货计划的预计送达时间窗（Delivery Window）
 * 以 shipmentConfirmationId (FBA...) 为键映射到 v0 货件列表；失败时静默降级不影响主流程。
 */
async function fetchV2024DeliveryWindows(
  config: AmazonLiveConfig,
  accessToken: string
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const planListRes = await spFetch(config, '/inbound/fba/2024-03-20/inboundPlans', {
      accessToken,
      query: {
        status: 'SHIPPED',
        sortBy: 'LAST_UPDATED_TIME',
        sortOrder: 'DESC',
        pageSize: '3',
      },
    });
    if (!planListRes.ok) return map;
    const planListJson = (await planListRes.json()) as {
      inboundPlans?: Array<{ inboundPlanId: string }>;
    };

    await Promise.all(
      (planListJson.inboundPlans ?? []).slice(0, 3).map(async (p) => {
        const planRes = await spFetch(
          config,
          `/inbound/fba/2024-03-20/inboundPlans/${encodeURIComponent(p.inboundPlanId)}`,
          { accessToken }
        );
        if (!planRes.ok) return;
        const planJson = (await planRes.json()) as {
          shipments?: Array<{ shipmentId: string }>;
        };
        await Promise.all(
          (planJson.shipments ?? []).slice(0, 8).map(async (sh) => {
            const detailRes = await spFetch(
              config,
              `/inbound/fba/2024-03-20/inboundPlans/${encodeURIComponent(p.inboundPlanId)}/shipments/${encodeURIComponent(sh.shipmentId)}`,
              { accessToken }
            );
            if (!detailRes.ok) return;
            const detail = (await detailRes.json()) as {
              shipmentConfirmationId?: string;
              selectedDeliveryWindow?: { startDate?: string; endDate?: string };
            };
            const confId = detail.shipmentConfirmationId?.trim();
            const start = formatYmd(detail.selectedDeliveryWindow?.startDate);
            const end = formatYmd(detail.selectedDeliveryWindow?.endDate);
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

/** 通过 SP-API Fulfillment Inbound v0 查询所有在途/接收中的 FBA 货件及 SKU 接收进度 */
export async function fetchSpInboundShipments(
  config: AmazonLiveConfig,
  skuFilter?: string
): Promise<SpInboundShipmentResult[]> {
  const accessToken = await getSpToken(config);
  const listRes = await spFetch(config, '/fba/inbound/v0/shipments', {
    accessToken,
    query: {
      QueryType: 'SHIPMENT',
      MarketplaceId: config.marketplaceId,
      ShipmentStatusList: 'WORKING,READY_TO_SHIP,SHIPPED,IN_TRANSIT,DELIVERED,CHECKED_IN,RECEIVING',
    },
  });

  if (!listRes.ok) {
    throw new Error(`SP-API 入仓货件查询失败 (${listRes.status}): ${(await listRes.text()).slice(0, 240)}`);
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

  const [deliveryWindowMap, results] = await Promise.all([
    fetchV2024DeliveryWindows(config, accessToken),
    Promise.all(
      shipments.map(async (sh) => {
        const shipmentId = sh.ShipmentId ?? '';
        const status = sh.ShipmentStatus ?? 'UNKNOWN';
        let items: SpInboundShipmentResult['items'] = [];

        if (shipmentId) {
          const itemsRes = await spFetch(
            config,
            `/fba/inbound/v0/shipments/${encodeURIComponent(shipmentId)}/items`,
            { accessToken, query: { MarketplaceId: config.marketplaceId } }
          );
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
  applied: boolean;
  sku: string;
  submissionId?: string;
  upstreamStatus?: string;
  issues?: Array<{
    code?: string;
    severity?: string;
    message: string;
    attributeNames?: string[];
  }>;
  note?: string;
}> {
  if (config.dryRun !== false) {
    return {
      dryRun: true,
      applied: false,
      sku: params.sku,
      upstreamStatus: 'DRY_RUN',
      note: 'Dry Run 演练模式已拦截真实 SP-API Listing 写入，仅返回演练校验成功',
    };
  }

  const accessToken = await getSpToken(config);

  // Step 1：获取当前授权店铺的 sellerId
  const accountRes = await spFetch(config, '/sellers/v1/account', { accessToken });
  if (!accountRes.ok) {
    throw new Error(`SP-API 获取店铺 SellerId 失败 (${accountRes.status}): ${(await accountRes.text()).slice(0, 240)}`);
  }
  const accountJson = (await accountRes.json()) as {
    payload?: { sellingPartnerId?: string; sellerId?: string };
    sellingPartnerId?: string;
  };
  const sellerId =
    accountJson.payload?.sellingPartnerId ||
    accountJson.payload?.sellerId ||
    accountJson.sellingPartnerId;
  if (!sellerId) {
    throw new Error('无法从 SP-API /sellers/v1/account 解析 SellerId，已中止 Listing 写入');
  }

  // Step 2：读取现有 SKU 的 productType
  const itemPath = `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}/${encodeURIComponent(params.sku)}`;
  const itemRes = await spFetch(config, itemPath, {
    accessToken,
    query: { marketplaceIds: config.marketplaceId, includedData: 'summaries' },
  });
  if (!itemRes.ok) {
    throw new Error(`SP-API 查询 SKU (${params.sku}) 商品类型失败 (${itemRes.status}): ${(await itemRes.text()).slice(0, 240)}`);
  }
  const itemJson = (await itemRes.json()) as { summaries?: Array<{ productType?: string }> };
  const productType = itemJson.summaries?.[0]?.productType || 'PRODUCT';
  const languageTag = MARKETPLACE_LANGUAGE_TAGS[config.marketplaceId] ?? 'en_US';

  // Step 3：发起 PATCH /listings/2021-08-01/items/{sellerId}/{sku}
  const patchRes = await spFetch(config, itemPath, {
    method: 'PATCH',
    accessToken,
    query: { marketplaceIds: config.marketplaceId },
    body: {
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
    },
  });

  if (!patchRes.ok) {
    throw new Error(`SP-API Listing 更新失败 (${patchRes.status}): ${(await patchRes.text()).slice(0, 260)}`);
  }

  const patchJson = (await patchRes.json()) as {
    submissionId?: string;
    status?: string;
    issues?: Array<{
      code?: string;
      severity?: string;
      message?: string;
      attributeNames?: string[];
    }>;
  };
  const upstreamStatus = patchJson.status?.trim().toUpperCase();
  const issues = (patchJson.issues ?? [])
    .filter((item) => item && (item.message || item.code))
    .map((item) => ({
      code: item.code,
      severity: item.severity?.toUpperCase(),
      message: item.message || item.code || 'SP-API 返回校验提示',
      attributeNames: item.attributeNames,
    }));
  const hasBlockingError = issues.some((i) => i.severity === 'ERROR');
  const isRejected =
    upstreamStatus === 'INVALID' ||
    (hasBlockingError && upstreamStatus !== 'ACCEPTED' && upstreamStatus !== 'VALID');
  const issueSummary = issues
    .slice(0, 3)
    .map((i) => `${i.code ? `[${i.code}] ` : ''}${i.message}`)
    .join('；');

  const note = isRejected
    ? `SP-API 拒绝本次 Listing 修改（${upstreamStatus || 'INVALID'}）${issueSummary ? `：${issueSummary}` : ''}`
    : upstreamStatus === 'ACCEPTED'
      ? `SP-API 已异步受理（ACCEPTED${patchJson.submissionId ? ` · ${patchJson.submissionId}` : ''}，通常数分钟至数小时内在前台生效）${issueSummary ? `；提示：${issueSummary}` : ''}`
      : upstreamStatus
        ? `SP-API 状态：${upstreamStatus}${issueSummary ? `；提示：${issueSummary}` : ''}`
        : undefined;

  return {
    dryRun: false,
    applied: !isRejected,
    sku: params.sku,
    submissionId: patchJson.submissionId,
    upstreamStatus,
    issues: issues.length > 0 ? issues : undefined,
    note,
  };
}
