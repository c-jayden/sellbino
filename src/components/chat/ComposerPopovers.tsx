'use client';

import { ChevronDown, CornerDownRight, Cpu, SlidersHorizontal, X } from 'lucide-react';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/harness/protocol';
import type { ModelProfile } from '@/hooks/useHarnessSession';
import { Tooltip } from '../Tooltip';
import { Button } from '../ui/button';
import { Command, CommandGroup, CommandItem, CommandList, CommandShortcut } from '../ui/command';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Popover, PopoverContent } from '../ui/popover';
import { InputGroupButton } from '../ui/input-group';
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemTitle } from '../ui/item';
import { Kbd, KbdGroup } from '../ui/kbd';
import type { SlashCommandItem } from './slash-commands';

interface QueuedPromptsBarProps {
  queuedPrompts: string[];
  onSteerQueued?: (index: number) => void;
  onRemoveQueued: (index: number) => void;
}

export function QueuedPromptsBar({ queuedPrompts, onSteerQueued, onRemoveQueued }: QueuedPromptsBarProps) {
  if (!queuedPrompts.length) return null;

  return (
    <ItemGroup aria-live="polite" className="mb-2 max-h-[18dvh] overflow-y-auto">
      {queuedPrompts.map((q, idx) => (
        <Item key={`${idx}-${q}`} variant="muted" size="xs" className="flex-nowrap py-1">
          <ItemMedia variant="icon"><CornerDownRight /></ItemMedia>
          <ItemContent>
            <ItemTitle className="max-w-full">
              <span className="shrink-0 text-xs text-muted-foreground">
                {onSteerQueued ? '待发送' : '审批后发送'} {idx + 1}
              </span>
              <span className="truncate">{q}</span>
            </ItemTitle>
          </ItemContent>
          <ItemActions>
            {onSteerQueued && (
              <Tooltip content="停止当前生成，合并未完成的问题后立即处理">
                <Button type="button" size="xs" variant="ghost" onClick={() => onSteerQueued(idx)}>立即补充</Button>
              </Tooltip>
            )}
            <Tooltip content="移出队列">
              <Button type="button" size="icon-sm" variant="ghost" aria-label="移出队列" onClick={() => onRemoveQueued(idx)}>
                <X />
              </Button>
            </Tooltip>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
}

interface SlashCommandMenuProps {
  anchor: React.RefObject<HTMLDivElement | null>;
  commands: SlashCommandItem[];
  selectedIdx: number;
  onHoverIdx: (idx: number) => void;
  onSelectCommand: (item: SlashCommandItem) => void;
}

// 输入焦点留在多行编辑框，命令列表复用 cmdk 的选中、指针和滚动行为。
export function SlashCommandMenu({
  anchor, commands, selectedIdx, onHoverIdx, onSelectCommand,
}: SlashCommandMenuProps) {
  return (
    <Popover open>
      <PopoverContent
        anchor={anchor}
        side="top"
        sideOffset={8}
        initialFocus={false}
        finalFocus={false}
        className="w-(--anchor-width) max-w-[calc(100vw-2rem)] p-0"
      >
        <Command
          id="slash-commands"
          label="快捷指令"
          shouldFilter={false}
          value={commands[selectedIdx]?.command ?? ''}
          onValueChange={(value) => {
            const index = commands.findIndex((item) => item.command === value);
            if (index >= 0) onHoverIdx(index);
          }}
          onMouseDown={(e) => e.preventDefault()}
          className="h-auto"
        >
          <div className="flex items-center justify-between px-3 py-1.5 text-xs text-muted-foreground">
            快捷指令
            <KbdGroup className="hidden sm:inline-flex">
              <Kbd>↑↓</Kbd> 选择 <Kbd>Enter</Kbd> 执行 <Kbd>Esc</Kbd> 关闭
            </KbdGroup>
          </div>
          <CommandList className="max-h-[min(18rem,calc(var(--available-height)-3rem))]">
            <CommandGroup>
              {commands.map((item) => (
                <CommandItem key={item.command} value={item.command} onSelect={() => onSelectCommand(item)} className="min-h-12 px-2.5 py-2 data-selected:bg-selected data-selected:text-ink">
                  {item.icon}
                  <div className="min-w-0">
                    <div className="truncate font-medium">{item.label}</div>
                    <div className="text-xs leading-relaxed text-muted-foreground">{item.desc}</div>
                  </div>
                  <CommandShortcut className="hidden font-mono min-[480px]:inline">{item.command}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

interface ModelPickerPopoverProps {
  models: ModelProfile[];
  activeModel: ModelProfile;
  canOpenSettings: boolean;
  onSelectModel: (modelId: string) => void;
  onOpenSettings: () => void;
}

/** https://ui.shadcn.com/docs/ai-elements/base/model-selector */
export function ModelPickerPopover({
  models, activeModel, canOpenSettings, onSelectModel, onOpenSettings,
}: ModelPickerPopoverProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<InputGroupButton size="sm" className="min-w-0 max-w-[50%] shrink px-2 max-sm:min-h-11" />}>
        <Cpu aria-hidden data-icon="inline-start" className="hidden @min-[420px]/composer:block" />
        <span className="truncate">{activeModel.label || activeModel.modelName}</span>
        <ChevronDown data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        <DropdownMenuRadioGroup value={activeModel.id} onValueChange={onSelectModel}>
          <DropdownMenuGroup>
            <DropdownMenuLabel>选择模型</DropdownMenuLabel>
            {models.map((m) => (
              <DropdownMenuRadioItem key={m.id} value={m.id} closeOnClick className="min-h-9 max-sm:min-h-11">
                <span className="truncate">{m.label || m.modelName}</span>
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  窗口 {((m.contextWindow ?? DEFAULT_CONTEXT_WINDOW) / 1000).toLocaleString()}k
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
        {canOpenSettings && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={onOpenSettings}>
                <SlidersHorizontal />管理模型列表
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
