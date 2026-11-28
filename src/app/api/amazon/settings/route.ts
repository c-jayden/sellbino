import { NextRequest, NextResponse } from 'next/server';
import { fetchSpFbaInventory } from '@/lib/amazon/sp-api';
import { AmazonLiveConfig, AmazonRegion } from '@/lib/amazon/types';
import { requireOwnerAuth } from '@/lib/auth/session';
import {
  getEffectiveAmazonSettings,
  getMaskedAmazonSettings,
  StoredAmazonSettings,
  updateAmazonSettings,
} from '@/lib/db/amazon-settings-db';
import { ensureUserSyncJob } from '@/lib/db/sync-jobs-db';
import { resolveModelForExecution } from '@/lib/db/models-db';
import { syncCustomSopInKb } from '@/lib/rag/service';

const ADS_ENDPOINTS: Record<AmazonRegion, string> = {
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
};

/** 从回调 URL 或原始字符串中提取授权码 code */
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

/** 用 access_token 拉取并匹配当前站点的卖家 Profile ID（同时校验 Ads API 连通性） */
async function fetchMatchedProfileId(
  region: AmazonRegion,
  marketplaceId: string,
  clientId: string,
  accessToken: string
): Promise<string> {
  const profileRes = await fetch(`${ADS_ENDPOINTS[region]}/v2/profiles`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Amazon-Advertising-API-ClientId': clientId,
      Accept: 'application/json',
    },
  });
  if (!profileRes.ok) {
    const text = await profileRes.text();
    throw new Error(`拉取 Ads Profiles 失败 (${profileRes.status})：${text.slice(0, 200)}`);
  }

  const profiles = (await profileRes.json()) as Array<{
    profileId: number | string;
    accountInfo?: { marketplaceStringId?: string; type?: string };
  }>;

  const matched =
    profiles.find(
      (p) =>
        p.accountInfo?.marketplaceStringId === marketplaceId &&
        p.accountInfo?.type === 'seller'
    ) ??
    profiles.find((p) => p.accountInfo?.type === 'seller') ??
    profiles[0];

  if (!matched) {
    throw new Error('当前站点下未找到可用的 Amazon Ads 店铺 Profile');
  }
  return String(matched.profileId);
}

/** 用授权码 code 一步换取长期 Refresh Token 并获取 Profile ID */
async function exchangeCodeForRefreshAndProfile(params: {
  codeOrUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  region: AmazonRegion;
  marketplaceId: string;
}): Promise<{ refreshToken: string; profileId: string }> {
  const code = extractAuthCode(params.codeOrUrl);
  const tokenRes = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: params.redirectUri,
      client_id: params.clientId,
      client_secret: params.clientSecret,
    }).toString(),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(
      `授权码换取 Refresh Token 失败（请确认授权码在 5 分钟内且回调 URL 与 LWA 控制台一致）：${errText.slice(0, 200)}`
    );
  }

  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
  };

  if (!tokenJson.refresh_token || !tokenJson.access_token) {
    throw new Error('Amazon LWA 未返回有效的 refresh_token，请重新打开授权链接并点击允许');
  }

  const profileId = await fetchMatchedProfileId(
    params.region,
    params.marketplaceId,
    params.clientId,
    tokenJson.access_token
  );

  return { refreshToken: tokenJson.refresh_token, profileId };
}

/** 校验已有 Ads Refresh Token 并静默拉取店铺 Profile ID */
async function verifyAndResolveAdsProfileId(settings: StoredAmazonSettings): Promise<string> {
  if (!settings.adsClientId || !settings.adsClientSecret || !settings.adsRefreshToken) {
    throw new Error('请先完整填写 Ads Client ID、Client Secret 与授权码 / Refresh Token');
  }

  const tokenRes = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: settings.adsRefreshToken,
      client_id: settings.adsClientId,
      client_secret: settings.adsClientSecret,
    }).toString(),
  });

  if (!tokenRes.ok) {
    const text = await tokenRes.text();
    throw new Error(`Ads LWA 鉴权失败 (${tokenRes.status})：${text.slice(0, 200)}`);
  }

  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error('Ads LWA 未返回有效的 access_token');
  }

  return fetchMatchedProfileId(
    settings.region,
    settings.marketplaceId,
    settings.adsClientId,
    tokenJson.access_token
  );
}

/** 校验 SP-API 凭证真实可用性（只读拉取 FBA 库存） */
async function verifySpCredentials(settings: StoredAmazonSettings): Promise<void> {
  if (!settings.spClientId || !settings.spClientSecret || !settings.spRefreshToken) {
    throw new Error('请先完整填写 SP-API Client ID、Client Secret 与 Refresh Token');
  }
  const liveConfig: AmazonLiveConfig = {
    region: settings.region,
    marketplaceId: settings.marketplaceId,
    dryRun: settings.dryRun,
    spClientId: settings.spClientId,
    spClientSecret: settings.spClientSecret,
    spRefreshToken: settings.spRefreshToken,
    adsClientId: settings.adsClientId,
    adsClientSecret: settings.adsClientSecret,
    adsRefreshToken: settings.adsRefreshToken,
    adsProfileId: settings.adsProfileId,
  };
  await fetchSpFbaInventory(liveConfig);
}

/** GET /api/amazon/settings — 获取当前用户的脱敏亚马逊授权配置（演示账号强制 403） */
export async function GET(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    return NextResponse.json({ ok: true, settings: await getMaskedAmazonSettings(auth.user.id) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/amazon/settings
 * 增量保存凭证；传入 verifyTarget ('sp' | 'ads') 时同步执行真实接口验证，
 * 仅在验证通过后才将 spVerified / adsVerified 标记为 true。
 */
export async function PUT(req: NextRequest) {
  const auth = await requireOwnerAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as Partial<StoredAmazonSettings> & {
      verifyTarget?: 'sp' | 'ads';
    };
    const { verifyTarget, ...patch } = body;
    const current = await getEffectiveAmazonSettings(auth.user.id, auth.user.role);

    const incomingAdsToken = patch.adsRefreshToken?.trim() || '';
    const isAuthCodeInput =
      incomingAdsToken.length > 0 && !incomingAdsToken.startsWith('Atzr|');

    // 1. 若提交了 Ads 授权码或回调 URL，先换取 Refresh Token + Profile ID（同时完成验证）
    if (isAuthCodeInput) {
      const clientId = patch.adsClientId?.trim() || current.adsClientId;
      const clientSecret = patch.adsClientSecret?.trim() || current.adsClientSecret;
      const redirectUri = patch.adsRedirectUri?.trim() || current.adsRedirectUri;
      const region = patch.region ?? current.region;
      const marketplaceId = patch.marketplaceId?.trim() || current.marketplaceId;

      if (!clientId || !clientSecret) {
        return NextResponse.json(
          { ok: false, error: '使用授权码自动换票前，请先填写 Ads Client ID 和 Client Secret' },
          { status: 400 }
        );
      }

      try {
        const exchanged = await exchangeCodeForRefreshAndProfile({
          codeOrUrl: incomingAdsToken,
          clientId,
          clientSecret,
          redirectUri,
          region,
          marketplaceId,
        });

        const updated = await updateAmazonSettings(auth.user.id, {
          ...patch,
          adsRefreshToken: exchanged.refreshToken,
          adsProfileId: exchanged.profileId,
          adsVerified: true,
        });
        await ensureUserSyncJob(auth.user.id, 'ads_report_30d');
        await ensureUserSyncJob(auth.user.id, 'ads_search_terms_30d');

        return NextResponse.json({ ok: true, settings: updated });
      } catch (err) {
        const failedSettings = await updateAmazonSettings(auth.user.id, {
          ...patch,
          adsRefreshToken: undefined,
          adsVerified: false,
        });
        return NextResponse.json(
          {
            ok: false,
            error: err instanceof Error ? err.message : 'Ads 授权验证失败',
            settings: failedSettings,
          },
          { status: 400 }
        );
      }
    }

    // 2. 先保存常规字段（若带 verifyTarget 则先重置对应验证态，待真实接口通过后再置 true）
    await updateAmazonSettings(auth.user.id, {
      ...patch,
      ...(verifyTarget === 'sp' ? { spVerified: false } : {}),
      ...(verifyTarget === 'ads' ? { adsVerified: false } : {}),
    });

    // 若通过主设置接口同步更新或清空了店铺专属 SOP，联动刷新 RAG 知识库索引
    if (patch.customSop !== undefined) {
      try {
        const model = await resolveModelForExecution(auth.user.id, auth.user.role);
        await syncCustomSopInKb({
          userId: auth.user.id,
          customSop: patch.customSop,
          creds: {
            chatBaseUrl: model.baseUrl,
            chatApiKey: model.mode === 'llm' ? model.apiKey : undefined,
            chatModel: model.modelName,
          },
          forceReindex: true,
        });
      } catch {
        // 非阻塞兜底
      }
    }

    const effective = await getEffectiveAmazonSettings(auth.user.id, auth.user.role);

    // 3. 按需执行对应接口的真实连通性验证
    if (verifyTarget === 'sp') {
      try {
        await verifySpCredentials(effective);
        const verified = await updateAmazonSettings(auth.user.id, { spVerified: true });
        await ensureUserSyncJob(auth.user.id, 'sp_sales_traffic_30d');
        return NextResponse.json({ ok: true, settings: verified });
      } catch (err) {
        const failed = await updateAmazonSettings(auth.user.id, { spVerified: false });
        return NextResponse.json(
          {
            ok: false,
            error: `SP-API 验证失败：${err instanceof Error ? err.message : String(err)}`,
            settings: failed,
          },
          { status: 400 }
        );
      }
    }

    if (verifyTarget === 'ads') {
      try {
        const resolvedProfileId = await verifyAndResolveAdsProfileId(effective);
        const verified = await updateAmazonSettings(auth.user.id, {
          adsProfileId: resolvedProfileId,
          adsVerified: true,
        });
        await ensureUserSyncJob(auth.user.id, 'ads_report_30d');
        await ensureUserSyncJob(auth.user.id, 'ads_search_terms_30d');
        return NextResponse.json({ ok: true, settings: verified });
      } catch (err) {
        const failed = await updateAmazonSettings(auth.user.id, { adsVerified: false });
        return NextResponse.json(
          {
            ok: false,
            error: `Ads API 验证失败：${err instanceof Error ? err.message : String(err)}`,
            settings: failed,
          },
          { status: 400 }
        );
      }
    }

    return NextResponse.json({ ok: true, settings: await getMaskedAmazonSettings(auth.user.id) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 }
    );
  }
}
