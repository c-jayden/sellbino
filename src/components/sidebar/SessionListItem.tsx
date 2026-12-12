'use client';

import { useState } from 'react';
import { Copy, MessageSquare, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip } from '../Tooltip';

interface SessionListItemProps {
  title: string;
  active: boolean;
  pendingCount: number;
  isRunning: boolean;
  isUnread: boolean;
  mobile: boolean;
  onSelect: () => void;
  onRename: (title: string) => void;
  onDuplicate: () => void;
  onRequestDelete: () => void;
}

export function SessionListItem({
  title,
  active,
  pendingCount,
  isRunning,
  isUnread,
  mobile,
  onSelect,
  onRename,
  onDuplicate,
  onRequestDelete,
}: SessionListItemProps) {
  const [draft, setDraft] = useState<string | null>(null);

  if (draft !== null) {
    return (
      <Input
        autoFocus
        aria-label="会话名称"
        className="h-11 shrink-0 md:h-10"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft.trim() && draft.trim() !== title) onRename(draft.trim());
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            event.stopPropagation();
            setDraft(null);
          }
        }}
      />
    );
  }

  const Item = mobile ? ContextMenuItem : DropdownMenuItem;
  const actions = (
    <>
      <Item className="min-h-11 cursor-pointer md:min-h-8" onClick={() => setDraft(title)}>
        <Pencil /> 重命名
      </Item>
      <Item className="min-h-11 cursor-pointer md:min-h-8" onClick={onDuplicate}>
        <Copy /> 复制副本
      </Item>
      <Item className="min-h-11 cursor-pointer md:min-h-8" variant="destructive" onClick={onRequestDelete}>
        <Trash2 /> 删除会话
      </Item>
    </>
  );

  const row = (
    <Button
      size="sm"
      variant="navigation"
      title={title}
      className="h-11 w-full min-w-0 justify-start gap-2 px-2 pr-9 md:h-10"
      aria-current={active ? 'page' : undefined}
      onClick={onSelect}
    >
      <MessageSquare data-icon="inline-start" />
      <span className="truncate">{title}</span>
      {pendingCount > 0 && <span className="ml-auto shrink-0 text-xs text-warning">{pendingCount} 项待审</span>}
    </Button>
  );

  return (
    <div className="group/session relative min-w-0 shrink-0">
      {mobile ? (
        <ContextMenu
          onOpenChange={(open) => {
            if (open) navigator.vibrate?.(12);
          }}
        >
          <ContextMenuTrigger
            render={row}
            onTouchEnd={(event) => {
              // 长按打开菜单后，手指抬起不应再生成一次选中会话的 click。
              if (event.currentTarget.hasAttribute('data-popup-open')) event.preventDefault();
            }}
          />
          <ContextMenuContent aria-label="会话操作" finalFocus={false}>
            <ContextMenuGroup>{actions}</ContextMenuGroup>
          </ContextMenuContent>
        </ContextMenu>
      ) : row}

      <div className="absolute inset-y-0 right-1 flex w-7 items-center justify-center max-md:pointer-events-none">
        {(isRunning || isUnread) && (
          <span className="pointer-events-none md:group-hover/session:invisible md:group-focus-within/session:invisible md:group-has-aria-expanded/session:invisible">
            {isRunning ? (
              <Spinner aria-label="后台生成中" className="text-primary" />
            ) : (
              <span className="block size-2 rounded-full bg-primary"><span className="sr-only">有新回复</span></span>
            )}
          </span>
        )}
        {!mobile && (
          <DropdownMenu>
            <Tooltip content="更多操作" side="right">
              <DropdownMenuTrigger
                aria-label="更多操作"
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="absolute opacity-0 transition-opacity group-hover/session:opacity-100 group-focus-within/session:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100"
                  />
                }
              >
                <MoreHorizontal />
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" className="w-36" aria-label="会话操作">
              <DropdownMenuGroup>{actions}</DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
