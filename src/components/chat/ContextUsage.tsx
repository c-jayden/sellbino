'use client';

import { useState } from 'react';
import type { HarnessMessage } from '@/lib/harness/protocol';
import { Gauge, Minimize2 } from 'lucide-react';
import { Button } from '../ui/button';
import { InputGroupButton } from '../ui/input-group';
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from '../ui/popover';
import { Progress, ProgressLabel, ProgressValue } from '../ui/progress';
import { Spinner } from '../ui/spinner';

interface ContextUsageProps {
  contextTokens: number;
  contextWindow: number;
  runUsage?: HarnessMessage['runUsage'];
  budget: number;
  canCompact: boolean;
  isCompacting: boolean;
  onCompact: () => void;
}

/** shadcn AI Elements / Context，点击展开以兼容触屏和压缩操作。 */
export function ContextUsage({
  contextTokens, contextWindow, runUsage, budget, canCompact, isCompacting, onCompact,
}: ContextUsageProps) {
  const pct = Math.min(100, Math.round(contextTokens / contextWindow * 100));
  const label = pct === 0 && contextTokens > 0 ? '<1%' : `${pct}%`;
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<InputGroupButton size="sm" className="shrink-0 px-2 text-muted-foreground max-sm:min-h-11" />}
        aria-label={`预计对话上下文占用 ${label}`}
      >
        {isCompacting ? <Spinner /> : <Gauge data-icon="inline-start" aria-hidden />}
        <span className="tabular-nums">
          <span className="hidden @min-[420px]/composer:inline">上下文 </span>{label}
        </span>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-72 max-w-[calc(100vw-2rem)] gap-3 p-4">
        <PopoverTitle>对话上下文（估算）</PopoverTitle>
        <Progress value={pct}>
          <ProgressLabel>
            {contextTokens.toLocaleString()} / {contextWindow.toLocaleString()} Tokens
          </ProgressLabel>
          <ProgressValue>{() => label}</ProgressValue>
        </Progress>
        <div className="flex flex-wrap justify-between gap-1 text-[13px]">
          <span className="text-muted-foreground">{runUsage ? '本轮已用' : '单轮预算'}</span>
          <span className="font-medium tabular-nums">
            {runUsage && `${runUsage.used.toLocaleString()} / `}
            {(runUsage?.budget ?? budget).toLocaleString()} Tokens
          </span>
        </div>
        <PopoverDescription>
          {isCompacting ? '正在优化上下文…' : '按保留的对话和工具结果估算。自动精简可腾出窗口空间，已用额度不变。'}
        </PopoverDescription>
        {canCompact && (
          <Button
            type="button" size="sm" variant="secondary"
            onClick={() => { setOpen(false); onCompact(); }}
          >
            <Minimize2 data-icon="inline-start" />优化上下文
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
