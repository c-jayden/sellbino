/**
 * Login with Amazon (LWA) OAuth2 Token 自动刷新与内存缓存
 *
 * SP-API 与 Amazon Ads API 均使用同一套 LWA 换票端点：
 * POST https://api.amazon.com/auth/o2/token
 * 返回的 access_token 有效期 3600 秒，这里提前 60 秒自动续期。
 */

import { createHash } from 'node:crypto';

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

// 挂载到 globalThis 避免 Next.js 开发态热更新或同 Isolate 多模块重复实例化导致缓存失效
const globalForLwa = globalThis as unknown as {
  sellbinoLwaCache?: Map<string, CachedToken>;
};

function getCache() {
  if (!globalForLwa.sellbinoLwaCache) {
    globalForLwa.sellbinoLwaCache = new Map();
  }
  return globalForLwa.sellbinoLwaCache;
}

/** 获取或自动续期 Amazon LWA AccessToken（提前 60 秒刷新，网络瞬断自动重试 1 次） */
export async function getLwaAccessToken(params: {
  cacheKey: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}): Promise<string> {
  const cache = getCache();
  // 多个卖家可使用同一个 Client ID。令牌只在本次授权内复用。
  const key = `${params.cacheKey}:${createHash('sha256').update(params.refreshToken).digest('hex')}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.accessToken;
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: params.refreshToken,
    client_id: params.clientId,
    client_secret: params.clientSecret,
  });

  let res: Response | null = null;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      res = await fetch(LWA_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      break;
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }

  if (!res) {
    const cause =
      lastErr && typeof lastErr === 'object' && 'cause' in lastErr
        ? String((lastErr as { cause?: { code?: string; message?: string } }).cause?.code ??
            (lastErr as { cause?: { message?: string } }).cause?.message ??
            '')
        : '';
    const detail = cause || (lastErr instanceof Error ? lastErr.message : String(lastErr));
    throw new Error(`连接 Amazon LWA 鉴权接口失败 (${detail})，请检查本地代理或网络连通性`);
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`LWA 换取 AccessToken 失败 (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number };
  const expiresInMs = (data.expires_in ?? 3600) * 1000;

  cache.set(key, {
    accessToken: data.access_token,
    expiresAt: Date.now() + expiresInMs,
  });

  return data.access_token;
}
