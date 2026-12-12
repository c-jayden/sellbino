'use client';

import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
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
import { Alert, AlertDescription, AlertTitle } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Bubble, BubbleContent } from '../ui/bubble';
import { Button } from '../ui/button';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '../ui/input-group';
import { Marker, MarkerContent } from '../ui/marker';
import { Message, MessageContent, MessageFooter, MessageHeader } from '../ui/message';
import { Spinner } from '../ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';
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

const feedbackOptions = [
  { rating: 'helpful', label: '准确', tip: '标记诊断准确 / 有用', Icon: ThumbsUp },
  { rating: 'needs_edit', label: '需修正', tip: '结论需补充条件或修正', Icon: PencilLine },
  { rating: 'false_positive', label: '误报', tip: '标记为误报或判断错误', Icon: Flag },
] as const;

/** https://ui.shadcn.com/docs/ai-elements/base/message — 使用自定义消息协议和中文 Markdown。 */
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
    return <Marker variant="separator"><MarkerContent>上下文已优化</MarkerContent></Marker>;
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
  const user = msg.role === 'user';
  const assistant = msg.role === 'assistant';
  const excerpt = () => stripMarkdownToPlainText(msg.content).slice(0, 140);
  const showFooter = !isStreamingThis && (msg.content || isInterrupted || (hasVisibleToolCard && timeText));
  const copies = [
    { key: 'plain', label: '纯文字', Icon: Copy },
    ...(assistant ? [{ key: 'md', label: 'Markdown', Icon: FileCode2 }] : []),
  ];

  function recordFeedback(rating: DiagnosticFeedbackRating) {
    const repeated = feedback?.rating === rating;
    if (!repeated) void onSubmitFeedback?.(msg.id, rating, undefined, excerpt());
    setNoteDraft(feedback?.note ?? '');
    setNoteOpen(rating !== 'helpful' || (repeated && !noteOpen));
  }

  return (
    <Message align={user ? 'end' : 'start'}>
      <MessageContent>
        {user && msg.isSteer && (
          <MessageHeader className="gap-1"><CornerDownRight className="size-3.5" />已补充到当前任务</MessageHeader>
        )}
        {msg.isSelfHeal && (
          <Badge variant="secondary"><Zap data-icon="inline-start" />{isStreamingThis ? '正在修复沙盒' : '沙盒修复记录'}</Badge>
        )}

        {dedupeToolCards(msg.toolCalls).map((call) => (
          <GenerativeUIRenderer key={call.callId} call={call} onOpenSandbox={onOpenSandbox} />
        ))}

        {(isWaitingForContent || isWaitingAfterTools) && (
          <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner aria-hidden />
            {status === 'self_healing' ? '正在修复沙盒看板…' :
              isWaitingAfterTools ? '已获取数据，正在整理结论…' : '正在准备数据…'}
          </div>
        )}

        {msg.content && (user ? (
          <Bubble align="end" variant="default" className="max-w-[90%] sm:max-w-[82%]">
            <BubbleContent className="whitespace-pre-wrap px-4 py-2.5 text-[15px] leading-6">{msg.content}</BubbleContent>
          </Bubble>
        ) : (
          <div className="sb-markdown min-w-0 text-[15px] leading-7">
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
        ))}

        {isInterrupted && (
          <Alert>
            <AlertTriangle />
            <AlertTitle>回复已中断</AlertTitle>
            <AlertDescription>{msg.interruptedReason || '页面关闭或连接中断，本次回复未完成。'}</AlertDescription>
          </Alert>
        )}

        {showFooter && (
          <MessageFooter className="flex-wrap gap-0.5 px-0 text-subtle">
            {msg.content && copies.map(({ key, label, Icon }) => {
              const action = `${msg.id}:${key}`;
              const copied = copiedActionKey === action;
              const title = `${copied ? '已复制' : '复制'}${label === 'Markdown' ? ' ' : ''}${label}`;
              return (
                <Tooltip key={key} content={title}>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="max-sm:size-11"
                    aria-label={title}
                    onClick={() => onCopy(action, assistant && key === 'plain'
                      ? stripMarkdownToPlainText(msg.content) : msg.content)}
                  >
                    {copied ? <Check /> : <Icon />}
                  </Button>
                </Tooltip>
              );
            })}
            {(isErrorMsg || isInterrupted) && canRetry && (
              <Button type="button" size="sm" variant="outline" onClick={() => onRetry?.(msg.id)}>
                <RotateCcw data-icon="inline-start" />重试
              </Button>
            )}
            {assistant && msg.content && !isErrorMsg && !isInterrupted && onSubmitFeedback && (
              <ToggleGroup
                aria-label="诊断反馈"
                size="sm"
                spacing={1}
                value={feedback ? [feedback.rating] : []}
                onValueChange={([rating]) => {
                  const choice = feedbackOptions.find((option) => option.rating === (rating ?? feedback?.rating));
                  if (choice) recordFeedback(choice.rating);
                }}
              >
                {feedbackOptions.map(({ rating, label, tip, Icon }) => (
                  <Tooltip key={rating} content={tip}>
                    <ToggleGroupItem value={rating} aria-label={tip} className="max-sm:size-11">
                      <Icon data-icon="inline-start" /><span className="hidden sm:inline">{label}</span>
                    </ToggleGroupItem>
                  </Tooltip>
                ))}
              </ToggleGroup>
            )}
            {timeText && <time className="px-1 font-normal tabular-nums">{timeText}</time>}
          </MessageFooter>
        )}

        {noteOpen && feedback && onSubmitFeedback && assistant && !isStreamingThis && (
          <form
            className="w-full max-w-lg"
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingNote(true);
              try {
                await onSubmitFeedback(msg.id, feedback.rating, noteDraft, excerpt());
                setNoteOpen(false);
              } finally {
                setSavingNote(false);
              }
            }}
          >
            <InputGroup>
              <InputGroupInput
                aria-label="诊断备注"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="补充原因，例如漏算在途货件"
                maxLength={400}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton type="submit" disabled={savingNote}>
                  {savingNote && <Spinner />} 保存
                </InputGroupButton>
                <InputGroupButton onClick={() => setNoteOpen(false)}>取消</InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </form>
        )}

        {assistant && isLatest && !busy && !hasPendingApproval && Boolean(msg.followups?.length) && (
          <div className="flex flex-wrap gap-2 py-1">
            {msg.followups?.map((suggestion) => (
              <Button key={suggestion} variant="outline" size="sm" className="h-auto min-h-8 max-w-full justify-start py-1.5 text-left whitespace-normal max-sm:min-h-11"
                onClick={() => onSelectFollowup(suggestion)}>
                {suggestion}
              </Button>
            ))}
          </div>
        )}
      </MessageContent>
    </Message>
  );
}
