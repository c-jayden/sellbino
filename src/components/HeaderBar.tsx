'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Plus,
  SlidersHorizontal,
  Sun,
  User as UserIcon,
  UserCog,
  Users,
} from 'lucide-react';
import { ClientAuthUser } from '@/hooks/useAuth';
import { ThemePreference } from '@/hooks/useTheme';
import { SellBinoLogo } from './SellBinoLogo';
import { Tooltip } from './Tooltip';

const THEME_OPTIONS: Array<{
  value: ThemePreference;
  label: string;
  icon: React.ReactNode;
}> = [
  { value: 'light', label: '浅色', icon: <Sun className="w-3 h-3" /> },
  { value: 'dark', label: '深色', icon: <Moon className="w-3 h-3" /> },
  { value: 'system', label: '跟随系统', icon: <Monitor className="w-3 h-3" /> },
];

/**
 * 极简全局顶栏：
 * - 左侧：横排黑色几何 Logo + SellBino 标识
 * - 右侧：仅保留「设置」（演示账号隐藏）与「用户下拉菜单」（含浅色/深色/跟随系统主题切换 + 红色退出登录）
 */
export function HeaderBar({
  user,
  themePreference,
  onChangeThemePreference,
  onOpenMobileSidebar,
  onCreateSession,
  onOpenSettings,
  onOpenAccount,
  onOpenTeam,
  onLogout,
}: {
  user: ClientAuthUser;
  themePreference: ThemePreference;
  onChangeThemePreference: (pref: ThemePreference) => void;
  onOpenMobileSidebar?: () => void;
  onCreateSession?: () => void;
  onOpenSettings: () => void;
  onOpenAccount: () => void;
  onOpenTeam: () => void;
  onLogout: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const isDemo = user.role === 'demo';
  const isOwner = !isDemo && user.isOwner !== false;
  const canOpenSettings = isOwner || (!isDemo && Boolean(user.canApproveActions));

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const avatarInitial = (user.displayName || user.username || 'U').trim().slice(0, 1).toUpperCase();

  return (
    <header className="h-12 shrink-0 glass-panel rounded-2xl px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-4 relative z-30">
      {/* 移动端左侧：会话抽屉按钮；桌面端左侧：Logo + 标识 */}
      <div className="flex items-center gap-2 min-w-0">
        {onOpenMobileSidebar && (
          <div className="md:hidden">
            <Tooltip content="会话历史与账户" side="bottom">
              <button
                type="button"
                aria-label="打开会话历史"
                onClick={onOpenMobileSidebar}
                className="w-9 h-9 rounded-xl glass-card glass-card-interactive flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition cursor-pointer"
              >
                <Menu className="w-4 h-4" />
              </button>
            </Tooltip>
          </div>
        )}

        {/* 移动端居中、桌面端居左的品牌 Logo */}
        <div className="flex items-center gap-2 absolute left-1/2 -translate-x-1/2 md:static md:translate-x-0">
          <SellBinoLogo className="w-5 h-5 text-[var(--sb-text)] shrink-0" />
          <h1 className="text-sm font-bold tracking-tight text-[var(--sb-text)] whitespace-nowrap">
            SellBino
          </h1>
          <span
            style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
            className="hidden md:inline-flex px-2 py-0.5 text-[10px] font-medium rounded-full shrink-0"
          >
            AI 运营
          </span>
        </div>
      </div>

      {/* 移动端右侧：对称新建会话按钮（用户菜单已移至左侧会话抽屉底部） */}
      {onCreateSession && (
        <div className="md:hidden shrink-0">
          <Tooltip content="新建运营会话" side="bottom">
            <button
              type="button"
              aria-label="新建运营会话"
              onClick={onCreateSession}
              className="w-9 h-9 rounded-xl glass-card glass-card-interactive flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>
      )}

      {/* 桌面端右侧：设置（主账号全量设置 / 可审批子账号仅运营策略） + 用户下拉 */}
      <div className="hidden md:flex items-center gap-2 shrink-0">
        {canOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            title={isOwner ? '模型列表与店铺授权设置' : 'SKU 成本档案与店铺运营 SOP'}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl glass-card glass-card-interactive text-xs font-medium text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{isOwner ? '设置' : '运营策略'}</span>
          </button>
        )}

        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl glass-card glass-card-interactive text-xs font-medium text-[var(--sb-text)] transition cursor-pointer"
          >
            <UserIcon className="w-3.5 h-3.5 text-[var(--sb-accent)] shrink-0" />
            <span className="max-w-[100px] truncate">{user.displayName}</span>
            {isDemo && (
              <span className="px-1.5 py-0.2 rounded-full bg-amber-500/15 text-amber-500 text-[10px] font-medium">
                演示
              </span>
            )}
            <ChevronDown
              className={`w-3 h-3 text-[var(--sb-text-subtle)] transition-transform duration-150 ${
                menuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {menuOpen && (
            <div
              style={{
                background: 'var(--sb-bg)',
                border: '0.5px solid var(--sb-panel-border)',
                boxShadow: '0 16px 40px -12px rgba(0, 0, 0, 0.36)',
              }}
              className="absolute right-0 top-10 w-56 rounded-xl p-1.5 z-50 animate-sb-enter"
            >
              {/* 紧凑身份头：首字母徽章 + 名称/角色 + @username */}
              <div className="flex items-center gap-2.5 px-2 py-2">
                <div
                  style={{
                    background: isDemo ? 'var(--sb-warn-soft)' : 'var(--sb-accent-soft)',
                    color: isDemo ? 'var(--sb-warn)' : 'var(--sb-accent)',
                  }}
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-xs font-semibold shrink-0 select-none"
                >
                  {avatarInitial}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] font-semibold text-[var(--sb-text)] truncate leading-tight">
                      {user.displayName}
                    </span>
                    <span
                      style={{
                        background: isDemo
                          ? 'var(--sb-warn-soft)'
                          : isOwner
                          ? 'var(--sb-accent-soft)'
                          : 'var(--sb-pill-bg)',
                        color: isDemo
                          ? 'var(--sb-warn)'
                          : isOwner
                          ? 'var(--sb-accent)'
                          : 'var(--sb-text-subtle)',
                      }}
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium leading-none shrink-0"
                    >
                      {isDemo ? '演示' : isOwner ? '主账号' : '子账号'}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--sb-text-subtle)] font-mono truncate mt-0.5 leading-tight">
                    @{user.username}
                  </div>
                </div>
              </div>

              <div className="my-1 hairline-b" />

              {/* 账户与外观（统一单行高度与视觉密度） */}
              <div className="space-y-0.5">
                {!isDemo && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenAccount();
                    }}
                    className="w-full h-8 flex items-center gap-2.5 px-2 rounded-lg text-xs text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-black/5 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    <UserCog className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-medium text-[var(--sb-text)]">个人账户</span>
                  </button>
                )}

                {isOwner && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenTeam();
                    }}
                    className="w-full h-8 flex items-center gap-2.5 px-2 rounded-lg text-xs text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-black/5 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-medium text-[var(--sb-text)]">团队管理</span>
                  </button>
                )}

                {/* 单行外观切换：左侧标签 + 右侧紧凑三态图标胶囊 */}
                <div className="h-8 flex items-center justify-between gap-2 px-2">
                  <span className="inline-flex items-center gap-2.5 text-xs font-medium text-[var(--sb-text-muted)]">
                    {themePreference === 'light' ? (
                      <Sun className="w-3.5 h-3.5 shrink-0" />
                    ) : themePreference === 'dark' ? (
                      <Moon className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <Monitor className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="text-[var(--sb-text)]">外观</span>
                  </span>

                  <div
                    style={{
                      background: 'var(--sb-pill-bg)',
                      border: '0.5px solid var(--sb-card-border)',
                    }}
                    className="inline-flex items-center p-0.5 rounded-lg gap-0.5"
                  >
                    {THEME_OPTIONS.map((opt) => {
                      const active = themePreference === opt.value;
                      return (
                        <Tooltip key={opt.value} content={opt.label} side="bottom">
                          <button
                            type="button"
                            aria-label={`切换为${opt.label}主题`}
                            onClick={() => onChangeThemePreference(opt.value)}
                            style={{
                              background: active ? 'var(--sb-pill-active-bg)' : 'transparent',
                            }}
                            className={`w-6 h-5 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer ${
                              active
                                ? 'text-[var(--sb-text)]'
                                : 'text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)]'
                            }`}
                          >
                            {opt.icon}
                          </button>
                        </Tooltip>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="my-1 hairline-b" />

              {/* 退出登录 */}
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onLogout();
                }}
                style={{ color: 'var(--sb-danger)' }}
                className="w-full h-8 flex items-center gap-2.5 px-2 rounded-lg text-xs font-medium hover:bg-rose-500/10 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span>退出登录</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
