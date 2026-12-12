'use client';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';

import { Check, Copy, Ellipsis, KeyRound, Pencil, Trash2 } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Tooltip } from '../Tooltip';
import { formatLastLogin, type TeamMember } from './types';

interface TeamMemberRowProps {
  member: TeamMember;
  isCopied: boolean;
  isConfirmingReset: boolean;
  isConfirmingDelete: boolean;
  resetBusy: boolean;
  deleteBusy: boolean;
  onCopyCredentials: (m: TeamMember) => void;
  onStartEdit: (m: TeamMember) => void;
  onRequestReset: (memberId: string) => void;
  onCancelReset: () => void;
  onConfirmReset: (m: TeamMember) => void;
  onRequestDelete: (memberId: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (memberId: string) => void;
}

/** 单个团队成员行（桌面端 5 列表格 + 移动端紧凑两行卡片 + 内联重置/删除二次确认） */
export function TeamMemberRow({
  member,
  isCopied,
  isConfirmingReset,
  isConfirmingDelete,
  resetBusy,
  deleteBusy,
  onCopyCredentials,
  onStartEdit,
  onRequestReset,
  onCancelReset,
  onConfirmReset,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: TeamMemberRowProps) {
  const canCopyCreds = member.mustChangePassword && Boolean(member.tempPassword);
  const initial = Array.from(member.displayName || member.username)[0];

  const actions = isConfirmingReset || isConfirmingDelete ? (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant={isConfirmingDelete ? 'destructive' : 'outline'}
        disabled={isConfirmingDelete ? deleteBusy : resetBusy}
        onClick={() => isConfirmingDelete ? onConfirmDelete(member.id) : onConfirmReset(member)}
      >
        {isConfirmingDelete ? (deleteBusy ? '移除中...' : '确认移除') : (resetBusy ? '重置中...' : '确认重置')}
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={deleteBusy || resetBusy} onClick={isConfirmingDelete ? onCancelDelete : onCancelReset}>
        取消
      </Button>
    </div>
  ) : (
    <>
      {canCopyCreds && (
        <Tooltip content={isCopied ? '已复制模板' : '复制账号密码模板'}>
          <Button type="button" variant="ghost" size="icon" onClick={() => onCopyCredentials(member)} aria-label="复制账号密码模板">
            {isCopied ? <Check className="text-success" /> : <Copy />}
          </Button>
        </Tooltip>
      )}
      <Tooltip content="编辑成员信息与权限">
        <Button type="button" variant="ghost" size="icon" onClick={() => onStartEdit(member)} aria-label="编辑成员信息与权限">
          <Pencil />
        </Button>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button type="button" variant="ghost" size="icon" aria-label={'更多操作 ' + member.username} />}
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuItem className="max-md:min-h-11" onClick={() => onRequestReset(member.id)}>
              <KeyRound />
              重置密码
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem variant="destructive" className="max-md:min-h-11" onClick={() => onRequestDelete(member.id)}>
              <Trash2 />
              移除子账号
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b py-4 last:border-0 md:grid-cols-[minmax(112px,1fr)_82px_72px_112px_156px] md:gap-4">
      <div className="flex min-w-0 items-center gap-3">
        <div className="grid size-9 shrink-0 place-items-center rounded-full bg-selected text-sm font-semibold text-ink">{initial}</div>
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{member.displayName}</div>
          <div className="truncate text-[13px] text-muted-foreground">@{member.username}</div>
        </div>
      </div>
      <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-1 sm:pl-12 md:contents">
        <Badge variant={member.canApproveActions ? 'secondary' : 'outline'}>
          {member.canApproveActions ? '允许审批' : '仅查看'}
        </Badge>
        <span className={member.mustChangePassword ? 'text-[13px] text-warning' : 'text-[13px] text-muted-foreground'}>
          {member.mustChangePassword ? '待修改' : '已修改'}
        </span>
        <span className="text-[13px] text-muted-foreground tabular-nums">{formatLastLogin(member.lastLoginAt)}</span>
      </div>
      <div className="col-start-2 row-start-1 flex justify-end md:col-auto md:row-auto md:gap-1 max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11">{actions}</div>
    </div>
  );
}
