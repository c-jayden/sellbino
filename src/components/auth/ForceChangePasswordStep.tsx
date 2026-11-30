'use client';

import React from 'react';
import { ArrowLeft, ArrowRight, Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import type { ClientAuthUser } from '@/hooks/useAuth';
import { Tooltip } from '../Tooltip';

interface ForceChangePasswordStepProps {
  pendingPasswordUser: ClientAuthUser;
  newPassword: string;
  confirmPassword: string;
  showNewPassword: boolean;
  submitting: boolean;
  error: string;
  fieldErrors: { newPassword?: string; confirmPassword?: string };
  onNewPasswordChange: (val: string) => void;
  onConfirmPasswordChange: (val: string) => void;
  onToggleShowPassword: () => void;
  onSubmit: (e: React.SyntheticEvent<HTMLFormElement>) => void;
  onCancel?: () => void;
}

/** Step 2：子账号首次登录 / 被重置密码后的内嵌强制改密步骤 */
export function ForceChangePasswordStep({
  pendingPasswordUser,
  newPassword,
  confirmPassword,
  showNewPassword,
  submitting,
  error,
  fieldErrors,
  onNewPasswordChange,
  onConfirmPasswordChange,
  onToggleShowPassword,
  onSubmit,
  onCancel,
}: ForceChangePasswordStepProps) {
  return (
    <div className="animate-sb-enter">
      <div className="mb-5 text-center">
        <div
          style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium"
        >
          <KeyRound className="w-3.5 h-3.5" />
          <span>第 2 步 · 请设置你的专属密码</span>
        </div>
        <p className="text-xs text-[var(--sb-text-muted)] mt-2.5 truncate">
          <span className="text-[var(--sb-text)] font-medium">
            {pendingPasswordUser.displayName}
          </span>
          <span className="mx-1.5 opacity-50">·</span>
          <span>首次登录请先修改初始密码</span>
        </p>
      </div>

      <form noValidate onSubmit={onSubmit} className="space-y-4">
        <div>
          <label className="text-xs font-medium text-[var(--sb-text-muted)] block mb-1.5">
            新密码
          </label>
          <div className="relative">
            <input
              type={showNewPassword ? 'text' : 'password'}
              autoComplete="new-password"
              autoFocus
              value={newPassword}
              onChange={(e) => onNewPasswordChange(e.target.value)}
              style={fieldErrors.newPassword ? { borderColor: 'var(--sb-danger)' } : undefined}
              placeholder="至少 8 位，含大小写字母与数字"
              className="w-full h-10 pl-3.5 pr-10 rounded-xl text-[13px] text-[var(--sb-text)] hairline-input outline-none placeholder:text-[var(--sb-text-subtle)] transition"
            />
            <div className="absolute right-2.5 top-1/2 -translate-y-1/2">
              <Tooltip content={showNewPassword ? '隐藏密码' : '显示密码'}>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={onToggleShowPassword}
                  aria-label={showNewPassword ? '隐藏密码' : '显示密码'}
                  className="p-1 text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer"
                >
                  {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </Tooltip>
            </div>
          </div>
          {fieldErrors.newPassword && (
            <p style={{ color: 'var(--sb-danger)' }} className="text-[11px] mt-1.5 pl-0.5">
              {fieldErrors.newPassword}
            </p>
          )}
        </div>

        <div>
          <label className="text-xs font-medium text-[var(--sb-text-muted)] block mb-1.5">
            确认新密码
          </label>
          <input
            type={showNewPassword ? 'text' : 'password'}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => onConfirmPasswordChange(e.target.value)}
            style={fieldErrors.confirmPassword ? { borderColor: 'var(--sb-danger)' } : undefined}
            placeholder="再次输入新密码"
            className="w-full h-10 px-3.5 rounded-xl text-[13px] text-[var(--sb-text)] hairline-input outline-none placeholder:text-[var(--sb-text-subtle)] transition"
          />
          {fieldErrors.confirmPassword && (
            <p style={{ color: 'var(--sb-danger)' }} className="text-[11px] mt-1.5 pl-0.5">
              {fieldErrors.confirmPassword}
            </p>
          )}
        </div>

        {error && (
          <div
            style={{
              background: 'var(--sb-danger-soft)',
              border: '1px solid var(--sb-danger-border)',
              color: 'var(--sb-danger)',
            }}
            className="px-3.5 py-2.5 rounded-xl text-xs leading-relaxed"
          >
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          style={{ background: 'var(--sb-accent)' }}
          className="w-full h-10 rounded-xl text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-50 transition flex items-center justify-center gap-1.5 cursor-pointer mt-2"
        >
          {submitting ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <>
              <span>保存新密码并进入工作台</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </>
          )}
        </button>
      </form>

      {onCancel && (
        <div className="mt-5 pt-4 hairline-t flex items-center justify-between text-xs">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1 text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回登录其他账号</span>
          </button>
          <span className="text-[11px] text-[var(--sb-text-subtle)]">修改后即时生效</span>
        </div>
      )}
    </div>
  );
}
