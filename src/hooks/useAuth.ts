'use client';

import { useCallback, useEffect, useState } from 'react';

export interface ClientAuthUser {
  id: string;
  username: string;
  displayName: string;
  role: 'user' | 'demo';
  parentUserId?: string | null;
  workspaceUserId?: string;
  isOwner?: boolean;
  mustChangePassword?: boolean;
  canApproveActions?: boolean;
}

const UNAUTHORIZED_EVENT = 'sellbino:unauthorized';
const SESSION_EXPIRED_MSG = '当前账号登录态已失效（可能已被移除或重置密码），请重新登录';

/** 任意前端 API 收到 401 时触发，立刻将当前用户安全退回登录页并给出明确提示 */
export function notifyUnauthorized() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  }
}

/**
 * 鉴权与会话生命周期 Hook：负责首屏拉取当前登录态、登录/注册/演示登录/改密/登出，
 * 并在页面聚焦或收到任意 API 401 事件时自动将已失效账号安全退回登录页。
 */
export function useAuth() {
  const [user, setUser] = useState<ClientAuthUser | null>(null);
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const evictToLogin = useCallback(() => {
    setUser((prev) => {
      if (!prev) return null;
      setSessionExpiredNotice(SESSION_EXPIRED_MSG);
      return null;
    });
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data: { ok?: boolean; user?: ClientAuthUser | null; registrationOpen?: boolean }) => {
        if (active) {
          setUser(data.user ?? null);
          setRegistrationOpen(Boolean(data.registrationOpen));
        }
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // 仅提取原始值作为 effect 依赖，避免 user 对象引用更新时重复重建定时器与事件监听
  const activeUserId = user?.id ?? null;
  const activeUserRole = user?.role ?? null;

  // 已登录非演示账号：监听全局 401 事件 + 窗口聚焦/每 15 秒静默校验登录态（被移除或改密时及时下线）
  useEffect(() => {
    if (!activeUserId || activeUserRole === 'demo') return;

    let cancelled = false;
    const checkSession = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/auth/me', { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as {
          ok?: boolean;
          user?: ClientAuthUser | null;
          registrationOpen?: boolean;
        };
        if (cancelled) return;
        setRegistrationOpen(Boolean(data.registrationOpen));
        if (!data.user) {
          evictToLogin();
        }
      } catch {
        // 网络抖动不误踢用户
      }
    };

    const onUnauthorized = () => evictToLogin();
    const onFocus = () => void checkSession();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void checkSession();
    };

    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const timer = window.setInterval(() => void checkSession(), 15_000);

    return () => {
      cancelled = true;
      window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(timer);
    };
  }, [activeUserId, activeUserRole, evictToLogin]);

  const login = useCallback(async (username: string, password: string) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = (await res.json()) as { ok?: boolean; user?: ClientAuthUser; error?: string };
    if (!res.ok || !data.ok || !data.user) {
      throw new Error(data.error || '登录失败');
    }
    setSessionExpiredNotice(null);
    setUser(data.user);
    return data.user;
  }, []);

  const register = useCallback(
    async (username: string, password: string, displayName?: string) => {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, displayName }),
      });
      const data = (await res.json()) as { ok?: boolean; user?: ClientAuthUser; error?: string };
      if (!res.ok || !data.ok || !data.user) {
        throw new Error(data.error || '注册失败');
      }
      setSessionExpiredNotice(null);
      setUser(data.user);
      return data.user;
    },
    []
  );

  const loginDemo = useCallback(async () => {
    const res = await fetch('/api/auth/demo', { method: 'POST' });
    const data = (await res.json()) as { ok?: boolean; user?: ClientAuthUser; error?: string };
    if (!res.ok || !data.ok || !data.user) {
      throw new Error(data.error || '演示账号登录失败');
    }
    setSessionExpiredNotice(null);
    setUser(data.user);
    return data.user;
  }, []);

  const changePassword = useCallback(async (newPassword: string, currentPassword?: string) => {
    const res = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword, currentPassword }),
    });
    if (res.status === 401) {
      notifyUnauthorized();
      throw new Error(SESSION_EXPIRED_MSG);
    }
    const data = (await res.json()) as { ok?: boolean; user?: ClientAuthUser; error?: string };
    if (!res.ok || !data.ok || !data.user) {
      throw new Error(data.error || '修改密码失败');
    }
    setUser(data.user);
    return data.user;
  }, []);

  const updateAccount = useCallback(
    async (payload: {
      username?: string;
      displayName?: string;
      currentPassword?: string;
      newPassword?: string;
    }) => {
      const res = await fetch('/api/auth/account', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        notifyUnauthorized();
        throw new Error(SESSION_EXPIRED_MSG);
      }
      const data = (await res.json()) as { ok?: boolean; user?: ClientAuthUser; error?: string };
      if (!res.ok || !data.ok || !data.user) {
        throw new Error(data.error || '更新个人账户失败');
      }
      setUser(data.user);
      if (typeof window !== 'undefined' && data.user.role !== 'demo') {
        try {
          window.localStorage.setItem('sellbino_last_username_v1', data.user.username);
        } catch {
          // ignore
        }
      }
      return data.user;
    },
    []
  );

  const logout = useCallback(async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setSessionExpiredNotice(null);
    setUser(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('session');
      window.history.replaceState({}, '', `${url.pathname}${url.search}`);
    }
  }, []);

  return {
    user,
    registrationOpen,
    sessionExpiredNotice,
    loading,
    login,
    register,
    loginDemo,
    changePassword,
    updateAccount,
    logout,
  };
}
