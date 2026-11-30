'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

function subscribeMobileViewport(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  const mq = window.matchMedia('(max-width: 767px)');
  mq.addEventListener('change', callback);
  return () => mq.removeEventListener('change', callback);
}

function getIsMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(max-width: 767px)').matches;
}

export interface ConfirmPopoverProps {
  open: boolean;
  anchorRect: DOMRect | null;
  preferredSide?: 'top' | 'bottom' | 'left' | 'right';
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'accent';
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * 自适应二次确认组件：
 * - 桌面端（>= 768px）：在触发按钮旁弹出轻量气泡（Popconfirm），不打断视线；
 * - 移动端（< 768px）：自动切换为居中紧凑弹窗（Modal），方便拇指点击。
 */
export function ConfirmPopover({
  open,
  anchorRect,
  preferredSide = 'top',
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'accent',
  onConfirm,
  onCancel,
}: ConfirmPopoverProps) {
  const popRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  // 用 useSyncExternalStore 监听视口宽度断点，确保 SSR 与首屏客户端水合一致
  const isMobile = useSyncExternalStore(
    subscribeMobileViewport,
    getIsMobileViewport,
    () => false
  );

  // 延后到下一帧计算气泡坐标：等待 Portal DOM 挂载完成以拿到真实 offsetWidth/Height，并按视口边界自动翻转方向
  useEffect(() => {
    if (!open || typeof window === 'undefined' || isMobile || !anchorRect) return;
    const raf = window.requestAnimationFrame(() => {
      const popEl = popRef.current;
      const popW = popEl?.offsetWidth ?? 236;
      const popH = popEl?.offsetHeight ?? 108;
      const gap = 8;
      const pad = 10;

      let side = preferredSide;
      if (side === 'top' && anchorRect.top < popH + gap + pad) side = 'bottom';
      if (side === 'bottom' && window.innerHeight - anchorRect.bottom < popH + gap + pad) {
        side = 'top';
      }
      if (side === 'right' && window.innerWidth - anchorRect.right < popW + gap + pad) {
        side = 'left';
      }
      if (side === 'left' && anchorRect.left < popW + gap + pad) {
        side = 'right';
      }

      let top = 0;
      let left = 0;
      if (side === 'top') {
        top = anchorRect.top - popH - gap;
        left =
          anchorRect.right > window.innerWidth / 2
            ? anchorRect.right - popW
            : anchorRect.left + anchorRect.width / 2 - popW / 2;
      } else if (side === 'bottom') {
        top = anchorRect.bottom + gap;
        left =
          anchorRect.right > window.innerWidth / 2
            ? anchorRect.right - popW
            : anchorRect.left + anchorRect.width / 2 - popW / 2;
      } else if (side === 'right') {
        top = anchorRect.top + anchorRect.height / 2 - popH / 2;
        left = anchorRect.right + gap;
      } else {
        top = anchorRect.top + anchorRect.height / 2 - popH / 2;
        left = anchorRect.left - popW - gap;
      }

      left = Math.max(pad, Math.min(window.innerWidth - popW - pad, left));
      top = Math.max(pad, Math.min(window.innerHeight - popH - pad, top));
      setCoords({ top, left });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, isMobile, anchorRect, preferredSide, title, description]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);

    if (isMobile) {
      return () => window.removeEventListener('keydown', onKeyDown);
    }

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (popRef.current && target && popRef.current.contains(target)) return;
      onCancel();
    };
    const onScrollOrResize = (e: Event) => {
      if (popRef.current && e.target instanceof Node && popRef.current.contains(e.target)) {
        return;
      }
      onCancel();
    };

    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open, isMobile, onCancel]);

  if (!open || typeof document === 'undefined') return null;

  // 移动端：极简 3 段式确认弹窗
  if (isMobile || !anchorRect) {
    return createPortal(
      <div
        onClick={onCancel}
        className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/55 backdrop-blur-[6px]"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="sb-modal-surface w-full max-w-[340px] rounded-2xl p-5 animate-sb-enter"
        >
          <h4 className="text-[15px] font-semibold text-[var(--sb-text)]">{title}</h4>
          {description && (
            <p className="text-[13px] text-[var(--sb-text-muted)] mt-2 leading-relaxed line-clamp-3">
              {description}
            </p>
          )}
          <div className="mt-5 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="h-9 px-4 rounded-xl glass-card glass-card-interactive text-xs font-medium text-[var(--sb-text)] transition-colors cursor-pointer"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              style={{
                background: tone === 'danger' ? 'var(--sb-danger)' : 'var(--sb-accent)',
              }}
              className="h-9 px-4 rounded-xl text-xs font-medium text-white hover:opacity-90 transition-opacity cursor-pointer"
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>,
      document.body
    );
  }

  // 桌面端：按钮旁轻量确认气泡（Popconfirm）
  return createPortal(
    <div
      ref={popRef}
      data-confirm-popover="true"
      role="dialog"
      aria-modal="false"
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: coords?.top ?? -9999,
        left: coords?.left ?? -9999,
        visibility: coords ? 'visible' : 'hidden',
        zIndex: 80,
      }}
      className="sb-float-surface w-[236px] rounded-xl p-3 animate-sb-enter"
    >
      <div className="text-xs font-semibold text-[var(--sb-text)] leading-snug">{title}</div>
      {description && (
        <p className="text-[11px] text-[var(--sb-text-muted)] mt-1 leading-relaxed line-clamp-2">
          {description}
        </p>
      )}
      <div className="mt-2.5 flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)] transition-colors cursor-pointer"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          style={{
            background: tone === 'danger' ? 'var(--sb-danger)' : 'var(--sb-accent)',
          }}
          className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-white hover:opacity-90 transition-opacity cursor-pointer"
        >
          {confirmLabel}
        </button>
      </div>
    </div>,
    document.body
  );
}
