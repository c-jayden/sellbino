import { ADS_ENDPOINTS } from './ads-api';
import type { AmazonRegion } from './types';

interface AdsProfile {
  profileId: string | number;
  countryCode?: string;
  accountInfo?: { name?: string; marketplaceStringId?: string; type?: string };
}

/** 授权码和刷新令牌两条路径都必须匹配当前站点唯一的卖家 Profile。 */
export async function fetchSellerProfile(
  region: AmazonRegion,
  marketplaceId: string,
  clientId: string,
  accessToken: string
) {
  const response = await fetch(`${ADS_ENDPOINTS[region]}/v2/profiles`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Amazon-Advertising-API-ClientId': clientId,
      Accept: 'application/json',
    },
  });
  if (!response.ok) throw new Error(`拉取 Ads Profiles 失败（HTTP ${response.status}）`);
  const profiles = (await response.json()) as AdsProfile[];
  const matches = profiles.filter((profile) =>
    profile.accountInfo?.type === 'seller' &&
    profile.accountInfo.marketplaceStringId === marketplaceId &&
    String(profile.profileId ?? '').trim()
  );
  if (matches.length !== 1) {
    throw new Error('无法确认当前站点唯一的广告卖家账号，请核对亚马逊站点与授权账号');
  }
  return { profileId: String(matches[0].profileId).trim(), profiles };
}
