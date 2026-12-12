'use client';

import { useState } from 'react';
import { History, PanelLeftClose, PanelLeftOpen, SlidersHorizontal, SquarePen, X } from 'lucide-react';
import type { HarnessSessionRecord } from '@/hooks/useHarnessSession';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription } from '@/components/ui/empty';
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { SellBinoLogo } from './SellBinoLogo';
import { ConfirmPopover } from './ConfirmPopover';
import { SessionListItem } from './sidebar/SessionListItem';
import { sessionDisplayTitle } from './chat/slash-commands';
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
      <div className="flex h-16 shrink-0 items-center justify-between pr-3 pl-5">
        <div className="flex items-center gap-2 text-xl font-semibold">
          <SellBinoLogo className="size-7 text-ink" />
          SellBino
        </div>
        {mobile ? (
          <SheetClose
            aria-label="关闭会话历史"
            render={<Button variant="navigation" size="icon" className="size-11" />}
          >
            <X />
          </SheetClose>
        ) : (
          <Tooltip content="折叠侧边栏" side="bottom">
            <Button variant="navigation" size="icon" onClick={onToggleCollapse} aria-label="折叠侧边栏">
              <PanelLeftClose />
            </Button>
          </Tooltip>
        )}
      </div>
      <Button
        variant="outline"
        className="mx-3 mt-2 h-10 justify-start gap-2.5 border-border px-3 shadow-xs max-md:min-h-11"
        onClick={() => {
          onCreate();
          if (mobile) onCloseMobile();
        }}
      >
        <SquarePen data-icon="inline-start" className="text-ink" />
        新建会话
      </Button>
      <div className="mt-7 flex items-center justify-between gap-2 px-5">
        {mobile ? <SheetTitle>会话历史</SheetTitle> : sessions.length > 0 && <h2 className="text-xs font-medium text-subtle">最近会话</h2>}
        {mobile && sessions.length > 0 && <span className="text-xs text-subtle">长按管理</span>}
      </div>
      <nav aria-label="会话历史" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 py-2">
        {sessions.length === 0 && (
          <Empty className="flex-none items-start px-2 py-1 text-left">
            <EmptyDescription className="flex items-center gap-2 text-[13px] leading-5 text-subtle">
              <History className="size-4" aria-hidden />
              暂无历史会话
            </EmptyDescription>
          </Empty>
        )}
        {sessions.map((session) => {
          const active = activeSessionId === session.id;
          const isRunning = runningSessionIds.includes(session.id);
          return (
            <SessionListItem
              key={session.id}
              title={sessionDisplayTitle(session)}
              pendingCount={session.pendingApprovalBatch?.approvals.length ?? 0}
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
      <div className="shrink-0 p-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {userMenu.onOpenSettings && (
          <Button variant="navigation" className="h-10 w-full justify-start gap-3 px-4 max-md:min-h-11" onClick={userMenu.onOpenSettings}>
            <SlidersHorizontal data-icon="inline-start" />
            {userMenu.user.isOwner === false ? '运营策略' : '设置'}
          </Button>
        )}
        <UserMenu {...userMenu} />
      </div>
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
        <aside className="hidden w-16 shrink-0 flex-col items-center gap-2 bg-sidebar py-3.5 md:flex">
          <Tooltip content="展开会话历史" side="right">
            <Button variant="ghost" size="icon" aria-label="展开会话历史" onClick={onToggleCollapse}>
              <PanelLeftOpen />
            </Button>
          </Tooltip>
          <Tooltip content="新建运营会话" side="right">
            <Button variant="ghost" size="icon" aria-label="新建运营会话" onClick={onCreate}>
              <SquarePen />
            </Button>
          </Tooltip>
          <div className="mt-auto"><UserMenu {...userMenu} compact /></div>
        </aside>
      ) : (
        <aside className="hidden w-56 shrink-0 flex-col overflow-hidden bg-sidebar md:flex lg:w-60 xl:w-64">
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
        </SheetContent>
      </Sheet>
    </>
  );
}
