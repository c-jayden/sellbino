import { NextRequest, NextResponse } from 'next/server';
import { AmazonRegion } from '@/lib/amazon/types';
import { requireOwnerAuth } from '@/lib/auth/session';
import {
  getEffectiveAmazonSettings,
  updateAmazonSettings,
} from '@/lib/db/amazon-settings-db';

const ADS_ENDPOINTS: Record<AmazonRegion, string> = {
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
};

/** 从用户粘贴的回调 URL 或纯 code 字符串中提取授权码 */
function extractAuthCode(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (trimmed.includes('code=')) {
    try {
      const url = new URL(trimmed);
      const code = url.searchParams.get('code');
      if (code) return code.trim();
    } catch {
      const m = trimmed.match(/[?&]code=([^&\s]+)/);
      if (m?.[1]) return decodeURIComponent(m[1]).trim();
    }
  }
  return trimmed;
}

/**
 * POST /api/amazon/ads-oauth
 * 用授权码 code 自动完成两步：
 * 1. 向 LWA 换取长期有效的 adsRefreshToken (Atzr|...)
 * 2. 自动调用 Amazon Ads /v2/profiles 拉取店铺列表并保存匹配的 profileId 到服务端 SQLite
 */
export async function POST(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as {
      codeOrUrl: string;
      adsClientId?: string;
      adsClientSecret?: string;
      adsRedirectUri?: string;
      region?: AmazonRegion;
    };

    const code = extractAuthCode(body.codeOrUrl || '');
    if (!code) {
      return NextResponse.json({ ok: false, error: '请先粘贴授权回调 URL 或 code 参数' }, { status: 400 });
    }

    const current = await getEffectiveAmazonSettings(auth.user.id, auth.user.role);
    const clientId = body.adsClientId?.trim() || current.adsClientId;
    const clientSecret = body.adsClientSecret?.trim() || current.adsClientSecret;
    const redirectUri = body.adsRedirectUri?.trim() || current.adsRedirectUri;
    const region = body.region || current.region;

    if (!clientId || !clientSecret) {
      return NextResponse.json(
        { ok: false, error: '缺少 Ads Client ID 或 Client Secret，请先填写后再换取 Token' },
        { status: 400 }
      );
    }

    // Step 1: 用 authorization_code 换取 access_token + refresh_token
    const tokenRes = await fetch('https://api.amazon.com/auth/o2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
      }).toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      return NextResponse.json(
        { ok: false, error: `LWA 换取 Refresh Token 失败 (${tokenRes.status})：${errText}` },
        { status: 400 }
      );
    }

    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
    };

    if (!tokenJson.refresh_token) {
      return NextResponse.json(
        { ok: false, error: 'LWA 未返回 refresh_token，请确认授权链接包含正确的 scope 并重新授权' },
        { status: 400 }
      );
    }

    // Step 2: 用刚拿到的 access_token 自动拉取店铺 Profiles
    const profileRes = await fetch(`${ADS_ENDPOINTS[region]}/v2/profiles`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        'Amazon-Advertising-API-ClientId': clientId,
        Accept: 'application/json',
      },
    });

    let profiles: Array<{
      profileId: number | string;
      countryCode?: string;
      accountInfo?: { name?: string; marketplaceStringId?: string; type?: string };
    }> = [];

    if (profileRes.ok) {
      profiles = (await profileRes.json()) as typeof profiles;
    }

    // 优先匹配当前站点 marketplaceId 的 seller profile，否则取第一个
    const matched =
      profiles.find(
        (p) =>
          p.accountInfo?.marketplaceStringId === current.marketplaceId &&
          p.accountInfo?.type === 'seller'
      ) ??
      profiles.find((p) => p.accountInfo?.type === 'seller') ??
      profiles[0];

    const resolvedProfileId = matched ? String(matched.profileId) : current.adsProfileId;

    const updated = await updateAmazonSettings(auth.user.id, {
      region,
      adsClientId: clientId,
      adsClientSecret: clientSecret,
      adsRedirectUri: redirectUri,
      adsRefreshToken: tokenJson.refresh_token,
      adsProfileId: resolvedProfileId,
    });

    return NextResponse.json({
      ok: true,
      settings: updated,
      profiles: profiles.map((p) => ({
        profileId: String(p.profileId),
        countryCode: p.countryCode ?? '',
        name: p.accountInfo?.name ?? 'Unnamed Store',
        marketplaceId: p.accountInfo?.marketplaceStringId ?? '',
      })),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
