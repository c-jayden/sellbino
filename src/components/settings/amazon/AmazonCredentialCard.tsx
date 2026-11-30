'use client';

import React from 'react';
import { ChevronDown, ChevronUp, HelpCircle, Loader2 } from 'lucide-react';
import { PasswordInput } from '../../ui/PasswordInput';

interface AmazonCredentialCardProps {
  icon: React.ReactNode;
  title: string;
  helpTitle: string;
  helpLinkText: string;
  statusNode: React.ReactNode;
  verified: boolean;
  expanded: boolean;
  saving: boolean;
  disableSave: boolean;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  clientIdPlaceholder: string;
  clientSecretPlaceholder: string;
  refreshTokenLabel: string;
  refreshTokenPlaceholder: string;
  onToggleExpand: () => void;
  onOpenHelp: () => void;
  onClientIdChange: (val: string) => void;
  onClientSecretChange: (val: string) => void;
  onRefreshTokenChange: (val: string) => void;
  onSaveAndVerify: () => void;
}

/** 可复用的亚马逊接口授权折叠卡片（同时承载 SP-API 与 Ads API v3 凭证配置，消除重复 JSX） */
export function AmazonCredentialCard({
  icon,
  title,
  helpTitle,
  helpLinkText,
  statusNode,
  verified,
  expanded,
  saving,
  disableSave,
  clientId,
  clientSecret,
  refreshToken,
  clientIdPlaceholder,
  clientSecretPlaceholder,
  refreshTokenLabel,
  refreshTokenPlaceholder,
  onToggleExpand,
  onOpenHelp,
  onClientIdChange,
  onClientSecretChange,
  onRefreshTokenChange,
  onSaveAndVerify,
}: AmazonCredentialCardProps) {
  return (
    <div className="rounded-xl glass-card overflow-hidden">
      <div className="px-3.5 py-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          {icon}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-medium text-[var(--sb-text)]">{title}</span>
              <button
                type="button"
                onClick={onOpenHelp}
                title={helpTitle}
                className="inline-flex items-center gap-0.5 text-[11px] text-[var(--sb-text-subtle)] hover:text-[var(--sb-accent)] transition cursor-pointer"
              >
                <HelpCircle className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="text-[11px] text-[var(--sb-text-subtle)] mt-0.5 truncate">
              {statusNode}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleExpand}
          className="inline-flex items-center gap-1 px-3 sm:px-2.5 py-1.5 sm:py-1 rounded-lg glass-card glass-card-interactive text-xs sm:text-[11px] text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] cursor-pointer shrink-0"
        >
          {expanded ? '收起' : verified ? '修改凭证' : '去配置'}
          {expanded ? (
            <ChevronUp className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
          )}
        </button>
      </div>

      {expanded && (
        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="px-3.5 pb-3.5 pt-2.5 space-y-2.5 animate-sb-enter"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[10px] text-[var(--sb-text-muted)] mb-1">Client ID</label>
              <input
                type="text"
                placeholder={clientIdPlaceholder}
                value={clientId}
                onChange={(e) => onClientIdChange(e.target.value)}
                className="w-full rounded-xl hairline-input px-2.5 py-1.5 font-mono text-[11px] text-[var(--sb-text)] placeholder:font-sans placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[10px] text-[var(--sb-text-muted)] mb-1">
                Client Secret
              </label>
              <PasswordInput
                autoComplete="off"
                placeholder={clientSecretPlaceholder}
                value={clientSecret}
                onChange={(e) => onClientSecretChange(e.target.value)}
                className="w-full rounded-xl hairline-input px-2.5 py-1.5 font-mono text-[11px] text-[var(--sb-text)] placeholder:font-sans placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[10px] text-[var(--sb-text-muted)] mb-1">
              {refreshTokenLabel}
            </label>
            <PasswordInput
              autoComplete="off"
              placeholder={refreshTokenPlaceholder}
              value={refreshToken}
              onChange={(e) => onRefreshTokenChange(e.target.value)}
              className="w-full rounded-xl hairline-input px-2.5 py-1.5 font-mono text-[11px] text-[var(--sb-text)] placeholder:font-sans placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between pt-0.5">
            <button
              type="button"
              onClick={onOpenHelp}
              style={{ color: 'var(--sb-accent)' }}
              className="inline-flex items-center gap-1 text-[11px] hover:underline cursor-pointer"
            >
              <HelpCircle className="w-3 h-3" />
              {helpLinkText}
            </button>
            <button
              type="button"
              disabled={disableSave}
              onClick={onSaveAndVerify}
              style={{ background: 'var(--sb-accent)' }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40 cursor-pointer"
            >
              {saving && <Loader2 className="w-3 h-3 animate-spin" />}
              保存并验证
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
