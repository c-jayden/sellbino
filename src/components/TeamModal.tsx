'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { Tooltip } from './Tooltip';

interface TeamMember {
  id: string;
  username: string;
  displayName: string;
  createdAt: number;
  mustChangePassword: boolean;
  lastLoginAt: number | null;
  canApproveActions: boolean;
  tempPassword: string | null;
}

function formatLastLogin(ts: number | null): string {
  if (!ts) return '尚未登录';
  try {
    const d = new Date(ts);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '尚未登录';
  }
}

function buildInviteTemplate(username: string, tempPassword: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return [
    '你的 SellBino 亚马逊智能运营工作台账号已开通：',
    origin ? `登录地址：${origin}` : null,
    `用户名：${username}`,
    `初始密码：${tempPassword}`,
    '（首次登录后系统会提示修改为你自己的专属密码）',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 极简团队管理弹窗（Linear 风格：标题栏 + 按需展开的新增条 + 细线分隔成员表 + 图标操作列）
 */
export function TeamModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [canApproveNew, setCanApproveNew] = useState(false);
  const [creating, setCreating] = useState(false);
  const usernameInputRef = useRef<HTMLInputElement>(null);

  const [copiedMemberId, setCopiedMemberId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editUsername, setEditUsername] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editCanApprove, setEditCanApprove] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [confirmResetId, setConfirmResetId] = useState<string | null>(null);
  const [resetBusyId, setResetBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteBusyId, setDeleteBusyId] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 2600);
  }, []);

  const loadMembers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/team');
      const data = (await res.json()) as {
        ok?: boolean;
        members?: TeamMember[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || '加载团队成员失败');
      }
      setMembers(data.members ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载团队成员失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setError(null);
      setToast(null);
      setAdding(false);
      setEditingId(null);
      setConfirmResetId(null);
      setConfirmDeleteId(null);
      void loadMembers();
    } else {
      setCopiedMemberId(null);
    }
  }, [open, loadMembers]);

  useEffect(() => {
    if (adding) {
      requestAnimationFrame(() => usernameInputRef.current?.focus());
    }
  }, [adding]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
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

  const copyCredentials = async (member: TeamMember) => {
    if (!member.tempPassword) return;
    try {
      await navigator.clipboard.writeText(
        buildInviteTemplate(member.username, member.tempPassword)
      );
      setCopiedMemberId(member.id);
      showToast(`已复制 @${member.username} 的账号密码模板`);
      setTimeout(() => {
        setCopiedMemberId((curr) => (curr === member.id ? null : curr));
      }, 2000);
    } catch {
      setError('复制失败，请检查浏览器剪贴板权限');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const u = username.trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,24}$/.test(u)) {
      setError('用户名需为 3~24 位字母、数字、下划线或连字符');
      return;
    }

    setCreating(true);
    try {
      const res = await fetch('/api/team', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: u,
          displayName: displayName.trim() || undefined,
          canApproveActions: canApproveNew,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        member?: TeamMember;
        tempPassword?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.member) {
        throw new Error(data.error || '创建子账号失败');
      }
      const created: TeamMember = {
        ...data.member,
        tempPassword: data.member.tempPassword ?? data.tempPassword ?? null,
      };
      setMembers((prev) => [created, ...prev]);
      setUsername('');
      setDisplayName('');
      setCanApproveNew(false);
      setAdding(false);
      showToast(`已创建 @${created.username}，点击右侧复制图标即可发送账号密码`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建子账号失败');
    } finally {
      setCreating(false);
    }
  };

  const handleSaveEdit = async (memberId: string) => {
    setError(null);
    const u = editUsername.trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,24}$/.test(u)) {
      setError('用户名需为 3~24 位字母、数字、下划线或连字符');
      return;
    }

    setEditBusy(true);
    try {
      const res = await fetch('/api/team', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId,
          username: u,
          displayName: editDisplayName.trim() || undefined,
          canApproveActions: editCanApprove,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        member?: TeamMember;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.member) {
        throw new Error(data.error || '更新子账号失败');
      }
      setMembers((prev) => prev.map((m) => (m.id === memberId ? data.member! : m)));
      setEditingId(null);
      showToast(`已更新子账号 @${data.member.username}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新子账号失败');
    } finally {
      setEditBusy(false);
    }
  };

  const handleResetPassword = async (member: TeamMember) => {
    setError(null);
    setResetBusyId(member.id);
    try {
      const res = await fetch('/api/team', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId: member.id }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        tempPassword?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.tempPassword) {
        throw new Error(data.error || '重置密码失败');
      }
      setMembers((prev) =>
        prev.map((m) =>
          m.id === member.id
            ? { ...m, mustChangePassword: true, tempPassword: data.tempPassword! }
            : m
        )
      );
      setConfirmResetId(null);
      showToast(`已重置 @${member.username} 密码，点击复制图标获取新模板`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置密码失败');
    } finally {
      setResetBusyId(null);
    }
  };

  const handleDelete = async (memberId: string) => {
    setError(null);
    setDeleteBusyId(memberId);
    try {
      const res = await fetch(`/api/team?id=${encodeURIComponent(memberId)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || '移除子账号失败');
      }
      setMembers((prev) => prev.filter((m) => m.id !== memberId));
      setConfirmDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除子账号失败');
    } finally {
      setDeleteBusyId(null);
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
        className="sb-modal-surface w-full sm:w-[90vw] max-w-[880px] h-[94dvh] sm:h-[72vh] md:min-h-[500px] sm:max-h-[720px] rounded-2xl flex flex-col overflow-hidden"
      >
        {/* 极简顶栏 */}
        <div className="px-4 sm:px-7 py-3 sm:py-4 hairline-b flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Users className="w-4 h-4 text-[var(--sb-text-muted)] shrink-0" strokeWidth={1.75} />
            <h2 className="text-[15px] font-semibold text-[var(--sb-text)]">团队管理</h2>
            <span className="text-xs font-mono tabular-nums text-[var(--sb-text-subtle)]">
              {members.length}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!adding && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setAdding(true);
                }}
                style={{ background: 'var(--sb-accent)' }}
                className="h-9 sm:h-8 px-3.5 rounded-xl text-xs font-medium text-white inline-flex items-center gap-1.5 hover:opacity-90 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加子账号</span>
              </button>
            )}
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
        </div>

        {/* 按需展开的新增条 */}
        {adding && (
          <form
            noValidate
            onSubmit={handleCreate}
            style={{ background: 'var(--sb-card-bg)' }}
            className="px-4 sm:px-7 py-3.5 hairline-b flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0 animate-sb-enter"
          >
            <input
              ref={usernameInputRef}
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="用户名（3~24 位字母、数字或下划线）"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="w-full sm:flex-1 h-9 shrink-0 px-3 rounded-xl hairline-input text-xs text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
            />
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="显示名称（选填，如 运营专员）"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className="w-full sm:flex-1 h-9 shrink-0 px-3 rounded-xl hairline-input text-xs text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
            />
            <div className="flex items-center justify-between sm:justify-start gap-2 shrink-0">
              <div
                style={{ background: 'var(--sb-pill-bg)', border: '0.5px solid var(--sb-card-border)' }}
                className="grid grid-cols-2 sm:inline-flex flex-1 sm:flex-none h-9 p-0.5 rounded-xl shrink-0"
              >
                <button
                  type="button"
                  onClick={() => setCanApproveNew(false)}
                  style={{ background: !canApproveNew ? 'var(--sb-pill-active-bg)' : 'transparent' }}
                  className={`px-2.5 rounded-lg text-[11px] font-medium whitespace-nowrap transition cursor-pointer ${
                    !canApproveNew ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
                  }`}
                >
                  仅查看
                </button>
                <button
                  type="button"
                  onClick={() => setCanApproveNew(true)}
                  style={{ background: canApproveNew ? 'var(--sb-pill-active-bg)' : 'transparent' }}
                  className={`px-2.5 rounded-lg text-[11px] font-medium whitespace-nowrap transition cursor-pointer ${
                    canApproveNew ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
                  }`}
                >
                  允许审批
                </button>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="submit"
                  disabled={creating}
                  style={{ background: 'var(--sb-accent)' }}
                  className="h-9 px-4 rounded-xl text-xs font-medium text-white whitespace-nowrap inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
                >
                  {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>创建</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAdding(false);
                    setError(null);
                  }}
                  style={{
                    background: 'var(--sb-pill-active-bg)',
                    border: '0.5px solid var(--sb-panel-border)',
                  }}
                  className="h-9 px-3 rounded-xl text-xs whitespace-nowrap text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:brightness-110 active:scale-[0.98] transition cursor-pointer"
                >
                  取消
                </button>
              </div>
            </div>
          </form>
        )}

        {error && (
          <div
            style={{
              background: 'var(--sb-danger-soft)',
              border: '1px solid var(--sb-danger-border)',
              color: 'var(--sb-danger)',
            }}
            className="mx-4 sm:mx-7 mt-4 rounded-xl px-3.5 py-2 text-xs shrink-0"
          >
            {error}
          </div>
        )}

        {/* 主体：细线分隔成员表 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-7 py-4">
          {loading && members.length === 0 ? (
            <div className="h-full flex items-center justify-center text-xs text-[var(--sb-text-subtle)] gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>加载中...</span>
            </div>
          ) : members.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-3 py-12">
              <div
                style={{ background: 'var(--sb-pill-bg)' }}
                className="w-11 h-11 rounded-2xl flex items-center justify-center text-[var(--sb-text-subtle)]"
              >
                <Users className="w-5 h-5" />
              </div>
              <div>
                <div className="text-[13px] font-medium text-[var(--sb-text)]">
                  还没有团队子账号
                </div>
                <div className="text-xs text-[var(--sb-text-subtle)] mt-1">
                  添加后系统将自动生成初始密码，点击复制图标即可发给家人或同事登录
                </div>
              </div>
              {!adding && (
                <button
                  type="button"
                  onClick={() => setAdding(true)}
                  style={{ background: 'var(--sb-accent)' }}
                  className="mt-1 h-9 px-4 rounded-xl text-xs font-medium text-white inline-flex items-center gap-1.5 hover:opacity-90 transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>添加第一个子账号</span>
                </button>
              )}
            </div>
          ) : (
            <div>
              {/* 极简列头：成员列紧凑定宽，剩余宽度全部留给操作列 */}
              <div className="hidden md:grid md:grid-cols-[200px_86px_84px_136px_1fr] gap-4 pb-2.5 hairline-b text-[11px] font-medium text-[var(--sb-text-subtle)]">
                <span>成员</span>
                <span>权限</span>
                <span>状态</span>
                <span>上次登录</span>
                <span className="text-right">操作</span>
              </div>

              <div>
                {members.map((m) => {
                  const canCopyCreds = m.mustChangePassword && Boolean(m.tempPassword);
                  const isCopied = copiedMemberId === m.id;
                  const isEditing = editingId === m.id;
                  const isConfirmingReset = confirmResetId === m.id;
                  const isConfirmingDel = confirmDeleteId === m.id;
                  const initial = (m.displayName || m.username).slice(0, 1).toUpperCase();

                  if (isEditing) {
                    return (
                      <form
                        key={m.id}
                        noValidate
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleSaveEdit(m.id);
                        }}
                        className="py-3 hairline-b flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 animate-sb-enter"
                      >
                        <input
                          type="text"
                          value={editUsername}
                          onChange={(e) => setEditUsername(e.target.value)}
                          placeholder="用户名（3~24 位字母、数字或下划线）"
                          autoComplete="off"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          className="w-full sm:flex-1 h-9 shrink-0 px-3 rounded-xl hairline-input font-mono text-xs text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                        />
                        <input
                          type="text"
                          value={editDisplayName}
                          onChange={(e) => setEditDisplayName(e.target.value)}
                          placeholder="显示名称"
                          autoComplete="off"
                          autoCorrect="off"
                          spellCheck={false}
                          className="w-full sm:flex-1 h-9 shrink-0 px-3 rounded-xl hairline-input text-xs text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                        />
                        <div className="flex items-center justify-between sm:justify-start gap-2 shrink-0">
                          <div
                            style={{
                              background: 'var(--sb-pill-bg)',
                              border: '0.5px solid var(--sb-card-border)',
                            }}
                            className="grid grid-cols-2 sm:inline-flex flex-1 sm:flex-none h-9 p-0.5 rounded-xl shrink-0"
                          >
                            <button
                              type="button"
                              onClick={() => setEditCanApprove(false)}
                              style={{
                                background: !editCanApprove ? 'var(--sb-pill-active-bg)' : 'transparent',
                              }}
                              className={`px-2.5 rounded-lg text-[11px] font-medium whitespace-nowrap transition cursor-pointer ${
                                !editCanApprove ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
                              }`}
                            >
                              仅查看
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditCanApprove(true)}
                              style={{
                                background: editCanApprove ? 'var(--sb-pill-active-bg)' : 'transparent',
                              }}
                              className={`px-2.5 rounded-lg text-[11px] font-medium whitespace-nowrap transition cursor-pointer ${
                                editCanApprove ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
                              }`}
                            >
                              允许审批
                            </button>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="submit"
                              disabled={editBusy}
                              style={{ background: 'var(--sb-accent)' }}
                              className="h-9 px-4 rounded-xl text-xs font-medium text-white whitespace-nowrap inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
                            >
                              {editBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                              <span>保存</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(null);
                                setError(null);
                              }}
                              style={{
                                background: 'var(--sb-pill-active-bg)',
                                border: '0.5px solid var(--sb-panel-border)',
                              }}
                              className="h-9 px-3 rounded-xl text-xs whitespace-nowrap text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:brightness-110 active:scale-[0.98] transition cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      </form>
                    );
                  }

                  const renderActions = () =>
                    isConfirmingReset ? (
                      <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
                        <button
                          type="button"
                          disabled={resetBusyId === m.id}
                          onClick={() => void handleResetPassword(m)}
                          style={{ color: 'var(--sb-accent)' }}
                          className="px-2.5 py-1.5 sm:px-1 sm:py-0 rounded-lg bg-[var(--sb-accent-soft)] sm:bg-transparent font-medium hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          {resetBusyId === m.id ? '重置中...' : '确认重置'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmResetId(null)}
                          className="px-2 py-1.5 sm:px-1 sm:py-0 rounded-lg text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    ) : isConfirmingDel ? (
                      <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
                        <button
                          type="button"
                          disabled={deleteBusyId === m.id}
                          onClick={() => void handleDelete(m.id)}
                          style={{ color: 'var(--sb-danger)' }}
                          className="px-2.5 py-1.5 sm:px-1 sm:py-0 rounded-lg bg-[var(--sb-danger-soft)] sm:bg-transparent font-medium hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          {deleteBusyId === m.id ? '移除中...' : '确认移除'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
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
                              onClick={() => void copyCredentials(m)}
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
                            onClick={() => {
                              setConfirmResetId(null);
                              setConfirmDeleteId(null);
                              setError(null);
                              setEditingId(m.id);
                              setEditUsername(m.username);
                              setEditDisplayName(m.displayName);
                              setEditCanApprove(m.canApproveActions);
                            }}
                            aria-label="编辑成员信息与权限"
                            className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
                          >
                            <Pencil className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                          </button>
                        </Tooltip>

                        <Tooltip content="重置密码">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              setConfirmResetId(m.id);
                            }}
                            aria-label="重置密码"
                            className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
                          >
                            <KeyRound className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                          </button>
                        </Tooltip>

                        <Tooltip content="移除子账号">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmResetId(null);
                              setConfirmDeleteId(m.id);
                            }}
                            aria-label="移除子账号"
                            style={{ color: 'var(--sb-danger)' }}
                            className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center opacity-80 hover:opacity-100 hover:bg-[var(--sb-danger-soft)] transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                          </button>
                        </Tooltip>
                      </>
                    );

                  const roleBadge = m.canApproveActions ? (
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
                          background: m.mustChangePassword ? 'var(--sb-warn)' : 'var(--sb-success)',
                        }}
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                      />
                      <span
                        style={m.mustChangePassword ? { color: 'var(--sb-warn)' } : undefined}
                        className={m.mustChangePassword ? undefined : 'text-[var(--sb-text-muted)]'}
                      >
                        {m.mustChangePassword ? '待改密' : '已改密'}
                      </span>
                    </div>
                  );

                  return (
                    <div key={m.id} className="py-3.5 hairline-b">
                      {/* 移动端紧凑两行卡片布局 */}
                      <div className="md:hidden space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              style={{
                                background: 'var(--sb-pill-bg)',
                                color: 'var(--sb-text)',
                              }}
                              className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                            >
                              {initial}
                            </div>
                            <div className="min-w-0">
                              <div className="text-[13px] font-medium text-[var(--sb-text)] truncate">
                                {m.displayName}
                              </div>
                              <div className="text-xs text-[var(--sb-text-subtle)] font-mono truncate">
                                @{m.username}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            {renderActions()}
                          </div>
                        </div>
                        <div className="pl-[42px] flex flex-wrap items-center gap-x-3 gap-y-1">
                          {roleBadge}
                          {statusIndicator}
                          <span className="text-[11px] text-[var(--sb-text-subtle)] font-mono whitespace-nowrap">
                            {formatLastLogin(m.lastLoginAt)}
                          </span>
                        </div>
                      </div>

                      {/* 桌面端 5 列表格布局 */}
                      <div className="hidden md:grid md:grid-cols-[200px_86px_84px_136px_1fr] gap-4 items-center">
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            style={{
                              background: 'var(--sb-pill-bg)',
                              color: 'var(--sb-text)',
                            }}
                            className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                          >
                            {initial}
                          </div>
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-[var(--sb-text)] truncate">
                              {m.displayName}
                            </div>
                            <div className="text-xs text-[var(--sb-text-subtle)] font-mono truncate">
                              @{m.username}
                            </div>
                          </div>
                        </div>
                        <div>{roleBadge}</div>
                        {statusIndicator}
                        <div className="text-xs text-[var(--sb-text-subtle)] font-mono">
                          {formatLastLogin(m.lastLoginAt)}
                        </div>
                        <div className="flex items-center justify-end gap-1.5">
                          {renderActions()}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* 底部静默说明 / 轻量操作反馈 */}
        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="px-4 sm:px-7 py-3 flex items-center justify-between gap-4 text-[11px] shrink-0"
        >
          {toast ? (
            <span className="inline-flex items-center gap-1.5 text-emerald-500 animate-sb-enter">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>{toast}</span>
            </span>
          ) : (
            <span className="text-[var(--sb-text-subtle)]">
              子账号共享你的 AI 模型与亚马逊店铺数据，首次登录需修改初始密码，不可查看或修改系统设置。
            </span>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
