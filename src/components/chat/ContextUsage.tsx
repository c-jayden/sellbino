'use client';

import { useState } from 'react';
import { Minimize2 } from 'lucide-react';
import { Button } from '../ui/button';
import { InputGroupButton } from '../ui/input-group';
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from '../ui/popover';
import { Progress, ProgressLabel, ProgressValue } from '../ui/progress';
import { Spinner } from '../ui/spinner';

interface ContextUsageProps {
  used: number;
  budget: number;
  pct: number;
  canCompact: boolean;
  isCompacting: boolean;
  onCompact: () => void;
}

/** shadcn AI Elements / Context，点击展开以兼容触屏和压缩操作。 */
export function ContextUsage({ used, budget, pct, canCompact, isCompacting, onCompact }: ContextUsageProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<InputGroupButton className="max-sm:min-h-10" />}
        aria-label={`上下文 Token 占用 ${pct}%`}
      >
        {isCompacting && <Spinner />}
        <span className="tabular-nums">上下文 {pct}%</span>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-64 gap-3">
        <PopoverTitle>上下文用量</PopoverTitle>
        <Progress value={pct}>
          <ProgressLabel>
            {used.toLocaleString()} / {budget.toLocaleString()} Tokens
          </ProgressLabel>
          <ProgressValue />
        </Progress>
        {canCompact ? (
          <Button
            type="button" size="sm" variant="secondary"
            onClick={() => { setOpen(false); onCompact(); }}
          >
            <Minimize2 data-icon="inline-start" />优化上下文
          </Button>
        ) : (
          <PopoverDescription>
            {isCompacting ? '正在优化上下文…' : '占用达到 50% 后，可在会话空闲时压缩较长的历史消息。'}
          </PopoverDescription>
        )}
      </PopoverContent>
    </Popover>
  );
}
