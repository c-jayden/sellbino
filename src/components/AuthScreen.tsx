'use client';

import React, { useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import { ArrowRight, ArrowUpRight, Moon, Sun } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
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

  // 进入或退出强制改密步骤时，清除上一位用户的密码和校验提示。
  const currentPendingUserId = pendingPasswordUser?.id ?? null;
  if (currentPendingUserId !== lastPendingUserId) {
    setLastPendingUserId(currentPendingUserId);
    setError('');
    setFieldErrors({});
    setPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowNewPassword(false);
  }

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');

    const nextFieldErrors: { username?: string; password?: string } = {};
    const trimmedUser = username.trim();
    if (!trimmedUser) {
      nextFieldErrors.username = '请输入用户名';
    } else if (mode === 'register' && !/^[a-zA-Z0-9_-]{3,24}$/.test(trimmedUser)) {
      nextFieldErrors.username = '用户名需为 3–24 位字母、数字、下划线或连字符';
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
      <FieldGroup className="gap-5 [@media(max-height:660px)]:gap-4">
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
            placeholder={mode === 'register' ? '3–24 位，字母、数字、_ 或 -' : undefined}
            className="h-12 px-3.5 caret-ink placeholder:text-sm"
          />
          <FieldError id="auth-username-error">{fieldErrors.username}</FieldError>
        </Field>
        {mode === 'register' && (
          <Field>
            <FieldLabel htmlFor="auth-displayName">显示名称（选填）</FieldLabel>
            <Input
              id="auth-displayName"
              autoComplete="nickname"
              autoCorrect="off"
              spellCheck={false}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="工作台中显示的名称"
              className="h-12 px-3.5 caret-ink placeholder:text-sm"
            />
          </Field>
        )}
        <Field data-invalid={!!fieldErrors.password}>
          <FieldLabel htmlFor="auth-password">密码</FieldLabel>
          <PasswordInput
            key={mode}
            id="auth-password"
            wrapperClassName="h-12 sm:h-12"
            className="pl-3.5 caret-ink placeholder:text-sm"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            aria-invalid={!!fieldErrors.password}
            aria-describedby={fieldErrors.password ? 'auth-password-error' : undefined}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }));
            }}
            placeholder={mode === 'register' ? '8 位起，含大小写字母和数字' : undefined}
          />
          <FieldError id="auth-password-error">{fieldErrors.password}</FieldError>
        </Field>
        {error && (
          <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>
        )}
        <Button type="submit" disabled={busy} aria-busy={submitting} className="mt-1 h-12 w-full gap-2.5 text-[15px]">
          {mode === 'login' ? '进入工作台' : '注册并进入'}
          {submitting ? <Spinner data-icon="inline-end" /> : <ArrowRight data-icon="inline-end" className="motion-safe:transition-transform motion-safe:group-hover/button:translate-x-1" />}
        </Button>
      </FieldGroup>
    </form>
  );

  return (
    <div className="grid min-h-dvh bg-background lg:landscape:items-center lg:landscape:px-8">
      {/* 大屏按同一高度定位海报与表单，避免两栏随视口继续分离。 */}
      <main className="mx-auto grid w-full max-w-7xl grid-rows-[auto_1fr] [--auth-height:100svh]
        sm:landscape:grid-cols-[1fr_max(46%,22rem)] sm:landscape:grid-rows-1 sm:landscape:items-start
        md:landscape:grid-cols-[1fr_max(46%,24rem)]
        lg:landscape:grid-cols-[minmax(0,1fr)_24.5rem] lg:landscape:gap-x-[min(10vw,8rem)] lg:landscape:[--auth-height:min(100svh,84vw,58rem)]"
      >
        <div className="p-3 pb-0 sm:p-4 sm:landscape:sticky sm:landscape:top-0 sm:landscape:h-(--auth-height) sm:landscape:pr-0 lg:landscape:pl-0">
          <header className="relative isolate h-[clamp(46vw,calc(50svh-9rem),20rem)] overflow-hidden rounded-2xl bg-primary text-primary-foreground sm:portrait:h-[44svh] sm:landscape:h-full">
            <Image
              src="/sellbino-studio.webp"
              alt=""
              fill
              unoptimized
              loading="eager"
              className="-z-1 object-cover object-[50%_10%] select-none sm:object-[26%_20%] dark:brightness-[0.68]"
            />
            <div className="p-4 sm:p-[clamp(1.5rem,min(4vw,6svh),3.5rem)]">
              <div className="flex items-center gap-1.5 text-[22px] leading-none font-semibold tracking-tight sm:gap-2 md:gap-3 sm:text-[clamp(1.75rem,min(4vw,6svh),3.5rem)]">
                <SellBinoLogo className="-ml-[0.1em] size-[1.12em]" />
                SellBino
              </div>
              <p className="mt-1 text-xs font-medium sm:mt-2 sm:text-sm md:mt-3 md:text-base lg:text-xl">亚马逊店铺运营工作台</p>
            </div>
          </header>
        </div>

        <section className="min-w-0 px-6 pt-5 pb-4 md:px-10 md:pb-8 lg:landscape:px-0
          [@media(min-height:521px)]:sm:landscape:pt-[max(4.5rem,calc(var(--auth-height)/2-13rem))]"
        >
          <div className="relative mx-auto w-full max-w-[392px]">
            <div className="absolute top-0 -right-3">
              <Tooltip content={toggleLabel} side="left">
                <Button type="button" variant="navigation" size="icon" className="size-11" onClick={onToggleTheme} aria-label={toggleLabel}>
                  {theme === 'light' ? <Moon className="size-[18px]" /> : <Sun className="size-[18px]" />}
                </Button>
              </Tooltip>
            </div>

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
              <>
                {registrationOpen ? (
                  <Tabs
                    className="gap-5 md:gap-7 [@media(max-height:660px)]:gap-4"
                    value={mode}
                    onValueChange={(value) => {
                      if (busy) return;
                      setMode(value === 'register' ? 'register' : 'login');
                      setError('');
                      setFieldErrors({});
                    }}
                  >
                    <TabsList variant="line" className="h-11 min-h-11 gap-6 p-0" aria-label="账号操作">
                      <TabsTrigger value="login" disabled={busy} className="px-0 text-lg font-semibold md:text-xl">账号登录</TabsTrigger>
                      <TabsTrigger value="register" disabled={busy} className="px-0 text-lg font-semibold md:text-xl">注册新账号</TabsTrigger>
                    </TabsList>
                    <TabsContent value="login">{mode === 'login' && loginForm}</TabsContent>
                    <TabsContent value="register">{mode === 'register' && loginForm}</TabsContent>
                  </Tabs>
                ) : (
                  <>
                    <h1 className="mb-6 flex min-h-11 items-center text-[28px] leading-tight font-semibold md:mb-8 md:text-[32px] [@media(max-height:660px)]:mb-4">账号登录</h1>
                    {loginForm}
                  </>
                )}
                <div className="mt-8 flex flex-wrap items-center justify-between gap-x-2 pt-3 [@media(max-height:660px)]:mt-5 [@media(max-height:520px)]:pt-1">
                  <span className="text-[13px] text-muted-foreground">无需注册，使用模拟数据</span>
                  <Button
                    type="button"
                    variant="link"
                    disabled={busy}
                    aria-busy={demoLoading}
                    onClick={handleDemo}
                    className="-mr-2 h-11 gap-1.5 px-2"
                  >
                    进入演示店铺
                    {demoLoading ? <Spinner data-icon="inline-end" /> : (
                      <ArrowUpRight data-icon="inline-end" className="motion-safe:transition-transform motion-safe:group-hover/button:translate-x-0.5 motion-safe:group-hover/button:-translate-y-0.5" />
                    )}
                  </Button>
                </div>
              </>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
