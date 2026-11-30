'use client';

import { useEffect, useMemo, useState } from 'react';
import { KeyRound, Link2, Loader2, ShieldCheck } from 'lucide-react';
import type { AmazonRegion } from '@/lib/amazon/types';
import type { MaskedAmazonSettings } from '@/lib/db/amazon-settings-db';
import { AmazonCredentialCard } from './settings/amazon/AmazonCredentialCard';
import { AmazonHelpModal } from './settings/AmazonHelpModal';
import { OperationsStrategySection } from './settings/OperationsStrategySection';
import { StatusNotice } from './ui/StatusNotice';

const OAUTH_HOSTS: Record<AmazonRegion, string> = {
  NA: 'https://www.amazon.com/ap/oa',
  EU: 'https://eu.account.amazon.com/ap/oa',
  FE: 'https://apac.account.amazon.com/ap/oa',
};

const REGION_PRESETS: Array<{ region: AmazonRegion; label: string; marketplaceId: string }> = [
  { region: 'NA', label: '北美 (US)', marketplaceId: 'ATVPDKIKX0DER' },
  { region: 'EU', label: '欧洲 (UK)', marketplaceId: 'A1F83G8C2ARO7P' },
  { region: 'FE', label: '日本 (JP)', marketplaceId: 'A1VC38T7YXB528' },
];

/**
 * 渐进式披露设计的「亚马逊店铺授权」面板
 * - 统一 SP-API 与 Ads API 配置交互，去掉冗余按钮与多余分隔线
 * - 回调 URL 自动生成供一键复制；Ads Profile ID 在保存 Refresh Token 后后台静默获取
 * - 点击保存凭证后自动执行连通性验证，提供 SP-API / Ads API 独立配置帮助弹窗
 */
export function AmazonSettingsTab() {
  const [loading, setLoading] = useState(true);
  const [savingTarget, setSavingTarget] = useState<'none' | 'sp' | 'ads'>('none');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [helpDoc, setHelpDoc] = useState<'sp' | 'ads' | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [expandSp, setExpandSp] = useState(false);
  const [expandAds, setExpandAds] = useState(false);

  const [masked, setMasked] = useState<MaskedAmazonSettings | null>(null);
  const [connectorMode, setConnectorMode] = useState<'mock' | 'live'>('mock');
  const [dryRun, setDryRun] = useState(true);
  const [region, setRegion] = useState<AmazonRegion>('NA');
  const [marketplaceId, setMarketplaceId] = useState('ATVPDKIKX0DER');

  const [spClientId, setSpClientId] = useState('');
  const [spClientSecret, setSpClientSecret] = useState('');
  const [spRefreshToken, setSpRefreshToken] = useState('');

  const [adsClientId, setAdsClientId] = useState('');
  const [adsClientSecret, setAdsClientSecret] = useState('');
  const [adsRefreshToken, setAdsRefreshToken] = useState('');

  const callbackUrl = useMemo(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return `${window.location.origin}/callback`;
    }
    return 'http://localhost:3000/callback';
  }, []);

  const adsAuthUrl = useMemo(() => {
    const cid = adsClientId.trim();
    const encodedRedirect = encodeURIComponent(callbackUrl);
    return `${OAUTH_HOSTS[region]}?client_id=${cid ? encodeURIComponent(cid) : '你的_ADS_CLIENT_ID'}&scope=advertising::campaign_management&response_type=code&redirect_uri=${encodedRedirect}`;
  }, [adsClientId, callbackUrl, region]);

  const syncFromMasked = (s: MaskedAmazonSettings) => {
    setMasked(s);
    setConnectorMode(s.connectorMode);
    setDryRun(s.dryRun);
    setRegion(s.region);
    setMarketplaceId(s.marketplaceId);
    setSpClientId(s.spClientId);
    setAdsClientId(s.adsClientId);
    setSpClientSecret('');
    setSpRefreshToken('');
    setAdsClientSecret('');
    setAdsRefreshToken('');
  };

  useEffect(() => {
    let active = true;
    fetch('/api/amazon/settings')
      .then((r) => r.json())
      .then((json: { ok?: boolean; settings?: MaskedAmazonSettings }) => {
        if (active && json.ok && json.settings) {
          syncFromMasked(json.settings);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // ignore
    }
  };

  const persistQuickPatch = async (patch: Record<string, unknown>) => {
    setFeedback(null);
    try {
      const res = await fetch('/api/amazon/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        settings?: MaskedAmazonSettings;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.settings) throw new Error(json.error || `HTTP ${res.status}`);
      syncFromMasked(json.settings);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    }
  };

  /** 保存凭证并由服务端真实校验，通过后直接折叠抽屉显示「已授权连接」 */
  const saveAndVerify = async (target: 'sp' | 'ads') => {
    setSavingTarget(target);
    setFeedback(null);
    try {
      const patch =
        target === 'sp'
          ? {
              verifyTarget: 'sp' as const,
              connectorMode,
              dryRun,
              region,
              marketplaceId,
              spClientId,
              spClientSecret: spClientSecret || undefined,
              spRefreshToken: spRefreshToken || undefined,
            }
          : {
              verifyTarget: 'ads' as const,
              connectorMode,
              dryRun,
              region,
              marketplaceId,
              adsClientId,
              adsClientSecret: adsClientSecret || undefined,
              adsRefreshToken: adsRefreshToken || undefined,
              adsRedirectUri: callbackUrl,
            };

      const saveRes = await fetch('/api/amazon/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const saveJson = (await saveRes.json()) as {
        ok?: boolean;
        settings?: MaskedAmazonSettings;
        error?: string;
      };
      if (saveJson.settings) {
        syncFromMasked(saveJson.settings);
      }
      if (!saveRes.ok || !saveJson.ok) {
        throw new Error(saveJson.error || `验证未通过 (HTTP ${saveRes.status})`);
      }

      // 验证通过：直接收起配置抽屉，由「● 已授权连接」状态清晰反馈
      if (target === 'sp') setExpandSp(false);
      if (target === 'ads') setExpandAds(false);
      setFeedback(null);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSavingTarget('none');
    }
  };

  if (loading) {
    return (
      <div className="p-10 flex items-center justify-center gap-2 text-xs text-[var(--sb-text-muted)]">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>正在读取服务端配置...</span>
      </div>
    );
  }

  return (
    <div className="p-3.5 sm:p-5 space-y-3.5 sm:space-y-3 text-xs">
      {/* 行 1：运行开关与站点（移动端自动换行防挤压，点击即时生效） */}
      <div className="rounded-xl glass-card p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-2">
          <div className="flex items-center gap-2 shrink-0">
            <span className="font-medium text-[var(--sb-text)] whitespace-nowrap">数据源</span>
            <div style={{ background: 'var(--sb-pill-bg)' }} className="inline-flex p-0.5 rounded-lg">
              {(['mock', 'live'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setConnectorMode(m);
                    void persistQuickPatch({ connectorMode: m });
                  }}
                  style={{ background: connectorMode === m ? 'var(--sb-pill-active-bg)' : 'transparent' }}
                  className={`px-3 sm:px-2.5 py-1.5 sm:py-0.5 rounded-md text-xs sm:text-[11px] font-medium whitespace-nowrap cursor-pointer transition ${
                    connectorMode === m ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
                  }`}
                >
                  {m === 'mock' ? 'Mock 演示' : 'Live 真实店铺'}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              const next = !dryRun;
              setDryRun(next);
              void persistQuickPatch({ dryRun: next });
            }}
            style={
              dryRun
                ? { background: 'var(--sb-success-soft)', color: 'var(--sb-success)' }
                : { background: 'var(--sb-danger-soft)', color: 'var(--sb-danger)' }
            }
            className="inline-flex items-center gap-1.5 sm:gap-1 px-3 sm:px-2.5 py-1.5 sm:py-1 rounded-lg text-xs sm:text-[11px] font-medium whitespace-nowrap cursor-pointer transition shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            {dryRun ? '演练安全锁已开启' : '警告：真实写入已解锁'}
          </button>
        </div>

        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-2 pt-2.5"
        >
          <span className="text-[var(--sb-text-muted)] whitespace-nowrap">亚马逊站点</span>
          <div style={{ background: 'var(--sb-pill-bg)' }} className="inline-flex p-0.5 rounded-lg">
            {REGION_PRESETS.map((item) => (
              <button
                key={item.region}
                type="button"
                onClick={() => {
                  setRegion(item.region);
                  setMarketplaceId(item.marketplaceId);
                  void persistQuickPatch({ region: item.region, marketplaceId: item.marketplaceId });
                }}
                style={{ background: region === item.region ? 'var(--sb-pill-active-bg)' : 'transparent' }}
                className={`px-3 sm:px-2.5 py-1.5 sm:py-0.5 rounded-md text-xs sm:text-[11px] font-medium whitespace-nowrap cursor-pointer transition ${
                  region === item.region ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 行 2：SP-API */}
      <AmazonCredentialCard
        icon={<KeyRound className="w-4 h-4 text-[var(--sb-accent)] shrink-0" />}
        title="店铺与库存接口 (SP-API)"
        helpTitle="查看 SP-API 配置指南"
        helpLinkText="如何获取 SP-API 凭证？"
        statusNode={
          masked?.spVerified ? (
            <span style={{ color: 'var(--sb-success)' }}>● 已授权连接</span>
          ) : masked?.hasSpRefreshToken ? (
            <span style={{ color: 'var(--sb-warn)' }}>● 待验证连接</span>
          ) : (
            '未配置私有应用凭证'
          )
        }
        verified={Boolean(masked?.spVerified)}
        expanded={expandSp}
        saving={savingTarget === 'sp'}
        disableSave={savingTarget !== 'none'}
        clientId={spClientId}
        clientSecret={spClientSecret}
        refreshToken={spRefreshToken}
        clientIdPlaceholder="请输入 SP-API 应用的 Client ID"
        clientSecretPlaceholder={
          masked?.hasSpClientSecret ? '已安全保存，留空保持不变' : '请输入 Client Secret'
        }
        refreshTokenLabel="Refresh Token"
        refreshTokenPlaceholder={
          masked?.hasSpRefreshToken
            ? '已安全保存，留空保持不变'
            : '请输入卖家后台授权生成的 Refresh Token'
        }
        onToggleExpand={() => setExpandSp((v) => !v)}
        onOpenHelp={() => setHelpDoc('sp')}
        onClientIdChange={setSpClientId}
        onClientSecretChange={setSpClientSecret}
        onRefreshTokenChange={setSpRefreshToken}
        onSaveAndVerify={() => void saveAndVerify('sp')}
      />

      {/* 行 3：Amazon Ads API v3 */}
      <AmazonCredentialCard
        icon={<Link2 className="w-4 h-4 text-[var(--sb-accent)] shrink-0" />}
        title="广告投放接口 (Ads API v3)"
        helpTitle="查看 Ads API 配置指南"
        helpLinkText="如何获取 Ads Refresh Token？"
        statusNode={
          masked?.adsVerified ? (
            <span style={{ color: 'var(--sb-success)' }}>
              ● 已授权连接{masked.adsProfileId ? ` · Profile ${masked.adsProfileId}` : ''}
            </span>
          ) : masked?.hasAdsRefreshToken ? (
            <span style={{ color: 'var(--sb-warn)' }}>● 待验证连接</span>
          ) : (
            '未配置广告应用凭证'
          )
        }
        verified={Boolean(masked?.adsVerified)}
        expanded={expandAds}
        saving={savingTarget === 'ads'}
        disableSave={savingTarget !== 'none'}
        clientId={adsClientId}
        clientSecret={adsClientSecret}
        refreshToken={adsRefreshToken}
        clientIdPlaceholder="请输入亚马逊广告应用的 Client ID"
        clientSecretPlaceholder={
          masked?.hasAdsClientSecret ? '已安全保存，留空保持不变' : '请输入 Client Secret'
        }
        refreshTokenLabel="授权码 / Refresh Token（自动换票并静默获取 Profile ID）"
        refreshTokenPlaceholder={
          masked?.hasAdsRefreshToken
            ? '已安全保存，留空保持不变'
            : '粘贴授权回调链接、code 授权码或 Atzr|... Refresh Token'
        }
        onToggleExpand={() => setExpandAds((v) => !v)}
        onOpenHelp={() => setHelpDoc('ads')}
        onClientIdChange={setAdsClientId}
        onClientSecretChange={setAdsClientSecret}
        onRefreshTokenChange={setAdsRefreshToken}
        onSaveAndVerify={() => void saveAndVerify('ads')}
      />

      {/* 行 4：运营策略、SKU 生命周期与成本档案（SOP & 保本 ACOS） */}
      <OperationsStrategySection
        skuProfiles={masked?.skuProfiles ?? []}
        customSop={masked?.customSop ?? ''}
        onSave={async (patch) => {
          await persistQuickPatch(patch);
          setFeedback({ type: 'ok', text: '运营策略与 SKU 成本档案已保存，将在下次诊断与巡检中生效。' });
        }}
      />

      {/* 反馈提示（成功 4 秒自动关闭且可手动关闭；报错常驻可手动关闭） */}
      {feedback && (
        <StatusNotice
          type={feedback.type}
          text={feedback.text}
          onClose={() => setFeedback(null)}
        />
      )}

      {/* 配置帮助文档弹窗 */}
      {helpDoc && (
        <AmazonHelpModal
          type={helpDoc}
          callbackUrl={callbackUrl}
          adsAuthUrl={adsAuthUrl}
          copiedKey={copiedKey}
          onCopy={copyText}
          onClose={() => setHelpDoc(null)}
        />
      )}
    </div>
  );
}
