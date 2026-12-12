'use client';

import { Badge } from '../ui/badge';
import { Button } from '../ui/button';

import { Check, Copy, KeyRound, Pencil, Trash2 } from 'lucide-react';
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
  const initial = (member.displayName || member.username).slice(0, 1).toUpperCase();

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
      <Button type="button" size="sm" variant="ghost" onClick={isConfirmingDelete ? onCancelDelete : onCancelReset}>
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
      <Tooltip content="重置密码">
        <Button type="button" variant="ghost" size="icon" onClick={() => onRequestReset(member.id)} aria-label="重置密码">
          <KeyRound />
        </Button>
      </Tooltip>
      <Tooltip content="移除子账号">
        <Button type="button" variant="ghost" size="icon" onClick={() => onRequestDelete(member.id)} aria-label="移除子账号">
          <Trash2 className="text-destructive" />
        </Button>
      </Tooltip>
    </>
  );

  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-2 border-b py-3 md:grid-cols-[minmax(120px,1fr)_82px_76px_116px_148px] md:gap-4">
      <div className="flex min-w-0 items-center gap-2">
        <div className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-sm font-medium">{initial}</div>
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{member.displayName}</div>
          <div className="truncate text-xs text-muted-foreground">@{member.username}</div>
        </div>
      </div>
      <div className="col-span-full flex flex-wrap items-center gap-3 pl-10 md:contents">
        <Badge variant={member.canApproveActions ? 'secondary' : 'outline'}>
          {member.canApproveActions ? '允许审批' : '仅查看'}
        </Badge>
        <span className={member.mustChangePassword ? 'text-xs text-warning' : 'text-xs text-muted-foreground'}>
          {member.mustChangePassword ? '待改密' : '已改密'}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">{formatLastLogin(member.lastLoginAt)}</span>
      </div>
      <div className="col-start-2 row-start-1 flex justify-end gap-1 md:col-auto md:row-auto">{actions}</div>
    </div>
  );
}
