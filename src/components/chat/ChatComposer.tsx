'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import { ModelProfile } from '@/hooks/useHarnessSession';
import { Tooltip } from '../Tooltip';
import { ModelPickerPopover, QueuedPromptsBar, SlashCommandMenu } from './ComposerPopovers';
import {
  filterSlashCommands,
  findExactSlashCommand,
  SlashCommandItem,
} from './slash-commands';
import { TokenRingIndicator } from './TokenRingIndicator';
import { clearSessionDraft, loadSessionDraft, saveSessionDraft } from './message-utils';

interface ChatComposerProps {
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
}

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
}: ChatComposerProps) {
  const [input, setInput] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashSelectedIdx, setSlashSelectedIdx] = useState(0);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [prevHistoryResetKey, setPrevHistoryResetKey] = useState(historyResetKey);
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null);
  const [prevSlashQuery, setPrevSlashQuery] = useState<string | null>(null);
  const draftBeforeHistoryRef = useRef('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const slashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // 渲染期在切换历史作用域时重置方向键游标，避免 useEffect 级联更新
  if (prevHistoryResetKey !== historyResetKey) {
    setPrevHistoryResetKey(historyResetKey);
    setHistoryIndex(-1);
  }

  // 切换会话 / 刷新恢复后，按用户与会话（含新会话）在渲染期同步回显未发送的本地草稿
  const nextDraftKey = draftReady ? `${userId ?? ''}::${sessionId ?? 'new'}` : null;
  if (nextDraftKey !== null && loadedDraftKey !== nextDraftKey) {
    setLoadedDraftKey(nextDraftKey);
    const saved = loadSessionDraft(userId, sessionId);
    setInput(saved);
    setHistoryIndex(-1);
    setSlashDismissed(saved.startsWith('/'));
  }

  useEffect(() => {
    draftBeforeHistoryRef.current = '';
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

  if (prevSlashQuery !== slashQuery) {
    setPrevSlashQuery(slashQuery);
    setSlashSelectedIdx(0);
  }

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
        <QueuedPromptsBar
          queuedPrompts={queuedPrompts}
          onSteerQueued={onSteerQueued}
          onRemoveQueued={onRemoveQueued}
        />

        <div className="relative">
          {slashMenuOpen && (
            <SlashCommandMenu
              commands={filteredSlashCommands}
              selectedIdx={slashSelectedIdx}
              itemRefs={slashItemRefs}
              onHoverIdx={setSlashSelectedIdx}
              onSelectCommand={(item) => executeSlashCommand(item)}
            />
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

              <ModelPickerPopover
                open={modelMenuOpen}
                models={models}
                activeModel={activeModel}
                canOpenSettings={canOpenSettings}
                menuRef={modelMenuRef}
                onToggle={() => setModelMenuOpen((v) => !v)}
                onSelectModel={(id) => {
                  onSelectModel(id);
                  setModelMenuOpen(false);
                }}
                onOpenSettings={() => {
                  setModelMenuOpen(false);
                  onOpenSettings();
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
