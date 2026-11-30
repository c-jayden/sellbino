'use client';

import { useEffect, useRef } from 'react';
import { Copy, Loader2, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import type { HarnessSessionRecord } from '@/hooks/useHarnessSession';
import { Tooltip } from '../Tooltip';

interface SessionListItemProps {
  session: HarnessSessionRecord;
  active: boolean;
  isEditing: boolean;
  editingDraft: string;
  menuOpen: boolean;
  isRunning: boolean;
  isUnread: boolean;
  isMobileDrawer: boolean;
  isPendingDelete: boolean;
  onSelect: () => void;
  onChangeEditingDraft: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onToggleMenu: () => void;
  onStartRename: () => void;
  onDuplicate: () => void;
  onRequestDelete: (rect: DOMRect) => void;
  onOpenMobileContextMenu: (x: number, y: number) => void;
}

/** 单条侧边栏会话项：支持桌面三点操作菜单、内联重命名与移动端长按呼出菜单 */
export function SessionListItem({
  session,
  active,
  isEditing,
  editingDraft,
  menuOpen,
  isRunning,
  isUnread,
  isMobileDrawer,
  isPendingDelete,
  onSelect,
  onChangeEditingDraft,
  onCommitRename,
  onCancelRename,
  onToggleMenu,
  onStartRename,
  onDuplicate,
  onRequestDelete,
  onOpenMobileContextMenu,
}: SessionListItemProps) {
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

  useEffect(() => () => cancelLongPress(), []);

  return (
    <div
      onClick={() => {
        if (suppressNextClickRef.current) {
          suppressNextClickRef.current = false;
          return;
        }
        if (!isEditing) {
          onSelect();
        }
      }}
      onContextMenu={(e) => {
        if (isMobileDrawer && !isEditing) e.preventDefault();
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
          onOpenMobileContextMenu(startX, startY);
        }, 420);
      }}
      onTouchMove={(e) => {
        if (!isMobileDrawer || !touchStartRef.current) return;
        const touch = e.touches[0];
        if (!touch) return;
        if (
          Math.hypot(
            touch.clientX - touchStartRef.current.x,
            touch.clientY - touchStartRef.current.y
          ) > 10
        ) {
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
              background: 'var(--sb-card-bg)',
              border: '1px solid var(--sb-card-border)',
            }
          : { border: '1px solid transparent' }
      }
      className={`group relative rounded-lg px-2.5 transition-colors cursor-pointer flex items-center justify-between gap-2 ${
        isMobileDrawer ? 'py-2.5 select-none active:scale-[0.985]' : 'py-2'
      } ${active ? '' : 'hover:bg-[var(--sb-pill-bg)]'}`}
    >
      <div className="min-w-0 flex-1">
        {isEditing ? (
          <input
            autoFocus
            value={editingDraft}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onChangeEditingDraft(e.target.value)}
            onBlur={onCommitRename}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                onCommitRename();
              } else if (e.key === 'Escape') {
                onCancelRename();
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
            {session.title}
          </div>
        )}
      </div>

      {!isEditing &&
        (isMobileDrawer ? (
          (isRunning || isUnread) && (
            <div className="w-5 h-5 flex items-center justify-center shrink-0">
              {isRunning ? (
                <Loader2 className="w-3 h-3 animate-spin text-[var(--sb-accent)]" />
              ) : (
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--sb-text)] shrink-0" />
              )}
            </div>
          )
        ) : (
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
                    onToggleMenu();
                  }}
                  className="p-1 rounded-lg text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/15 transition cursor-pointer"
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            </div>
          </div>
        ))}

      {!isMobileDrawer && menuOpen && (
        <div
          data-session-menu="true"
          onClick={(e) => e.stopPropagation()}
          className="sb-float-surface absolute right-2 top-8 z-30 w-32 rounded-xl p-1 animate-sb-enter"
        >
          <button
            type="button"
            onClick={onStartRename}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)] transition-colors cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />
            重命名
          </button>
          <button
            type="button"
            onClick={onDuplicate}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)] transition-colors cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />
            复制副本
          </button>
          <div className="my-1 hairline-b" />
          <button
            type="button"
            onClick={(e) => onRequestDelete(e.currentTarget.getBoundingClientRect())}
            style={{ color: 'var(--sb-danger)' }}
            className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs hover:bg-[var(--sb-danger-soft)] transition-colors cursor-pointer ${
              isPendingDelete ? 'bg-[var(--sb-danger-soft)]' : ''
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            删除会话
          </button>
        </div>
      )}
    </div>
  );
}
