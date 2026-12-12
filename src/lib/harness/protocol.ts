/**
 * SellBino Agent Harness — 核心协议与状态机定义
 *
 * 面试核心考点：
 * 1. 前后端解耦的事件流协议（类似 AG-UI / A2UI 协议），不再只传纯文本，而是传结构化的生命周期事件。
 * 2. Tool 权限分级（safe_read vs require_approval），从协议层强制实现 Human-in-the-Loop（HITL）。
 * 3. Checkpoint 快照机制，支持任意步骤的时间旅行（Time-Travel）状态回滚。
 */

// 旧配置缺少独立窗口时的保守默认值，不能由单次任务的用量上限推断。
export const DEFAULT_CONTEXT_WINDOW = 60_000;

export type ToolRiskLevel = 'safe_read' | 'require_approval';

export type HarnessRunStatus =
  | 'idle'
  | 'running'
  | 'waiting_approval' // 触发高危工具，控制环已挂起，等待人类审批
  | 'self_healing'     // 沙盒捕获到运行时错误，自动回传 Agent 修复中
  | 'completed'
  | 'halted_guardrail' // 触发步数/死循环/预算护栏熔断
  | 'error';

/** 单个工具调用的生命周期记录 */
export interface ToolCallRecord {
  callId: string;
  toolName: string;
  riskLevel: ToolRiskLevel;
  args: Record<string, unknown>;
  status: 'pending' | 'awaiting_approval' | 'approved' | 'rejected' | 'completed' | 'failed';
  result?: unknown;
  error?: string;
  durationMs?: number;
  /** 若工具对应一个 Generative UI 组件，标明渲染类型 */
  uiComponent?:
    | 'metrics_dashboard'
    | 'inventory_alert'
    | 'inbound_shipments'
    | 'search_terms_analysis'
    | 'bid_approval_diff'
    | 'campaign_paused_receipt'
    | 'listing_updated_receipt'
    | 'negative_keywords_receipt'
    | 'sandbox_artifact';
}

/** 单条 Trace 执行轨迹节点（用于右侧执行轨迹面板可视化） */
export interface TraceStep {
  id: string;
  stepIndex: number;
  type: 'thought' | 'tool_call' | 'approval' | 'sandbox_error' | 'guardrail' | 'final_answer';
  title: string;
  detail?: string;
  timestamp: number;
  tokensUsed?: number;
  status: 'running' | 'success' | 'warning' | 'error' | 'paused';
}

/** 会话消息结构 */
export interface HarnessMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
  toolCalls?: ToolCallRecord[];
  /** 本次任务的服务端累计用量与原始上限。旧消息不从会话累计值推算。 */
  runUsage?: { used: number; budget: number };
  /** 标记该条消息是否为沙盒报错触发的自愈消息 */
  isSelfHeal?: boolean;
  /** 标记该条用户消息是否为忙碌期间触发的合并引导消息 */
  isSteer?: boolean;
  /** 标记该条消息为 /compact 上下文压缩边界：UI 完整保留上方历史供用户翻阅，发给 LLM 时仅从此边界往后截取 */
  isCompactionBoundary?: boolean;
  /** AI 本轮回复完毕后附带的 2~3 条下一步行动建议（点击直接发送） */
  followups?: string[];
  /** 标记该条助手消息是否正在流式推理中（用于刷新/强退后识别未完成中断） */
  streaming?: boolean;
  /** 标记该条助手消息是否在完成前被意外中断（如强关标签页、网络断流） */
  interrupted?: boolean;
  /** 中断原因说明 */
  interruptedReason?: string;
  /** 标记该条助手消息是否为错误回复（支持一键重试） */
  isError?: boolean;
}

/** 人工审批挂起载荷（HITL Payload） */
export interface PendingApproval {
  callId: string;
  toolName: string;
  title: string;
  description: string;
  blockedReason?: string;
  args: Record<string, unknown>;
  /** 审批前后的业务数据对比，辅助运营决策 */
  diffPreview?: {
    field: string;
    before: string;
    beforeAmount?: number;
    after: string;
    impact: string;
  }[];
}

/** 沙盒产出物（支持代码预览 + 报错自愈） */
export interface SandboxArtifact {
  id: string;
  title: string;
  code: string;
  version: number;
  lastError?: string | null;
  healAttempts: number;
}

/** 检查点快照（支持 Time-Travel 状态回滚） */
export interface HarnessCheckpoint {
  id: string;
  label: string;
  createdAt: number;
  messages: HarnessMessage[];
  traces: TraceStep[];
  artifact: SandboxArtifact | null;
  totalTokens: number;
}

/** 批量人工审批挂起载荷（支持一轮推理同时拦截多个高危工具） */
export interface PendingApprovalBatch {
  resumeToken: string;
  executionMode?: 'mock' | 'dry_run' | 'live';
  approvals: PendingApproval[];
}

/** 单条审批决策结果 */
export interface ApprovalDecisionItem {
  callId: string;
  toolName: string;
  approved: boolean;
  modifiedArgs?: Record<string, unknown>;
}

/** 后端通过 SSE 推送给前端的标准化 Harness 事件 */
export type HarnessStreamEvent =
  | { type: 'run_started'; runId: string; mode: 'llm' | 'demo' }
  | { type: 'thought'; stepIndex: number; title: string; content: string }
  | { type: 'tool_start'; stepIndex: number; call: ToolCallRecord }
  | { type: 'tool_result'; stepIndex: number; callId: string; result: unknown; durationMs: number; uiComponent?: ToolCallRecord['uiComponent'] }
  | { type: 'approvals_required'; stepIndex: number; batch: PendingApprovalBatch }
  | { type: 'text_delta'; delta: string }
  | { type: 'sandbox_artifact'; artifact: SandboxArtifact }
  | { type: 'session_renamed'; title: string }
  | { type: 'token_usage'; tokens: number; totalTokens: number; tokenBudget?: number }
  | {
      type: 'context_compacted';
      stepIndex: number;
      summary: string;
      beforeTokens: number;
      afterTokens: number;
    }
  | { type: 'guardrail_triggered'; reason: string; code: 'MAX_STEPS' | 'LOOP_DETECTED' | 'TOKEN_BUDGET' | 'CONTEXT_WINDOW' }
  | { type: 'run_completed'; finalMessage: string; totalTokens: number; followups?: string[] }
  | { type: 'error'; message: string; approvalPending?: boolean };

/** 前端发往 /api/harness 的请求体 */
export interface HarnessRequestPayload {
  prompt?: string;
  history: HarnessMessage[];
  /** 中途引导合并上下文：携带尚未输出最终结论的前序用户请求，供模型先判断意图关系（并列追加 / 补充细化 / 显式取消） */
  steerContext?: {
    unfinishedPrompts: string[];
  };
  /** 批量审批决策提交（含 resumeToken 用于断点续传） */
  approvalBatch?: {
    resumeToken: string;
    decisions: ApprovalDecisionItem[];
  };
  /** 沙盒运行时异常自愈上报 */
  sandboxErrorReport?: {
    artifactId: string;
    title?: string;
    code: string;
    errorMessage: string;
    healAttempts: number;
  };
  /** 运行配置（护栏阈值 & 模型模式，apiKey 由服务端按 modelId 解析，前端不传明文） */
  config: {
    modelId?: string;
    mode: 'demo' | 'llm';
    maxSteps: number;
    tokenBudget: number;
    contextWindow?: number;
    apiKey?: string;
    baseUrl?: string;
    model?: string;
  };
}
