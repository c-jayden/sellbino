'use client';

import { ArrowUpRight, ChevronDown, SlidersHorizontal } from 'lucide-react';
import type { ModelProfile } from '@/hooks/useHarnessSession';
import type { MaskedPatrolConfig, PatrolRunRecord } from '@/lib/patrol/types';
import { GlassStepperInput } from '../GlassStepperInput';
import { PatrolModelSelect } from './PatrolModelSelect';

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface PatrolAdvancedRulesProps {
  config: MaskedPatrolConfig;
  llmModels: ModelProfile[];
  roasDraft: string;
  forceBriefing: boolean;
  showAdvanced: boolean;
  onToggleAdvanced: () => void;
  onConfigChange: (next: MaskedPatrolConfig) => void;
  onRoasDraftChange: (val: string) => void;
  onForceBriefingChange: (val: boolean) => void;
}

/** 主动巡检预警规则与高级选项折叠区 */
export function PatrolAdvancedRules({
  config,
  llmModels,
  roasDraft,
  forceBriefing,
  showAdvanced,
  onToggleAdvanced,
  onConfigChange,
  onRoasDraftChange,
  onForceBriefingChange,
}: PatrolAdvancedRulesProps) {
  return (
    <div className="rounded-2xl glass-card overflow-hidden">
      <button
        type="button"
        onClick={onToggleAdvanced}
        className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-400/5 transition cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--sb-text-muted)] shrink-0" />
          <span className="font-medium text-[var(--sb-text)] shrink-0">预警规则与高级选项</span>
          <span className="text-[11px] text-[var(--sb-text-subtle)] truncate">
            库存 &lt;{config.rules.minDaysOfSupply}天 · ACOS &gt;{config.rules.maxAcosPercent}% ·
            样本 ≥${config.rules.minAdSpendForAlert} · 废词 ≥${config.rules.minWastedTermSpend}/
            {config.rules.minClicksForNegative}点击
          </span>
        </div>
        <ChevronDown
          className={`w-4 h-4 text-[var(--sb-text-muted)] shrink-0 transition-transform duration-200 ${
            showAdvanced ? 'rotate-180' : ''
          }`}
        />
      </button>

      {showAdvanced && (
        <div className="px-4 pb-4 pt-3 space-y-3.5 hairline-t">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-2.5">
            <div className="space-y-1">
              <label className="block text-[11px] text-[var(--sb-text-muted)]">
                库存预警（剩余天数）
              </label>
              <GlassStepperInput
                value={config.rules.minDaysOfSupply}
                min={1}
                max={180}
                step={1}
                onCommit={(v) =>
                  onConfigChange({ ...config, rules: { ...config.rules, minDaysOfSupply: v } })
                }
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] text-[var(--sb-text-muted)]">
                ACOS 报警线（%）
              </label>
              <GlassStepperInput
                value={Math.round(config.rules.maxAcosPercent)}
                min={5}
                max={200}
                step={5}
                onCommit={(v) =>
                  onConfigChange({ ...config, rules: { ...config.rules, maxAcosPercent: v } })
                }
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] text-[var(--sb-text-muted)]">ROAS 下限（倍）</label>
              <input
                type="text"
                inputMode="decimal"
                value={roasDraft}
                onChange={(e) => onRoasDraftChange(e.target.value.replace(/[^\d.]/g, ''))}
                onBlur={() => {
                  const n = Number(roasDraft);
                  if (Number.isFinite(n) && n >= 0.2 && n <= 20) {
                    const fixed = Number(n.toFixed(2));
                    onRoasDraftChange(String(fixed));
                    onConfigChange({ ...config, rules: { ...config.rules, minRoas: fixed } });
                  } else {
                    onRoasDraftChange(String(config.rules.minRoas));
                  }
                }}
                className="w-full rounded-xl hairline-input px-3 py-1.5 text-center font-mono text-xs text-[var(--sb-text)] focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label
                title="单品近 30 天广告花费低于此金额时不触发 ACOS 报警，防止小样本误报"
                className="block text-[11px] text-[var(--sb-text-muted)]"
              >
                最小样本花费（$）
              </label>
              <GlassStepperInput
                value={Math.round(config.rules.minAdSpendForAlert)}
                min={0}
                max={1000}
                step={10}
                onCommit={(v) =>
                  onConfigChange({ ...config, rules: { ...config.rules, minAdSpendForAlert: v } })
                }
              />
            </div>
            <div className="space-y-1">
              <label
                title="0 出单搜索词需达到此花费且点击达标才列入废词告警"
                className="block text-[11px] text-[var(--sb-text-muted)]"
              >
                废词花费门槛（$）
              </label>
              <GlassStepperInput
                value={Math.round(config.rules.minWastedTermSpend)}
                min={1}
                max={500}
                step={5}
                onCommit={(v) =>
                  onConfigChange({ ...config, rules: { ...config.rules, minWastedTermSpend: v } })
                }
              />
            </div>
            <div className="space-y-1">
              <label
                title="0 出单搜索词需至少达到此点击次数才列入废词告警"
                className="block text-[11px] text-[var(--sb-text-muted)]"
              >
                废词点击门槛（次）
              </label>
              <GlassStepperInput
                value={Math.round(config.rules.minClicksForNegative)}
                min={1}
                max={100}
                step={1}
                onCommit={(v) =>
                  onConfigChange({ ...config, rules: { ...config.rules, minClicksForNegative: v } })
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 hairline-t">
            <div className="space-y-1 pt-2">
              <label className="block text-[11px] text-[var(--sb-text-muted)]">早报推理模型</label>
              <PatrolModelSelect
                value={llmModels.some((m) => m.id === config.modelId) ? config.modelId : ''}
                llmModels={llmModels}
                onChange={(nextId) => onConfigChange({ ...config, modelId: nextId })}
              />
            </div>

            <div className="space-y-1 pt-2">
              <label className="block text-[11px] text-[var(--sb-text-muted)]">推送回链域名</label>
              <input
                type="text"
                spellCheck={false}
                value={config.appBaseUrl}
                onChange={(e) => onConfigChange({ ...config, appBaseUrl: e.target.value })}
                placeholder="https://your-domain.com"
                className="w-full rounded-xl hairline-input px-3 py-1.5 font-mono text-xs text-[var(--sb-text)] focus:outline-none"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-[11px] text-[var(--sb-text-muted)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={forceBriefing}
              onChange={(e) => onForceBriefingChange(e.target.checked)}
              className="rounded accent-[var(--sb-accent)]"
            />
            <span>手动巡检时即使 0 异常也强制生成经营早报</span>
          </label>
        </div>
      )}
    </div>
  );
}

interface PatrolRunsHistoryProps {
  runs: PatrolRunRecord[];
  onOpenPatrolSession?: (sessionId: string) => void;
}

/** 最近巡检执行记录（最多展示最近 4 条） */
export function PatrolRunsHistory({
  runs,
  onOpenPatrolSession,
}: PatrolRunsHistoryProps) {
  if (runs.length === 0) return null;

  return (
    <div className="space-y-1.5">
      <div className="px-1 text-[11px] font-medium text-[var(--sb-text-subtle)]">最近记录</div>
      {runs.slice(0, 4).map((r) => (
        <div
          key={r.id}
          className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 glass-card"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[10px] font-mono text-[var(--sb-text-subtle)] shrink-0">
              {formatTime(r.createdAt)}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded-md text-[10px] font-medium shrink-0 ${
                r.status === 'anomalies_found'
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : r.status === 'error'
                    ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                    : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {r.status === 'anomalies_found'
                ? `${r.anomalyCount} 项异常`
                : r.status === 'error'
                  ? '失败'
                  : '健康'}
            </span>
            <span className="text-[11px] text-[var(--sb-text-muted)] truncate">{r.summary}</span>
          </div>

          {r.sessionId && onOpenPatrolSession && (
            <button
              type="button"
              onClick={() => onOpenPatrolSession(r.sessionId!)}
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--sb-accent)] hover:underline cursor-pointer shrink-0"
            >
              <span>早报</span>
              <ArrowUpRight className="w-3 h-3" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
