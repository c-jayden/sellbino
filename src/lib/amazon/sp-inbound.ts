import { getSpToken, spFetch } from './sp-client';
import type { AmazonLiveConfig } from './types';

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

/** 补充调用 SP-API Fulfillment Inbound v2024-03-20 获取近期已发货计划的预计送达时间窗 */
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
    throw new Error(
      `SP-API 入仓货件查询失败 (${listRes.status}): ${(await listRes.text()).slice(0, 240)}`
    );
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
