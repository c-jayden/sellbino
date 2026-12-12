'use client';

import { Menu, Plus, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { UserMenu, type UserMenuProps } from './sidebar/UserMenu';
import { SellBinoLogo } from './SellBinoLogo';
import { Tooltip } from './Tooltip';

interface HeaderBarProps extends UserMenuProps {
  onOpenMobileSidebar: () => void;
  onCreateSession: () => void;
}

export function HeaderBar({ onOpenMobileSidebar, onCreateSession, ...menu }: HeaderBarProps) {
  const isOwner = menu.user.isOwner !== false;
  return (
    <header className="border bg-card text-card-foreground shadow-xs dark:shadow-none flex h-12 shrink-0 items-center justify-between gap-2 rounded-2xl px-1 md:px-4">
      <Tooltip content="会话历史与账户" side="bottom">
        <Button
          variant="ghost"
          size="icon"
          className="size-11 md:hidden"
          aria-label="打开会话历史"
          aria-haspopup="dialog"
          onClick={onOpenMobileSidebar}
        >
          <Menu />
        </Button>
      </Tooltip>
      <div className="flex items-center gap-2">
        <SellBinoLogo className="size-5" />
        <h1 className="text-[15px] font-semibold">SellBino</h1>
      </div>
      <Tooltip content="新建运营会话" side="bottom">
        <Button
          variant="ghost"
          size="icon"
          className="size-11 md:hidden"
          aria-label="新建运营会话"
          onClick={onCreateSession}
        >
          <Plus />
        </Button>
      </Tooltip>
      <div className="hidden items-center gap-2 md:flex">
        {menu.onOpenSettings && (
          <Tooltip content={isOwner ? '模型列表与店铺授权设置' : 'SKU 成本档案与店铺运营 SOP'} side="bottom">
            <Button variant="outline" size="sm" className="h-8" onClick={menu.onOpenSettings}>
              <SlidersHorizontal data-icon="inline-start" />
              {isOwner ? '设置' : '运营策略'}
            </Button>
          </Tooltip>
        )}
        <UserMenu {...menu} />
      </div>
    </header>
  );
}
