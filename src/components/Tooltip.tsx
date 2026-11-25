'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * 轻量悬浮提示（Portal 挂载，防 overflow 裁剪，自动贴边防溢出）：
 * - 仅在支持真实鼠标悬停的指针（pointerType === 'mouse'）或键盘 :focus-visible 时显示；
 * - 触屏点击/移动端模拟点击绝不残留粘滞 Tooltip；
 * - 按实际渲染宽度自动左右钳制，确保永不超出视口左右边界。
 */
export function Tooltip({
  content,
  side = 'top',
  children,
}: {
  content: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  children: React.ReactElement;
}) {
  const triggerRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const canHoverPointer = (e?: React.PointerEvent) => {
    if (e && e.pointerType && e.pointerType !== 'mouse') return false;
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  };

  const updatePosition = () => {
    const triggerEl = triggerRef.current;
    const tipEl = tipRef.current;
    if (!triggerEl) return;

    const rect = triggerEl.getBoundingClientRect();
    const tipW = tipEl?.offsetWidth ?? 120;
    const tipH = tipEl?.offsetHeight ?? 28;
    const gap = 7;
    const pad = 8;

    let actualSide = side;
    if (actualSide === 'top' && rect.top < tipH + gap + pad) actualSide = 'bottom';
    if (actualSide === 'bottom' && window.innerHeight - rect.bottom < tipH + gap + pad) {
      actualSide = 'top';
    }
    if (actualSide === 'left' && rect.left < tipW + gap + pad) actualSide = 'right';
    if (actualSide === 'right' && window.innerWidth - rect.right < tipW + gap + pad) {
      actualSide = 'left';
    }

    let top = 0;
    let left = 0;
    if (actualSide === 'top') {
      top = rect.top - tipH - gap;
      left = rect.left + rect.width / 2 - tipW / 2;
    } else if (actualSide === 'bottom') {
      top = rect.bottom + gap;
      left = rect.left + rect.width / 2 - tipW / 2;
    } else if (actualSide === 'left') {
      top = rect.top + rect.height / 2 - tipH / 2;
      left = rect.left - tipW - gap;
    } else {
      top = rect.top + rect.height / 2 - tipH / 2;
      left = rect.right + gap;
    }

    // 严格钳制在视口内，防止贴边截断
    left = Math.max(pad, Math.min(window.innerWidth - tipW - pad, left));
    top = Math.max(pad, Math.min(window.innerHeight - tipH - pad, top));
    setCoords({ top, left });
  };

  useLayoutEffect(() => {
    if (!visible) return;
    updatePosition();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, content, side]);

  useEffect(() => {
    if (!visible) return;
    const hide = () => setVisible(false);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [visible]);

  return (
    <>
      <span
        ref={triggerRef}
        className="inline-flex shrink-0"
        onPointerEnter={(e) => {
          if (!canHoverPointer(e)) return;
          setVisible(true);
        }}
        onPointerLeave={() => setVisible(false)}
        onPointerDown={() => setVisible(false)}
        onClick={() => setVisible(false)}
        onFocus={(e) => {
          // 仅键盘 Tab 聚焦（:focus-visible）时显示，避免点击/触屏聚焦导致 Tooltip 粘滞
          if ((e.target as HTMLElement)?.matches?.(':focus-visible')) {
            setVisible(true);
          }
        }}
        onBlur={() => setVisible(false)}
      >
        {children}
      </span>

      {visible &&
        content &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tipRef}
            role="tooltip"
            style={{
              position: 'fixed',
              top: coords?.top ?? -9999,
              left: coords?.left ?? -9999,
              visibility: coords ? 'visible' : 'hidden',
              background: 'var(--sb-bg)',
              color: 'var(--sb-text)',
              border: '0.5px solid var(--sb-panel-border)',
              boxShadow: '0 8px 24px -6px rgba(0, 0, 0, 0.35)',
              zIndex: 9999,
            }}
            className="pointer-events-none px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap"
          >
            {content}
          </div>,
          document.body
        )}
    </>
  );
}
