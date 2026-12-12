'use client';

import { useState } from 'react';
import { PanelLeftClose, PanelLeftOpen, Plus, X } from 'lucide-react';
import type { HarnessSessionRecord } from '@/hooks/useHarnessSession';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription } from '@/components/ui/empty';
import { Separator } from '@/components/ui/separator';
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { ConfirmPopover } from './ConfirmPopover';
import { SessionListItem } from './sidebar/SessionListItem';
import { UserMenu, type UserMenuProps } from './sidebar/UserMenu';
import { Tooltip } from './Tooltip';

interface SessionSidebarProps {
  userMenu: UserMenuProps;
  sessions: HarnessSessionRecord[];
  activeSessionId: string | null;
  runningSessionIds: string[];
  unreadSessionIds: string[];
  collapsed: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onToggleCollapse: () => void;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRename: (id: string, nextTitle: string) => void;
  onDelete: (id: string) => void;
}

export function SessionSidebar({
  userMenu,
  sessions,
  activeSessionId,
  runningSessionIds,
  unreadSessionIds,
  collapsed,
  mobileOpen,
  onCloseMobile,
  onToggleCollapse,
  onCreate,
  onSelect,
  onDuplicate,
  onRename,
  onDelete,
}: SessionSidebarProps) {
  const [pendingDelete, setPendingDelete] = useState<HarnessSessionRecord | null>(null);

  const renderSessionList = (mobile: boolean) => (
    <>
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-2">
          {mobile ? <SheetTitle>会话历史</SheetTitle> : <h2 className="text-sm font-medium">会话历史</h2>}
          {mobile && sessions.length > 0 && (
            <span className="truncate text-xs text-muted-foreground">长按管理</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="secondary"
            size="sm"
            className="max-md:h-11"
            onClick={() => {
              onCreate();
              if (mobile) onCloseMobile();
            }}
          >
            <Plus data-icon="inline-start" />
            新建
          </Button>
          {mobile ? (
            <SheetClose
              aria-label="关闭会话历史"
              render={<Button variant="ghost" size="icon" className="size-11" />}
            >
              <X />
            </SheetClose>
          ) : (
            <Tooltip content="折叠侧边栏" side="bottom">
              <Button variant="ghost" size="icon-sm" onClick={onToggleCollapse} aria-label="折叠侧边栏">
                <PanelLeftClose />
              </Button>
            </Tooltip>
          )}
        </div>
      </div>
      <Separator />
      <nav aria-label="会话历史" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
        {sessions.length === 0 && (
          <Empty>
            <EmptyDescription>暂无历史会话</EmptyDescription>
          </Empty>
        )}
        {sessions.map((session) => {
          const active = activeSessionId === session.id;
          const isRunning = runningSessionIds.includes(session.id);
          return (
            <SessionListItem
              key={session.id}
              title={session.title}
              active={active}
              isRunning={isRunning}
              isUnread={!active && !isRunning && unreadSessionIds.includes(session.id)}
              mobile={mobile}
              onSelect={() => {
                onSelect(session.id);
                if (mobile) onCloseMobile();
              }}
              onRename={(nextTitle) => onRename(session.id, nextTitle)}
              onDuplicate={() => onDuplicate(session.id)}
              onRequestDelete={() => setPendingDelete(session)}
            />
          );
        })}
      </nav>
      {mobile === mobileOpen && (
        <ConfirmPopover
          open={!!pendingDelete}
          title="删除此会话？"
          description={pendingDelete ? `删除后将无法恢复「${pendingDelete.title}」。` : undefined}
          confirmLabel="删除"
          tone="danger"
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            if (pendingDelete) onDelete(pendingDelete.id);
            setPendingDelete(null);
          }}
        />
      )}
    </>
  );

  return (
    <>
      {collapsed ? (
        <aside className="border bg-card text-card-foreground shadow-xs dark:shadow-none hidden shrink-0 flex-col items-center gap-2 rounded-2xl px-2 py-3 md:flex">
          <Tooltip content="展开会话历史" side="right">
            <Button variant="ghost" size="icon" aria-label="展开会话历史" onClick={onToggleCollapse}>
              <PanelLeftOpen />
            </Button>
          </Tooltip>
          <Tooltip content="新建运营会话" side="right">
            <Button variant="secondary" size="icon" aria-label="新建运营会话" onClick={onCreate}>
              <Plus />
            </Button>
          </Tooltip>
        </aside>
      ) : (
        <aside className="border bg-card text-card-foreground shadow-xs dark:shadow-none hidden w-60 shrink-0 flex-col overflow-hidden rounded-2xl md:flex">
          {renderSessionList(false)}
        </aside>
      )}

      <Sheet open={mobileOpen} onOpenChange={(open) => { if (!open) onCloseMobile(); }}>
        <SheetContent
          side="left"
          showCloseButton={false}
          className="gap-0 overflow-hidden data-[side=left]:w-[min(88vw,20rem)]"
        >
          {renderSessionList(true)}
          <Separator />
          <div className="shrink-0 p-2">
            <UserMenu {...userMenu} mobile />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
