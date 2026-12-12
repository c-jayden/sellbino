import { z } from 'zod';
import type { CampaignBaseline } from '../../amazon/types';
import type { ToolCallRecord, ToolRiskLevel } from '../protocol';

export interface RegisteredTool<TArgs extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  riskLevel: ToolRiskLevel;
  uiComponent?: ToolCallRecord['uiComponent'];
  parameters: TArgs;
  execute: (args: z.infer<TArgs>, campaignBaseline?: CampaignBaseline) => Promise<unknown>;
  buildApprovalPreview?: (args: z.infer<TArgs>) => {
    title: string;
    description: string;
    blockedReason?: string;
    diffPreview: { field: string; before: string; beforeAmount?: number; after: string; impact: string }[];
  };
}
