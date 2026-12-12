'use client';

import React, { useState, useSyncExternalStore } from 'react';
import { ArrowRight, Moon, Play, ShieldCheck, Sun } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldError, FieldGroup, FieldLabel, FieldSeparator } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ClientAuthUser } from '@/hooks/useAuth';
import { ThemeMode } from '@/hooks/useTheme';
import { ForceChangePasswordStep } from './auth/ForceChangePasswordStep';
import { SellBinoLogo } from './SellBinoLogo';
import { Tooltip } from './Tooltip';

const LAST_USERNAME_KEY = 'sellbino_last_username_v1';

function subscribeNoop() {
  return () => {};
}

/** 读取本地缓存的上次登录用户名（供 useSyncExternalStore 客户端快照使用，SSR 恒返回空串） */
function readSavedUsername(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(LAST_USERNAME_KEY) ?? '';
  } catch {
    return '';
  }
}

function isStrongPassword(pwd: string): boolean {
  return pwd.length >= 8 && /[A-Z]/.test(pwd) && /[a-z]/.test(pwd) && /[0-9]/.test(pwd);
}

interface AuthScreenProps {
  theme: ThemeMode;
  registrationOpen?: boolean;
  sessionNotice?: string | null;
  pendingPasswordUser?: ClientAuthUser | null;
  onToggleTheme: () => void;
  onLogin: (username: string, password: string) => Promise<unknown>;
  onRegister: (username: string, password: string, displayName?: string) => Promise<unknown>;
  onLoginDemo: () => Promise<unknown>;
  onChangePassword?: (newPassword: string) => Promise<unknown>;
  onCancelPendingPassword?: () => void;
}

/**
 * 极简登录 / 注册门户 + 首次登录内嵌强制改密步骤 + 一键演示账号入口
 */
export function AuthScreen({
  theme,
  registrationOpen = false,
  sessionNotice = null,
  pendingPasswordUser = null,
  onToggleTheme,
  onLogin,
  onRegister,
  onLoginDemo,
  onChangePassword,
  onCancelPendingPassword,
}: AuthScreenProps) {
  // 用 useSyncExternalStore 读取上次登录名，避免在 useEffect 里 setState 导致首屏闪烁与水合不一致
  const savedUsername = useSyncExternalStore(subscribeNoop, readSavedUsername, () => '');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  // 仅在用户手动编辑过输入框后覆写默认值，保持“未编辑即跟随本地缓存”的受控派生语义
  const [usernameDraft, setUsernameDraft] = useState<string | null>(null);
  const username = usernameDraft ?? savedUsername;
  const setUsername = (next: string) => setUsernameDraft(next);
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');

  // Step 2：首次登录 / 重置密码后的内嵌强制改密状态
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{
    username?: string;
    password?: string;
    newPassword?: string;
    confirmPassword?: string;
  }>({});
  const [lastPendingUserId, setLastPendingUserId] = useState<string | null>(
    pendingPasswordUser?.id ?? null
  );

  // React 19 推荐的渲染期状态同步：切换到改密步骤时同步重置表单，避免额外 effect 引起二次渲染
  const currentPendingUserId = pendingPasswordUser?.id ?? null;
  if (currentPendingUserId !== lastPendingUserId) {
    setLastPendingUserId(currentPendingUserId);
    if (currentPendingUserId) {
      setError('');
      setFieldErrors({});
      setNewPassword('');
      setConfirmPassword('');
      setShowNewPassword(false);
    }
  }

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');

    const nextFieldErrors: { username?: string; password?: string } = {};
    const trimmedUser = username.trim();
    if (!trimmedUser) {
      nextFieldErrors.username = '请输入用户名';
    } else if (mode === 'register' && !/^[a-zA-Z0-9_-]{3,24}$/.test(trimmedUser)) {
      nextFieldErrors.username = '用户名需为 3~24 位字母、数字、下划线或连字符';
    }
    if (!password) {
      nextFieldErrors.password = '请输入密码';
    } else if (mode === 'register' && !isStrongPassword(password)) {
      nextFieldErrors.password = '密码需至少 8 位，且同时包含大小写字母与数字';
    }

    if (nextFieldErrors.username || nextFieldErrors.password) {
      setFieldErrors(nextFieldErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await onLogin(trimmedUser, password);
      } else {
        await onRegister(trimmedUser, password, displayName);
      }
      if (trimmedUser && trimmedUser.toLowerCase() !== 'demo') {
        try {
          window.localStorage.setItem(LAST_USERNAME_KEY, trimmedUser);
        } catch {
          // ignore
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleChangePasswordSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!onChangePassword) return;
    setError('');

    const nextErr: { newPassword?: string; confirmPassword?: string } = {};
    if (!newPassword) {
      nextErr.newPassword = '请设置新密码';
    } else if (!isStrongPassword(newPassword)) {
      nextErr.newPassword = '新密码需至少 8 位，且同时包含大小写字母与数字';
    }
    if (!confirmPassword) {
      nextErr.confirmPassword = '请再次输入新密码';
    } else if (newPassword && confirmPassword !== newPassword) {
      nextErr.confirmPassword = '两次输入的密码不一致';
    }

    if (nextErr.newPassword || nextErr.confirmPassword) {
      setFieldErrors(nextErr);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      await onChangePassword(newPassword);
    } catch (err) {
      setError(err instanceof Error ? err.message : '修改密码失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemo = async () => {
    setError('');
    setDemoLoading(true);
    try {
      await onLoginDemo();
    } catch (err) {
      setError(err instanceof Error ? err.message : '演示账号启动失败');
    } finally {
      setDemoLoading(false);
    }
  };

  const busy = submitting || demoLoading;
  const toggleLabel = theme === 'light' ? '切换深色主题' : '切换浅色主题';
  const loginForm = (
    <form noValidate onSubmit={handleSubmit}>
      <FieldGroup className="gap-4">
        {sessionNotice && !error && (
          <Alert><AlertDescription>{sessionNotice}</AlertDescription></Alert>
        )}
        <Field data-invalid={!!fieldErrors.username}>
          <FieldLabel htmlFor="auth-username">用户名</FieldLabel>
          <Input
            id="auth-username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={!!fieldErrors.username}
            aria-describedby={fieldErrors.username ? 'auth-username-error' : undefined}
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
              if (fieldErrors.username) setFieldErrors((prev) => ({ ...prev, username: undefined }));
            }}
            placeholder={mode === 'register' ? '3~24 位字母、数字、下划线或连字符' : '输入用户名'}
            className="h-10"
          />
          <FieldError id="auth-username-error">{fieldErrors.username}</FieldError>
        </Field>
        {mode === 'register' && (
          <Field>
            <FieldLabel htmlFor="auth-displayName">显示昵称（选填）</FieldLabel>
            <Input
              id="auth-displayName"
              autoComplete="nickname"
              autoCorrect="off"
              spellCheck={false}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="显示昵称"
              className="h-10"
            />
          </Field>
        )}
        <Field data-invalid={!!fieldErrors.password}>
          <FieldLabel htmlFor="auth-password">密码</FieldLabel>
          <PasswordInput
            key={mode}
            id="auth-password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            aria-invalid={!!fieldErrors.password}
            aria-describedby={fieldErrors.password ? 'auth-password-error' : undefined}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }));
            }}
            placeholder={mode === 'register' ? '至少 8 位，含大小写字母与数字' : '输入登录密码'}
            wrapperClassName="h-10"
          />
          <FieldError id="auth-password-error">{fieldErrors.password}</FieldError>
        </Field>
        {error && (
          <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>
        )}
        <Button type="submit" disabled={busy} aria-busy={submitting} className="mt-1 h-11">
          {mode === 'login' ? '进入工作台' : '注册并进入'}
          {submitting ? <Spinner data-icon="inline-end" /> : <ArrowRight data-icon="inline-end" />}
        </Button>
      </FieldGroup>
    </form>
  );

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-4 pt-16 pb-5 sm:pb-16">
      <div className="absolute right-4 top-4">
        <Tooltip content={toggleLabel} side="left">
          <Button type="button" variant="outline" size="icon" onClick={onToggleTheme} aria-label={toggleLabel}>
            {theme === 'light' ? <Moon /> : <Sun />}
          </Button>
        </Tooltip>
      </div>
      <Card className="w-full max-w-[400px] gap-6 py-6 sm:py-8">
        <CardHeader className="justify-items-center text-center">
          <CardTitle>
            <h1 className="inline-flex items-center gap-2 text-xl font-semibold">
              <SellBinoLogo className="size-7" />
              SellBino
            </h1>
          </CardTitle>
          <CardDescription>亚马逊店铺运营工作台</CardDescription>
        </CardHeader>
        <CardContent className="px-5 sm:px-8">
          {pendingPasswordUser ? (
            <ForceChangePasswordStep
              pendingPasswordUser={pendingPasswordUser}
              newPassword={newPassword}
              confirmPassword={confirmPassword}
              showNewPassword={showNewPassword}
              submitting={submitting}
              error={error}
              fieldErrors={fieldErrors}
              onNewPasswordChange={(val) => {
                setNewPassword(val);
                if (fieldErrors.newPassword) {
                  setFieldErrors((p) => ({ ...p, newPassword: undefined }));
                }
              }}
              onConfirmPasswordChange={(val) => {
                setConfirmPassword(val);
                if (fieldErrors.confirmPassword) {
                  setFieldErrors((p) => ({ ...p, confirmPassword: undefined }));
                }
              }}
              onToggleShowPassword={() => setShowNewPassword((v) => !v)}
              onSubmit={handleChangePasswordSubmit}
              onCancel={onCancelPendingPassword}
            />
          ) : (
            <div className="flex flex-col gap-5">
              {registrationOpen ? (
                <Tabs
                  className="gap-5"
                  value={mode}
                  onValueChange={(value) => {
                    setMode(value === 'register' ? 'register' : 'login');
                    setError('');
                    setFieldErrors({});
                  }}
                >
                  <TabsList className="grid min-h-11 w-full grid-cols-2">
                    <TabsTrigger value="login">账号登录</TabsTrigger>
                    <TabsTrigger value="register">注册新账号</TabsTrigger>
                  </TabsList>
                  <TabsContent value="login">{mode === 'login' && loginForm}</TabsContent>
                  <TabsContent value="register">{mode === 'register' && loginForm}</TabsContent>
                </Tabs>
              ) : loginForm}
              <FieldSeparator>或快速体验</FieldSeparator>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                aria-busy={demoLoading}
                onClick={handleDemo}
                className="h-auto justify-start gap-3 py-3 text-left whitespace-normal"
              >
                {demoLoading ? <Spinner data-icon="inline-start" /> : <Play data-icon="inline-start" />}
                <span className="flex min-w-0 flex-col gap-1">
                  一键体验演示账号
                  <span className="text-xs font-normal text-muted-foreground">使用模拟数据体验早检与审批，无需注册</span>
                </span>
              </Button>
            </div>
          )}
        </CardContent>
        {!pendingPasswordUser && (
          <CardFooter className="justify-center gap-2 px-5 sm:px-8">
            <ShieldCheck className="size-4 shrink-0 text-[var(--sb-success)]" />
            <span className="text-xs text-muted-foreground">模型密钥与店铺凭证仅保存于服务端</span>
          </CardFooter>
        )}
      </Card>
    </main>
  );
}
