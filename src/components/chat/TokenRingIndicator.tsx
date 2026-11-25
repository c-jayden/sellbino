'use client';

import React from 'react';
import { Loader2 } from 'lucide-react';
import { Tooltip } from '../Tooltip';

/** 极简 16px SVG 圆环 Token 水位计（过半可点击一键优化上下文，使用全局防越界 Tooltip） */
export function TokenRingIndicator({
  used,
  budget,
  pct,
  canCompact,
  isCompacting,
  onCompact,
}: {
  used: number;
  budget: number;
  pct: number;
  canCompact: boolean;
  isCompacting: boolean;
  onCompact: () => void;
}) {
  const r = 6;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - pct / 100);
  const strokeColor =
    pct > 80 ? 'var(--sb-danger)' : pct >= 50 ? 'var(--sb-warn)' : 'var(--sb-accent)';

  const tooltipContent = isCompacting
    ? '正在优化上下文...'
    : `${used.toLocaleString()} / ${budget.toLocaleString()} Tokens (${pct}%) · ${
        canCompact ? '点击优化上下文' : '超 50% 后可点击优化'
      }`;

  return (
    <Tooltip content={tooltipContent} side="top">
      <button
        type="button"
        disabled={!canCompact}
        aria-label="上下文 Token 占用"
        onClick={() => {
          if (canCompact) onCompact();
        }}
        className={`p-1 rounded-lg transition flex items-center ${
          canCompact ? 'hover:bg-slate-400/15 cursor-pointer' : 'cursor-default'
        }`}
      >
        {isCompacting ? (
          <Loader2 className="w-4 h-4 animate-spin text-[var(--sb-accent)]" />
        ) : (
          <svg width="16" height="16" viewBox="0 0 16 16" className="-rotate-90">
            <circle
              cx="8"
              cy="8"
              r={r}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.16"
              strokeWidth="2"
            />
            <circle
              cx="8"
              cy="8"
              r={r}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              style={{ transition: 'stroke-dashoffset 0.35s ease, stroke 0.25s ease' }}
            />
          </svg>
        )}
      </button>
    </Tooltip>
  );
}
