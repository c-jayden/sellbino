import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import type { RegisteredTool } from './types';

export const checkInboundShipmentsTool: RegisteredTool = {
  name: 'check_inbound_shipments',
  description:
    '查询 FBA 在途与接收中货件、目的仓和 SKU 已收/已发数。优先批量查询。没有记录不能证明没有在途，需核对数据连接与覆盖范围。',
  riskLevel: 'safe_read',
  uiComponent: 'inbound_shipments',
  parameters: z.object({
    skuFilter: z
      .string()
      .optional()
      .describe('可选，按 SKU 关键字（如 MOUSE / HUB）或货件号过滤；留空返回全部在途货件'),
  }),
  execute: async (rawArgs) => {
    const { skuFilter } = rawArgs as { skuFilter?: string };
    const connector = await getAmazonConnector();
    const shipments = await connector.fetchInboundShipments(skuFilter);

    return {
      connectorMode: connector.mode,
      filteredBy: skuFilter || undefined,
      shipmentCount: shipments.length,
      shipments,
    };
  },
};
