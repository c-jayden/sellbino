'use client';

import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export interface PasswordInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  wrapperClassName?: string;
}

/**
 * 统一带明文/密文切换小眼睛图标的密码输入框
 * 完整透传原生 input 属性，并在末尾预留图标空间防止文字遮挡。
 */
export function PasswordInput({
  className = '',
  wrapperClassName = '',
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className={`relative ${wrapperClassName}`}>
      <input
        {...props}
        type={visible ? 'text' : 'password'}
        className={`${className} pr-8`}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={visible ? '隐藏内容' : '显示明文'}
        title={visible ? '隐藏内容' : '显示明文'}
        onClick={() => setVisible((v) => !v)}
        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer"
      >
        {visible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}
