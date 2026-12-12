'use client';

import React, { useState } from 'react';
import { Check, Save, UserCog } from 'lucide-react';
import type { ClientAuthUser } from '@/hooks/useAuth';
import { Alert, AlertDescription } from './ui/alert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from './ui/field';
import { Input } from './ui/input';
import { PasswordInput } from './ui/PasswordInput';
import { Separator } from './ui/separator';
import { Spinner } from './ui/spinner';

interface AccountModalProps {
  open: boolean;
  user: ClientAuthUser;
  onUpdateAccount: (payload: {
    username?: string;
    displayName?: string;
    currentPassword?: string;
    newPassword?: string;
  }) => Promise<unknown>;
  onClose: () => void;
}

/**
 * 个人账户弹窗（主/子账号均可见，演示账号屏蔽）：
 * - 主账号：可修改登录用户名、显示名称与登录密码
 * - 子账号：可修改显示名称与登录密码；用户名只读，仅支持由主账号在「团队管理」中修改
 */
export function AccountModal({
  open,
  user,
  onUpdateAccount,
  onClose,
}: AccountModalProps) {
  const isOwner = user.role !== 'demo' && user.isOwner !== false;

  const [username, setUsername] = useState(user.username);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [syncKey, setSyncKey] = useState<string | null>(null);

  // 渲染期按弹窗打开与用户变更 key 同步表单初始值，避免 useEffect 内同步 setState 导致二次渲染
  const nextSyncKey = open ? `${user.username}::${user.displayName}` : null;
  if (nextSyncKey !== null && syncKey !== nextSyncKey) {
    setSyncKey(nextSyncKey);
    setUsername(user.username);
    setDisplayName(user.displayName);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowPwd(false);
    setError(null);
    setSavedNotice(null);
  } else if (nextSyncKey === null && syncKey !== null) {
    setSyncKey(null);
  }

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSavedNotice(null);

    const payload: {
      username?: string;
      displayName?: string;
      currentPassword?: string;
      newPassword?: string;
    } = {};

    if (isOwner) {
      const nextU = username.trim().toLowerCase();
      if (!/^[a-z0-9_-]{3,24}$/.test(nextU)) {
        setError('用户名需为 3~24 位字母、数字、下划线或连字符');
        return;
      }
      if (nextU !== user.username) {
        payload.username = nextU;
      }
    }

    const nextName = displayName.trim();
    if (nextName && nextName !== user.displayName) {
      payload.displayName = nextName;
    }

    const wantsPasswordChange = Boolean(currentPassword || newPassword || confirmPassword);
    if (wantsPasswordChange) {
      if (!currentPassword) {
        setError('修改密码时请输入当前密码');
        return;
      }
      if (
        newPassword.length < 8 ||
        !/[A-Z]/.test(newPassword) ||
        !/[a-z]/.test(newPassword) ||
        !/[0-9]/.test(newPassword)
      ) {
        setError('新密码需至少 8 位，且同时包含大小写字母与数字');
        return;
      }
      if (newPassword !== confirmPassword) {
        setError('两次输入的新密码不一致');
        return;
      }
      payload.currentPassword = currentPassword;
      payload.newPassword = newPassword;
    }

    if (Object.keys(payload).length === 0) {
      setSavedNotice('未检测到需要保存的更改');
      return;
    }

    setSaving(true);
    try {
      await onUpdateAccount(payload);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSavedNotice(wantsPasswordChange ? '账户信息与密码已更新' : '账户信息已保存');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="flex max-h-[94dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[580px]">
        <DialogHeader className="shrink-0 border-b px-5 py-4 sm:px-6">
          <DialogTitle className="flex items-center gap-2">
            <UserCog className="size-4 text-muted-foreground" />
            个人账户
            <Badge variant="secondary">{isOwner ? '主账号' : '子账号'}</Badge>
          </DialogTitle>
        </DialogHeader>
        <form noValidate onSubmit={handleSubmit} className="flex min-h-0 flex-col">
          <FieldGroup className="min-h-0 overflow-y-auto p-5 sm:p-6">
            <FieldSet>
              <FieldLegend>基本信息</FieldLegend>
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="account-username">登录用户名</FieldLabel>
                  <Input
                    id="account-username"
                    value={username}
                    readOnly={!isOwner}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                  {!isOwner && (
                    <FieldDescription>子账号用户名仅允许由主账号在「团队管理」中修改</FieldDescription>
                  )}
                </Field>
                <Field>
                  <FieldLabel htmlFor="account-display-name">显示名称</FieldLabel>
                  <Input
                    id="account-display-name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    autoComplete="nickname"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="显示昵称"
                  />
                </Field>
              </FieldGroup>
            </FieldSet>
            <Separator />
            <FieldSet>
              <FieldLegend>修改密码 <span className="text-xs font-normal text-muted-foreground">不修改可留空</span></FieldLegend>
              <Field>
                <FieldLabel htmlFor="account-current-password">当前密码</FieldLabel>
                <PasswordInput
                  id="account-current-password"
                  autoComplete="current-password"
                  visible={showPwd}
                  onToggleVisibility={() => setShowPwd((value) => !value)}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="输入当前登录密码"
                />
              </Field>
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="account-new-password">新密码</FieldLabel>
                  <Input
                    id="account-new-password"
                    type={showPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="至少 8 位，含大小写字母与数字"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="account-confirm">确认新密码</FieldLabel>
                  <Input
                    id="account-confirm"
                    type={showPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="再次输入新密码"
                  />
                </Field>
              </FieldGroup>
            </FieldSet>
          </FieldGroup>
          {(error || savedNotice) && (
            <div className="px-5 pb-4 sm:px-6">
              <Alert variant={error ? 'destructive' : 'default'} role={error ? 'alert' : 'status'}>
                {savedNotice && <Check className="text-success" />}
                <AlertDescription>{error || savedNotice}</AlertDescription>
              </Alert>
            </div>
          )}
          <DialogFooter className="m-0 shrink-0 flex-row justify-end">
            <DialogClose render={<Button variant="outline" type="button" />}>关闭</DialogClose>
            <Button type="submit" disabled={saving}>
              {saving ? <Spinner data-icon="inline-start" /> : <Save data-icon="inline-start" />}
              保存更改
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
