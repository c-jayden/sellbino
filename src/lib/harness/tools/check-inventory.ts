import { z } from 'zod';
import { getAmazonConnector } from '../../amazon';
import { computeSkuMetrics } from '../store';
import type { RegisteredTool } from './types';

export const checkInventoryRiskTool: RegisteredTool = {
  name: 'check_inventory_risk',
  description: '检查 FBA 可售库存与在途库存，计算可售天数（Days of Supply）并识别高断货风险 SKU。',
  riskLevel: 'safe_read',
  uiComponent: 'inventory_alert',
  parameters: z.object({
    warningThresholdDays: z.number().int().min(1).max(180).default(14).describe('断货预警天数阈值，默认 14 天'),
  }),
  execute: async (rawArgs) => {
    const { warningThresholdDays = 14 } = rawArgs as { warningThresholdDays?: number };
    const connector = await getAmazonConnector();
    const { records, inventoryNotes, salesStale } = await connector.fetchSkuSnapshot();
    const all = records.map(computeSkuMetrics);
    const risky = all
      .filter((item) => item.lifecycleStage !== 'clearance' && item.daysOfSupply <= warningThresholdDays + 7)
      .map((item) => ({
        sku: item.sku,
        asin: item.asin,
        title: item.title,
        fbaStock: item.fbaStock,
        inboundStock: item.inboundStock,
        dailyUnits: item.dailyUnits,
        daysOfSupply: item.daysOfSupply,
        severity: item.daysOfSupply <= warningThresholdDays ? 'critical' : 'warning',
        recommendedRestock: Math.max(
          0,
          Math.ceil(item.dailyUnits * 45 - item.fbaStock - item.inboundStock)
        ),
      }));

    return {
      connectorMode: connector.mode,
      salesStale,
      coverageNotes: inventoryNotes,
      thresholdDays: warningThresholdDays,
      atRiskCount: risky.length,
      items: risky,
    };
  },
};
