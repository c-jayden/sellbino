import { AsyncLocalStorage } from 'node:async_hooks';
import { getCurrentRequestUser } from '../auth/session';
import { UserRole } from '../db/auth-db';
import { readLiveConfig } from './ads-sync';
import { LiveAmazonConnector } from './live-connector';
import { MockAmazonConnector } from './mock-connector';
import { AmazonConnector } from './types';

/**
 * Amazon 连接器工厂入口（Factory + Strategy + Facade 模式）
 * - 演示账号 / 显式演练上下文 / 未配置实时凭证 → 强制 MockAmazonConnector
 * - 已启用 live 模式的真实账号 → LiveAmazonConnector
 */

export type { AdsSyncRuntimeState } from './ads-sync';
export { pollAdsSyncStatusForUser, triggerBackgroundAdsSync } from './ads-sync';

const forcedMockStorage = new AsyncLocalStorage<boolean>();

/** 在当前异步调用链内强制锁定使用 MockAmazonConnector，杜绝演练分支误触真实店铺 */
export function runWithForcedMockConnector<T>(fn: () => Promise<T>): Promise<T> {
  return forcedMockStorage.run(true, fn);
}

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
