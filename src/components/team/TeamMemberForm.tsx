'use client';

import React from 'react';
import { Loader2 } from 'lucide-react';

interface TeamMemberFormProps {
  username: string;
  displayName: string;
  canApprove: boolean;
  busy: boolean;
  submitLabel: string;
  displayPlaceholder: string;
  monoUsername?: boolean;
  className?: string;
  style?: React.CSSProperties;
  usernameInputRef?: React.RefObject<HTMLInputElement | null>;
  onUsernameChange: (val: string) => void;
  onDisplayNameChange: (val: string) => void;
  onCanApproveChange: (val: boolean) => void;
  onSubmit: (e: React.SyntheticEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

/** 团队子账号内联表单条（复用于新增子账号与编辑子账号，消除重复表单 JSX） */
export function TeamMemberForm({
  username,
  displayName,
  canApprove,
  busy,
  submitLabel,
  displayPlaceholder,
  monoUsername = false,
  className = '',
  style,
  usernameInputRef,
  onUsernameChange,
  onDisplayNameChange,
  onCanApproveChange,
  onSubmit,
  onCancel,
}: TeamMemberFormProps) {
  return (
    <form
      noValidate
      onSubmit={onSubmit}
      style={style}
      className={`flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 animate-sb-enter ${className}`}
    >
      <input
        ref={usernameInputRef}
        type="text"
        value={username}
        onChange={(e) => onUsernameChange(e.target.value)}
        placeholder="用户名（3~24 位字母、数字或下划线）"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className={`w-full sm:flex-1 h-9 shrink-0 px-3 rounded-xl hairline-input text-xs text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none ${
          monoUsername ? 'font-mono' : ''
        }`}
      />
      <input
        type="text"
        value={displayName}
        onChange={(e) => onDisplayNameChange(e.target.value)}
        placeholder={displayPlaceholder}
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
            onClick={() => onCanApproveChange(false)}
            style={{ background: !canApprove ? 'var(--sb-pill-active-bg)' : 'transparent' }}
            className={`px-2.5 rounded-lg text-[11px] font-medium whitespace-nowrap transition cursor-pointer ${
              !canApprove ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
            }`}
          >
            仅查看
          </button>
          <button
            type="button"
            onClick={() => onCanApproveChange(true)}
            style={{ background: canApprove ? 'var(--sb-pill-active-bg)' : 'transparent' }}
            className={`px-2.5 rounded-lg text-[11px] font-medium whitespace-nowrap transition cursor-pointer ${
              canApprove ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
            }`}
          >
            允许审批
          </button>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="submit"
            disabled={busy}
            style={{ background: 'var(--sb-accent)' }}
            className="h-9 px-4 rounded-xl text-xs font-medium text-white whitespace-nowrap inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{submitLabel}</span>
          </button>
          <button
            type="button"
            onClick={onCancel}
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
