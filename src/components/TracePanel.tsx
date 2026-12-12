'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, CheckCircle2, History, ListChecks, PauseCircle, RotateCcw, ShieldAlert, Wrench,
} from 'lucide-react';
import type { HarnessCheckpoint, TraceStep } from '@/lib/harness/protocol';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import { Marker, MarkerContent } from '@/components/ui/marker';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger,
  TraceDescription, TraceIcon, TraceLine, TraceTitle,
} from '@/components/ui/trace';
import { ConfirmPopover } from './ConfirmPopover';

const TOOL_CN_LABELS: Record<string, string> = {
  diagnose_store_metrics: '店铺经营诊断',
  analyze_search_terms: '广告搜索词排查',
  check_inventory_risk: '断货风险预警',
  check_inbound_shipments: '在途货件追踪',
  list_ad_campaigns: '拉取广告活动',
  list_campaign_product_ads: '广告商品映射',
  research_competitor_keywords: '竞品词根调研',
  search_knowledge: '知识库混合检索',
  mutate_ad_campaign: '广告调价 / 暂停',
  add_negative_keywords: '添加广告否定词',
  propose_listing_update: 'Listing 优化提案',
  render_custom_dashboard: '生成交互沙盒',
  rename_current_session: '智能重命名会话',
};

const STEP_ICONS = {
  thought: ListChecks, tool_call: Wrench, approval: PauseCircle, sandbox_error: AlertTriangle,
  guardrail: ShieldAlert, final_answer: CheckCircle2,
};

// 巡检快照直接保存参数 JSON，交互会话另有权限和耗时字段。
function parseTool(step: TraceStep) {
  const name = step.title.match(/调用工具[：:\s]+([a-z0-9_]+)/i)?.[1];
  const detail = step.detail ?? '';
  const risk = detail.match(/权限等级:\s*([a-z_]+)/i)?.[1];
  const duration = detail.match(/耗时:\s*(\d+ms)/i)?.[1];
  const args = detail.match(/入参:\s*(\{[\s\S]*\})(?:\s*\|\s*耗时:|$)/)?.[1] ??
    (!risk && !duration ? detail : undefined);
  return {
    name,
    title: name ? TOOL_CN_LABELS[name] ?? name : step.title,
    permission: risk === 'require_approval' ? '需审批' : risk === 'safe_read' ? '只读' : undefined,
    duration: duration?.replace('ms', ' ms'),
    args: args && args !== '{}' ? args : undefined,
  };
}

// shadcn AI Elements · Tool  https://ui.shadcn.com/docs/ai-elements/base/tool
function ExecutionStep({ step, active }: { step: TraceStep; active: boolean }) {
  const Icon = STEP_ICONS[step.type];
  const tool = step.type === 'tool_call' ? parseTool(step) : null;
  const running = active && step.status === 'running';
  const error = step.status === 'error';
  const halted = step.status === 'paused' || step.status === 'warning';
  const title = tool?.title ?? step.title;
  const planning = step.type === 'thought';
  const clock = new Date(step.timestamp).toLocaleTimeString('zh-CN', { hour12: false });
  const line = (
    <TraceLine status={error ? 'error' : running ? 'running' : undefined} className="w-full py-1">
      <TraceIcon className={cn(
        'size-6 rounded-full',
        error ? 'bg-destructive/10 text-destructive'
          : halted ? 'bg-warning/10 text-warning'
          : step.type === 'final_answer' ? 'bg-success/10 text-success'
          : planning || running ? 'bg-selected text-ink'
          : 'bg-card text-muted-foreground'
      )}>
        {running ? <Spinner /> : planning && step.stepIndex > 0 ? (
          <span className="text-[13px] font-semibold tabular-nums">{step.stepIndex}</span>
        ) : <Icon className="size-3.5" />}
      </TraceIcon>
      <TraceTitle className={cn(
        'flex-1 whitespace-normal text-pretty [overflow-wrap:anywhere]',
        planning || halted || step.type === 'final_answer' ? !error && 'font-medium text-foreground' : 'text-[13px]'
      )}>
        {planning && step.stepIndex > 0 && <span className="sr-only">第 {step.stepIndex} 步 </span>}
        {title}
        {error && <span className="sr-only">执行失败</span>}
      </TraceTitle>
      <TraceDescription className="text-xs text-subtle">
        {running ? '执行中' : tool?.duration || <time>{clock}</time>}
      </TraceDescription>
    </TraceLine>
  );
  if (!step.detail && !tool?.name) return line;
  return (
    <TraceCollapsible
      defaultOpen={error}
      className="relative before:absolute before:top-9 before:-bottom-2 before:left-4 before:w-px before:bg-border last:before:hidden sm:before:top-8"
    >
      <TraceCollapsibleTrigger className="relative min-h-11 w-full gap-1.5 px-1 hover:bg-muted/60 sm:min-h-10">
        {line}
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="mt-0 mb-2 ml-4 border-l-0 pl-5">
        {tool ? (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              {tool.name && <code className="break-all">{tool.name}</code>}
              {tool.permission && <Badge variant="secondary">{tool.permission}</Badge>}
              {tool.duration && <time className="tabular-nums">{clock}</time>}
            </div>
            {tool.args && (
              <CodeBlock size="sm">
                <CodeBlockContent aria-label="工具入参" wrap className="max-h-48">{tool.args}</CodeBlockContent>
              </CodeBlock>
            )}
          </div>
        ) : (
          <p className="max-h-56 overflow-y-auto whitespace-pre-wrap text-[13px] [overflow-wrap:anywhere]">{step.detail}</p>
        )}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

interface TraceTimelineProps {
  traces: TraceStep[];
  checkpoints?: HarnessCheckpoint[];
  busy?: boolean;
  onRestoreCheckpoint?: (cp: HarnessCheckpoint) => void;
}

export function TraceTimeline({
  traces, checkpoints = [], busy = false, onRestoreCheckpoint,
}: TraceTimelineProps) {
  const [filter, setFilter] = useState('all');
  const [restore, setRestore] = useState<HarnessCheckpoint | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tools = traces.filter((step) => step.type === 'tool_call').length;
  const snapshots = new Map(checkpoints.map((cp) => [cp.traces.at(-1)?.id, cp]));
  const steps = filter === 'key'
    ? traces.filter((step) => step.type !== 'thought' || snapshots.has(step.id))
    : traces;

  useEffect(() => {
    if (filter === 'checkpoints') return;
    const frame = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [traces.length, checkpoints.length, filter]);

  if (!traces.length && !checkpoints.length) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon"><Activity /></EmptyMedia>
          <EmptyTitle>暂无执行轨迹</EmptyTitle>
          <EmptyDescription>发送指令后可在这里查看执行步骤、工具调用和会话快照。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  // shadcn AI Elements · Checkpoint  https://ui.shadcn.com/docs/ai-elements/base/checkpoint
  function checkpoint(cp: HarnessCheckpoint, index?: number) {
    return (
      <Marker key={cp.id} variant={index === undefined ? 'separator' : 'border'} className="my-2">
        <MarkerContent className={cn(
          'flex min-w-0 flex-1 items-center justify-between gap-2 text-[13px]',
          index === undefined && 'max-w-[calc(100%-1.5rem)]'
        )}>
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {index !== undefined && <Badge variant="secondary" className="mr-1">#{index}</Badge>}
            {cp.label}
            {index !== undefined && (
              <span className="mt-1 block text-[13px] tabular-nums">
                {cp.messages.length} 条消息 · {cp.traces.length} 步 · {cp.totalTokens.toLocaleString()} Tokens
              </span>
            )}
          </span>
          {onRestoreCheckpoint && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-9" onClick={() => setRestore(cp)}>
              <RotateCcw data-icon="inline-start" />{index === undefined ? '回滚到此' : '回滚'}
            </Button>
          )}
        </MarkerContent>
      </Marker>
    );
  }

  return (
    <Tabs className="h-full min-h-0 gap-0" value={filter} onValueChange={(value) => setFilter(String(value))}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-divider px-3 py-2">
        <span className="text-[13px] text-muted-foreground tabular-nums">{traces.length} 条记录 · {tools} 次调用</span>
        <TabsList aria-label="筛选执行轨迹" className="min-h-11 sm:min-h-9">
          <TabsTrigger value="all">全部</TabsTrigger>
          <TabsTrigger value="key">关键</TabsTrigger>
          <TabsTrigger value="checkpoints">快照 {checkpoints.length}</TabsTrigger>
        </TabsList>
      </div>
      {filter === 'checkpoints' ? (
        <TabsContent value="checkpoints" className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
          {checkpoints.length ? checkpoints.toReversed().map((cp, i) => checkpoint(cp, checkpoints.length - i)) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon"><History /></EmptyMedia>
                <EmptyTitle>暂无可回滚快照</EmptyTitle>
                <EmptyDescription>任务完成、压缩会话或进入审批前会自动保存快照。</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </TabsContent>
      ) : (
        <TabsContent key={filter} value={filter} ref={scrollRef} className="min-h-0 overflow-y-auto px-3 py-2">
          <Trace className="gap-0">
            {steps.map((step) => {
              const cp = snapshots.get(step.id);
              return (
                <Fragment key={step.id}>
                  <ExecutionStep step={step} active={busy && step === traces.at(-1)} />
                  {cp && checkpoint(cp)}
                </Fragment>
              );
            })}
          </Trace>
        </TabsContent>
      )}
      <ConfirmPopover
        open={Boolean(restore)}
        title="回滚到此快照？"
        description={restore ? `将恢复到「${restore.label}」并移除后续对话和轨迹。已提交的店铺变更不会撤销。` : undefined}
        confirmLabel="确认回滚"
        tone="accent"
        onCancel={() => setRestore(null)}
        onConfirm={() => {
          if (restore) onRestoreCheckpoint?.(restore);
          setRestore(null);
        }}
      />
    </Tabs>
  );
}
