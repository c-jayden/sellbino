'use client';

import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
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
  id: string;
  value: SkuLifecycleStage;
  onChange: (next: SkuLifecycleStage) => void;
}

export function StageSelect({ id, value, onChange }: StageSelectProps) {
  return (
    <Select
      items={STAGE_OPTIONS}
      value={value}
      onValueChange={(next) => { if (next) onChange(next); }}
    >
      <SelectTrigger id={id} aria-label="生命周期" className="w-full min-w-0 gap-0 px-1.5">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          {STAGE_OPTIONS.map((stage) => (
            <SelectItem key={stage.value} value={stage.value} className="max-sm:min-h-11">
              <span aria-hidden className="size-2 self-center rounded-full" style={{ backgroundColor: stage.dotColor }} />
              {stage.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
