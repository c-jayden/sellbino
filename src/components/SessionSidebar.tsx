'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PanelLeftClose, PanelLeftOpen, Plus, X } from 'lucide-react';
import { ClientAuthUser } from '@/hooks/useAuth';
import { HarnessSessionRecord } from '@/hooks/useHarnessSession';
import { ThemePreference } from '@/hooks/useTheme';
import { ConfirmPopover } from './ConfirmPopover';
import { MobileContextMenu } from './sidebar/MobileContextMenu';
import { MobileUserMenu } from './sidebar/MobileUserMenu';
import { SessionListItem } from './sidebar/SessionListItem';
import { Tooltip } from './Tooltip';

interface SessionSidebarProps {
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
}

/**
 * 极简可折叠毛玻璃多会话侧边栏（桌面常驻 + 移动端滑出抽屉）
 * - 桌面端：未悬停显示运行/未读状态 icon，悬停/展开菜单时同槽位切换为三点菜单；
 * - 移动端：隐藏三点按钮，长按会话项按手指坐标就近呼出操作菜单。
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
}: SessionSidebarProps) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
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

  const [prevMobileOpen, setPrevMobileOpen] = useState(mobileOpen);
  if (prevMobileOpen !== mobileOpen) {
    setPrevMobileOpen(mobileOpen);
    if (!mobileOpen) {
      setOpenMenuId(null);
      setMobileContextMenu(null);
      setMobileUserMenuOpen(false);
    }
  }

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
      <div className="h-12 shrink-0 hairline-b px-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-medium text-[var(--sb-text-muted)]">会话历史</span>
          {isMobileDrawer && sessions.length > 0 && (
            <span className="text-[11px] text-[var(--sb-text-subtle)] truncate">· 长按管理</span>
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
          const isRunning = runningSessionIds.includes(s.id) || runningSessionId === s.id;
          const isUnread = !active && !isRunning && unreadSessionIds.includes(s.id);

          return (
            <SessionListItem
              key={s.id}
              session={s}
              active={active}
              isEditing={editingId === s.id}
              editingDraft={editingDraft}
              menuOpen={openMenuId === s.id}
              isRunning={isRunning}
              isUnread={isUnread}
              isMobileDrawer={isMobileDrawer}
              isPendingDelete={pendingDelete?.id === s.id}
              onSelect={() => {
                onSelect(s.id);
                if (isMobileDrawer) onCloseMobile?.();
              }}
              onChangeEditingDraft={setEditingDraft}
              onCommitRename={() => {
                onRename(s.id, editingDraft);
                setEditingId(null);
              }}
              onCancelRename={() => setEditingId(null)}
              onToggleMenu={() => setOpenMenuId((prev) => (prev === s.id ? null : s.id))}
              onStartRename={() => {
                setOpenMenuId(null);
                setEditingId(s.id);
                setEditingDraft(s.title);
              }}
              onDuplicate={() => {
                setOpenMenuId(null);
                onDuplicate(s.id);
              }}
              onRequestDelete={(rect) => setPendingDelete({ id: s.id, title: s.title, rect })}
              onOpenMobileContextMenu={(x, y) => setMobileContextMenu({ session: s, x, y })}
            />
          );
        })}
      </div>
    </>
  );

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
          {user && (
            <MobileUserMenu
              user={user}
              open={mobileUserMenuOpen}
              themePreference={themePreference}
              onToggleOpen={() => setMobileUserMenuOpen((v) => !v)}
              onCloseAll={() => {
                setMobileUserMenuOpen(false);
                onCloseMobile?.();
              }}
              onChangeThemePreference={onChangeThemePreference}
              onOpenSettings={onOpenSettings}
              onOpenAccount={onOpenAccount}
              onOpenTeam={onOpenTeam}
              onLogout={onLogout}
            />
          )}
        </aside>
      </div>,
      document.body
    );

  const deleteConfirmPopover = (
    <ConfirmPopover
      open={Boolean(pendingDelete)}
      anchorRect={pendingDelete?.rect ?? null}
      preferredSide="right"
      title="删除此会话？"
      description={pendingDelete ? `删除后将无法恢复「${pendingDelete.title}」。` : undefined}
      confirmLabel="删除"
      tone="danger"
      onCancel={() => setPendingDelete(null)}
      onConfirm={() => {
        if (pendingDelete) onDelete(pendingDelete.id);
        setPendingDelete(null);
        setOpenMenuId(null);
      }}
    />
  );

  const mobileLongPressMenu = mobileContextMenu && (
    <MobileContextMenu
      session={mobileContextMenu.session}
      x={mobileContextMenu.x}
      y={mobileContextMenu.y}
      onClose={() => setMobileContextMenu(null)}
      onRename={(target) => {
        setEditingId(target.id);
        setEditingDraft(target.title);
      }}
      onDuplicate={onDuplicate}
      onRequestDelete={(target, rect) =>
        setPendingDelete({ id: target.id, title: target.title, rect })
      }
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
      <aside className="hidden md:flex w-60 shrink-0 flex-col glass-panel rounded-2xl overflow-hidden">
        {renderSessionList(false)}
      </aside>
      {mobileDrawer}
      {mobileLongPressMenu}
      {deleteConfirmPopover}
    </>
  );
}
