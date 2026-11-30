'use client';

import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Copy,
  CornerDownRight,
  FileCode2,
  Flag,
  PencilLine,
  RotateCcw,
  ThumbsUp,
  Zap,
} from 'lucide-react';
import type { DiagnosticFeedbackRating } from '@/lib/db/feedback-db';
import { HarnessMessage, HarnessRunStatus } from '@/lib/harness/protocol';
import { GenerativeUIRenderer } from '../GenerativeUI';
import { Tooltip } from '../Tooltip';
import {
  dedupeToolCards,
  formatMessageTime,
  normalizeCjkMarkdown,
  remarkCjkStrong,
  stripMarkdownToPlainText,
} from './message-utils';

interface MessageItemProps {
  msg: HarnessMessage;
  isLatest: boolean;
  busy: boolean;
  status: HarnessRunStatus;
  hasPendingApproval: boolean;
  copiedActionKey: string | null;
  onCopy: (key: string, text: string) => void;
  onOpenSandbox: () => void;
  onSelectFollowup: (prompt: string) => void;
  onRetry?: (messageId: string) => void;
  feedback?: { rating: DiagnosticFeedbackRating; note: string };
  onSubmitFeedback?: (
    messageId: string,
    rating: DiagnosticFeedbackRating,
    note?: string,
    messageExcerpt?: string
  ) => Promise<void> | void;
}

/** 单条对话消息渲染组件（含大盘卡片去重、时间戳、纯文字/Markdown 复制与智能追问） */
export function MessageItem({
  msg,
  isLatest,
  busy,
  status,
  hasPendingApproval,
  copiedActionKey,
  onCopy,
  onOpenSandbox,
  onSelectFollowup,
  onRetry,
  feedback,
  onSubmitFeedback,
}: MessageItemProps) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  if (msg.isCompactionBoundary) {
    return (
      <div className="max-w-3xl mx-auto flex items-center gap-3 py-1 animate-sb-enter">
        <div className="flex-1 h-px" style={{ background: 'var(--sb-divider)' }} />
        <span className="text-[11px] text-[var(--sb-text-subtle)] px-2.5 py-0.5 rounded-full glass-card">
          上下文已优化
        </span>
        <div className="flex-1 h-px" style={{ background: 'var(--sb-divider)' }} />
      </div>
    );
  }

  const isWaitingForContent =
    msg.role === 'assistant' &&
    isLatest &&
    busy &&
    !msg.content &&
    (!msg.toolCalls || msg.toolCalls.length === 0);

  const isWaitingAfterTools =
    msg.role === 'assistant' &&
    isLatest &&
    busy &&
    !msg.content &&
    Boolean(
      msg.toolCalls &&
        msg.toolCalls.length > 0 &&
        msg.toolCalls.every((t) => t.status === 'completed')
    );

  const hasVisibleToolCard = Boolean(
    msg.toolCalls?.some((t) => t.status === 'pending' || Boolean(t.uiComponent))
  );

  const isStreamingThis = msg.role === 'assistant' && isLatest && busy;
  const isInterrupted = msg.role === 'assistant' && Boolean(msg.interrupted) && !isStreamingThis;
  const isErrorMsg =
    msg.role === 'assistant' &&
    !isStreamingThis &&
    !isInterrupted &&
    (Boolean(msg.isError) || msg.content.trim().startsWith('❌'));
  const canRetry = Boolean(onRetry && isLatest && !busy && !hasPendingApproval);

  if (
    msg.role === 'assistant' &&
    !msg.content &&
    !hasVisibleToolCard &&
    !isWaitingForContent &&
    !isWaitingAfterTools &&
    !isInterrupted
  ) {
    return null;
  }

  const timeText = formatMessageTime(msg.createdAt);
  const plainCopyKey = `${msg.id}:plain`;
  const mdCopyKey = `${msg.id}:md`;

  return (
    <div
      className={`group max-w-3xl mx-auto flex flex-col animate-sb-enter ${
        msg.role === 'user' ? 'items-end' : 'items-start'
      }`}
    >
      {msg.role === 'user' && msg.isSteer && (
        <div className="mb-1 px-1 inline-flex items-center gap-1 text-[11px] text-[var(--sb-text-subtle)] select-none">
          <CornerDownRight className="w-3 h-3" />
          <span>合并引导</span>
        </div>
      )}
      <div
        className={`min-w-0 ${
          msg.role === 'user'
            ? 'max-w-[90%] sm:max-w-[82%] rounded-2xl rounded-tr-sm px-3.5 sm:px-4 py-2.5 text-sm'
            : 'w-full'
        }`}
        style={
          msg.role === 'user'
            ? { background: 'var(--sb-user-bubble-bg)', color: 'var(--sb-user-bubble-text)' }
            : undefined
        }
      >
        {msg.isSelfHeal && (
          <div
            style={{ background: 'var(--sb-warn-soft)', color: 'var(--sb-warn)' }}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium mb-2"
          >
            <Zap className="w-3 h-3" />
            Sandbox Self-Healing 自动修复轮次
          </div>
        )}

        {dedupeToolCards(msg.toolCalls).map((call, cIdx, arr) => {
          const isLastBlockInMsg =
            !msg.content &&
            !isWaitingForContent &&
            !isWaitingAfterTools &&
            !isInterrupted &&
            cIdx === arr.length - 1;
          return (
            <div
              key={call.callId}
              className={`animate-sb-enter ${isLastBlockInMsg ? '' : 'mb-3'}`}
            >
              <GenerativeUIRenderer call={call} onOpenSandbox={onOpenSandbox} />
            </div>
          );
        })}

        {(isWaitingForContent || isWaitingAfterTools) && (
          <div className="inline-flex items-center gap-2.5 glass-card rounded-2xl px-4 py-2.5 text-xs text-[var(--sb-text-muted)] animate-sb-enter">
            <div className="flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--sb-accent)] sb-dot" />
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--sb-accent)] sb-dot" />
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--sb-accent)] sb-dot" />
            </div>
            <span>
              {status === 'self_healing'
                ? '正在自动修复沙盒看板代码...'
                : isWaitingAfterTools
                ? '数据已获取，正在整理分析结论...'
                : '正在分析你的问题并准备数据...'}
            </span>
          </div>
        )}

        {isInterrupted && !msg.content && (
          <div
            style={{ border: '0.5px solid var(--sb-card-border)' }}
            className="glass-card rounded-2xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap animate-sb-enter"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <div
                style={{ background: 'var(--sb-warn-soft)', color: 'var(--sb-warn)' }}
                className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--sb-text)]">
                  上次会话推理已中断
                </div>
                <p className="text-[11px] text-[var(--sb-text-muted)] mt-0.5 leading-relaxed">
                  {msg.interruptedReason || '页面关闭或连接中断，本次推理未完成。'}
                </p>
              </div>
            </div>
            {canRetry && (
              <button
                type="button"
                onClick={() => onRetry?.(msg.id)}
                style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium hover:opacity-85 transition cursor-pointer shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>重试</span>
              </button>
            )}
          </div>
        )}

        {msg.content && (
          <div
            className={
              msg.role === 'user'
                ? 'whitespace-pre-wrap'
                : 'glass-card rounded-2xl px-4 py-3 text-sm text-[var(--sb-text)] leading-relaxed sb-markdown animate-sb-enter'
            }
          >
            {msg.role === 'user' ? (
              msg.content
            ) : (
              <>
                <div className="min-w-0">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm, remarkCjkStrong]}
                    components={{
                      table: ({ children, ...props }) => (
                        <div className="sb-table-wrap">
                          <table {...props}>{children}</table>
                        </div>
                      ),
                    }}
                  >
                    {normalizeCjkMarkdown(msg.content)}
                  </ReactMarkdown>
                </div>
                {isInterrupted && (
                  <div className="mt-3 pt-2.5 hairline-t flex items-center justify-between gap-3 flex-wrap">
                    <div
                      style={{ color: 'var(--sb-warn)' }}
                      className="inline-flex items-center gap-1.5 text-[11px] font-medium"
                    >
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{msg.interruptedReason || '回复在生成途中被中断'}</span>
                    </div>
                    {canRetry && (
                      <button
                        type="button"
                        onClick={() => onRetry?.(msg.id)}
                        style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium hover:opacity-85 transition cursor-pointer shrink-0"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>重试</span>
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* 常驻快捷复制图标 + 悬浮显现的内侧时间戳（纯工具卡片消息桌面端不额外占位，顶对齐向下溢出避免与卡片底边重叠） */}
      {!isStreamingThis && (msg.content || isInterrupted || (hasVisibleToolCard && timeText)) && (
        <div
          className={`px-1 flex gap-1.5 text-[11px] text-[var(--sb-text-subtle)] ${
            msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'
          } ${
            msg.content || isInterrupted
              ? 'items-center mt-1'
              : 'items-center md:items-start mt-1 md:h-0 md:overflow-visible'
          }`}
        >
          {msg.content && (
            <>
              <Tooltip content={copiedActionKey === plainCopyKey ? '已复制纯文字' : '复制纯文字'}>
                <button
                  type="button"
                  aria-label="复制纯文字"
                  onClick={() =>
                    onCopy(
                      plainCopyKey,
                      msg.role === 'assistant' ? stripMarkdownToPlainText(msg.content) : msg.content
                    )
                  }
                  className="h-6 px-1.5 rounded-lg inline-flex items-center justify-center gap-1 text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
                >
                  {copiedActionKey === plainCopyKey ? (
                    <>
                      <Check style={{ color: 'var(--sb-success)' }} className="w-3.5 h-3.5" />
                      <span
                        style={{ color: 'var(--sb-success)' }}
                        className="sm:hidden text-[11px] font-medium"
                      >
                        已复制
                      </span>
                    </>
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </Tooltip>

              {msg.role === 'assistant' && (
                <Tooltip content={copiedActionKey === mdCopyKey ? '已复制 Markdown' : '复制 Markdown'}>
                  <button
                    type="button"
                    aria-label="复制 Markdown"
                    onClick={() => onCopy(mdCopyKey, msg.content)}
                    className="h-6 px-1.5 rounded-lg inline-flex items-center justify-center gap-1 text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)] transition-colors cursor-pointer"
                  >
                    {copiedActionKey === mdCopyKey ? (
                      <>
                        <Check style={{ color: 'var(--sb-success)' }} className="w-3.5 h-3.5" />
                        <span
                          style={{ color: 'var(--sb-success)' }}
                          className="sm:hidden text-[11px] font-medium"
                        >
                          已复制 MD
                        </span>
                      </>
                    ) : (
                      <FileCode2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                </Tooltip>
              )}
              {isErrorMsg && canRetry && (
                <button
                  type="button"
                  onClick={() => onRetry?.(msg.id)}
                  style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium hover:opacity-85 transition cursor-pointer ml-0.5"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>重试</span>
                </button>
              )}

              {msg.role === 'assistant' && !isErrorMsg && !isInterrupted && onSubmitFeedback && (
                <div className="inline-flex items-center gap-0.5 ml-1 pl-1.5 border-l border-[var(--sb-divider)]">
                  {(
                    [
                      {
                        rating: 'helpful' as const,
                        label: '准确',
                        tip: '标记诊断准确 / 有用',
                        color: 'var(--sb-success)',
                        soft: 'var(--sb-success-soft)',
                        Icon: ThumbsUp,
                      },
                      {
                        rating: 'needs_edit' as const,
                        label: '需修正',
                        tip: '结论需补充条件或修正',
                        color: 'var(--sb-warn)',
                        soft: 'var(--sb-warn-soft)',
                        Icon: PencilLine,
                      },
                      {
                        rating: 'false_positive' as const,
                        label: '误报',
                        tip: '标记为误报或判断错误',
                        color: 'var(--sb-danger)',
                        soft: 'var(--sb-danger-soft)',
                        Icon: Flag,
                      },
                    ] as const
                  ).map(({ rating, label, tip, color, soft, Icon }) => {
                    const active = feedback?.rating === rating;
                    return (
                      <Tooltip key={rating} content={tip}>
                        <button
                          type="button"
                          aria-label={tip}
                          onClick={() => {
                            const excerpt = stripMarkdownToPlainText(msg.content).slice(0, 140);
                            void onSubmitFeedback(msg.id, rating, undefined, excerpt);
                            if (rating !== 'helpful') {
                              setNoteDraft(feedback?.note ?? '');
                              setNoteOpen(true);
                            } else if (active) {
                              setNoteDraft(feedback?.note ?? '');
                              setNoteOpen((prev) => !prev);
                            } else {
                              setNoteOpen(false);
                            }
                          }}
                          style={active ? { background: soft, color } : undefined}
                          className={`h-6 px-1.5 rounded-lg inline-flex items-center gap-1 transition cursor-pointer ${
                            active
                              ? 'font-medium'
                              : 'text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] hover:bg-[var(--sb-pill-bg)]'
                          }`}
                        >
                          <Icon className="w-3 h-3" />
                          <span className={active ? 'inline' : 'hidden sm:inline'}>{label}</span>
                        </button>
                      </Tooltip>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {timeText && (
            <span className="font-mono tabular-nums px-0.5 opacity-75 md:opacity-0 md:group-hover:opacity-80 [@media(hover:none)]:opacity-75 transition-opacity duration-150 select-none">
              {timeText}
            </span>
          )}
        </div>
      )}

      {noteOpen && feedback && onSubmitFeedback && msg.role === 'assistant' && !isStreamingThis && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setSavingNote(true);
            try {
              const excerpt = stripMarkdownToPlainText(msg.content).slice(0, 140);
              await onSubmitFeedback(msg.id, feedback.rating, noteDraft, excerpt);
              setNoteOpen(false);
            } finally {
              setSavingNote(false);
            }
          }}
          className="mt-1.5 w-full max-w-lg flex items-center gap-1.5 glass-card rounded-xl px-2.5 py-1.5 text-xs animate-sb-enter"
        >
          <input
            type="text"
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            placeholder="补一句试点备注（如：漏了在途货件 / 新品期不算异常）..."
            maxLength={400}
            className="flex-1 min-w-0 bg-transparent text-xs text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={savingNote}
            style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
            className="px-2 py-0.5 rounded-lg text-[11px] font-medium hover:opacity-85 disabled:opacity-50 transition cursor-pointer shrink-0"
          >
            {savingNote ? '保存中' : '保存'}
          </button>
          <button
            type="button"
            onClick={() => setNoteOpen(false)}
            className="px-1.5 py-0.5 rounded-lg text-[11px] text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer shrink-0"
          >
            取消
          </button>
        </form>
      )}

      {/* AI 回复完毕后的智能追问建议胶囊 */}
      {msg.role === 'assistant' &&
        isLatest &&
        !busy &&
        !hasPendingApproval &&
        msg.followups &&
        msg.followups.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5 animate-sb-enter">
            {msg.followups.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => onSelectFollowup(suggestion)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl glass-card glass-card-interactive text-xs text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] transition cursor-pointer text-left"
              >
                <span>{suggestion}</span>
                <ArrowUpRight className="w-3 h-3 opacity-60 shrink-0" />
              </button>
            ))}
          </div>
        )}
    </div>
  );
}
