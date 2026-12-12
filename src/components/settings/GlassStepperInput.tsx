'use client';

import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '../ui/input-group';

interface GlassStepperInputProps {
  id: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit: (next: number) => void;
}

/** 极简数字步进器（带最小/最大边界钳制与即时 Tooltip） */
export function GlassStepperInput({
  id,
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
    <InputGroup className="h-11 sm:h-10">
      <InputGroupAddon align="inline-start">
        <InputGroupButton size="icon-xs" className="size-11 sm:size-8" aria-label="减少" disabled={value <= min} onClick={() => commit(String(value - step))}>
          <Minus />
        </InputGroupButton>
      </InputGroupAddon>
      <InputGroupInput
        id={id}
        inputMode="numeric"
        value={displayValue}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ''))}
        onBlur={() => commit(displayValue)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        className="h-full min-w-0 px-0 text-center tabular-nums"
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton size="icon-xs" className="size-11 sm:size-8" aria-label="增加" disabled={value >= max} onClick={() => commit(String(value + step))}>
          <Plus />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
