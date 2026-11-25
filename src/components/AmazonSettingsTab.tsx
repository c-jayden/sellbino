'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Tooltip } from './Tooltip';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  HelpCircle,
  KeyRound,
  Link2,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AmazonRegion } from '@/lib/amazon/types';
import type { MaskedAmazonSettings } from '@/lib/db/amazon-settings-db';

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
    <div className="p-5 space-y-3 overflow-y-auto max-h-[65vh] text-xs">
      {/* 行 1：运行开关与站点（极简一排，点击即时生效） */}
      <div className="rounded-xl glass-card p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="font-medium text-[var(--sb-text)]">数据源</span>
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
                  className={`px-2.5 py-0.5 rounded-md text-[11px] font-medium cursor-pointer transition ${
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
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer transition"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {dryRun ? '演练安全锁已开启' : '警告：真实写入已解锁'}
          </button>
        </div>

        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="flex items-center justify-between gap-3 pt-2.5"
        >
          <span className="text-[var(--sb-text-muted)]">亚马逊站点</span>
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
                className={`px-2.5 py-0.5 rounded-md text-[11px] font-medium cursor-pointer transition ${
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
      <div className="rounded-xl glass-card overflow-hidden">
        <div className="px-3.5 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <KeyRound className="w-4 h-4 text-[var(--sb-accent)] shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-[var(--sb-text)]">店铺与库存接口 (SP-API)</span>
                <button
                  type="button"
                  onClick={() => setHelpDoc('sp')}
                  title="查看 SP-API 配置指南"
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--sb-text-subtle)] hover:text-[var(--sb-accent)] transition cursor-pointer"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-[11px] text-[var(--sb-text-subtle)] mt-0.5">
                {masked?.spVerified ? (
                  <span style={{ color: 'var(--sb-success)' }}>● 已授权连接</span>
                ) : masked?.hasSpRefreshToken ? (
                  <span style={{ color: 'var(--sb-warn)' }}>● 待验证连接</span>
                ) : (
                  '未配置私有应用凭证'
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setExpandSp((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg glass-card glass-card-interactive text-[11px] text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] cursor-pointer shrink-0"
          >
            {expandSp ? '收起' : masked?.spVerified ? '修改凭证' : '去配置'}
            {expandSp ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>

        {expandSp && (
          <div
            style={{ borderTop: '0.5px solid var(--sb-divider)' }}
            className="px-3.5 pb-3.5 pt-2.5 space-y-2.5 animate-sb-enter"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[10px] text-[var(--sb-text-muted)] mb-1">Client ID</label>
                <input
                  type="text"
                  placeholder="请输入 SP-API 应用的 Client ID"
                  value={spClientId}
                  onChange={(e) => setSpClientId(e.target.value)}
                  className="w-full rounded-xl hairline-input px-2.5 py-1.5 font-mono text-[11px] text-[var(--sb-text)] placeholder:font-sans placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[var(--sb-text-muted)] mb-1">Client Secret</label>
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={masked?.hasSpClientSecret ? '已安全保存，留空保持不变' : '请输入 Client Secret'}
                  value={spClientSecret}
                  onChange={(e) => setSpClientSecret(e.target.value)}
                  className="w-full rounded-xl hairline-input px-2.5 py-1.5 font-mono text-[11px] text-[var(--sb-text)] placeholder:font-sans placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label className="block text-[10px] text-[var(--sb-text-muted)] mb-1">Refresh Token</label>
              <input
                type="password"
                autoComplete="off"
                placeholder={
                  masked?.hasSpRefreshToken
                    ? '已安全保存，留空保持不变'
                    : '请输入卖家后台授权生成的 Refresh Token'
                }
                value={spRefreshToken}
                onChange={(e) => setSpRefreshToken(e.target.value)}
                className="w-full rounded-xl hairline-input px-2.5 py-1.5 font-mono text-[11px] text-[var(--sb-text)] placeholder:font-sans placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-between pt-0.5">
              <button
                type="button"
                onClick={() => setHelpDoc('sp')}
                style={{ color: 'var(--sb-accent)' }}
                className="inline-flex items-center gap-1 text-[11px] hover:underline cursor-pointer"
              >
                <HelpCircle className="w-3 h-3" />
                如何获取 SP-API 凭证？
              </button>
              <button
                type="button"
                disabled={savingTarget !== 'none'}
                onClick={() => void saveAndVerify('sp')}
                style={{ background: 'var(--sb-accent)' }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40 cursor-pointer"
              >
                {savingTarget === 'sp' && <Loader2 className="w-3 h-3 animate-spin" />}
                保存并验证
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 行 3：Amazon Ads API v3（与 SP-API 统一交互） */}
      <div className="rounded-xl glass-card overflow-hidden">
        <div className="px-3.5 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link2 className="w-4 h-4 text-[var(--sb-accent)] shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-[var(--sb-text)]">广告投放接口 (Ads API v3)</span>
                <button
                  type="button"
                  onClick={() => setHelpDoc('ads')}
                  title="查看 Ads API 配置指南"
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--sb-text-subtle)] hover:text-[var(--sb-accent)] transition cursor-pointer"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-[11px] text-[var(--sb-text-subtle)] mt-0.5 truncate">
                {masked?.adsVerified ? (
                  <span style={{ color: 'var(--sb-success)' }}>
                    ● 已授权连接{masked.adsProfileId ? ` · Profile ${masked.adsProfileId}` : ''}
                  </span>
                ) : masked?.hasAdsRefreshToken ? (
                  <span style={{ color: 'var(--sb-warn)' }}>● 待验证连接</span>
                ) : (
                  '未配置广告应用凭证'
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setExpandAds((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg glass-card glass-card-interactive text-[11px] text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] cursor-pointer shrink-0"
          >
            {expandAds ? '收起' : masked?.adsVerified ? '修改凭证' : '去配置'}
            {expandAds ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>

        {expandAds && (
          <div
            style={{ borderTop: '0.5px solid var(--sb-divider)' }}
            className="px-3.5 pb-3.5 pt-2.5 space-y-2.5 animate-sb-enter"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[10px] text-[var(--sb-text-muted)] mb-1">Client ID</label>
                <input
                  type="text"
                  placeholder="请输入亚马逊广告应用的 Client ID"
                  value={adsClientId}
                  onChange={(e) => setAdsClientId(e.target.value)}
                  className="w-full rounded-xl hairline-input px-2.5 py-1.5 font-mono text-[11px] text-[var(--sb-text)] placeholder:font-sans placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[var(--sb-text-muted)] mb-1">Client Secret</label>
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={masked?.hasAdsClientSecret ? '已安全保存，留空保持不变' : '请输入 Client Secret'}
                  value={adsClientSecret}
                  onChange={(e) => setAdsClientSecret(e.target.value)}
                  className="w-full rounded-xl hairline-input px-2.5 py-1.5 font-mono text-[11px] text-[var(--sb-text)] placeholder:font-sans placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] text-[var(--sb-text-muted)] mb-1">
                授权码 / Refresh Token（自动换票并静默获取 Profile ID）
              </label>
              <input
                type="password"
                autoComplete="off"
                placeholder={
                  masked?.hasAdsRefreshToken
                    ? '已安全保存，留空保持不变'
                    : '粘贴授权回调链接、code 授权码或 Atzr|... Refresh Token'
                }
                value={adsRefreshToken}
                onChange={(e) => setAdsRefreshToken(e.target.value)}
                className="w-full rounded-xl hairline-input px-2.5 py-1.5 font-mono text-[11px] text-[var(--sb-text)] placeholder:font-sans placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-between pt-0.5">
              <button
                type="button"
                onClick={() => setHelpDoc('ads')}
                style={{ color: 'var(--sb-accent)' }}
                className="inline-flex items-center gap-1 text-[11px] hover:underline cursor-pointer"
              >
                <HelpCircle className="w-3 h-3" />
                如何获取 Ads Refresh Token？
              </button>
              <button
                type="button"
                disabled={savingTarget !== 'none'}
                onClick={() => void saveAndVerify('ads')}
                style={{ background: 'var(--sb-accent)' }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40 cursor-pointer"
              >
                {savingTarget === 'ads' && <Loader2 className="w-3 h-3 animate-spin" />}
                保存并验证
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 反馈提示 */}
      {feedback && (
        <div
          style={{
            background: feedback.type === 'ok' ? 'var(--sb-success-soft)' : 'var(--sb-danger-soft)',
            color: feedback.type === 'ok' ? 'var(--sb-success)' : 'var(--sb-danger)',
          }}
          className="rounded-xl px-3 py-2 text-[11px] leading-relaxed"
        >
          {feedback.text}
        </div>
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

/** SP-API 与 Ads API v3 独立配置帮助弹窗（Portal 挂载至 body，全屏遮罩） */
function AmazonHelpModal({
  type,
  callbackUrl,
  adsAuthUrl,
  copiedKey,
  onCopy,
  onClose,
}: {
  type: 'sp' | 'ads';
  callbackUrl: string;
  adsAuthUrl: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => Promise<void>;
  onClose: () => void;
}) {
  const modalContent = (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45 backdrop-blur-[6px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--sb-bg)',
          border: '0.5px solid var(--sb-panel-border)',
          boxShadow: '0 28px 80px -20px rgba(0, 0, 0, 0.45)',
        }}
        className="w-[90vw] max-w-[740px] max-h-[82vh] rounded-2xl overflow-hidden flex flex-col animate-sb-enter"
      >
        <div className="px-6 py-4 hairline-b flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <HelpCircle className="w-4 h-4 text-[var(--sb-accent)]" />
            <div>
              <h4 className="text-sm font-semibold text-[var(--sb-text)]">
                {type === 'sp' ? 'SP-API 配置指南' : 'Amazon Ads API 配置指南'}
              </h4>
            </div>
          </div>
          <Tooltip content="关闭">
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="p-1.5 rounded-xl text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>

        <div className="p-6 space-y-4 text-[13px] leading-relaxed text-[var(--sb-text-muted)] flex-1 overflow-y-auto">
          {type === 'sp' ? (
            <>
              <StepCard num={1} title="创建 SP-API 私有应用">
                <p>
                  登录 Seller Central → <strong className="text-[var(--sb-text)]">Apps &amp; Services → Develop Apps → Add new app client</strong>，类型选 <strong className="text-[var(--sb-text)]">SP API</strong>，勾选以下权限后保存：
                </p>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {[
                    { en: 'Inventory and Order Tracking', zh: '库存和订单追踪' },
                    { en: 'Product Listing', zh: '商品信息' },
                    { en: 'Amazon Fulfillment', zh: '亚马逊物流' },
                    { en: 'Pricing', zh: '定价' },
                  ].map((role) => (
                    <span
                      key={role.en}
                      style={{
                        background: 'var(--sb-pill-bg)',
                        border: '0.5px solid var(--sb-card-border)',
                      }}
                      className="px-2 py-0.5 rounded-md text-[10px] text-[var(--sb-text)]"
                    >
                      <span className="font-mono">{role.en}</span>
                      <span className="text-[var(--sb-text-muted)] ml-1">({role.zh})</span>
                    </span>
                  ))}
                </div>
              </StepCard>
              <StepCard num={2} title="复制 Client ID 与 Client Secret">
                <p>
                  在应用列表点击 <strong className="text-[var(--sb-text)]">View</strong>（LWA credentials），复制 Client ID 和 Client Secret 填入表单。
                </p>
              </StepCard>
              <StepCard num={3} title="复制 Refresh Token">
                <p>
                  点击应用右侧 <strong className="text-[var(--sb-text)]">Authorize → Authorize app</strong>，复制生成的 <code className="font-mono text-[11px] text-[var(--sb-text)]">Atzr|...</code> 填入表单并点击「保存并验证」。
                </p>
              </StepCard>
            </>
          ) : (
            <>
              <StepCard num={1} title="在 LWA 控制台添加回调地址">
                <p>
                  打开 <strong className="text-[var(--sb-text)]">Login with Amazon 控制台</strong> → 你的广告 Security Profile → <strong className="text-[var(--sb-text)]">Web Settings → Allowed Return URLs</strong>，填入以下地址并保存：
                </p>
                <CopyBlock
                  text={callbackUrl}
                  copied={copiedKey === 'help-cb'}
                  onCopy={() => void onCopy('help-cb', callbackUrl)}
                />
              </StepCard>

              <StepCard num={2} title="在店铺浏览器中打开授权链接">
                <p>
                  先在设置页填好 <strong className="text-[var(--sb-text)]">Client ID</strong> 与 <strong className="text-[var(--sb-text)]">Client Secret</strong>，再复制下方链接到登录了亚马逊广告后台的浏览器中打开，点击 <strong className="text-[var(--sb-text)]">允许 (Allow)</strong>：
                </p>
                <CopyBlock
                  text={adsAuthUrl}
                  copied={copiedKey === 'help-auth'}
                  onCopy={() => void onCopy('help-auth', adsAuthUrl)}
                />
              </StepCard>

              <StepCard num={3} title="复制跳转后的地址栏链接并保存">
                <p>
                  点允许后会跳转到回调页（显示 404 不影响），直接复制浏览器地址栏的<strong className="text-[var(--sb-text)]">整条链接</strong>（5 分钟内有效），粘贴回「授权码 / Refresh Token」输入框后点击「保存并验证」。
                </p>
              </StepCard>
            </>
          )}
        </div>

        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="px-5 py-3 flex justify-end"
        >
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'var(--sb-accent)' }}
            className="px-4 py-1.5 rounded-xl text-xs font-medium text-white hover:opacity-90 cursor-pointer"
          >
            我知道了
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(modalContent, document.body);
}

function StepCard({
  num,
  title,
  children,
}: {
  num: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        background: 'var(--sb-card-bg)',
        border: '0.5px solid var(--sb-card-border)',
      }}
      className="rounded-xl p-3.5 flex gap-3"
    >
      <div
        style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
        className="w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0 mt-0.5"
      >
        {num}
      </div>
      <div className="min-w-0 flex-1 space-y-1 text-[11.5px]">
        <div className="font-semibold text-[var(--sb-text)]">{title}</div>
        <div className="text-[var(--sb-text-muted)]">{children}</div>
      </div>
    </div>
  );
}

function CopyBlock({
  text,
  copied,
  onCopy,
}: {
  text: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div
      style={{
        background: 'var(--sb-pill-bg)',
        border: '0.5px solid var(--sb-card-border)',
      }}
      className="mt-1.5 rounded-xl px-2.5 py-2 flex items-center justify-between gap-2"
    >
      <pre className="font-mono text-[10.5px] leading-relaxed text-[var(--sb-text)] whitespace-pre-wrap break-all flex-1 m-0">
        {text}
      </pre>
      <button
        type="button"
        onClick={onCopy}
        style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium shrink-0 cursor-pointer"
      >
        {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
        {copied ? '已复制' : '复制'}
      </button>
    </div>
  );
}
