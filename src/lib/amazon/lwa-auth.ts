/**
 * Login with Amazon (LWA) OAuth2 Token 自动刷新与内存缓存
 *
 * SP-API 与 Amazon Ads API 均使用同一套 LWA 换票端点：
 * POST https://api.amazon.com/auth/o2/token
 * 返回的 access_token 有效期 3600 秒，这里提前 60 秒自动续期。
 */

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

const globalForLwa = globalThis as unknown as {
  sellbinoLwaCache?: Map<string, CachedToken>;
};

function getCache() {
  if (!globalForLwa.sellbinoLwaCache) {
    globalForLwa.sellbinoLwaCache = new Map();
  }
  return globalForLwa.sellbinoLwaCache;
}

export async function getLwaAccessToken(params: {
  cacheKey: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}): Promise<string> {
  const cache = getCache();
  const cached = cache.get(params.cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.accessToken;
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: params.refreshToken,
    client_id: params.clientId,
    client_secret: params.clientSecret,
  });

  const res = await fetch(LWA_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`LWA 换取 AccessToken 失败 (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number };
  const expiresInMs = (data.expires_in ?? 3600) * 1000;

  cache.set(params.cacheKey, {
    accessToken: data.access_token,
    expiresAt: Date.now() + expiresInMs,
  });

  return data.access_token;
}
