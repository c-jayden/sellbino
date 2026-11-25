import { z } from 'zod';
import { ToolCallRecord, ToolRiskLevel } from '../protocol';

export interface RegisteredTool<TArgs extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  riskLevel: ToolRiskLevel;
  uiComponent?: ToolCallRecord['uiComponent'];
  parameters: TArgs;
  execute: (args: z.infer<TArgs>) => Promise<unknown>;
  buildApprovalPreview?: (args: z.infer<TArgs>) => {
    title: string;
    description: string;
    diffPreview: { field: string; before: string; after: string; impact: string }[];
  };
}
