'use client';

import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type ThemeMode = ResolvedTheme;

const THEME_KEY = 'sellbino_theme_pref_v2';

function resolveSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function useTheme() {
  const [preference, setPreferenceState] = useState<ThemePreference>('system');
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>('light');

  const applyPreference = useCallback((pref: ThemePreference) => {
    const nextResolved: ResolvedTheme = pref === 'system' ? resolveSystemTheme() : pref;
    setResolvedTheme(nextResolved);
    document.documentElement.dataset.theme = nextResolved;
  }, []);

  useEffect(() => {
    let initial: ThemePreference = 'system';
    try {
      const saved = window.localStorage.getItem(THEME_KEY) as ThemePreference | null;
      if (saved === 'light' || saved === 'dark' || saved === 'system') {
        initial = saved;
      }
    } catch {
      // ignore
    }
    setPreferenceState(initial);
    applyPreference(initial);
  }, [applyPreference]);

  useEffect(() => {
    if (preference !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyPreference('system');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [preference, applyPreference]);

  const setThemePreference = useCallback(
    (next: ThemePreference) => {
      setPreferenceState(next);
      applyPreference(next);
      try {
        window.localStorage.setItem(THEME_KEY, next);
      } catch {
        // ignore
      }
    },
    [applyPreference]
  );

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
