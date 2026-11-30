'use client';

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

  const renderActions = () =>
    isConfirmingReset ? (
      <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
        <button
          type="button"
          disabled={resetBusy}
          onClick={() => onConfirmReset(member)}
          style={{ color: 'var(--sb-accent)' }}
          className="px-2.5 py-1.5 sm:px-1 sm:py-0 rounded-lg bg-[var(--sb-accent-soft)] sm:bg-transparent font-medium hover:underline disabled:opacity-50 cursor-pointer"
        >
          {resetBusy ? '重置中...' : '确认重置'}
        </button>
        <button
          type="button"
          onClick={onCancelReset}
          className="px-2 py-1.5 sm:px-1 sm:py-0 rounded-lg text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] cursor-pointer"
        >
          取消
        </button>
      </div>
    ) : isConfirmingDelete ? (
      <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
        <button
          type="button"
          disabled={deleteBusy}
          onClick={() => onConfirmDelete(member.id)}
          style={{ color: 'var(--sb-danger)' }}
          className="px-2.5 py-1.5 sm:px-1 sm:py-0 rounded-lg bg-[var(--sb-danger-soft)] sm:bg-transparent font-medium hover:underline disabled:opacity-50 cursor-pointer"
        >
          {deleteBusy ? '移除中...' : '确认移除'}
        </button>
        <button
          type="button"
          onClick={onCancelDelete}
          className="px-2 py-1.5 sm:px-1 sm:py-0 rounded-lg text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] cursor-pointer"
        >
          取消
        </button>
      </div>
    ) : (
      <>
        {canCopyCreds && (
          <Tooltip content={isCopied ? '已复制模板' : '复制账号密码模板'}>
            <button
              type="button"
              onClick={() => onCopyCredentials(member)}
              aria-label="复制账号密码模板"
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[var(--sb-accent)] hover:bg-slate-400/10 transition cursor-pointer"
            >
              {isCopied ? (
                <Check
                  style={{ color: 'var(--sb-success)' }}
                  className="w-4 h-4 sm:w-3.5 sm:h-3.5"
                />
              ) : (
                <Copy className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              )}
            </button>
          </Tooltip>
        )}

        <Tooltip content="编辑成员信息与权限">
          <button
            type="button"
            onClick={() => onStartEdit(member)}
            aria-label="编辑成员信息与权限"
            className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
          >
            <Pencil className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          </button>
        </Tooltip>

        <Tooltip content="重置密码">
          <button
            type="button"
            onClick={() => onRequestReset(member.id)}
            aria-label="重置密码"
            className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
          >
            <KeyRound className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          </button>
        </Tooltip>

        <Tooltip content="移除子账号">
          <button
            type="button"
            onClick={() => onRequestDelete(member.id)}
            aria-label="移除子账号"
            style={{ color: 'var(--sb-danger)' }}
            className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center opacity-80 hover:opacity-100 hover:bg-[var(--sb-danger-soft)] transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          </button>
        </Tooltip>
      </>
    );

  const roleBadge = member.canApproveActions ? (
    <span
      style={{
        background: 'var(--sb-accent-soft)',
        color: 'var(--sb-accent)',
      }}
      className="inline-flex px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap"
    >
      允许审批
    </span>
  ) : (
    <span
      style={{
        background: 'var(--sb-pill-bg)',
        color: 'var(--sb-text-muted)',
      }}
      className="inline-flex px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap"
    >
      仅查看
    </span>
  );

  const statusIndicator = (
    <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
      <span
        style={{
          background: member.mustChangePassword ? 'var(--sb-warn)' : 'var(--sb-success)',
        }}
        className="w-1.5 h-1.5 rounded-full shrink-0"
      />
      <span
        style={member.mustChangePassword ? { color: 'var(--sb-warn)' } : undefined}
        className={member.mustChangePassword ? undefined : 'text-[var(--sb-text-muted)]'}
      >
        {member.mustChangePassword ? '待改密' : '已改密'}
      </span>
    </div>
  );

  return (
    <div className="py-3.5 hairline-b">
      {/* 移动端紧凑两行卡片布局 */}
      <div className="md:hidden space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              style={{ background: 'var(--sb-pill-bg)', color: 'var(--sb-text)' }}
              className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
            >
              {initial}
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--sb-text)] truncate">
                {member.displayName}
              </div>
              <div className="text-xs text-[var(--sb-text-subtle)] font-mono truncate">
                @{member.username}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">{renderActions()}</div>
        </div>
        <div className="pl-[42px] flex flex-wrap items-center gap-x-3 gap-y-1">
          {roleBadge}
          {statusIndicator}
          <span className="text-[11px] text-[var(--sb-text-subtle)] font-mono whitespace-nowrap">
            {formatLastLogin(member.lastLoginAt)}
          </span>
        </div>
      </div>

      {/* 桌面端 5 列表格布局 */}
      <div className="hidden md:grid md:grid-cols-[200px_86px_84px_136px_1fr] gap-4 items-center">
        <div className="flex items-center gap-3 min-w-0">
          <div
            style={{ background: 'var(--sb-pill-bg)', color: 'var(--sb-text)' }}
            className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
          >
            {initial}
          </div>
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-[var(--sb-text)] truncate">
              {member.displayName}
            </div>
            <div className="text-xs text-[var(--sb-text-subtle)] font-mono truncate">
              @{member.username}
            </div>
          </div>
        </div>
        <div>{roleBadge}</div>
        {statusIndicator}
        <div className="text-xs text-[var(--sb-text-subtle)] font-mono">
          {formatLastLogin(member.lastLoginAt)}
        </div>
        <div className="flex items-center justify-end gap-1.5">{renderActions()}</div>
      </div>
    </div>
  );
}
