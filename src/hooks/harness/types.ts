import { DEFAULT_CONTEXT_WINDOW } from '@/lib/harness/protocol';
import type {
  HarnessCheckpoint,
  HarnessMessage,
  HarnessRunStatus,
  PendingApprovalBatch,
  SandboxArtifact,
  TraceStep,
} from '@/lib/harness/protocol';

/** 前端持有的脱敏模型配置（绝不包含明文 apiKey） */
export interface ModelProfile {
  id: string;
  label: string;
  mode: 'demo' | 'llm';
  baseUrl: string;
  modelName: string;
  hasApiKey: boolean;
  maxSteps: number;
  tokenBudget: number;
  contextWindow?: number;
}

export interface ModelRegistryState {
  defaultModelId: string;
  models: ModelProfile[];
}

export interface ModelRegistrySavePayload {
  defaultModelId: string;
  models: Array<Omit<ModelProfile, 'hasApiKey'> & { apiKey?: string }>;
}

/** 单个持久化运营会话快照 */
export interface HarnessSessionRecord {
  id: string;
  title: string;
  modelId?: string;
  updatedAt: number;
  messages: HarnessMessage[];
  traces: TraceStep[];
  checkpoints: HarnessCheckpoint[];
  artifact: SandboxArtifact | null;
  pendingApprovalBatch?: PendingApprovalBatch | null;
  totalTokens: number;
}

/** 单个会话的瞬时运行态（按 sessionId 隔离，支持后台多会话并发执行） */
export interface SessionRuntime {
  status: HarnessRunStatus;
  isCompacting: boolean;
  queuedPrompts: string[];
}

/** 中止请求的原因分类（通过 WeakMap 绑定至单次 AbortController，避免新旧请求竞态） */
export type AbortReason = 'steer' | 'restore' | 'delete' | 'logout' | 'unload' | 'manual_stop';

export const DEFAULT_RUNTIME: SessionRuntime = {
  status: 'idle',
  isCompacting: false,
  queuedPrompts: [],
};

export const BUILTIN_DEMO_MODEL: ModelProfile = {
  id: 'demo-builtin',
  label: 'Demo 引擎',
  mode: 'demo',
  baseUrl: '',
  modelName: 'demo-harness',
  hasApiKey: false,
  maxSteps: 6,
  tokenBudget: 60000,
  contextWindow: DEFAULT_CONTEXT_WINDOW,
};

export const DEFAULT_REGISTRY: ModelRegistryState = {
  defaultModelId: BUILTIN_DEMO_MODEL.id,
  models: [BUILTIN_DEMO_MODEL],
};
