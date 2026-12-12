'use client';

import { ArrowRight, ChevronDown, ChevronRight, ClipboardCheck, History } from 'lucide-react';
import type { HarnessSessionRecord } from '@/hooks/useHarnessSession';
import { Button } from '../ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';
import { Separator } from '../ui/separator';
import type { QuickPromptItem } from './slash-commands';

interface ChatWelcomeScreenProps {
  quickPrompts: QuickPromptItem[];
  sessions: HarnessSessionRecord[];
  onOpenSession: (id: string) => void;
  onSelectPrompt: (prompt: string) => void;
}

export function ChatWelcomeScreen({
  quickPrompts,
  sessions,
  onOpenSession,
  onSelectPrompt,
}: ChatWelcomeScreenProps) {
  const [primary, ...shortcuts] = quickPrompts;
  const demos = shortcuts.filter((item) => item.technical);
  const pending = sessions.filter((s) => s.pendingApprovalBatch?.approvals.length);
  const patrol = sessions.find((s) => s.id.startsWith('patrol-') && !s.pendingApprovalBatch);
  const recent = patrol ? [...pending, patrol] : pending;

  function renderShortcut({ label, desc, prompt, icon: Icon }: QuickPromptItem) {
    return (
      <Button
        key={label}
        type="button"
        onClick={() => onSelectPrompt(prompt)}
        variant="ghost"
        className="grid h-auto w-full grid-cols-[20px_minmax(0,1fr)_16px] items-center justify-start gap-x-3 gap-y-1 px-2 py-3 text-left whitespace-normal @min-[540px]:grid-cols-[20px_116px_minmax(0,1fr)_16px]"
      >
        <Icon data-icon="inline-start" aria-hidden />
        <span>{label}</span>
        <span className="col-start-2 text-[13px] leading-5 font-normal text-muted-foreground @min-[540px]:col-start-3">{desc}</span>
        <ChevronRight data-icon="inline-end" aria-hidden className="col-start-3 row-start-1 row-span-2 @min-[540px]:col-start-4 @min-[540px]:row-span-1" />
      </Button>
    );
  }

  return (
    <div className="@container w-full max-w-2xl mx-auto my-auto shrink-0 animate-sb-enter">
      {recent.length > 0 && (
        <div className="mb-6 border-b border-[var(--sb-divider)] pb-3">
          {recent.map((s) => {
            const count = s.pendingApprovalBatch?.approvals.length ?? 0;
            const Icon = count ? ClipboardCheck : History;
            const date = new Date(s.messages[0]?.createdAt ?? s.updatedAt);
            return (
              <Button
                key={s.id}
                type="button"
                onClick={() => onOpenSession(s.id)}
                variant="ghost"
                className="min-h-11 w-full justify-start gap-2 px-2"
              >
                <Icon aria-hidden data-icon="inline-start" />
                <span className={count ? 'text-warning shrink-0' : 'shrink-0'}>
                  {count ? `${count} 项待审批` : '最近巡检'}
                </span>
                <span className="truncate text-muted-foreground">{s.title.replace(/^🛰️\s*/, '')}</span>
                <time className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                  {date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </time>
                <ChevronRight aria-hidden data-icon="inline-end" />
              </Button>
            );
          })}
        </div>
      )}
      <div className="flex flex-col @min-[475px]:flex-row @min-[475px]:items-center justify-between gap-4 mb-6 px-2">
        <div>
          <h2 className="text-[23px] @min-[540px]:text-[28px] leading-tight font-semibold">店铺早检</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">{primary.desc}</p>
        </div>
        <Button
          type="button"
          onClick={() => onSelectPrompt(primary.prompt)}
          size="lg"
          className="min-h-11 min-w-36"
        >
          {primary.label}
          <ArrowRight aria-hidden data-icon="inline-end" />
        </Button>
      </div>
      <Separator />
      <div className="divide-y py-1">
        {shortcuts.filter((item) => !item.technical).map((item) => (
          <div key={item.label} className="py-1">{renderShortcut(item)}</div>
        ))}
      </div>
      <Separator />
      {/* 折叠区只占标题高度，避免展开时整个工作台上移。外层滚动区容纳额外内容。 */}
      {demos.length > 0 && (
        <Collapsible className="mt-2 h-11">
          <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" className="group min-h-11 w-full justify-start" />}>
            技术演示
            <ChevronDown data-icon="inline-end" aria-hidden className="group-aria-expanded:rotate-180" />
            <span className="ml-auto text-xs font-normal text-muted-foreground">模拟数据 · 不修改真实店铺</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="pb-4">{demos.map(renderShortcut)}</CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}
