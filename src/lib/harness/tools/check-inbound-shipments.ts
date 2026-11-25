import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import { RegisteredTool } from './types';

export const checkInboundShipmentsTool: RegisteredTool = {
  name: 'check_inbound_shipments',
  description:
    '查询亚马逊 FBA 在途与接收中的货件进度（含货件号、物流节点状态、目的仓、以及每个 SKU 的已收/已发件数）。重要：不传 skuFilter 时已一次性完整返回全部活跃货件与全部 SKU 明细，只需调用 1 次即可，严禁拿到全量结果后再按单个 SKU 或货件号重复拆分调用！',
  riskLevel: 'safe_read',
  uiComponent: 'inbound_shipments',
  parameters: z.object({
    skuFilter: z
      .string()
      .optional()
      .describe('可选，按 SKU 关键字（如 Burgundy / Brown）或货件号过滤；留空返回全部在途货件'),
  }),
  execute: async (rawArgs) => {
    const { skuFilter } = rawArgs as { skuFilter?: string };
    const connector = await getAmazonConnector();
    const shipments = await connector.fetchInboundShipments(skuFilter);

    return {
      connectorMode: connector.mode,
      shipmentCount: shipments.length,
      shipments,
    };
  },
};
