'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import type { ModelProfile } from '@/hooks/useHarnessSession';

interface PatrolModelSelectProps {
  value: string;
  llmModels: ModelProfile[];
  onChange: (nextId: string) => void;
}

/** 自定义毛玻璃浮层模型下拉框（仅展示真实 LLM 模型，排除静态 Demo 引擎） */
export function PatrolModelSelect({
  value,
  llmModels,
  onChange,
}: PatrolModelSelectProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 200,
  });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const options = useMemo(
    () => [
      { id: '', label: '自动优选（首选可用模型）', sub: '' },
      ...llmModels.map((m) => ({
        id: m.id,
        label: m.label,
        sub: m.modelName !== m.label ? m.modelName : '',
      })),
    ],
    [llmModels]
  );

  const selected = options.find((o) => o.id === value) ?? options[0];

  const handleToggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const estHeight = Math.min(220, options.length * 36 + 12);
      const spaceBelow = window.innerHeight - rect.bottom;
      const top = spaceBelow < estHeight + 12 ? rect.top - estHeight - 4 : rect.bottom + 4;
      setPos({ top, left: rect.left, width: Math.max(rect.width, 200) });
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
        className="w-full min-h-[38px] sm:min-h-0 inline-flex items-center justify-between gap-2 rounded-xl hairline-input px-3 py-2 sm:py-1.5 text-[13px] sm:text-xs text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
      >
        <span className="truncate">{selected.label}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[var(--sb-text-subtle)] shrink-0 transition-transform duration-150 ${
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
            className="rounded-xl p-1 space-y-0.5 max-h-56 overflow-y-auto animate-sb-enter"
          >
            {options.map((opt) => {
              const active = opt.id === selected.id;
              return (
                <button
                  key={opt.id || '__auto__'}
                  type="button"
                  onClick={() => {
                    onChange(opt.id);
                    setOpen(false);
                  }}
                  style={active ? { background: 'var(--sb-pill-active-bg)' } : undefined}
                  className={`w-full flex items-center justify-between gap-2 px-3 sm:px-2.5 py-2.5 sm:py-1.5 rounded-lg text-left text-xs sm:text-[11px] transition cursor-pointer ${
                    active
                      ? 'text-[var(--sb-text)] font-medium'
                      : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate">{opt.label}</div>
                    {opt.sub && (
                      <div className="text-[10px] font-mono text-[var(--sb-text-subtle)] truncate">
                        {opt.sub}
                      </div>
                    )}
                  </div>
                  {active && <Check className="w-3.5 h-3.5 text-[var(--sb-accent)] shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
