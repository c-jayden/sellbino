'use client';

import React from 'react';
import {
  ChevronUp,
  LogOut,
  Monitor,
  Moon,
  SlidersHorizontal,
  Sun,
  User as UserIcon,
  UserCog,
  Users,
} from 'lucide-react';
import { ClientAuthUser } from '@/hooks/useAuth';
import { ThemePreference } from '@/hooks/useTheme';

const MOBILE_THEME_OPTIONS: Array<{
  value: ThemePreference;
  label: string;
  icon: React.ReactNode;
}> = [
  { value: 'light', label: '浅色', icon: <Sun className="w-3 h-3" /> },
  { value: 'dark', label: '深色', icon: <Moon className="w-3 h-3" /> },
  { value: 'system', label: '跟随系统', icon: <Monitor className="w-3 h-3" /> },
];

interface MobileUserMenuProps {
  user: ClientAuthUser;
  open: boolean;
  themePreference: ThemePreference;
  onToggleOpen: () => void;
  onCloseAll: () => void;
  onChangeThemePreference?: (pref: ThemePreference) => void;
  onOpenSettings?: () => void;
  onOpenAccount?: () => void;
  onOpenTeam?: () => void;
  onLogout?: () => void;
}

/** 移动端会话抽屉底部：用户信息与系统设置 / 个人账户 / 团队管理 / 主题切换 / 退出登录 */
export function MobileUserMenu({
  user,
  open,
  themePreference,
  onToggleOpen,
  onCloseAll,
  onChangeThemePreference,
  onOpenSettings,
  onOpenAccount,
  onOpenTeam,
  onLogout,
}: MobileUserMenuProps) {
  const isDemo = user.role === 'demo';
  const isOwner = !isDemo && user.isOwner !== false;
  const canOpenSettings = isOwner || (!isDemo && Boolean(user.canApproveActions));

  return (
    <div data-mobile-user-menu="true" className="shrink-0 hairline-t p-2.5 space-y-2">
      {open && (
        <div
          style={{
            background: 'var(--sb-card-bg)',
            border: '0.5px solid var(--sb-card-border)',
          }}
          className="rounded-2xl p-2 space-y-1 animate-sb-enter"
        >
          {canOpenSettings && onOpenSettings && (
            <button
              type="button"
              onClick={() => {
                onCloseAll();
                onOpenSettings();
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)] transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />
              <span>{isOwner ? '系统设置' : '运营策略'}</span>
            </button>
          )}

          {!isDemo && onOpenAccount && (
            <button
              type="button"
              onClick={() => {
                onCloseAll();
                onOpenAccount();
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)] transition-colors cursor-pointer"
            >
              <UserCog className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />
              <span>个人账户</span>
            </button>
          )}

          {isOwner && onOpenTeam && (
            <button
              type="button"
              onClick={() => {
                onCloseAll();
                onOpenTeam();
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)] transition-colors cursor-pointer"
            >
              <Users className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />
              <span>团队管理</span>
            </button>
          )}

          {onChangeThemePreference && (
            <div className="px-1.5 py-1">
              <div
                style={{
                  background: 'var(--sb-pill-bg)',
                  border: '0.5px solid var(--sb-card-border)',
                }}
                className="grid grid-cols-3 p-0.5 rounded-xl gap-0.5"
              >
                {MOBILE_THEME_OPTIONS.map((opt) => {
                  const active = themePreference === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onChangeThemePreference(opt.value)}
                      style={{
                        background: active ? 'var(--sb-pill-active-bg)' : 'transparent',
                      }}
                      className={`inline-flex items-center justify-center gap-1 py-1.5 px-1 rounded-lg text-[10px] font-medium transition cursor-pointer ${
                        active ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
                      }`}
                    >
                      {opt.icon}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {onLogout && (
            <>
              <div className="my-1 hairline-b" />
              <button
                type="button"
                onClick={() => {
                  onCloseAll();
                  onLogout();
                }}
                style={{ color: 'var(--sb-danger)' }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium hover:bg-[var(--sb-danger-soft)] transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>退出登录</span>
              </button>
            </>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={onToggleOpen}
        className="w-full px-2.5 py-2 rounded-xl hover:bg-slate-400/10 flex items-center justify-between gap-2 transition cursor-pointer"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
            className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
          >
            <UserIcon className="w-4 h-4" />
          </div>
          <div className="min-w-0 text-left">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold text-[var(--sb-text)] truncate">
                {user.displayName}
              </span>
              <span
                style={
                  isDemo
                    ? { background: 'var(--sb-warn-soft)', color: 'var(--sb-warn)' }
                    : isOwner
                    ? { background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }
                    : { background: 'var(--sb-pill-bg)', color: 'var(--sb-text-muted)' }
                }
                className="px-1.5 py-0.5 rounded text-[10px] leading-none font-medium shrink-0"
              >
                {isDemo ? '演示' : isOwner ? '主账号' : '子账号'}
              </span>
            </div>
            <div className="text-[11px] font-mono text-[var(--sb-text-subtle)] truncate">
              @{user.username}
            </div>
          </div>
        </div>
        <ChevronUp
          className={`w-3.5 h-3.5 text-[var(--sb-text-subtle)] transition-transform duration-150 shrink-0 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>
    </div>
  );
}
