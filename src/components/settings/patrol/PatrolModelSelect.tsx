'use client';

import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { ModelProfile } from '@/hooks/useHarnessSession';

interface PatrolModelSelectProps {
  value: string;
  llmModels: ModelProfile[];
  onChange: (nextId: string) => void;
}

export function PatrolModelSelect({ value, llmModels, onChange }: PatrolModelSelectProps) {
  const options = [
    { value: '', label: '自动优选（首选可用模型）', sub: '' },
    ...llmModels.map((m) => ({
      value: m.id,
      label: m.label || m.modelName,
      sub: m.label && m.modelName !== m.label ? m.modelName : '',
    })),
  ];

  return (
    <Select items={options} value={value} onValueChange={(next) => onChange(next ?? '')}>
      <SelectTrigger id="patrol-model" className="w-full">
        <SelectValue className="min-w-0 truncate" />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              <span className="flex min-w-0 flex-col">
                {option.label}
                {option.sub && <span className="text-xs text-muted-foreground">{option.sub}</span>}
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
