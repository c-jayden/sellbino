import { getLwaAccessToken } from './lwa-auth';
import type { AmazonLiveConfig, AmazonRegion } from './types';

/**
 * Amazon SP-API 底层请求基础设施（Endpoint 路由、LWA Token 获取、统一 Fetch）
 */

export const SP_ENDPOINTS: Record<AmazonRegion, string> = {
  NA: 'https://sellingpartnerapi-na.amazon.com',
  EU: 'https://sellingpartnerapi-eu.amazon.com',
  FE: 'https://sellingpartnerapi-fe.amazon.com',
};

export const MARKETPLACE_LANGUAGE_TAGS: Record<string, string> = {
  ATVPDKIKX0DER: 'en_US',
  A2EUQ1WTGCTBG2: 'en_CA',
  A1AM78C64UM0Y8: 'es_MX',
  A1F83G8C2ARO7P: 'en_GB',
  A1PA6795UKMFR9: 'de_DE',
  A13V1IB3VIYZZH: 'fr_FR',
  APJ6JRA9NG5V4: 'it_IT',
  A1RKKUPIHCS9HS: 'es_ES',
  A1VC38T7YXB528: 'ja_JP',
  A39IBJ37TRP1C6: 'en_AU',
};

export function hasSpCredentials(config: AmazonLiveConfig): boolean {
  return Boolean(config.spClientId && config.spClientSecret && config.spRefreshToken);
}

export async function getSpToken(config: AmazonLiveConfig): Promise<string> {
  if (!hasSpCredentials(config)) {
    throw new Error('缺少 SP-API 凭证（Client ID / Secret / Refresh Token）');
  }
  return getLwaAccessToken({
    cacheKey: `sp:${config.spClientId}`,
    clientId: config.spClientId!,
    clientSecret: config.spClientSecret!,
    refreshToken: config.spRefreshToken!,
  });
}

/** 统一 SP-API 请求辅助函数 */
export async function spFetch(
  config: AmazonLiveConfig,
  path: string,
  opts?: {
    method?: 'GET' | 'POST' | 'PATCH';
    query?: Record<string, string | undefined>;
    body?: unknown;
    accessToken?: string;
  }
): Promise<Response> {
  const token = opts?.accessToken ?? (await getSpToken(config));
  const url = new URL(`${SP_ENDPOINTS[config.region]}${path}`);
  if (opts?.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined) url.searchParams.set(k, v);
    }
  }

  const headers: Record<string, string> = {
    'x-amz-access-token': token,
    Accept: 'application/json',
  };
  if (opts?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  return fetch(url.toString(), {
    method: opts?.method ?? 'GET',
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}
