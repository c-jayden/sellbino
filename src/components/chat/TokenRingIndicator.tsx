'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Minimize2 } from 'lucide-react';
import { Tooltip } from '../Tooltip';

interface TokenRingIndicatorProps {
  used: number;
  budget: number;
  pct: number;
  canCompact: boolean;
  isCompacting: boolean;
  onCompact: () => void;
}

/**
 * 极简 16px SVG 圆环 Token 水位计：
 * - 桌面端：悬停 Tooltip 查看用量，超 50% 点击一键优化上下文；
 * - 移动端 / 触屏：点击弹出防越界轻量浮层查看精确 Token 占用，并在达阈值时提供「一键优化上下文」按钮。
 */
export function TokenRingIndicator({
  used,
  budget,
  pct,
  canCompact,
  isCompacting,
  onCompact,
}: TokenRingIndicatorProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const isTouchOnly = () => {
    if (typeof window === 'undefined') return false;
    return !window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  };

  useLayoutEffect(() => {
    if (!popoverOpen || !btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    const popW = popRef.current?.offsetWidth ?? 216;
    const popH = popRef.current?.offsetHeight ?? 92;
    const pad = 10;
    const left = Math.max(pad, Math.min(window.innerWidth - popW - pad, rect.right - popW));
    const top = Math.max(pad, rect.top - popH - 8);
    setCoords({ top, left });
  }, [popoverOpen, used, budget, pct, canCompact, isCompacting]);

  useEffect(() => {
    if (!popoverOpen) return;
    const onDocDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (btnRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setPopoverOpen(false);
    };
    const onResize = () => setPopoverOpen(false);
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('touchstart', onDocDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('touchstart', onDocDown);
      window.removeEventListener('resize', onResize);
    };
  }, [popoverOpen]);

  const r = 6;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - pct / 100);
  const strokeColor =
    pct > 80 ? 'var(--sb-danger)' : pct >= 50 ? 'var(--sb-warn)' : 'var(--sb-accent)';

  const tooltipContent = isCompacting
    ? '正在优化上下文...'
    : `${used.toLocaleString()} / ${budget.toLocaleString()} Tokens (${pct}%) · ${
        canCompact ? '点击优化上下文' : '超 50% 后可点击优化'
      }`;

  return (
    <>
      <Tooltip content={tooltipContent} side="top">
        <button
          ref={btnRef}
          type="button"
          aria-label="上下文 Token 占用"
          onClick={() => {
            if (isTouchOnly()) {
              setPopoverOpen((v) => !v);
              return;
            }
            if (canCompact) onCompact();
          }}
          className={`p-1 rounded-lg transition flex items-center ${
            canCompact ? 'hover:bg-slate-400/15 cursor-pointer' : 'cursor-pointer sm:cursor-default'
          }`}
        >
          {isCompacting ? (
            <Loader2 className="w-4 h-4 animate-spin text-[var(--sb-accent)]" />
          ) : (
            <svg width="16" height="16" viewBox="0 0 16 16" className="-rotate-90">
              <circle
                cx="8"
                cy="8"
                r={r}
                fill="none"
                stroke="currentColor"
                strokeOpacity="0.16"
                strokeWidth="2"
              />
              <circle
                cx="8"
                cy="8"
                r={r}
                fill="none"
                stroke={strokeColor}
                strokeWidth="2"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                style={{ transition: 'stroke-dashoffset 0.35s ease, stroke 0.25s ease' }}
              />
            </svg>
          )}
        </button>
      </Tooltip>

      {popoverOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popRef}
            style={{
              position: 'fixed',
              top: coords?.top ?? -9999,
              left: coords?.left ?? -9999,
              visibility: coords ? 'visible' : 'hidden',
              width: 216,
              zIndex: 60,
            }}
            className="sb-float-surface rounded-xl p-3 space-y-2 animate-sb-enter"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--sb-text)]">上下文占用</span>
              <span className="font-mono tabular-nums text-[var(--sb-text-muted)]">{pct}%</span>
            </div>
            <div className="h-1.5 rounded-full overflow-hidden bg-[var(--sb-pill-bg)]">
              <div
                style={{
                  transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})`,
                  background: strokeColor,
                }}
                className="h-full w-full rounded-full origin-left transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
              />
            </div>
            <div className="text-[11px] font-mono tabular-nums text-[var(--sb-text-subtle)]">
              {used.toLocaleString()} / {budget.toLocaleString()} Tokens
            </div>
            {canCompact ? (
              <button
                type="button"
                disabled={isCompacting}
                onClick={() => {
                  setPopoverOpen(false);
                  onCompact();
                }}
                style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11px] font-medium hover:opacity-85 transition cursor-pointer disabled:opacity-50"
              >
                <Minimize2 className="w-3 h-3" />
                <span>{isCompacting ? '正在优化上下文...' : '一键优化上下文'}</span>
              </button>
            ) : (
              <p className="text-[10px] text-[var(--sb-text-subtle)] leading-snug">
                {isCompacting ? '正在优化上下文...' : '占用超 50% 后可点击压缩优化'}
              </p>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
