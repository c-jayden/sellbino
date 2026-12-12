'use client';

import { ArrowRight, ChevronDown, ChevronRight, ClipboardCheck, History, FlaskConical } from 'lucide-react';
import type { HarnessSessionRecord } from '@/hooks/useHarnessSession';
import { Button } from '../ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu';
import { Tooltip } from '../Tooltip';
import { ParcelScan } from './ParcelScan';
import { sessionDisplayTitle, type QuickPromptItem } from './slash-commands';

interface ChatWelcomeScreenProps {
  primary: QuickPromptItem;
  sessions: HarnessSessionRecord[];
  onOpenSession: (id: string) => void;
  onSelectPrompt: (prompt: string) => void;
}

export function ChatWelcomeScreen({
  primary,
  sessions,
  onOpenSession,
  onSelectPrompt,
}: ChatWelcomeScreenProps) {
  const pending = sessions.filter((s) => s.pendingApprovalBatch?.approvals.length);
  const patrol = sessions.find((s) => s.id.startsWith('patrol-') && !s.pendingApprovalBatch);
  const recent = patrol ? [...pending, patrol] : pending;

  return (
    <>
      {recent.length > 0 && (
        <div className="mb-4 flex max-h-[min(30svh,14rem)] flex-col gap-1 overflow-y-auto border-b p-1 pb-3">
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
                className="min-h-11 w-full justify-start gap-2 px-3"
              >
                <Icon aria-hidden data-icon="inline-start" />
                <span className={count ? 'text-warning shrink-0' : 'shrink-0'}>
                  {count ? `${count} 项待审批` : '最近巡检'}
                </span>
                <span className="truncate text-muted-foreground">{sessionDisplayTitle(s).replace(/^🛰️\s*/, '')}</span>
                <time className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                  {date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </time>
                <ChevronRight aria-hidden data-icon="inline-end" />
              </Button>
            );
          })}
        </div>
      )}
      <div className="relative mb-6 flex min-h-44 items-center @min-[550px]:min-h-56 [@media(max-height:500px)]:mb-2 [@media(max-height:500px)]:min-h-0">
        <div className="relative z-1 max-w-[61%] py-2">
          <h2 className="text-[30px] leading-tight font-semibold @min-[550px]:text-4xl @min-[680px]:text-[40px]">店铺早检</h2>
          <p className="mt-3 text-sm leading-relaxed break-keep text-muted-foreground @min-[550px]:text-base">
            {primary.desc}
          </p>
          <Button
            type="button"
            onClick={() => onSelectPrompt(primary.prompt)}
            size="lg"
            aria-label={primary.label}
            className="mt-5 min-h-11 gap-3 px-5 @min-[550px]:mt-6 [@media(max-height:500px)]:mt-3"
          >
            开始早检
            <ArrowRight aria-hidden data-icon="inline-end" className="motion-safe:transition-transform motion-safe:group-hover/button:translate-x-0.5" />
          </Button>
        </div>
        <ParcelScan />
      </div>
    </>
  );
}

export function ChatShortcuts({ shortcuts, onSelectPrompt }: {
  shortcuts: QuickPromptItem[];
  onSelectPrompt: (prompt: string) => void;
}) {
  const demos = shortcuts.filter((item) => item.technical);

  return (
    <div className="mt-4 grid grid-cols-2 gap-2 @min-[550px]:flex @min-[550px]:flex-wrap @min-[550px]:items-center">
      {shortcuts.filter((item) => !item.technical).map(({ label, desc, prompt, icon: Icon }) => (
        <Tooltip key={label} content={desc} side="bottom">
          <Button
            variant="ghost"
            onClick={() => onSelectPrompt(prompt)}
            className="min-h-11 justify-start gap-2 bg-muted px-3 text-[13px] last:odd:col-span-2 @min-[550px]:min-h-9 @min-[550px]:px-2 @min-[620px]:px-3.5"
          >
            <Icon data-icon="inline-start" aria-hidden className="text-ink" />
            {label}
            <span className="ml-auto hidden text-xs font-normal text-muted-foreground @max-[550px]:group-[:last-child:nth-child(odd)]/button:inline">{desc}</span>
          </Button>
        </Tooltip>
      ))}
      {demos.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="navigation" className="min-h-11 justify-start gap-2 px-3 text-[13px] @min-[550px]:ml-auto @min-[550px]:min-h-9" />}
          >
            <FlaskConical data-icon="inline-start" />
            技术演示
            <ChevronDown data-icon="inline-end" className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-w-[calc(100vw-2rem)]">
            {demos.map(({ label, desc, prompt, icon: Icon }) => (
              <DropdownMenuItem key={label} onClick={() => onSelectPrompt(prompt)} className="gap-3 p-3">
                <Icon />
                <span className="flex flex-col gap-1">
                  <span className="text-sm font-medium">{label}</span>
                  <span className="text-xs text-muted-foreground">{desc}</span>
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
