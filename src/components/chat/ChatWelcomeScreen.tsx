'use client';

import { ArrowUpRight } from 'lucide-react';

export interface QuickPromptItem {
  label: string;
  desc: string;
  prompt: string;
}

interface ChatWelcomeScreenProps {
  quickPrompts: QuickPromptItem[];
  onSelectPrompt: (prompt: string) => void;
}

/** 空会话欢迎视图与快捷排查入口卡片 */
export function ChatWelcomeScreen({
  quickPrompts,
  onSelectPrompt,
}: ChatWelcomeScreenProps) {
  return (
    <div className="max-w-2xl w-full mx-auto animate-sb-enter">
      <div>
        <h2 className="text-xl sm:text-[28px] font-medium text-[var(--sb-text)] tracking-tight leading-snug">
          从库存、广告或 Listing 开始排查
        </h2>
        <p className="text-xs sm:text-sm text-[var(--sb-text-muted)] mt-2 leading-relaxed">
          直连店铺库存、在途货件与广告归因，高危变更均由你确认后执行
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-6">
          {quickPrompts.map((item) => (
            <button
              key={item.label}
              onClick={() => onSelectPrompt(item.prompt)}
              className="text-left glass-card glass-card-interactive rounded-xl p-3.5 sm:p-4 group cursor-pointer flex flex-col justify-between gap-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] sm:text-sm font-medium text-[var(--sb-text)] group-hover:text-[var(--sb-accent)] transition-colors duration-150 truncate">
                  {item.label}
                </span>
                <ArrowUpRight
                  className="w-3.5 h-3.5 text-[var(--sb-text-subtle)] group-hover:text-[var(--sb-accent)] transition-colors duration-150 shrink-0"
                  strokeWidth={1.75}
                />
              </div>
              <p className="text-xs text-[var(--sb-text-muted)] leading-relaxed line-clamp-1 sm:line-clamp-2">
                {item.desc}
              </p>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
