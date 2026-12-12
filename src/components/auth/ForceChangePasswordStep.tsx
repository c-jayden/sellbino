'use client';

import React from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { ClientAuthUser } from '@/hooks/useAuth';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { Spinner } from '@/components/ui/spinner';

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
    <form noValidate onSubmit={onSubmit}>
      <h1 className="mb-2 flex min-h-11 items-center text-[28px] font-semibold md:text-[32px]">设置新密码</h1>
      <p className="mb-6 text-sm leading-relaxed wrap-anywhere text-muted-foreground">
        {pendingPasswordUser.displayName || pendingPasswordUser.username}，请先修改初始密码
      </p>
      <FieldGroup className="gap-5">
        <Field data-invalid={!!fieldErrors.newPassword}>
          <FieldLabel htmlFor="initial-password">新密码</FieldLabel>
          <PasswordInput
            id="initial-password"
            wrapperClassName="h-12 sm:h-12"
            className="pl-3.5 caret-ink placeholder:text-sm"
            autoComplete="new-password"
            autoFocus
            visible={showNewPassword}
            onToggleVisibility={onToggleShowPassword}
            value={newPassword}
            onChange={(e) => onNewPasswordChange(e.target.value)}
            aria-invalid={!!fieldErrors.newPassword}
            aria-describedby={fieldErrors.newPassword ? 'initial-password-error' : undefined}
            placeholder="8 位起，含大小写字母和数字"
          />
          <FieldError id="initial-password-error">{fieldErrors.newPassword}</FieldError>
        </Field>
        <Field data-invalid={!!fieldErrors.confirmPassword}>
          <FieldLabel htmlFor="initial-confirm">确认新密码</FieldLabel>
          <Input
            id="initial-confirm"
            type={showNewPassword ? 'text' : 'password'}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => onConfirmPasswordChange(e.target.value)}
            aria-invalid={!!fieldErrors.confirmPassword}
            aria-describedby={fieldErrors.confirmPassword ? 'initial-confirm-error' : undefined}
            placeholder="再次输入新密码"
            className="h-12 px-3.5 caret-ink placeholder:text-sm"
          />
          <FieldError id="initial-confirm-error">{fieldErrors.confirmPassword}</FieldError>
        </Field>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <Button type="submit" disabled={submitting} className="h-12 text-[15px]">
          保存新密码并进入工作台
          {submitting ? <Spinner data-icon="inline-end" /> : <ArrowRight data-icon="inline-end" />}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" className="max-sm:min-h-11" onClick={onCancel}>
            <ArrowLeft data-icon="inline-start" />
            换个账号登录
          </Button>
        )}
      </FieldGroup>
    </form>
  );
}
