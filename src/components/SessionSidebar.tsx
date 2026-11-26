'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronUp,
  Copy,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  SlidersHorizontal,
  Sun,
  Trash2,
  User as UserIcon,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { ClientAuthUser } from '@/hooks/useAuth';
import { HarnessSessionRecord } from '@/hooks/useHarnessSession';
import { ThemePreference } from '@/hooks/useTheme';
import { Tooltip } from './Tooltip';
import { ConfirmPopover } from './ConfirmPopover';

const MOBILE_THEME_OPTIONS: Array<{
  value: ThemePreference;
  label: string;
  icon: React.ReactNode;
}> = [
  { value: 'light', label: '浅色', icon: <Sun className="w-3 h-3" /> },
  { value: 'dark', label: '深色', icon: <Moon className="w-3 h-3" /> },
  { value: 'system', label: '跟随系统', icon: <Monitor className="w-3 h-3" /> },
];

/**
 * 极简可折叠毛玻璃多会话侧边栏（桌面常驻 + 移动端滑出抽屉）
 * 支持三点悬浮菜单（重命名 / 复制副本 / 删除），点击外部自动关闭。
 */
export function SessionSidebar({
  user,
  themePreference = 'system',
  sessions,
  activeSessionId,
  runningSessionId = null,
  runningSessionIds = [],
  unreadSessionIds = [],
  collapsed,
  mobileOpen = false,
  onCloseMobile,
  onToggleCollapse,
  onCreate,
  onSelect,
  onDuplicate,
  onRename,
  onDelete,
  onChangeThemePreference,
  onOpenSettings,
  onOpenAccount,
  onOpenTeam,
  onLogout,
}: {
  user?: ClientAuthUser;
  themePreference?: ThemePreference;
  sessions: HarnessSessionRecord[];
  activeSessionId: string | null;
  runningSessionId?: string | null;
  runningSessionIds?: string[];
  unreadSessionIds?: string[];
  collapsed: boolean;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onToggleCollapse: () => void;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRename: (id: string, nextTitle: string) => void;
  onDelete: (id: string) => void;
  onChangeThemePreference?: (pref: ThemePreference) => void;
  onOpenSettings?: () => void;
  onOpenAccount?: () => void;
  onOpenTeam?: () => void;
  onLogout?: () => void;
}) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  /** 移动端长按会话呼出的跟随手指位置菜单 */
  const [mobileContextMenu, setMobileContextMenu] = useState<{
    session: HarnessSessionRecord;
    x: number;
    y: number;
  } | null>(null);
  const [mobileUserMenuOpen, setMobileUserMenuOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    title: string;
    rect: DOMRect;
  } | null>(null);

  const longPressTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartRef.current = null;
  };

  useEffect(() => {
    return () => cancelLongPress();
  }, []);

  useEffect(() => {
    if (!mobileOpen) {
      setOpenMenuId(null);
      setMobileContextMenu(null);
      setMobileUserMenuOpen(false);
      cancelLongPress();
    }
  }, [mobileOpen]);

  useEffect(() => {
    const onDocPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        !target?.closest('[data-session-menu="true"]') &&
        !target?.closest('[data-confirm-popover="true"]')
      ) {
        setOpenMenuId(null);
      }
      if (!target?.closest('[data-mobile-user-menu="true"]')) {
        setMobileUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocPointerDown);
    return () => document.removeEventListener('mousedown', onDocPointerDown);
  }, []);

  const renderSessionList = (isMobileDrawer: boolean) => (
    <>
      <div className="h-11 shrink-0 hairline-b px-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-medium text-[var(--sb-text-muted)]">会话历史</span>
          {isMobileDrawer && sessions.length > 0 && (
            <span className="text-[10px] text-[var(--sb-text-subtle)] truncate">· 长按管理</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => {
              onCreate();
              if (isMobileDrawer) onCloseMobile?.();
            }}
            title="新建运营会话"
            style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium hover:opacity-85 transition cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            新建
          </button>
          {isMobileDrawer ? (
            <Tooltip content="关闭" side="bottom">
              <button
                type="button"
                aria-label="关闭会话历史"
                onClick={onCloseMobile}
                className="p-1 rounded-lg text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </Tooltip>
          ) : (
            <Tooltip content="折叠侧边栏" side="bottom">
              <button
                onClick={onToggleCollapse}
                aria-label="折叠侧边栏"
                className="p-1 rounded-lg text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer"
              >
                <PanelLeftClose className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {sessions.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center px-3 text-[11px] text-[var(--sb-text-subtle)]">
            暂无历史会话
          </div>
        )}
        {sessions.map((s) => {
          const active = s.id === activeSessionId;
          const isEditing = editingId === s.id;
          const menuOpen = openMenuId === s.id;
          const isRunning = runningSessionIds.includes(s.id) || runningSessionId === s.id;
          const isUnread = !active && !isRunning && unreadSessionIds.includes(s.id);

          return (
            <div
              key={s.id}
              onClick={() => {
                if (suppressNextClickRef.current) {
                  suppressNextClickRef.current = false;
                  return;
                }
                if (!isEditing) {
                  onSelect(s.id);
                  if (isMobileDrawer) onCloseMobile?.();
                }
              }}
              onContextMenu={(e) => {
                if (isMobileDrawer && !isEditing) {
                  e.preventDefault();
                }
              }}
              onTouchStart={(e) => {
                if (!isMobileDrawer || isEditing) return;
                const touch = e.touches[0];
                if (!touch) return;
                cancelLongPress();
                const startX = touch.clientX;
                const startY = touch.clientY;
                touchStartRef.current = { x: startX, y: startY };
                longPressTimerRef.current = window.setTimeout(() => {
                  longPressTimerRef.current = null;
                  suppressNextClickRef.current = true;
                  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
                    try {
                      navigator.vibrate(12);
                    } catch {
                      // ignore
                    }
                  }
                  setMobileContextMenu({ session: s, x: startX, y: startY });
                }, 420);
              }}
              onTouchMove={(e) => {
                if (!isMobileDrawer || !touchStartRef.current) return;
                const touch = e.touches[0];
                if (!touch) return;
                const dx = touch.clientX - touchStartRef.current.x;
                const dy = touch.clientY - touchStartRef.current.y;
                if (Math.hypot(dx, dy) > 10) {
                  cancelLongPress();
                }
              }}
              onTouchEnd={() => {
                if (isMobileDrawer) cancelLongPress();
              }}
              onTouchCancel={() => {
                if (isMobileDrawer) cancelLongPress();
              }}
              style={
                active
                  ? {
                      background: 'var(--sb-pill-active-bg)',
                      border: '0.5px solid var(--sb-card-border)',
                    }
                  : undefined
              }
              className={`group relative rounded-xl px-2.5 py-2 transition cursor-pointer flex items-center justify-between gap-2 ${
                isMobileDrawer ? 'select-none active:scale-[0.985]' : ''
              } ${active ? '' : 'hover:bg-slate-400/10'}`}
            >
              <div className="min-w-0 flex-1">
                {isEditing ? (
                  <input
                    autoFocus
                    value={editingDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setEditingDraft(e.target.value)}
                    onBlur={() => {
                      onRename(s.id, editingDraft);
                      setEditingId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        onRename(s.id, editingDraft);
                        setEditingId(null);
                      } else if (e.key === 'Escape') {
                        setEditingId(null);
                      }
                    }}
                    className="w-full rounded-md hairline-input px-1.5 py-0.5 text-xs text-[var(--sb-text)] focus:outline-none"
                  />
                ) : (
                  <div
                    className={`text-xs truncate ${
                      active
                        ? 'font-medium text-[var(--sb-text)]'
                        : 'text-[var(--sb-text-muted)] group-hover:text-[var(--sb-text)]'
                    }`}
                  >
                    {s.title}
                  </div>
                )}
              </div>

              {!isEditing && (
                isMobileDrawer ? (
                  /* 移动端不显示三点图标，仅展示运行/未读状态图标，长按整行呼出菜单 */
                  (isRunning || isUnread) && (
                    <div className="w-5 h-5 flex items-center justify-center shrink-0">
                      {isRunning ? (
                        <div title="后台生成中" className="inline-flex shrink-0">
                          <Loader2 className="w-3 h-3 animate-spin text-[var(--sb-accent)]" />
                        </div>
                      ) : (
                        <span
                          title="有新回复"
                          className="w-1.5 h-1.5 rounded-full bg-[var(--sb-text)] shrink-0"
                        />
                      )}
                    </div>
                  )
                ) : (
                  /* 桌面端同槽位无缝切换：未悬停显示状态 icon，悬停/展开菜单时切换为三点菜单 icon */
                  <div className="relative w-6 h-6 shrink-0 flex items-center justify-center">
                    {(isRunning || isUnread) && (
                      <div
                        className={`pointer-events-none flex items-center justify-center transition-opacity duration-150 ${
                          menuOpen ? 'opacity-0' : 'opacity-100 group-hover:opacity-0'
                        }`}
                      >
                        {isRunning ? (
                          <div title="后台生成中" className="inline-flex shrink-0">
                            <Loader2 className="w-3 h-3 animate-spin text-[var(--sb-accent)]" />
                          </div>
                        ) : (
                          <span
                            title="有新回复"
                            className="w-1.5 h-1.5 rounded-full bg-[var(--sb-text)] shrink-0"
                          />
                        )}
                      </div>
                    )}
                    <div
                      className={`absolute inset-0 flex items-center justify-center transition-opacity duration-150 ${
                        menuOpen
                          ? 'opacity-100 pointer-events-auto'
                          : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto'
                      }`}
                    >
                      <Tooltip content="更多操作" side="right">
                        <button
                          type="button"
                          data-session-menu="true"
                          aria-label="更多操作"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenMenuId((prev) => (prev === s.id ? null : s.id));
                          }}
                          className="p-1 rounded-lg text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/15 transition cursor-pointer"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                )
              )}

              {!isMobileDrawer && menuOpen && (
                <div
                  data-session-menu="true"
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    background: 'var(--sb-bg)',
                    border: '0.5px solid var(--sb-panel-border)',
                    boxShadow: '0 10px 28px -8px rgba(15, 23, 42, 0.22)',
                  }}
                  className="absolute right-2 top-8 z-30 w-32 rounded-xl p-1 animate-sb-enter"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuId(null);
                      setEditingId(s.id);
                      setEditingDraft(s.title);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
                  >
                    <Pencil className="w-3 h-3 opacity-75" />
                    重命名
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenuId(null);
                      onDuplicate(s.id);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
                  >
                    <Copy className="w-3 h-3 opacity-75" />
                    复制副本
                  </button>
                  <div className="my-1 hairline-b" />
                  <button
                    type="button"
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (isMobileDrawer) {
                        setOpenMenuId(null);
                      }
                      setPendingDelete({ id: s.id, title: s.title, rect });
                    }}
                    style={{ color: 'var(--sb-danger)' }}
                    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[11px] hover:bg-rose-500/10 transition cursor-pointer ${
                      pendingDelete?.id === s.id ? 'bg-rose-500/10' : ''
                    }`}
                  >
                    <Trash2 className="w-3 h-3" />
                    删除会话
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );

  const isDemo = user?.role === 'demo';
  const isOwner = Boolean(user && !isDemo && user.isOwner !== false);

  const mobileDrawer =
    mobileOpen &&
    typeof document !== 'undefined' &&
    createPortal(
      <div
        onClick={() => {
          setMobileUserMenuOpen(false);
          onCloseMobile?.();
        }}
        className="md:hidden fixed inset-0 z-50 flex bg-black/50 backdrop-blur-[4px]"
      >
        <aside
          onClick={(e) => e.stopPropagation()}
          style={{
            background: 'var(--sb-bg)',
            borderRight: '0.5px solid var(--sb-panel-border)',
          }}
          className="w-[82vw] max-w-[300px] h-dvh flex flex-col overflow-hidden animate-sb-slide-left"
        >
          {renderSessionList(true)}

          {/* 移动端会话抽屉底部：用户信息与账户/设置/主题/退出菜单 */}
          {user && (
            <div data-mobile-user-menu="true" className="shrink-0 hairline-t p-2.5 space-y-2">
              {mobileUserMenuOpen && (
                <div
                  style={{
                    background: 'var(--sb-card-bg)',
                    border: '0.5px solid var(--sb-card-border)',
                  }}
                  className="rounded-2xl p-2 space-y-1 animate-sb-enter"
                >
                  {isOwner && onOpenSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileUserMenuOpen(false);
                        onCloseMobile?.();
                        onOpenSettings();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--sb-accent)]" />
                      <span>系统设置</span>
                    </button>
                  )}

                  {!isDemo && onOpenAccount && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileUserMenuOpen(false);
                        onCloseMobile?.();
                        onOpenAccount();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
                    >
                      <UserCog className="w-3.5 h-3.5 text-[var(--sb-accent)]" />
                      <span>个人账户</span>
                    </button>
                  )}

                  {isOwner && onOpenTeam && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileUserMenuOpen(false);
                        onCloseMobile?.();
                        onOpenTeam();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5 text-[var(--sb-accent)]" />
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
                          setMobileUserMenuOpen(false);
                          onCloseMobile?.();
                          onLogout();
                        }}
                        style={{ color: 'var(--sb-danger)' }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium hover:bg-rose-500/10 transition cursor-pointer"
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
                onClick={() => setMobileUserMenuOpen((v) => !v)}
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
                            ? undefined
                            : isOwner
                            ? { background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }
                            : { background: 'var(--sb-pill-bg)', color: 'var(--sb-text-muted)' }
                        }
                        className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${
                          isDemo ? 'bg-amber-500/15 text-amber-500' : ''
                        }`}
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
                    mobileUserMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>
            </div>
          )}
        </aside>
      </div>,
      document.body
    );

  /** 移动端长按菜单（按手指按压坐标就近弹出并自动防越界） */
  const mobileLongPressMenu =
    mobileContextMenu &&
    typeof document !== 'undefined' &&
    (() => {
      const menuW = 148;
      const menuH = 128;
      const pad = 12;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
      const left = Math.max(pad, Math.min(vw - menuW - pad, mobileContextMenu.x - menuW / 2));
      const openUpward = mobileContextMenu.y + menuH + 16 > vh;
      const top = openUpward
        ? Math.max(pad, mobileContextMenu.y - menuH - 10)
        : Math.min(vh - menuH - pad, mobileContextMenu.y + 10);
      const target = mobileContextMenu.session;

      return createPortal(
        <div
          data-session-menu="true"
          onClick={() => setMobileContextMenu(null)}
          onTouchStart={(e) => {
            if (e.target === e.currentTarget) {
              setMobileContextMenu(null);
            }
          }}
          className="fixed inset-0 z-[70] bg-black/15"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top,
              left,
              width: menuW,
              background: 'var(--sb-bg)',
              border: '0.5px solid var(--sb-panel-border)',
              boxShadow: '0 14px 36px -8px rgba(15, 23, 42, 0.34)',
            }}
            className="rounded-xl p-1 animate-sb-enter"
          >
            <button
              type="button"
              onClick={() => {
                setMobileContextMenu(null);
                setEditingId(target.id);
                setEditingDraft(target.title);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-[var(--sb-text)] active:bg-slate-400/15 transition cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5 opacity-75" />
              重命名
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileContextMenu(null);
                onDuplicate(target.id);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-[var(--sb-text)] active:bg-slate-400/15 transition cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 opacity-75" />
              复制副本
            </button>
            <div className="my-1 hairline-b" />
            <button
              type="button"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setMobileContextMenu(null);
                setPendingDelete({ id: target.id, title: target.title, rect });
              }}
              style={{ color: 'var(--sb-danger)' }}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs active:bg-rose-500/15 transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              删除会话
            </button>
          </div>
        </div>,
        document.body
      );
    })();

  const deleteConfirmPopover = (
    <ConfirmPopover
      open={Boolean(pendingDelete)}
      anchorRect={pendingDelete?.rect ?? null}
      preferredSide="right"
      title="删除此会话？"
      description={
        pendingDelete ? `删除后将无法恢复「${pendingDelete.title}」。` : undefined
      }
      confirmLabel="删除"
      tone="danger"
      onCancel={() => setPendingDelete(null)}
      onConfirm={() => {
        if (pendingDelete) {
          onDelete(pendingDelete.id);
        }
        setPendingDelete(null);
        setOpenMenuId(null);
      }}
    />
  );

  if (collapsed) {
    return (
      <>
        <div className="hidden md:flex flex-col items-center gap-2 glass-panel rounded-2xl py-3 px-1.5 shrink-0">
          <Tooltip content="展开会话历史" side="right">
            <button
              onClick={onToggleCollapse}
              aria-label="展开会话历史"
              className="p-2 rounded-xl glass-card glass-card-interactive text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip content="新建运营会话" side="right">
            <button
              onClick={onCreate}
              aria-label="新建运营会话"
              style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
              className="p-2 rounded-xl hover:opacity-85 transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>
        {mobileDrawer}
        {mobileLongPressMenu}
        {deleteConfirmPopover}
      </>
    );
  }

  return (
    <>
      <aside className="hidden md:flex w-56 shrink-0 flex-col glass-panel rounded-2xl overflow-hidden transition-all duration-200">
        {renderSessionList(false)}
      </aside>
      {mobileDrawer}
      {mobileLongPressMenu}
      {deleteConfirmPopover}
    </>
  );
}
