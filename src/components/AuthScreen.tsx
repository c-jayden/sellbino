'use client';

import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Moon,
  Play,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { ClientAuthUser } from '@/hooks/useAuth';
import { ThemeMode } from '@/hooks/useTheme';
import { SellBinoLogo } from './SellBinoLogo';
import { Tooltip } from './Tooltip';

const LAST_USERNAME_KEY = 'sellbino_last_username_v1';

function isStrongPassword(pwd: string): boolean {
  return pwd.length >= 8 && /[A-Z]/.test(pwd) && /[a-z]/.test(pwd) && /[0-9]/.test(pwd);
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
}: {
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
}) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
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

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LAST_USERNAME_KEY);
      if (saved) setUsername(saved);
    } catch {
      // ignore
    }
  }, []);

  // 切换到改密步骤时重置错误与新密码输入
  useEffect(() => {
    if (pendingPasswordUser) {
      setError('');
      setFieldErrors({});
      setNewPassword('');
      setConfirmPassword('');
      setShowNewPassword(false);
    }
  }, [pendingPasswordUser?.id]);

  const handleSubmit = async (e: React.FormEvent) => {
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

  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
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

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center p-4 sm:p-5 relative">
      {/* 右上角主题切换 */}
      <div className="fixed top-4 right-4">
        <Tooltip content={theme === 'light' ? '切换深色主题' : '切换浅色主题'} side="left">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
            className="p-2.5 rounded-xl glass-card glass-card-interactive text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition cursor-pointer"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
        </Tooltip>
      </div>

      <div className="sb-modal-surface w-full max-w-[400px] rounded-2xl p-6 sm:p-8 animate-sb-enter">
        {/* 品牌头（Logo 与名称横排） */}
        <div className="flex flex-col items-center text-center mb-6">
          <div className="inline-flex items-center justify-center gap-2.5">
            <SellBinoLogo className="w-7 h-7 text-[var(--sb-text)] shrink-0" />
            <h1 className="text-xl font-semibold tracking-tight text-[var(--sb-text)]">SellBino</h1>
          </div>
          <p className="text-[13px] text-[var(--sb-text-muted)] mt-2">
            亚马逊店铺运营工作台
          </p>
        </div>

        {/* Step 2：子账号首次登录 / 被重置密码后的内嵌改密步骤 */}
        {pendingPasswordUser ? (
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

            <form noValidate onSubmit={handleChangePasswordSubmit} className="space-y-4">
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
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      if (fieldErrors.newPassword) {
                        setFieldErrors((p) => ({ ...p, newPassword: undefined }));
                      }
                    }}
                    style={
                      fieldErrors.newPassword ? { borderColor: 'var(--sb-danger)' } : undefined
                    }
                    placeholder="至少 8 位，含大小写字母与数字"
                    className="w-full h-10 pl-3.5 pr-10 rounded-xl text-[13px] text-[var(--sb-text)] hairline-input outline-none placeholder:text-[var(--sb-text-subtle)] transition"
                  />
                  <div className="absolute right-2.5 top-1/2 -translate-y-1/2">
                    <Tooltip content={showNewPassword ? '隐藏密码' : '显示密码'}>
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => setShowNewPassword((v) => !v)}
                        aria-label={showNewPassword ? '隐藏密码' : '显示密码'}
                        className="p-1 text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer"
                      >
                        {showNewPassword ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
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
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (fieldErrors.confirmPassword) {
                      setFieldErrors((p) => ({ ...p, confirmPassword: undefined }));
                    }
                  }}
                  style={
                    fieldErrors.confirmPassword ? { borderColor: 'var(--sb-danger)' } : undefined
                  }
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

            {onCancelPendingPassword && (
              <div className="mt-5 pt-4 hairline-t flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={onCancelPendingPassword}
                  className="inline-flex items-center gap-1 text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>返回登录其他账号</span>
                </button>
                <span className="text-[11px] text-[var(--sb-text-subtle)]">修改后即时生效</span>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* 登录 / 注册 分段切换（达到注册上限后自动隐藏注册入口） */}
            {registrationOpen && (
              <div
                style={{
                  background: 'var(--sb-pill-bg)',
                  border: '0.5px solid var(--sb-card-border)',
                }}
                className="grid grid-cols-2 p-1 rounded-xl mb-5"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError('');
                    setFieldErrors({});
                  }}
                  style={{
                    background: mode === 'login' ? 'var(--sb-pill-active-bg)' : 'transparent',
                  }}
                  className={`py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                    mode === 'login'
                      ? 'text-[var(--sb-text)]'
                      : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)]'
                  }`}
                >
                  账号登录
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setError('');
                    setFieldErrors({});
                  }}
                  style={{
                    background: mode === 'register' ? 'var(--sb-pill-active-bg)' : 'transparent',
                  }}
                  className={`py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                    mode === 'register'
                      ? 'text-[var(--sb-text)]'
                      : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)]'
                  }`}
                >
                  注册新账号
                </button>
              </div>
            )}

            {/* 登录态失效提示（账号被移除或重置密码时触发） */}
            {sessionNotice && !error && (
              <div
                style={{
                  background: 'var(--sb-warn-soft)',
                  border: '1px solid var(--sb-warn-border)',
                  color: 'var(--sb-warn)',
                }}
                className="mb-4 px-3.5 py-2.5 rounded-xl text-xs leading-relaxed animate-sb-enter"
              >
                {sessionNotice}
              </div>
            )}

            {/* Step 1：登录 / 注册表单 */}
            <form noValidate onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="text-xs font-medium text-[var(--sb-text-muted)] block mb-1.5">
                  用户名
                </label>
                <input
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (fieldErrors.username) {
                      setFieldErrors((p) => ({ ...p, username: undefined }));
                    }
                  }}
                  style={
                    fieldErrors.username ? { borderColor: 'var(--sb-danger)' } : undefined
                  }
                  placeholder={mode === 'register' ? '3~24 位字母、数字或下划线' : '输入用户名'}
                  className="w-full h-10 px-3.5 rounded-xl text-[13px] text-[var(--sb-text)] hairline-input outline-none placeholder:text-[var(--sb-text-subtle)] transition"
                />
                {fieldErrors.username && (
                  <p
                    style={{ color: 'var(--sb-danger)' }}
                    className="text-[11px] mt-1.5 pl-0.5 animate-sb-enter"
                  >
                    {fieldErrors.username}
                  </p>
                )}
              </div>

              {mode === 'register' && (
                <div>
                  <label className="text-xs font-medium text-[var(--sb-text-muted)] block mb-1.5">
                    显示昵称（选填）
                  </label>
                  <input
                    type="text"
                    autoCorrect="off"
                    spellCheck={false}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="例如：Alex"
                    className="w-full h-10 px-3.5 rounded-xl text-[13px] text-[var(--sb-text)] hairline-input outline-none placeholder:text-[var(--sb-text-subtle)] transition"
                  />
                </div>
              )}

              <div>
                <label className="text-xs font-medium text-[var(--sb-text-muted)] block mb-1.5">
                  密码
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (fieldErrors.password) {
                        setFieldErrors((p) => ({ ...p, password: undefined }));
                      }
                    }}
                    style={
                      fieldErrors.password ? { borderColor: 'var(--sb-danger)' } : undefined
                    }
                    placeholder={mode === 'register' ? '至少 8 位，含大小写字母与数字' : '输入登录密码'}
                    className="w-full h-10 pl-3.5 pr-10 rounded-xl text-[13px] text-[var(--sb-text)] hairline-input outline-none placeholder:text-[var(--sb-text-subtle)] transition"
                  />
                  <div className="absolute right-2.5 top-1/2 -translate-y-1/2">
                    <Tooltip content={showPassword ? '隐藏密码' : '显示密码'}>
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        tabIndex={-1}
                        aria-label={showPassword ? '隐藏密码' : '显示密码'}
                        className="p-1 text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer"
                      >
                        {showPassword ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </Tooltip>
                  </div>
                </div>
                {fieldErrors.password && (
                  <p
                    style={{ color: 'var(--sb-danger)' }}
                    className="text-[11px] mt-1.5 pl-0.5 animate-sb-enter"
                  >
                    {fieldErrors.password}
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
                disabled={submitting || demoLoading}
                style={{ background: 'var(--sb-accent)' }}
                className="w-full h-10 rounded-xl text-white text-[13px] font-medium hover:opacity-90 disabled:opacity-50 transition flex items-center justify-center gap-1.5 cursor-pointer mt-2"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <>
                    <span>{mode === 'login' ? '进入工作台' : '注册并进入'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </form>

            {/* 分割线 */}
            <div className="flex items-center gap-3 my-6">
              <div className="flex-1 h-[0.5px]" style={{ background: 'var(--sb-divider)' }} />
              <span className="text-[11px] text-[var(--sb-text-subtle)]">或快速体验</span>
              <div className="flex-1 h-[0.5px]" style={{ background: 'var(--sb-divider)' }} />
            </div>

            {/* 一键演示账号入口 */}
            <button
              type="button"
              onClick={handleDemo}
              disabled={submitting || demoLoading}
              className="w-full px-3.5 py-3 rounded-xl glass-card glass-card-interactive flex items-center justify-between text-left transition cursor-pointer disabled:opacity-50"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                  className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                >
                  {demoLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--sb-text)]">一键体验演示账号</div>
                  <div className="text-[11px] text-[var(--sb-text-subtle)] mt-0.5 truncate">
                    无需注册，使用模拟店铺数据体验全部功能
                  </div>
                </div>
              </div>
              <ArrowRight className="w-3.5 h-3.5 text-[var(--sb-text-subtle)] shrink-0 ml-2" />
            </button>

            {/* 安全提示 */}
            <div className="mt-5 flex items-center justify-center gap-1.5 text-[11px] text-[var(--sb-text-subtle)]">
              <ShieldCheck
                style={{ color: 'var(--sb-success)' }}
                className="w-3.5 h-3.5 shrink-0"
              />
              <span>模型密钥与店铺凭证仅保存于服务端，安全隔离</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
