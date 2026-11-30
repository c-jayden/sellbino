'use client';

import React from 'react';
import { ChevronDown, CornerDownRight, SlidersHorizontal, X } from 'lucide-react';
import type { ModelProfile } from '@/hooks/useHarnessSession';
import { Tooltip } from '../Tooltip';
import type { SlashCommandItem } from './slash-commands';

interface QueuedPromptsBarProps {
  queuedPrompts: string[];
  onSteerQueued: (index: number) => void;
  onRemoveQueued: (index: number) => void;
}

/** 输入框上方待发消息队列条（支持提前合并引导或移出） */
export function QueuedPromptsBar({
  queuedPrompts,
  onSteerQueued,
  onRemoveQueued,
}: QueuedPromptsBarProps) {
  if (queuedPrompts.length === 0) return null;

  return (
    <div className="mb-2 space-y-1 animate-sb-enter">
      {queuedPrompts.map((q, idx) => (
        <div
          key={`${q}-${idx}`}
          className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl glass-card text-xs"
        >
          <div className="flex items-center gap-2 min-w-0">
            <CornerDownRight className="w-3.5 h-3.5 text-[var(--sb-accent)] shrink-0" />
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-400/15 text-[var(--sb-text-muted)] shrink-0">
              队列 #{idx + 1}
            </span>
            <span className="truncate text-[var(--sb-text)]">{q}</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Tooltip content="中止当前等待，将本条与未完成请求合并后立即处理">
              <button
                type="button"
                onClick={() => onSteerQueued(idx)}
                style={{ color: 'var(--sb-accent)' }}
                className="px-2 py-0.5 rounded-md hover:bg-[var(--sb-pill-bg)] text-[11px] font-medium transition-colors cursor-pointer"
              >
                合并引导
              </button>
            </Tooltip>
            <Tooltip content="移出队列">
              <button
                type="button"
                aria-label="移出队列"
                onClick={() => onRemoveQueued(idx)}
                className="p-0.5 rounded text-[var(--sb-text-subtle)] hover:text-[var(--sb-danger)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          </div>
        </div>
      ))}
    </div>
  );
}

interface SlashCommandMenuProps {
  commands: SlashCommandItem[];
  selectedIdx: number;
  itemRefs: React.RefObject<Array<HTMLButtonElement | null>>;
  onHoverIdx: (idx: number) => void;
  onSelectCommand: (item: SlashCommandItem) => void;
}

/** 斜杠快捷指令浮层面板 */
export function SlashCommandMenu({
  commands,
  selectedIdx,
  itemRefs,
  onHoverIdx,
  onSelectCommand,
}: SlashCommandMenuProps) {
  return (
    <div
      onMouseDown={(e) => e.preventDefault()}
      className="sb-float-surface absolute left-0 right-0 bottom-full mb-2 rounded-xl p-1.5 z-40 max-h-72 overflow-y-auto animate-sb-enter"
    >
      <div className="px-2.5 py-1 flex items-center justify-between text-[11px] text-[var(--sb-text-subtle)]">
        <span>快捷指令</span>
        <span className="hidden sm:inline-flex items-center gap-1.5">
          <kbd className="sb-kbd">↑↓</kbd>
          <span>选择</span>
          <kbd className="sb-kbd">Enter</kbd>
          <span>执行</span>
          <kbd className="sb-kbd">Esc</kbd>
          <span>关闭</span>
        </span>
      </div>
      <div className="space-y-0.5 mt-0.5">
        {commands.map((item, idx) => {
          const active = idx === selectedIdx;
          return (
            <button
              key={item.command}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              onMouseEnter={() => onHoverIdx(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelectCommand(item);
              }}
              style={active ? { background: 'var(--sb-pill-bg)' } : undefined}
              className="w-full text-left px-2.5 py-2 rounded-lg flex items-center justify-between gap-3 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  style={{ background: 'var(--sb-pill-bg)' }}
                  className="w-7 h-7 rounded-md flex items-center justify-center shrink-0"
                >
                  {item.icon}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-[var(--sb-text)] truncate">
                      {item.label}
                    </span>
                    <span className="text-[11px] font-mono text-[var(--sb-accent)] shrink-0">
                      {item.command}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--sb-text-subtle)] truncate">{item.desc}</div>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface ModelPickerPopoverProps {
  open: boolean;
  models: ModelProfile[];
  activeModel: ModelProfile;
  canOpenSettings: boolean;
  menuRef: React.RefObject<HTMLDivElement | null>;
  onToggle: () => void;
  onSelectModel: (modelId: string) => void;
  onOpenSettings: () => void;
}

/** 底部模型选择浮层菜单 */
export function ModelPickerPopover({
  open,
  models,
  activeModel,
  canOpenSettings,
  menuRef,
  onToggle,
  onSelectModel,
  onOpenSettings,
}: ModelPickerPopoverProps) {
  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={onToggle}
        className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[var(--sb-pill-bg)] text-xs text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition-colors cursor-pointer"
      >
        <span className="font-medium">{activeModel.label || activeModel.modelName}</span>
        <ChevronDown className="w-3 h-3 opacity-70" />
      </button>

      {open && (
        <div className="sb-float-surface absolute right-0 bottom-8 z-30 w-52 rounded-xl p-1 animate-sb-enter">
          {models.map((m) => {
            const selected = m.id === activeModel.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelectModel(m.id)}
                style={
                  selected
                    ? { background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }
                    : undefined
                }
                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-between cursor-pointer ${
                  selected ? 'font-medium' : 'text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)]'
                }`}
              >
                <span className="truncate">{m.label || m.modelName}</span>
                <span className="text-[11px] opacity-65 font-mono tabular-nums ml-2">
                  {Math.round(m.tokenBudget / 1000)}k
                </span>
              </button>
            );
          })}
          {canOpenSettings && (
            <>
              <div className="my-1 hairline-b" />
              <button
                type="button"
                onClick={onOpenSettings}
                className="w-full flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)] transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                管理模型列表
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
