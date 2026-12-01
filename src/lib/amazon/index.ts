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

  const { mode, liveConfig } = await readLiveConfig(userId, role);
  if (mode === 'live') {
    return new LiveAmazonConnector(userId, liveConfig);
  }
  return new MockAmazonConnector();
}
