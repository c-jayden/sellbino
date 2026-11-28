import { AsyncLocalStorage } from 'node:async_hooks';
import type { RagRuntimeCredentials } from './types';

/**
 * 请求级 RAG 运行时模型凭证上下文（AsyncLocalStorage）
 * 让 Agent Harness 内的 search_knowledge 工具与 HITL 审批归档自动继承当前激活模型的 API Key / baseUrl，
 * 无需穿透修改全部工具函数签名。
 */
const ragCredsStorage = new AsyncLocalStorage<RagRuntimeCredentials>();

export function runWithRagCredentials<T>(
  creds: RagRuntimeCredentials,
  fn: () => Promise<T>
): Promise<T> {
  return ragCredsStorage.run(creds, fn);
}

export function getCurrentRagCredentials(): RagRuntimeCredentials | undefined {
  return ragCredsStorage.getStore();
}
