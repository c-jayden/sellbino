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
import { ContextUsage } from './ContextUsage';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '../ui/input-group';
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

/** https://ui.shadcn.com/docs/ai-elements/base/prompt-input — 草稿、命令与合并引导沿用会话协议。 */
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
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashSelectedIdx, setSlashSelectedIdx] = useState(0);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [prevHistoryResetKey, setPrevHistoryResetKey] = useState(historyResetKey);
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null);
  const [prevSlashQuery, setPrevSlashQuery] = useState<string | null>(null);
  const draftBeforeHistoryRef = useRef('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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

  const slashQuery = useMemo(() => {
    if (slashDismissed) return null;
    if (!input.startsWith('/')) return null;
    if (input.includes('\n') || input.includes(' ')) return null;
    return input.slice(1).trim().toLowerCase();
  }, [input, slashDismissed]);

  const filteredSlashCommands = useMemo(
    () => slashQuery === null ? [] : filterSlashCommands(slashQuery).filter(
      (item) => !hasPendingApproval || item.kind !== 'compact'
    ),
    [slashQuery, hasPendingApproval]
  );

  const slashMenuOpen = slashQuery !== null && filteredSlashCommands.length > 0;

  if (prevSlashQuery !== slashQuery) {
    setPrevSlashQuery(slashQuery);
    setSlashSelectedIdx(0);
  }

  const resetInput = () => {
    setInput('');
    setHistoryIndex(-1);
    draftBeforeHistoryRef.current = '';
    setSlashDismissed(false);
    clearSessionDraft(userId, sessionId);
  };

  const executeSlashCommand = (item: SlashCommandItem, steerNow = false) => {
    if (hasPendingApproval && item.kind === 'compact') return;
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

  // 切换历史记录后，避免延迟的光标定位打断用户已经开始的新输入。
  const showHistory = (index: number, text: string, position = text.length) => {
    const field = textareaRef.current;
    setHistoryIndex(index);
    updateInput(text);
    requestAnimationFrame(() => {
      if (field && field.value === text && document.activeElement === field) {
        field.setSelectionRange(position, position);
      }
    });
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
      showHistory(nextIdx, nextText, nextText.includes('\n') ? 0 : nextText.length);
      return;
    }

    if (e.key === 'ArrowDown' && !hasSelection && historyIndex !== -1) {
      const isOnLastLine = !input.slice(selEnd).includes('\n');
      if (!isOnLastLine) return;

      e.preventDefault();
      if (historyIndex === 0) {
        showHistory(-1, draftBeforeHistoryRef.current);
      } else {
        showHistory(historyIndex - 1, promptHistoryList[historyIndex - 1]);
      }
    }
  };

  const hasText = Boolean(input.trim());
  const queue = busy || hasPendingApproval;
  const blockedCompact = hasPendingApproval && input.trim().toLowerCase() === '/compact';
  const inputHint = hasPendingApproval ? '追问将排队，审批完成后发送'
    : busy ? 'Enter 排队，⌘ / Ctrl + Enter 合并引导' : '输入 SKU、ASIN 或问题，按 / 查看指令';

  return (
    <div className="shrink-0 px-3 pt-2 pb-3 sm:px-5 sm:pb-4">
      <form
        className="relative mx-auto max-w-3xl"
        onSubmit={(event) => { event.preventDefault(); handleSubmit(); }}
      >
        <QueuedPromptsBar
          queuedPrompts={queuedPrompts}
          onSteerQueued={hasPendingApproval ? undefined : onSteerQueued}
          onRemoveQueued={onRemoveQueued}
        />
        {blockedCompact && (
          <p role="status" className="mb-2 text-sm text-warning">请先完成审批，再压缩会话。</p>
        )}
        {slashMenuOpen && (
          <SlashCommandMenu
            commands={filteredSlashCommands}
            selectedIdx={slashSelectedIdx}
            onHoverIdx={setSlashSelectedIdx}
            onSelectCommand={executeSlashCommand}
          />
        )}
        <InputGroup className="rounded-xl">
          <InputGroupTextarea
            aria-label="输入运营问题"
            aria-haspopup="listbox"
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => {
              const next = e.target.value;
              updateInput(next);
              if (!next.startsWith('/')) setSlashDismissed(false);
              if (historyIndex !== -1) setHistoryIndex(-1);
            }}
            onBlur={() => { if (input.startsWith('/')) setSlashDismissed(true); }}
            onKeyDown={handleComposerKeyDown}
            placeholder={inputHint}
            className="max-h-32 min-h-11 overflow-y-auto px-3 py-3"
          />
          <InputGroupAddon align="block-end" className="gap-1">
            <ModelPickerPopover
              models={models}
              activeModel={activeModel}
              canOpenSettings={canOpenSettings}
              onSelectModel={onSelectModel}
              onOpenSettings={onOpenSettings}
            />
            <ContextUsage
              used={totalTokens}
              budget={tokenBudget}
              pct={tokenPct}
              canCompact={canCompact}
              isCompacting={isCompacting}
              onCompact={() => onExecuteCompact(false)}
            />
            <div className="ml-auto flex items-center gap-1">
              {busy && !isCompacting && onStop && (
                <Tooltip content="停止生成">
                  <InputGroupButton aria-label="停止生成" onClick={onStop} variant="secondary"
                    size="icon-sm" className="max-sm:size-10">
                    <Square />
                  </InputGroupButton>
                </Tooltip>
              )}
              {(!busy || isCompacting || !onStop || hasText) && (
                <Tooltip content={queue ? '加入待发队列 (Enter)' : '发送 (Enter)'}>
                  <InputGroupButton
                    type="submit"
                    size="icon-sm"
                    className="max-sm:size-10"
                    variant="default"
                    disabled={!hasText || blockedCompact}
                    aria-label={queue ? '加入待发队列' : '发送'}
                  >
                    <ArrowUp />
                  </InputGroupButton>
                </Tooltip>
              )}
            </div>
          </InputGroupAddon>
        </InputGroup>
      </form>
    </div>
  );
}
