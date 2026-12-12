'use client';

import React from 'react';
import { ArrowLeft, ArrowRight, KeyRound } from 'lucide-react';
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
      <FieldGroup className="gap-4">
        <Alert>
          <KeyRound />
          <AlertDescription>
            {pendingPasswordUser.displayName}，首次登录请修改初始密码。
          </AlertDescription>
        </Alert>
        <Field data-invalid={!!fieldErrors.newPassword}>
          <FieldLabel htmlFor="initial-password">新密码</FieldLabel>
          <PasswordInput
            id="initial-password"
            autoComplete="new-password"
            autoFocus
            visible={showNewPassword}
            onToggleVisibility={onToggleShowPassword}
            value={newPassword}
            onChange={(e) => onNewPasswordChange(e.target.value)}
            aria-invalid={!!fieldErrors.newPassword}
            placeholder="至少 8 位，含大小写字母与数字"
            wrapperClassName="h-10"
          />
          <FieldError>{fieldErrors.newPassword}</FieldError>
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
            placeholder="再次输入新密码"
            className="h-10"
          />
          <FieldError>{fieldErrors.confirmPassword}</FieldError>
        </Field>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <Button type="submit" disabled={submitting} className="h-11">
          保存新密码并进入工作台
          {submitting ? <Spinner data-icon="inline-end" /> : <ArrowRight data-icon="inline-end" />}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            <ArrowLeft data-icon="inline-start" />
            返回登录其他账号
          </Button>
        )}
      </FieldGroup>
    </form>
  );
}
