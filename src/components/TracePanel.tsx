'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  PauseCircle,
  RotateCcw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { HarnessCheckpoint, TraceStep } from '@/lib/harness/protocol';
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

interface ParsedToolDetail {
  riskLabel?: string;
  isHighRisk?: boolean;
  durationLabel?: string;
  argsText?: string;
  plainText?: string;
}

/** 解析工具执行轨迹的 detail 文本，提取权限等级、耗时与 JSON 入参供结构化展示 */
function parseToolDetail(detail?: string): ParsedToolDetail {
  if (!detail) return {};
  const riskMatch = detail.match(/权限等级:\s*([a-z_]+)/i);
  const durationMatch = detail.match(/耗时:\s*(\d+ms)/i);
  const argsMatch = detail.match(/入参:\s*(\{[\s\S]*?\})(?:\s*\|\s*耗时:|$)/);

  if (!riskMatch && !argsMatch) {
    return { plainText: detail };
  }

  const riskRaw = riskMatch?.[1];
  const isHighRisk = riskRaw === 'require_approval';
  const riskLabel = isHighRisk ? '高危审批' : riskRaw === 'safe_read' ? '只读' : undefined;
  const rawArgs = argsMatch?.[1]?.trim();
  const argsText = rawArgs && rawArgs !== '{}' ? rawArgs : undefined;

  return {
    riskLabel,
    isHighRisk,
    durationLabel: durationMatch?.[1],
    argsText,
  };
}

/** 将英文工具调用标题映射为可读中文名称，并保留原始 toolName 作为副标题 */
function formatTraceTitle(step: TraceStep): { title: string; subtitle?: string } {
  if (step.type === 'tool_call') {
    const match = step.title.match(/调用工具[：:\s]+([a-z0-9_]+)/i);
    if (match?.[1]) {
      const toolName = match[1];
      return {
        title: TOOL_CN_LABELS[toolName] ?? toolName,
        subtitle: toolName,
      };
    }
  }
  return { title: step.title };
}

/** 单条轨迹详情块：工具类轨迹展示权限徽标与可折叠入参，普通长文本自动截断并支持展开 */
function TraceDetailBlock({ detail, isTool }: { detail: string; isTool: boolean }) {
  const [expanded, setExpanded] = useState(false);

  if (isTool) {
    const parsed = parseToolDetail(detail);
    if (!parsed.plainText) {
      if (!parsed.riskLabel && !parsed.durationLabel && !parsed.argsText) return null;
      return (
        <div className="mt-1.5 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {parsed.riskLabel && (
              <span
                style={{
                  background: parsed.isHighRisk ? 'var(--sb-warn-soft)' : 'var(--sb-pill-bg)',
                  color: parsed.isHighRisk ? 'var(--sb-warn)' : 'var(--sb-text-subtle)',
                }}
                className="px-1.5 py-0.5 rounded text-[10px] font-medium leading-none"
              >
                {parsed.riskLabel}
              </span>
            )}
            {parsed.durationLabel && (
              <span className="text-[10px] font-mono text-[var(--sb-text-subtle)]">
                {parsed.durationLabel}
              </span>
            )}
            {parsed.argsText && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                style={{ color: 'var(--sb-accent)' }}
                className="inline-flex items-center gap-0.5 text-[10px] font-medium hover:underline cursor-pointer"
              >
                {expanded ? (
                  <>
                    <ChevronUp className="w-3 h-3" />
                    收起参数
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3 h-3" />
                    查看入参
                  </>
                )}
              </button>
            )}
          </div>
          {expanded && parsed.argsText && (
            <pre
              style={{
                background: 'var(--sb-pill-bg)',
                border: '0.5px solid var(--sb-card-border)',
              }}
              className="p-2 rounded-lg text-[10px] font-mono text-[var(--sb-text-muted)] overflow-x-auto max-h-48 leading-relaxed whitespace-pre-wrap break-all"
            >
              {parsed.argsText}
            </pre>
          )}
        </div>
      );
    }
  }

  const isLong = detail.length > 110;
  if (!isLong) {
    return (
      <p className="text-[11px] text-[var(--sb-text-muted)] mt-1 leading-relaxed break-words">
        {detail}
      </p>
    );
  }

  return (
    <div className="mt-1">
      <p
        className={`text-[11px] text-[var(--sb-text-muted)] leading-relaxed break-words ${
          expanded ? 'max-h-56 overflow-y-auto' : 'line-clamp-2'
        }`}
      >
        {detail}
      </p>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        style={{ color: 'var(--sb-accent)' }}
        className="mt-1 inline-flex items-center gap-0.5 text-[10px] font-medium hover:underline cursor-pointer"
      >
        {expanded ? (
          <>
            <ChevronUp className="w-3 h-3" />
            收起
          </>
        ) : (
          <>
            <ChevronDown className="w-3 h-3" />
            展开全文
          </>
        )}
      </button>
    </div>
  );
}

type TraceFilterMode = 'all' | 'key' | 'checkpoints';

interface TraceTimelineProps {
  traces: TraceStep[];
  checkpoints?: HarnessCheckpoint[];
  busy?: boolean;
  onRestoreCheckpoint?: (cp: HarnessCheckpoint) => void;
}

/** 右侧检查器执行轨迹时间轴（支持全量/关键步骤/快照筛选与内嵌 Checkpoint 回滚） */
export function TraceTimeline({
  traces,
  checkpoints = [],
  busy = false,
  onRestoreCheckpoint,
}: TraceTimelineProps) {
  const [filterMode, setFilterMode] = useState<TraceFilterMode>('all');
  const [pendingRestore, setPendingRestore] = useState<{
    cp: HarnessCheckpoint;
    rect: DOMRect;
  } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const stats = useMemo(() => {
    let tools = 0;
    for (const t of traces) {
      if (t.type === 'tool_call') tools += 1;
    }
    return { total: traces.length, tools, checkpoints: checkpoints.length };
  }, [traces, checkpoints.length]);

  // 将每个 Checkpoint 映射到对应的轨迹节点索引（用于在时间轴节点内嵌「回滚到此」入口）
  const checkpointByTraceIdx = useMemo(() => {
    const map = new Map<number, HarnessCheckpoint>();
    if (traces.length === 0) return map;
    for (const cp of checkpoints) {
      const targetIdx = Math.min(traces.length - 1, Math.max(0, cp.traces.length - 1));
      map.set(targetIdx, cp);
    }
    return map;
  }, [traces.length, checkpoints]);

  const visibleEntries = useMemo(() => {
    const indexed = traces.map((step, origIdx) => ({ step, origIdx }));
    if (filterMode === 'key') {
      return indexed.filter(({ step, origIdx }) => step.type !== 'thought' || checkpointByTraceIdx.has(origIdx));
    }
    return indexed;
  }, [traces, filterMode, checkpointByTraceIdx]);

  useEffect(() => {
    if (filterMode === 'checkpoints') return;
    const raf = requestAnimationFrame(() => {
      const el = scrollContainerRef.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [traces.length, checkpoints.length, filterMode]);

  if (traces.length === 0 && checkpoints.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-6">
        <div
          style={{ background: 'var(--sb-pill-bg)', color: 'var(--sb-text-muted)' }}
          className="w-10 h-10 rounded-xl flex items-center justify-center mb-3"
        >
          <Activity className="w-4 h-4" strokeWidth={1.75} />
        </div>
        <p className="text-xs font-medium text-[var(--sb-text)]">暂无执行轨迹</p>
        <p className="text-xs text-[var(--sb-text-muted)] mt-1 max-w-[236px] leading-relaxed">
          发送指令后，这里将实时追踪思考步骤、工具调用、上下文压缩与可回滚快照
        </p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* 顶部统计 + 三态过滤（全部 / 关键 / 快照） */}
      <div className="px-3.5 py-2 hairline-b flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 text-[11px] text-[var(--sb-text-subtle)] font-mono tabular-nums truncate">
          <span>{stats.total} 步</span>
          <span>·</span>
          <span>{stats.tools} 工具</span>
        </div>

        <div
          style={{
            background: 'var(--sb-pill-bg)',
            border: '0.5px solid var(--sb-card-border)',
          }}
          className="inline-flex items-center p-0.5 rounded-lg gap-0.5 shrink-0"
        >
          {(
            [
              { id: 'all', label: '全部' },
              { id: 'key', label: '关键' },
              { id: 'checkpoints', label: `快照${stats.checkpoints > 0 ? ` ${stats.checkpoints}` : ''}` },
            ] as const
          ).map((tab) => {
            const active = filterMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                style={active ? { background: 'var(--sb-pill-active-bg)' } : undefined}
                className={`px-2 py-0.5 rounded-md text-[10px] font-medium transition cursor-pointer ${
                  active
                    ? 'text-[var(--sb-text)]'
                    : 'text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 快照视图：按最新倒序列出全部可回滚节点 */}
      {filterMode === 'checkpoints' ? (
        <div className="flex-1 min-h-0 p-3.5 overflow-y-auto space-y-2">
          {checkpoints.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-6">
              <div
                style={{ background: 'var(--sb-warn-soft)', color: 'var(--sb-warn)' }}
                className="w-9 h-9 rounded-xl flex items-center justify-center mb-2.5"
              >
                <History className="w-4 h-4" />
              </div>
              <p className="text-xs font-medium text-[var(--sb-text)]">暂无可回滚快照</p>
              <p className="text-[11px] text-[var(--sb-text-muted)] mt-1 max-w-[220px]">
                每次任务完成、上下文压缩或进入高危审批前会自动保存快照。
              </p>
            </div>
          ) : (
            checkpoints
              .slice()
              .reverse()
              .map((cp, idx) => (
                <div
                  key={cp.id}
                  className="glass-card rounded-xl p-3 flex items-center justify-between gap-3 animate-sb-enter"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                        className="px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded-md shrink-0"
                      >
                        #{checkpoints.length - idx}
                      </span>
                      <span className="text-xs font-medium text-[var(--sb-text)] truncate">
                        {cp.label}
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--sb-text-subtle)] mt-1 font-mono tabular-nums">
                      {cp.messages.length} 条对话 · {cp.traces.length} 步 · {cp.totalTokens.toLocaleString()} Tokens
                    </div>
                  </div>
                  {onRestoreCheckpoint && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingRestore({
                          cp,
                          rect: e.currentTarget.getBoundingClientRect(),
                        });
                      }}
                      style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                      className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:opacity-85 text-[11px] font-medium transition cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      回滚
                    </button>
                  )}
                </div>
              ))
          )}
        </div>
      ) : (
        /* 统一执行轨迹时间轴（含内嵌快照回滚入口 + 仅对当前活跃末节点显示微旋转提示） */
        <div ref={scrollContainerRef} className="flex-1 min-h-0 px-3.5 py-3 overflow-y-auto">
          {visibleEntries.map(({ step, origIdx }, idx) => {
            const isLastOverall = origIdx === traces.length - 1;
            const isActiveRunning = busy && isLastOverall;
            const isFirstVisible = idx === 0;
            const isLastVisible = idx === visibleEntries.length - 1;
            const { title, subtitle } = formatTraceTitle(step);
            const attachedCp = checkpointByTraceIdx.get(origIdx);

            const iconConfig: Record<TraceStep['type'], { color: string; icon: React.ReactNode }> = {
              thought: { color: 'var(--sb-accent)', icon: <Brain className="w-3.5 h-3.5" /> },
              tool_call: { color: 'var(--sb-info)', icon: <Wrench className="w-3.5 h-3.5" /> },
              approval: { color: 'var(--sb-warn)', icon: <PauseCircle className="w-3.5 h-3.5" /> },
              sandbox_error: { color: 'var(--sb-danger)', icon: <AlertTriangle className="w-3.5 h-3.5" /> },
              guardrail: { color: 'var(--sb-danger)', icon: <ShieldAlert className="w-3.5 h-3.5" /> },
              final_answer: { color: 'var(--sb-success)', icon: <CheckCircle2 className="w-3.5 h-3.5" /> },
            };
            const cfg = iconConfig[step.type];

            return (
              <div
                key={step.id}
                className="flex items-stretch gap-2.5 animate-sb-enter"
              >
                {/* 左侧时间轴轨道：上连线 + 裸图标 + 下连线，居中对齐且上下留白不粘连 */}
                <div className="w-4 shrink-0 flex flex-col items-center">
                  <div
                    className="w-px h-1 shrink-0"
                    style={{
                      background: isFirstVisible ? 'transparent' : 'var(--sb-divider)',
                    }}
                  />
                  <div
                    style={{ color: cfg.color }}
                    className="w-4 h-4 my-1 shrink-0 flex items-center justify-center"
                  >
                    {isActiveRunning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      cfg.icon
                    )}
                  </div>
                  {!isLastVisible && (
                    <div
                      className="w-px flex-1 min-h-2"
                      style={{ background: 'var(--sb-divider)' }}
                    />
                  )}
                </div>

                {/* 右侧卡片区域 */}
                <div className={`flex-1 min-w-0 ${isLastVisible ? 'pb-0' : 'pb-2.5'}`}>
                  <div className="glass-card rounded-xl px-3 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-medium text-[var(--sb-text)] leading-snug">
                          {title}
                        </span>
                        {subtitle && (
                          <span className="text-[11px] font-mono text-[var(--sb-text-subtle)] truncate">
                            {subtitle}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--sb-text-subtle)] shrink-0 mt-0.5">
                        {new Date(step.timestamp).toLocaleTimeString('zh-CN', {
                          hour12: false,
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>

                    {step.detail && (
                      <TraceDetailBlock detail={step.detail} isTool={step.type === 'tool_call'} />
                    )}

                    {attachedCp && onRestoreCheckpoint && (
                      <div className="mt-2 pt-1.5 hairline-t flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-[10px] text-[var(--sb-text-subtle)] truncate">
                          <History className="w-3 h-3 shrink-0 opacity-75" />
                          <span className="truncate">快照：{attachedCp.label}</span>
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingRestore({
                              cp: attachedCp,
                              rect: e.currentTarget.getBoundingClientRect(),
                            });
                          }}
                          style={{ color: 'var(--sb-accent)' }}
                          className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md hover:bg-slate-400/10 text-[10px] font-medium transition cursor-pointer"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          回滚到此
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmPopover
        open={Boolean(pendingRestore)}
        anchorRect={pendingRestore?.rect ?? null}
        preferredSide="top"
        title="回滚到此快照？"
        description={
          pendingRestore
            ? `将恢复到「${pendingRestore.cp.label}」，该节点之后的对话和轨迹会被清除。`
            : undefined
        }
        confirmLabel="确认回滚"
        tone="accent"
        onCancel={() => setPendingRestore(null)}
        onConfirm={() => {
          if (pendingRestore && onRestoreCheckpoint) {
            onRestoreCheckpoint(pendingRestore.cp);
          }
          setPendingRestore(null);
        }}
      />
    </div>
  );
}
