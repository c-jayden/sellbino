'use client';

import React from 'react';

/**
 * SellBino 品牌 Logo（双倾斜圆角胶囊极简几何图形）
 * 默认使用 currentColor 渲染为深墨黑色（浅色模式纯黑，深色模式自适应高对比）
 */
export function SellBinoLogo({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <g transform="rotate(-16 50 50)">
        <rect x="14" y="18" width="72" height="26" rx="13" fill="currentColor" />
        <rect x="14" y="56" width="72" height="26" rx="13" fill="currentColor" />
      </g>
    </svg>
  );
}
