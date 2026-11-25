import type { D1Database } from '@cloudflare/workers-types';
import { getCloudflareContext } from '@opennextjs/cloudflare';

/**
 * 统一 Cloudflare D1 异步连接入口
 * - 生产环境（Cloudflare Workers）：自动获取 wrangler.jsonc 绑定的 env.DB
 * - 本地开发（pnpm dev）：通过 next.config.ts 的 initOpenNextCloudflareForDev() 自动接入 Miniflare 本地 D1
 */
export interface SellBinoCfEnv {
  DB: D1Database;
  SELLBINO_ENCRYPTION_KEY?: string;
  CRON_SECRET?: string;
  MAX_REGISTERED_USERS?: string;
  NEXT_PUBLIC_APP_URL?: string;
}

export async function getCfEnv(): Promise<SellBinoCfEnv> {
  const { env } = await getCloudflareContext({ async: true });
  return env as unknown as SellBinoCfEnv;
}

export async function getD1(): Promise<D1Database> {
  const env = await getCfEnv();
  if (!env.DB) {
    throw new Error('缺少 Cloudflare D1 绑定 env.DB，请检查 wrangler.jsonc 中的 d1_databases 配置');
  }
  return env.DB;
}
