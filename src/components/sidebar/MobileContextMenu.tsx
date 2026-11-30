'use client';

import { createPortal } from 'react-dom';
import { Copy, Pencil, Trash2 } from 'lucide-react';
import { HarnessSessionRecord } from '@/hooks/useHarnessSession';

interface MobileContextMenuProps {
  session: HarnessSessionRecord;
  x: number;
  y: number;
  onClose: () => void;
  onRename: (session: HarnessSessionRecord) => void;
  onDuplicate: (sessionId: string) => void;
  onRequestDelete: (session: HarnessSessionRecord, rect: DOMRect) => void;
}

/**
 * 移动端长按会话项呼出的操作菜单（Portal 挂载，按手指按压坐标就近弹出并自动防越界）
 */
export function MobileContextMenu({
  session,
  x,
  y,
  onClose,
  onRename,
  onDuplicate,
  onRequestDelete,
}: MobileContextMenuProps) {
  if (typeof document === 'undefined') return null;

  const menuW = 148;
  const menuH = 128;
  const pad = 12;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
  const left = Math.max(pad, Math.min(vw - menuW - pad, x - menuW / 2));
  const openUpward = y + menuH + 16 > vh;
  const top = openUpward
    ? Math.max(pad, y - menuH - 10)
    : Math.min(vh - menuH - pad, y + 10);

  return createPortal(
    <div
      data-session-menu="true"
      onClick={onClose}
      onTouchStart={(e) => {
        if (e.target === e.currentTarget) onClose();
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
            onClose();
            onRename(session);
          }}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-[var(--sb-text)] active:bg-slate-400/15 transition cursor-pointer"
        >
          <Pencil className="w-3.5 h-3.5 opacity-75" />
          重命名
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            onDuplicate(session.id);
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
            onClose();
            onRequestDelete(session, rect);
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
}
