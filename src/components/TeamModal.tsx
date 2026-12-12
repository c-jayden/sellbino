'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Plus, Users } from 'lucide-react';
import { TeamMemberForm } from './team/TeamMemberForm';
import { TeamMemberRow } from './team/TeamMemberRow';
import { buildInviteTemplate, type TeamMember } from './team/types';
import { Alert, AlertDescription } from './ui/alert';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from './ui/empty';
import { Spinner } from './ui/spinner';
import { Separator } from './ui/separator';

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

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="flex max-h-[92dvh] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-h-[min(84dvh,680px)] sm:max-w-[min(94vw,860px)] sm:[&>[data-slot=dialog-close]]:top-6">
        <DialogHeader className="min-h-16 shrink-0 flex-row items-center justify-between gap-2 py-3 pr-14 pl-4 sm:min-h-20 sm:pr-16 sm:pl-7">
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold sm:text-xl">
            团队管理
            {!loading && <span className="text-sm font-normal text-muted-foreground tabular-nums">{members.length}</span>}
          </DialogTitle>
          {!adding && members.length > 0 && (
            <Button type="button" size="sm" className="min-h-11 sm:min-h-9" onClick={() => {
              setError(null);
              setAdding(true);
            }}>
              <Plus data-icon="inline-start" />
              添加子账号
            </Button>
          )}
        </DialogHeader>

        {/* 按需展开的新增条 */}
        {adding && (
          <TeamMemberForm
            username={username}
            displayName={displayName}
            canApprove={canApproveNew}
            busy={creating}
            submitLabel="创建"
            displayPlaceholder="选填"
            usernameInputRef={usernameInputRef}
            className="shrink-0 bg-muted/50 px-4 py-4 sm:px-7"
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
          <div className="mx-4 mb-4 sm:mx-7">
            <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>
          </div>
        )}

        {/* 主体：细线分隔成员表 */}
        <div className="min-h-0 overflow-y-auto px-4 pb-4 sm:px-7">
          {loading && members.length === 0 ? (
            <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner />
              加载中...
            </div>
          ) : members.length === 0 ? !adding && (
            <Empty className="min-h-56">
              <EmptyHeader>
                <EmptyMedia variant="icon"><Users /></EmptyMedia>
                <EmptyTitle>还没有团队子账号</EmptyTitle>
                <EmptyDescription>创建后可复制用户名和初始密码，发给团队成员。</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button type="button" className="max-sm:min-h-11" onClick={() => setAdding(true)}>
                  <Plus data-icon="inline-start" />
                  添加子账号
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <div>
              <div className="hidden md:grid md:grid-cols-[minmax(112px,1fr)_82px_72px_112px_156px] gap-4 pt-3 pb-2.5 text-[13px] font-medium text-muted-foreground">
                <span>成员</span>
                <span>权限</span>
                <span>密码状态</span>
                <span>上次登录</span>
                <span className="text-right">操作</span>
              </div>

              <Separator className="hidden md:block" />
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
                      className="border-b py-3"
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

        <div className="flex shrink-0 items-center gap-4 bg-muted/50 px-4 py-3.5 text-[13px] leading-5 sm:px-7" role="status">
          {toast ? (
            <span className="inline-flex items-center gap-1.5 text-success animate-sb-enter">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>{toast}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">
              子账号共享店铺数据和模型，首次登录需修改密码。仅主账号可管理系统设置。
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
