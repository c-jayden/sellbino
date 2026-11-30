'use client';

import React, { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

interface StatusNoticeProps {
  type?: 'ok' | 'err' | 'info';
  text: string;
  onClose: () => void;
  /** 显式传入 0 表示不自动关闭；不传时 ok/info 默认 4000ms，err 默认 0 */
  autoDismissMs?: number;
  action?: React.ReactNode;
  className?: string;
}

/**
 * 统一可关闭状态提示条：
 * - ok / info 类默认 4 秒后自动关闭（若传 autoDismissMs=0 或带 action 按钮则常驻），且始终支持点击 X 手动关闭；
 * - err 类默认常驻不自动消失，确保用户看清报错，同时支持点击 X 手动关闭。
 */
export function StatusNotice({
  type = 'info',
  text,
  onClose,
  autoDismissMs,
  action,
  className = '',
}: StatusNoticeProps) {
  const effectiveMs =
    autoDismissMs !== undefined ? autoDismissMs : type === 'err' || action ? 0 : 4000;

  useEffect(() => {
    if (!effectiveMs) return;
    const timer = window.setTimeout(onClose, effectiveMs);
    return () => window.clearTimeout(timer);
  }, [effectiveMs, text, onClose]);

  const toneClass =
    type === 'ok'
      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
      : type === 'err'
        ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
        : 'bg-slate-400/10 text-[var(--sb-text-muted)]';

  return (
    <div
      className={`rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-[11px] leading-relaxed animate-sb-enter ${toneClass} ${className}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {type === 'ok' ? (
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        ) : type === 'err' ? (
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <Info className="w-3.5 h-3.5 shrink-0" />
        )}
        <span className="min-w-0 break-words">{text}</span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {action}
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭提示"
          title="关闭"
          className="p-0.5 rounded-md opacity-65 hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/10 transition cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
