'use client';

import {
  ChevronUp,
  LogOut,
  Monitor,
  Moon,
  SlidersHorizontal,
  Sun,
  UserCog,
  Users,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
} from '@/components/ui/dropdown-menu';
import type { ClientAuthUser } from '@/hooks/useAuth';
import type { ThemePreference } from '@/hooks/useTheme';

const themes = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor },
] as const;

export interface UserMenuProps {
  user: ClientAuthUser;
  themePreference: ThemePreference;
  onChangeThemePreference: (pref: ThemePreference) => void;
  onOpenSettings?: () => void;
  onOpenAccount?: () => void;
  onOpenTeam?: () => void;
  onLogout: () => void;
}

/** 侧栏与移动会话抽屉共用的账户菜单。可用操作由工作台按权限传入。 */
export function UserMenu({
  user,
  themePreference,
  onChangeThemePreference,
  onOpenSettings,
  onOpenAccount,
  onOpenTeam,
  onLogout,
  compact = false,
}: UserMenuProps & { compact?: boolean }) {
  const role = user.role === 'demo' ? '演示' : user.isOwner === false ? '子账号' : '主账号';
  const name = user.displayName || user.username;
  const actions = [
    { label: user.isOwner === false ? '运营策略' : '系统设置', icon: SlidersHorizontal, run: compact ? onOpenSettings : undefined },
    { label: '个人账户', icon: UserCog, run: onOpenAccount },
    { label: '团队管理', icon: Users, run: onOpenTeam },
  ];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={name}
        render={<Button variant="ghost" className={compact ? 'size-11 p-0' : 'h-12 w-full justify-start gap-2.5 px-2.5'} />}
      >
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-selected text-sm font-semibold text-ink uppercase">
          {Array.from(name)[0]}
        </span>
        {!compact && (
          <>
            <span className="truncate">{name}</span>
            <ChevronUp data-icon="inline-end" className="ml-auto text-subtle" />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center gap-2 py-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-foreground">{user.displayName}</span>
              <span className="block truncate">@{user.username}</span>
            </span>
            <Badge variant="secondary">{role}</Badge>
          </DropdownMenuLabel>
          {actions.map(({ label, icon: Icon, run }) => run && (
            <DropdownMenuItem key={label} onClick={run} className="min-h-11 cursor-pointer md:min-h-8">
              <Icon />
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>外观</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={themePreference} onValueChange={onChangeThemePreference}>
            {themes.map(({ value, label, icon: Icon }) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                closeOnClick={false}
                aria-label={`切换为${label}主题`}
                className="min-h-11 cursor-pointer md:min-h-8"
              >
                <Icon />
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onClick={onLogout} className="min-h-11 cursor-pointer md:min-h-8">
            <LogOut />
            退出登录
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
