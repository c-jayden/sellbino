import { getCurrentRequestUser } from '../auth/session';
import { UserRole } from '../db/auth-db';
import { readLiveConfig } from './ads-sync';
import { LiveAmazonConnector } from './live-connector';
import { MockAmazonConnector } from './mock-connector';
import { AmazonConnector } from './types';

/**
 * Amazon 连接器工厂入口（Factory + Strategy + Facade 模式）
 * - 演示账号 / 未配置实时凭证 → MockAmazonConnector
 * - 已启用 live 模式的真实账号 → LiveAmazonConnector
 */

export type { AdsSyncRuntimeState } from './ads-sync';
export { pollAdsSyncStatusForUser, triggerBackgroundAdsSync } from './ads-sync';

export async function getAmazonConnector(
  explicitUserId?: string,
  explicitRole?: UserRole
): Promise<AmazonConnector> {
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
