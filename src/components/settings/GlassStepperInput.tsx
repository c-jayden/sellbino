'use client';

import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Tooltip } from '../Tooltip';

interface GlassStepperInputProps {
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit: (next: number) => void;
}

/** 极简数字步进器（带最小/最大边界钳制与即时 Tooltip） */
export function GlassStepperInput({
  value,
  min,
  max,
  step,
  onCommit,
}: GlassStepperInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const displayValue = draft ?? String(value);

  const commit = (raw: string) => {
    const parsed = Number(raw);
    setDraft(null);
    if (!Number.isFinite(parsed)) {
      return;
    }
    const clamped = Math.min(max, Math.max(min, Math.round(parsed)));
    if (clamped !== value) onCommit(clamped);
  };

  return (
    <div className="inline-flex w-full items-center rounded-xl hairline-input px-1 py-0.5 sm:py-1">
      <Tooltip content="减少">
        <button
          type="button"
          onClick={() => commit(String(value - step))}
          aria-label="减少"
          className="w-9 h-9 sm:w-7 sm:h-7 rounded-lg inline-flex items-center justify-center text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer shrink-0"
        >
          <Minus className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
        </button>
      </Tooltip>
      <input
        type="text"
        inputMode="numeric"
        value={displayValue}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ''))}
        onBlur={() => commit(displayValue)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        className="w-full bg-transparent text-center font-mono text-[13px] sm:text-xs text-[var(--sb-text)] focus:outline-none"
      />
      <Tooltip content="增加">
        <button
          type="button"
          onClick={() => commit(String(value + step))}
          aria-label="增加"
          className="w-9 h-9 sm:w-7 sm:h-7 rounded-lg inline-flex items-center justify-center text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer shrink-0"
        >
          <Plus className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
        </button>
      </Tooltip>
    </div>
  );
}
