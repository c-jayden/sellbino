'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronDown,
  CornerDownRight,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import { ModelProfile } from '@/hooks/useHarnessSession';
import { Tooltip } from '../Tooltip';
import {
  filterSlashCommands,
  findExactSlashCommand,
  SlashCommandItem,
} from './slash-commands';
import { TokenRingIndicator } from './TokenRingIndicator';
import { clearSessionDraft, loadSessionDraft, saveSessionDraft } from './message-utils';

/** 底部复合输入区（待发队列 + `/` 快捷指令浮层 + 方向键历史提示词 + Token 圆环 + 模型切换） */
export function ChatComposer({
  userId,
  sessionId = null,
  draftReady = true,
  busy,
  hasPendingApproval,
  isCompacting,
  canCompact,
  totalTokens,
  tokenBudget,
  tokenPct,
  models,
  activeModel,
  queuedPrompts,
  promptHistoryList,
  historyResetKey,
  canOpenSettings,
  onSelectModel,
  onSubmitPrompt,
  onStop,
  onExecuteCompact,
  onCreateSession,
  onRemoveQueued,
  onSteerQueued,
  onOpenSettings,
}: {
  userId?: string;
  sessionId?: string | null;
  draftReady?: boolean;
  busy: boolean;
  hasPendingApproval: boolean;
  isCompacting: boolean;
  canCompact: boolean;
  totalTokens: number;
  tokenBudget: number;
  tokenPct: number;
  models: ModelProfile[];
  activeModel: ModelProfile;
  queuedPrompts: string[];
  promptHistoryList: string[];
  historyResetKey: string;
  canOpenSettings: boolean;
  onSelectModel: (modelId: string) => void;
  onSubmitPrompt: (text: string, steerNow?: boolean) => void;
  onStop?: () => void;
  onExecuteCompact: (steerNow?: boolean) => void;
  onCreateSession?: () => void;
  onRemoveQueued: (index: number) => void;
  onSteerQueued: (index: number) => void;
  onOpenSettings: () => void;
}) {
  const [input, setInput] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashSelectedIdx, setSlashSelectedIdx] = useState(0);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const draftBeforeHistoryRef = useRef('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const slashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setHistoryIndex(-1);
  }, [historyResetKey]);

  // 切换会话 / 刷新恢复后，按用户与会话（含新会话）回显未发送的本地草稿
  useEffect(() => {
    if (!draftReady) return;
    const saved = loadSessionDraft(userId, sessionId);
    setInput(saved);
    setHistoryIndex(-1);
    draftBeforeHistoryRef.current = '';
    setSlashDismissed(saved.startsWith('/'));
  }, [userId, sessionId, draftReady]);

  const updateInput = (nextVal: string) => {
    setInput(nextVal);
    if (draftReady) {
      saveSessionDraft(userId, sessionId, nextVal);
    }
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(120, Math.max(24, el.scrollHeight))}px`;
  }, [input]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const slashQuery = useMemo(() => {
    if (slashDismissed) return null;
    if (!input.startsWith('/')) return null;
    if (input.includes('\n') || input.includes(' ')) return null;
    return input.slice(1).trim().toLowerCase();
  }, [input, slashDismissed]);

  const filteredSlashCommands = useMemo(
    () => (slashQuery === null ? [] : filterSlashCommands(slashQuery)),
    [slashQuery]
  );

  const slashMenuOpen = slashQuery !== null && filteredSlashCommands.length > 0;

  useEffect(() => {
    setSlashSelectedIdx(0);
  }, [slashQuery]);

  // 上下方向键切换快捷指令时，自动滚动定位到当前高亮项
  useEffect(() => {
    if (!slashMenuOpen) return;
    slashItemRefs.current[slashSelectedIdx]?.scrollIntoView({
      block: 'nearest',
    });
  }, [slashSelectedIdx, slashMenuOpen]);

  const resetInput = () => {
    setInput('');
    setHistoryIndex(-1);
    draftBeforeHistoryRef.current = '';
    setSlashDismissed(false);
    clearSessionDraft(userId, sessionId);
  };

  const executeSlashCommand = (item: SlashCommandItem, steerNow = false) => {
    resetInput();
    if (item.kind === 'new_session') {
      onCreateSession?.();
      return;
    }
    if (item.kind === 'compact') {
      onExecuteCompact(steerNow);
      return;
    }
    if (item.prompt) {
      onSubmitPrompt(item.prompt, steerNow);
    }
  };

  const handleSubmit = (steerNow = false) => {
    const val = input.trim();
    if (!val) return;
    if (val.startsWith('/') && !val.includes(' ')) {
      const exact = findExactSlashCommand(val);
      if (exact) {
        executeSlashCommand(exact, steerNow);
        return;
      }
    }
    resetInput();
    onSubmitPrompt(val, steerNow);
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (slashMenuOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashSelectedIdx((idx) => (idx + 1) % filteredSlashCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashSelectedIdx(
          (idx) => (idx - 1 + filteredSlashCommands.length) % filteredSlashCommands.length
        );
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        const chosen = filteredSlashCommands[slashSelectedIdx] ?? filteredSlashCommands[0];
        if (chosen) executeSlashCommand(chosen, e.metaKey || e.ctrlKey);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e.metaKey || e.ctrlKey);
      return;
    }

    const el = e.currentTarget;
    const selStart = el.selectionStart ?? 0;
    const selEnd = el.selectionEnd ?? 0;
    const hasSelection = selStart !== selEnd;

    if (e.key === 'ArrowUp' && !hasSelection && promptHistoryList.length > 0) {
      const isOnFirstLine = !input.slice(0, selStart).includes('\n');
      const canEnterHistory =
        historyIndex !== -1
          ? isOnFirstLine
          : input.length === 0 || (selStart === 0 && selEnd === 0);
      if (!canEnterHistory) return;

      e.preventDefault();
      if (historyIndex === -1) draftBeforeHistoryRef.current = input;
      const nextIdx = Math.min(historyIndex + 1, promptHistoryList.length - 1);
      const nextText = promptHistoryList[nextIdx];
      setHistoryIndex(nextIdx);
      updateInput(nextText);
      requestAnimationFrame(() => {
        const target = textareaRef.current;
        if (!target) return;
        const pos = nextText.includes('\n') ? 0 : nextText.length;
        target.setSelectionRange(pos, pos);
      });
      return;
    }

    if (e.key === 'ArrowDown' && !hasSelection && historyIndex !== -1) {
      const isOnLastLine = !input.slice(selEnd).includes('\n');
      if (!isOnLastLine) return;

      e.preventDefault();
      if (historyIndex === 0) {
        const draft = draftBeforeHistoryRef.current;
        setHistoryIndex(-1);
        updateInput(draft);
        requestAnimationFrame(() => {
          textareaRef.current?.setSelectionRange(draft.length, draft.length);
        });
      } else {
        const nextIdx = historyIndex - 1;
        const nextText = promptHistoryList[nextIdx];
        setHistoryIndex(nextIdx);
        updateInput(nextText);
        requestAnimationFrame(() => {
          textareaRef.current?.setSelectionRange(nextText.length, nextText.length);
        });
      }
    }
  };

  return (
    <div className="shrink-0 px-3 sm:px-5 pb-3 sm:pb-4 pt-2">
      <div className="max-w-3xl mx-auto">
        {queuedPrompts.length > 0 && (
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
        )}

        <div className="relative">
          {slashMenuOpen && (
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
                {filteredSlashCommands.map((item, idx) => {
                  const active = idx === slashSelectedIdx;
                  return (
                    <button
                      key={item.command}
                      ref={(el) => {
                        slashItemRefs.current[idx] = el;
                      }}
                      type="button"
                      onMouseEnter={() => setSlashSelectedIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        executeSlashCommand(item);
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
                          <div className="text-[11px] text-[var(--sb-text-subtle)] truncate">
                            {item.desc}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="rounded-xl hairline-input px-3.5 pt-2.5 pb-2">
            <div className="flex items-end gap-2 pb-2">
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  updateInput(nextVal);
                  if (!nextVal.startsWith('/')) {
                    setSlashDismissed(false);
                  }
                  if (historyIndex !== -1) setHistoryIndex(-1);
                }}
                onBlur={() => {
                  if (input.startsWith('/')) {
                    setSlashDismissed(true);
                  }
                }}
                onKeyDown={handleComposerKeyDown}
                placeholder={
                  busy
                    ? '处理中，Enter 排队 · ⌘+Enter 合并引导 · / 调出指令'
                    : hasPendingApproval
                    ? '高危操作待审批，请先在上方确认'
                    : '输入 SKU、ASIN 或运营问题，输入 / 调出指令'
                }
                className="flex-1 bg-transparent text-sm leading-6 text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none resize-none max-h-32 overflow-y-auto py-0.5"
              />
              {busy && !isCompacting && onStop && !input.trim() ? (
                <Tooltip content="停止生成">
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label="停止生成"
                    style={{
                      background: 'var(--sb-pill-bg)',
                      border: '1px solid var(--sb-card-border)',
                      color: 'var(--sb-text)',
                    }}
                    className="w-7 h-7 rounded-lg hover:opacity-85 flex items-center justify-center transition-[opacity,background-color] duration-150 cursor-pointer shrink-0"
                  >
                    <Square className="w-3 h-3 fill-current" />
                  </button>
                </Tooltip>
              ) : (
                <div className="flex items-center gap-1.5 shrink-0">
                  {busy && !isCompacting && onStop && (
                    <Tooltip content="停止当前生成">
                      <button
                        type="button"
                        onClick={onStop}
                        aria-label="停止当前生成"
                        style={{
                          background: 'var(--sb-pill-bg)',
                          border: '1px solid var(--sb-card-border)',
                          color: 'var(--sb-text-muted)',
                        }}
                        className="w-7 h-7 rounded-lg hover:text-[var(--sb-text)] flex items-center justify-center transition-colors duration-150 cursor-pointer shrink-0"
                      >
                        <Square className="w-2.5 h-2.5 fill-current" />
                      </button>
                    </Tooltip>
                  )}
                  <Tooltip content={busy ? '加入待发队列 (Enter)' : '发送 (Enter)'}>
                    <button
                      type="button"
                      disabled={!input.trim()}
                      onClick={() => handleSubmit(false)}
                      aria-label={busy ? '加入待发队列' : '发送'}
                      style={{ background: 'var(--sb-accent)' }}
                      className="w-7 h-7 rounded-lg hover:opacity-90 text-white flex items-center justify-center transition-opacity duration-150 disabled:opacity-30 cursor-pointer shrink-0"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                  </Tooltip>
                </div>
              )}
            </div>

            <div
              style={{ borderTop: '1px solid var(--sb-divider)' }}
              className="flex items-center justify-end pt-1.5 gap-2"
            >
              <TokenRingIndicator
                used={totalTokens}
                budget={tokenBudget}
                pct={tokenPct}
                canCompact={canCompact}
                isCompacting={isCompacting}
                onCompact={() => onExecuteCompact(false)}
              />

              <div ref={modelMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setModelMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[var(--sb-pill-bg)] text-xs text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition-colors cursor-pointer"
                >
                  <span className="font-medium">{activeModel.label || activeModel.modelName}</span>
                  <ChevronDown className="w-3 h-3 opacity-70" />
                </button>

                {modelMenuOpen && (
                  <div className="sb-float-surface absolute right-0 bottom-8 z-30 w-52 rounded-xl p-1 animate-sb-enter">
                    {models.map((m) => {
                      const selected = m.id === activeModel.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            onSelectModel(m.id);
                            setModelMenuOpen(false);
                          }}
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
                          onClick={() => {
                            setModelMenuOpen(false);
                            onOpenSettings();
                          }}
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
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
