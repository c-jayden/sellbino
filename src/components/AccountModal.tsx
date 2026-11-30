'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Save,
  UserCog,
  X,
} from 'lucide-react';
import { ClientAuthUser } from '@/hooks/useAuth';
import { Tooltip } from './Tooltip';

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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 忽略中文输入法（IME）选词阶段的按键（keyCode 229 为 Safari/旧内核兼容兜底）
      if (e.isComposing || e.keyCode === 229) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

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

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-6 bg-black/50 backdrop-blur-[6px] animate-sb-enter"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="sb-modal-surface w-full sm:w-[90vw] max-w-[580px] max-h-[94dvh] sm:max-h-[90dvh] rounded-2xl overflow-hidden flex flex-col"
      >
        {/* 顶栏 */}
        <div className="px-4 sm:px-7 py-3 sm:py-4 hairline-b flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5">
            <UserCog className="w-4 h-4 text-[var(--sb-text-muted)]" strokeWidth={1.75} />
            <h2 className="text-[15px] font-semibold text-[var(--sb-text)]">个人账户</h2>
            <span
              style={
                isOwner
                  ? { background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }
                  : { background: 'var(--sb-pill-bg)', color: 'var(--sb-text-muted)' }
              }
              className="px-2 py-0.5 rounded-md text-[10px] font-medium"
            >
              {isOwner ? '主账号' : '子账号'}
            </span>
          </div>
          <Tooltip content="关闭">
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="w-9 h-9 sm:w-auto sm:h-auto sm:p-1.5 rounded-xl inline-flex items-center justify-center text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] hover:bg-black/5 dark:hover:bg-white/5 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </Tooltip>
        </div>

        {/* 表单主体 */}
        <form noValidate onSubmit={handleSubmit} className="p-5 sm:p-7 space-y-6 overflow-y-auto">
          {/* 基本信息 */}
          <div className="space-y-4">
            <div className="text-xs font-semibold text-[var(--sb-text)]">基本信息</div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-[var(--sb-text-muted)] mb-1.5">
                  登录用户名
                </label>
                {isOwner ? (
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="w-full h-10 px-3.5 rounded-xl hairline-input font-mono text-[13px] text-[var(--sb-text)] focus:outline-none"
                  />
                ) : (
                  <div
                    style={{
                      background: 'var(--sb-pill-bg)',
                      border: '0.5px solid var(--sb-card-border)',
                    }}
                    className="w-full h-10 px-3.5 rounded-xl flex items-center justify-between gap-2 text-[13px] font-mono text-[var(--sb-text-muted)] select-all"
                  >
                    <span className="truncate">{user.username}</span>
                    <Lock className="w-3.5 h-3.5 opacity-60 shrink-0" />
                  </div>
                )}
                {!isOwner && (
                  <p className="text-[11px] text-[var(--sb-text-subtle)] mt-1.5">
                    子账号用户名仅允许由主账号在「团队管理」中修改
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs text-[var(--sb-text-muted)] mb-1.5">
                  显示名称
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="显示昵称"
                  className="w-full h-10 px-3.5 rounded-xl hairline-input text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="hairline-b" />

          {/* 修改密码 */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--sb-text)]">修改密码</span>
              <span className="text-[11px] text-[var(--sb-text-subtle)]">
                不修改密码可留空
              </span>
            </div>

            <div>
              <label className="block text-xs text-[var(--sb-text-muted)] mb-1.5">
                当前密码
              </label>
              <div className="relative">
                <input
                  type={showPwd ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="输入当前登录密码"
                  className="w-full h-10 pl-3.5 pr-10 rounded-xl hairline-input text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
                <div className="absolute right-2.5 top-1/2 -translate-y-1/2">
                  <Tooltip content={showPwd ? '隐藏密码' : '显示密码'}>
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => setShowPwd((v) => !v)}
                      aria-label={showPwd ? '隐藏密码' : '显示密码'}
                      className="p-1 text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer"
                    >
                      {showPwd ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </Tooltip>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-[var(--sb-text-muted)] mb-1.5">
                  新密码
                </label>
                <input
                  type={showPwd ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="至少 8 位，含大小写字母与数字"
                  className="w-full h-10 px-3.5 rounded-xl hairline-input text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--sb-text-muted)] mb-1.5">
                  确认新密码
                </label>
                <input
                  type={showPwd ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="再次输入新密码"
                  className="w-full h-10 px-3.5 rounded-xl hairline-input text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                />
              </div>
            </div>
          </div>

          {error && (
            <div
              style={{
                background: 'var(--sb-danger-soft)',
                border: '1px solid var(--sb-danger-border)',
                color: 'var(--sb-danger)',
              }}
              className="rounded-xl px-3.5 py-2.5 text-xs"
            >
              {error}
            </div>
          )}

          {savedNotice && (
            <div
              style={{
                background: 'var(--sb-success-soft)',
                border: '1px solid var(--sb-success-border)',
                color: 'var(--sb-success)',
              }}
              className="rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2"
            >
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>{savedNotice}</span>
            </div>
          )}

          <div className="pt-1 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-xl glass-card glass-card-interactive text-xs font-medium text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition cursor-pointer"
            >
              关闭
            </button>
            <button
              type="submit"
              disabled={saving}
              style={{ background: 'var(--sb-accent)' }}
              className="h-9 px-5 rounded-xl text-xs font-medium text-white inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>保存更改</span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
