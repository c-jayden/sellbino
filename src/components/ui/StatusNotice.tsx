'use client';

import { Alert, AlertAction, AlertDescription } from './alert';
import { Button } from './button';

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

  return (
    <Alert variant={type === 'err' ? 'destructive' : 'default'} role={type === 'err' ? 'alert' : 'status'} className={className}>
      {type === 'ok' ? <CheckCircle2 className="text-success" /> : type === 'err' ? <AlertTriangle /> : <Info />}
      <AlertDescription className="min-w-0 break-words">
        {text}
        {action && <div className="mt-2">{action}</div>}
      </AlertDescription>
      <AlertAction>
        <Button type="button" variant="ghost" size="icon-xs" onClick={onClose} aria-label="关闭提示">
          <X />
        </Button>
      </AlertAction>
    </Alert>
  );
}
