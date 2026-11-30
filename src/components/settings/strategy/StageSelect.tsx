'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import type { SkuLifecycleStage } from '@/lib/harness/store';

export const STAGE_OPTIONS: Array<{
  value: SkuLifecycleStage;
  label: string;
  dotColor: string;
}> = [
  { value: 'launch', label: '新品推广', dotColor: '#60a5fa' },
  { value: 'growth', label: '成长爬坡', dotColor: '#a78bfa' },
  { value: 'mature', label: '成熟利润', dotColor: '#34d399' },
  { value: 'clearance', label: '尾货清仓', dotColor: '#fbbf24' },
];

interface StageSelectProps {
  value: SkuLifecycleStage;
  onChange: (next: SkuLifecycleStage) => void;
}

/** 自定义浮层阶段选择器（Portal 渲染，不被表格滚动容器裁切，替代原生 select） */
export function StageSelect({
  value,
  onChange,
}: StageSelectProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 108,
  });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const current = STAGE_OPTIONS.find((o) => o.value === value) ?? STAGE_OPTIONS[2];

  const handleToggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const spaceBelow = window.innerHeight - rect.bottom;
      const menuHeight = 128;
      const top = spaceBelow < menuHeight + 12 ? rect.top - menuHeight - 4 : rect.bottom + 4;
      setPos({ top, left: rect.left, width: Math.max(rect.width, 108) });
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScrollOrResize = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={handleToggle}
        className="w-full min-h-[36px] sm:min-h-0 inline-flex items-center justify-between gap-1.5 rounded-lg sm:rounded-md hairline-input px-2.5 sm:px-2 py-1.5 sm:py-1 text-xs sm:text-[10.5px] text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5 truncate">
          <span
            className="w-2 h-2 sm:w-1.5 sm:h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: current.dotColor }}
          />
          <span className="truncate">{current.label}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 sm:w-3 sm:h-3 text-[var(--sb-text-subtle)] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              width: pos.width,
              zIndex: 9999,
              background: 'var(--sb-bg)',
              border: '0.5px solid var(--sb-panel-border)',
              boxShadow: '0 10px 28px -6px rgba(0, 0, 0, 0.45)',
            }}
            className="rounded-xl p-1 space-y-0.5 animate-sb-enter"
          >
            {STAGE_OPTIONS.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  style={active ? { background: 'var(--sb-pill-active-bg)' } : undefined}
                  className={`w-full flex items-center justify-between gap-1.5 px-2.5 sm:px-2 py-2.5 sm:py-1.5 rounded-lg text-xs sm:text-[11px] transition cursor-pointer ${
                    active
                      ? 'text-[var(--sb-text)] font-medium'
                      : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: opt.dotColor }}
                    />
                    <span>{opt.label}</span>
                  </span>
                  {active && <Check className="w-3 h-3 text-[var(--sb-accent)] shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
