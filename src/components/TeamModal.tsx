'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Loader2, Plus, Users, X } from 'lucide-react';
import { TeamMemberForm } from './team/TeamMemberForm';
import { TeamMemberRow } from './team/TeamMemberRow';
import { buildInviteTemplate, type TeamMember } from './team/types';
import { Tooltip } from './Tooltip';

interface TeamModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * 极简团队管理弹窗（Linear 风格：标题栏 + 按需展开的新增条 + 细线分隔成员表 + 图标操作列）
 */
export function TeamModal({
  open,
  onClose,
}: TeamModalProps) {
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

  const fetchMembersList = useCallback(async (): Promise<TeamMember[]> => {
    const res = await fetch('/api/team');
    const data = (await res.json()) as {
      ok?: boolean;
      members?: TeamMember[];
      error?: string;
    };
    if (!res.ok || !data.ok) {
      throw new Error(data.error || '加载团队成员失败');
    }
    return data.members ?? [];
  }, []);

  const [prevOpen, setPrevOpen] = useState(false);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setLoading(true);
      setError(null);
      setToast(null);
      setAdding(false);
      setEditingId(null);
      setConfirmResetId(null);
      setConfirmDeleteId(null);
    } else {
      setCopiedMemberId(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchMembersList()
      .then((list) => {
        if (!cancelled) setMembers(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载团队成员失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, fetchMembersList]);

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

  const handleCreate = async (e: React.SyntheticEvent<HTMLFormElement>) => {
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
          <TeamMemberForm
            username={username}
            displayName={displayName}
            canApprove={canApproveNew}
            busy={creating}
            submitLabel="创建"
            displayPlaceholder="显示名称（选填，如 运营专员）"
            usernameInputRef={usernameInputRef}
            style={{ background: 'var(--sb-card-bg)' }}
            className="px-4 sm:px-7 py-3.5 hairline-b shrink-0"
            onUsernameChange={setUsername}
            onDisplayNameChange={setDisplayName}
            onCanApproveChange={setCanApproveNew}
            onSubmit={handleCreate}
            onCancel={() => {
              setAdding(false);
              setError(null);
            }}
          />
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
              <div className="hidden md:grid md:grid-cols-[200px_86px_84px_136px_1fr] gap-4 pb-2.5 hairline-b text-[11px] font-medium text-[var(--sb-text-subtle)]">
                <span>成员</span>
                <span>权限</span>
                <span>状态</span>
                <span>上次登录</span>
                <span className="text-right">操作</span>
              </div>

              <div>
                {members.map((m) =>
                  editingId === m.id ? (
                    <TeamMemberForm
                      key={m.id}
                      username={editUsername}
                      displayName={editDisplayName}
                      canApprove={editCanApprove}
                      busy={editBusy}
                      submitLabel="保存"
                      displayPlaceholder="显示名称"
                      monoUsername
                      className="py-3 hairline-b"
                      onUsernameChange={setEditUsername}
                      onDisplayNameChange={setEditDisplayName}
                      onCanApproveChange={setEditCanApprove}
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleSaveEdit(m.id);
                      }}
                      onCancel={() => {
                        setEditingId(null);
                        setError(null);
                      }}
                    />
                  ) : (
                    <TeamMemberRow
                      key={m.id}
                      member={m}
                      isCopied={copiedMemberId === m.id}
                      isConfirmingReset={confirmResetId === m.id}
                      isConfirmingDelete={confirmDeleteId === m.id}
                      resetBusy={resetBusyId === m.id}
                      deleteBusy={deleteBusyId === m.id}
                      onCopyCredentials={(member) => void copyCredentials(member)}
                      onStartEdit={(member) => {
                        setConfirmResetId(null);
                        setConfirmDeleteId(null);
                        setError(null);
                        setEditingId(member.id);
                        setEditUsername(member.username);
                        setEditDisplayName(member.displayName);
                        setEditCanApprove(member.canApproveActions);
                      }}
                      onRequestReset={(id) => {
                        setConfirmDeleteId(null);
                        setConfirmResetId(id);
                      }}
                      onCancelReset={() => setConfirmResetId(null)}
                      onConfirmReset={(member) => void handleResetPassword(member)}
                      onRequestDelete={(id) => {
                        setConfirmResetId(null);
                        setConfirmDeleteId(id);
                      }}
                      onCancelDelete={() => setConfirmDeleteId(null)}
                      onConfirmDelete={(id) => void handleDelete(id)}
                    />
                  )
                )}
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
