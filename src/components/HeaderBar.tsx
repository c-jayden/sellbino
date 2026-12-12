'use client';

import { Menu, SquarePen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SellBinoLogo } from './SellBinoLogo';
import { Tooltip } from './Tooltip';

interface HeaderBarProps {
  onOpenMobileSidebar: () => void;
  onCreateSession: () => void;
}

export function HeaderBar({ onOpenMobileSidebar, onCreateSession }: HeaderBarProps) {
  return (
    <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 bg-background px-2 md:hidden">
      <Tooltip content="会话历史与账户" side="bottom">
        <Button
          variant="ghost"
          size="icon"
          className="size-11"
          aria-label="打开会话历史"
          aria-haspopup="dialog"
          onClick={onOpenMobileSidebar}
        >
          <Menu />
        </Button>
      </Tooltip>
      <div className="flex items-center gap-2">
        <SellBinoLogo className="size-6 text-ink" />
        <h1 className="text-[17px] font-semibold leading-none">SellBino</h1>
      </div>
      <Tooltip content="新建运营会话" side="bottom">
        <Button
          variant="ghost"
          size="icon"
          className="size-11"
          aria-label="新建运营会话"
          onClick={onCreateSession}
        >
          <SquarePen />
        </Button>
      </Tooltip>
    </header>
  );
}
