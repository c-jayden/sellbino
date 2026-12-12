import { AsyncLocalStorage } from 'node:async_hooks';
import { getCurrentRequestUser } from '../auth/session';
import type { UserRole } from '../db/auth-db';
import { readLiveConfig } from './ads-sync';
import { LiveAmazonConnector } from './live-connector';
import { MockAmazonConnector } from './mock-connector';
import type { AmazonConnector } from './types';

/**
 * Amazon 连接器工厂入口（Factory + Strategy + Facade 模式）
 * - 演示账号 / 显式演练上下文 / 未配置实时凭证 → 强制 MockAmazonConnector
 * - 已启用 live 模式的真实账号 → LiveAmazonConnector
 */

export type { AdsSyncRuntimeState } from './ads-sync';
export { pollAdsSyncStatusForUser, triggerBackgroundAdsSync } from './ads-sync';

// 使用 AsyncLocalStorage 而非模块全局变量隔离演练上下文，确保同 Isolate 内并发的真实用户请求不受影响
const forcedMockStorage = new AsyncLocalStorage<boolean>();
const approvalScopeStorage = new AsyncLocalStorage<string>();

/** 断点已领取后到实际连接器加载前可能再次切站，执行时仍须校验当前绑定。 */
export function runWithApprovalScope<T>(scope: string, fn: () => Promise<T>): Promise<T> {
  return approvalScopeStorage.run(scope, fn);
}

/** 在当前异步调用链内强制锁定使用 MockAmazonConnector，杜绝演练分支误触真实店铺 */
export function runWithForcedMockConnector<T>(fn: () => Promise<T>): Promise<T> {
  return forcedMockStorage.run(true, fn);
}

/** 按当前请求上下文与店铺配置解析连接器（演练隔离 > Demo 账号 > 店铺 Live/Mock 模式） */
export async function getAmazonConnector(
  explicitUserId?: string,
  explicitRole?: UserRole
): Promise<AmazonConnector> {
  if (forcedMockStorage.getStore() === true) {
    return new MockAmazonConnector();
  }

  const reqUser = getCurrentRequestUser();
  const userId = explicitUserId ?? reqUser?.workspaceUserId ?? reqUser?.id;
  const role = explicitRole ?? reqUser?.role;

  if (!userId || role === 'demo') {
    return new MockAmazonConnector();
  }

  const { mode, liveConfig, approvalScope } = await readLiveConfig(userId, role);
  const expectedScope = approvalScopeStorage.getStore();
  if (expectedScope !== undefined && expectedScope !== approvalScope) {
    throw new Error('店铺、授权或演练模式已变更，请重新生成审批提案');
  }
  if (mode === 'live') {
    return new LiveAmazonConnector(userId, liveConfig);
  }
  return new MockAmazonConnector();
}
