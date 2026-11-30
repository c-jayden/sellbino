'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type ThemeMode = ResolvedTheme;

const THEME_KEY = 'sellbino_theme_pref_v2';
const themeListeners = new Set<() => void>();

function emitThemeChange() {
  for (const listener of themeListeners) listener();
}

/**
 * 订阅主题外部数据源（同页手动切换 + 系统暗色媒体查询 + 跨标签页 storage 事件）。
 * 通过 useSyncExternalStore 接入而非 useEffect+setState，避免 SSR Hydration 闪烁及 React 19 规则警告。
 */
function subscribeThemeStore(callback: () => void) {
  themeListeners.add(callback);
  if (typeof window === 'undefined') {
    return () => {
      themeListeners.delete(callback);
    };
  }
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => callback();
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_KEY) callback();
  };
  mq.addEventListener('change', onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    themeListeners.delete(callback);
    mq.removeEventListener('change', onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** 从 localStorage 读取用户显式偏好的主题，未设置或异常时回退到 system */
function readStoredPreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const saved = window.localStorage.getItem(THEME_KEY) as ThemePreference | null;
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
      return saved;
    }
  } catch {
    // ignore
  }
  return 'system';
}

/** 将用户偏好（含 system 跟随）实时解析为最终生效的 light / dark */
function readResolvedTheme(): ResolvedTheme {
  if (typeof window === 'undefined') return 'light';
  const pref = readStoredPreference();
  if (pref === 'light' || pref === 'dark') return pref;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** 全局主题管理 Hook：同步 `<html data-theme>` 属性并支持跨组件/跨标签页即时联动 */
export function useTheme() {
  const preference = useSyncExternalStore<ThemePreference>(
    subscribeThemeStore,
    readStoredPreference,
    () => 'system'
  );
  const resolvedTheme = useSyncExternalStore<ResolvedTheme>(
    subscribeThemeStore,
    readResolvedTheme,
    () => 'light'
  );

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);

  const setThemePreference = useCallback((next: ThemePreference) => {
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // ignore
    }
    document.documentElement.dataset.theme =
      next === 'system'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : next;
    emitThemeChange();
  }, []);

  const toggleTheme = useCallback(() => {
    setThemePreference(resolvedTheme === 'light' ? 'dark' : 'light');
  }, [resolvedTheme, setThemePreference]);

  return {
    theme: resolvedTheme,
    preference,
    setThemePreference,
    toggleTheme,
  };
}
