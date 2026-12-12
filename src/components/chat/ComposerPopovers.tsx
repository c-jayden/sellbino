'use client';

import { ChevronDown, CornerDownRight, SlidersHorizontal, X } from 'lucide-react';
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
                <Button type="button" size="xs" variant="ghost" onClick={() => onSteerQueued(idx)}>合并引导</Button>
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
  commands: SlashCommandItem[];
  selectedIdx: number;
  onHoverIdx: (idx: number) => void;
  onSelectCommand: (item: SlashCommandItem) => void;
}

// 输入焦点留在多行编辑框，命令列表复用 cmdk 的选中、指针和滚动行为。
export function SlashCommandMenu({
  commands, selectedIdx, onHoverIdx, onSelectCommand,
}: SlashCommandMenuProps) {
  return (
    <Command
      label="快捷指令"
      shouldFilter={false}
      value={commands[selectedIdx]?.command ?? ''}
      onValueChange={(value) => {
        const index = commands.findIndex((item) => item.command === value);
        if (index >= 0) onHoverIdx(index);
      }}
      onMouseDown={(e) => e.preventDefault()}
      className="absolute inset-x-0 bottom-full mb-2 h-auto border shadow-md"
    >
      <div className="flex items-center justify-between px-3 py-1.5 text-xs text-muted-foreground">
        快捷指令
        <KbdGroup className="hidden sm:inline-flex">
          <Kbd>↑↓</Kbd> 选择 <Kbd>Enter</Kbd> 执行 <Kbd>Esc</Kbd> 关闭
        </KbdGroup>
      </div>
      <CommandList className="max-h-[min(18rem,42dvh)]">
        <CommandGroup>
          {commands.map((item) => (
            <CommandItem key={item.command} value={item.command} onSelect={() => onSelectCommand(item)}>
              {item.icon}
              <div className="min-w-0">
                <div className="truncate">{item.label}</div>
                <div className="truncate text-xs text-muted-foreground">{item.desc}</div>
              </div>
              <CommandShortcut>{item.command}</CommandShortcut>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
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
      <DropdownMenuTrigger render={<InputGroupButton size="sm" className="min-w-0 max-w-[50%] max-sm:min-h-10" />}>
        <span className="truncate">{activeModel.label || activeModel.modelName}</span>
        <ChevronDown data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        <DropdownMenuRadioGroup value={activeModel.id} onValueChange={onSelectModel}>
          <DropdownMenuGroup>
            <DropdownMenuLabel>选择模型</DropdownMenuLabel>
            {models.map((m) => (
              <DropdownMenuRadioItem key={m.id} value={m.id} closeOnClick>
                <span className="truncate">{m.label || m.modelName}</span>
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {Math.round(m.tokenBudget / 1000)}k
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
