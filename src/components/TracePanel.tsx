'use client';

import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  PauseCircle,
  RotateCcw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { HarnessCheckpoint, TraceStep } from '@/lib/harness/protocol';

function TraceDetailBlock({ detail }: { detail: string }) {
  const isLong = detail.length > 140;
  const [expanded, setExpanded] = useState(false);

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
        className={`text-[11px] text-[var(--sb-text-muted)] leading-relaxed break-all ${
          expanded ? 'max-h-60 overflow-y-auto font-mono text-[10px]' : 'line-clamp-2'
        }`}
      >
        {expanded ? detail : `${detail.slice(0, 120)}...`}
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
            收起详情
          </>
        ) : (
          <>
            <ChevronDown className="w-3 h-3" />
            展开完整参数 ({detail.length} 字符)
          </>
        )}
      </button>
    </div>
  );
}

export function TraceTimeline({ traces }: { traces: TraceStep[] }) {
  if (traces.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-6">
        <div className="w-11 h-11 rounded-2xl glass-card flex items-center justify-center mb-3">
          <Activity className="w-5 h-5 text-indigo-500" />
        </div>
        <p className="text-sm font-medium text-[var(--sb-text)]">暂无执行轨迹</p>
        <p className="text-xs text-[var(--sb-text-muted)] mt-1 max-w-xs">
          发送指令后，这里将实时追踪 Agent Harness 的每一步思考、工具调用、权限拦截与熔断状态。
        </p>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-2.5 overflow-y-auto h-full">
      {traces.map((step) => {
        const iconMap = {
          thought: <Brain className="w-3.5 h-3.5 text-indigo-500" />,
          tool_call: <Wrench className="w-3.5 h-3.5 text-sky-500" />,
          approval: <PauseCircle className="w-3.5 h-3.5 text-amber-500" />,
          sandbox_error: <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />,
          guardrail: <ShieldAlert className="w-3.5 h-3.5 text-rose-500" />,
          final_answer: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />,
        };

        return (
          <div
            key={step.id}
            style={{ borderLeft: '0.5px solid var(--sb-divider)' }}
            className="relative pl-5 pb-2 last:border-l-transparent animate-sb-enter"
          >
            <div className="absolute -left-[10px] top-1.5 w-5 h-5 rounded-full glass-card flex items-center justify-center">
              {iconMap[step.type]}
            </div>
            <div className="glass-card rounded-xl p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--sb-text)]">{step.title}</span>
                <span className="text-[10px] font-mono text-[var(--sb-text-subtle)]">
                  {new Date(step.timestamp).toLocaleTimeString('zh-CN', {
                    hour12: false,
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
              </div>
              {step.detail && <TraceDetailBlock detail={step.detail} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function CheckpointPanel({
  checkpoints,
  onRestore,
}: {
  checkpoints: HarnessCheckpoint[];
  onRestore: (cp: HarnessCheckpoint) => void;
}) {
  if (checkpoints.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-6">
        <div className="w-11 h-11 rounded-2xl glass-card flex items-center justify-center mb-3">
          <History className="w-5 h-5 text-amber-500" />
        </div>
        <p className="text-sm font-medium text-[var(--sb-text)]">暂无状态快照</p>
        <p className="text-xs text-[var(--sb-text-muted)] mt-1 max-w-xs">
          每次任务完成或进入高危审批节点前，Harness 会自动保存不可变 Checkpoint，支持一键 Time-Travel 回滚。
        </p>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-2.5 overflow-y-auto h-full">
      {checkpoints
        .slice()
        .reverse()
        .map((cp, idx) => (
          <div
            key={cp.id}
            className="glass-card rounded-2xl p-3.5 flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 text-[10px] font-mono font-semibold rounded-full bg-indigo-500/10 text-indigo-500">
                  #{checkpoints.length - idx}
                </span>
                <span className="text-xs font-medium text-[var(--sb-text)] truncate">{cp.label}</span>
              </div>
              <div className="text-[11px] text-[var(--sb-text-subtle)] mt-1">
                {cp.messages.length} 条对话 · {cp.traces.length} 步轨迹 · {cp.totalTokens} Tokens
              </div>
            </div>
            <button
              onClick={() => onRestore(cp)}
              className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-500 text-[11px] font-medium transition cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              回滚
            </button>
          </div>
        ))}
    </div>
  );
}
