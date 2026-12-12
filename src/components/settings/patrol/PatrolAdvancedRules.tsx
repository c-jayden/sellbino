'use client';

import { Badge } from '@/components/ui/badge';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { cn } from '@/lib/utils';

import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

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
    <Collapsible open={showAdvanced} onOpenChange={onToggleAdvanced}>
      <CollapsibleTrigger render={<Button variant="ghost" className="h-auto min-h-12 w-full justify-between gap-2 bg-muted px-4 py-2 dark:bg-control/65 dark:hover:bg-accent" />}>
        <SlidersHorizontal data-icon="inline-start" />
        <span className="mr-auto">预警规则</span>
        <span className="hidden min-w-0 flex-1 truncate text-left text-[13px] font-normal text-muted-foreground @min-[520px]:block">
          可售天数 &lt; {config.rules.minDaysOfSupply} 天 · ACOS &gt; {config.rules.maxAcosPercent}%
        </span>
        <ChevronDown data-icon="inline-end" className={showAdvanced ? 'rotate-180' : undefined} />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-5 pt-5 pb-2">
        <FieldGroup className="grid gap-4 @min-[308px]:grid-cols-2 @min-[560px]:grid-cols-3">
          <Field className="min-w-0 justify-end">
            <FieldLabel htmlFor="patrol-stock">
              可售天数下限
            </FieldLabel>
            <GlassStepperInput
              id="patrol-stock"
              value={config.rules.minDaysOfSupply}
              min={1}
              max={180}
              step={1}
              onCommit={(v) =>
                onConfigChange({ ...config, rules: { ...config.rules, minDaysOfSupply: v } })
              }
            />
          </Field>
          <Field className="min-w-0 justify-end">
            <FieldLabel htmlFor="patrol-acos">
              ACOS 上限（%）
            </FieldLabel>
            <GlassStepperInput
              id="patrol-acos"
              value={Math.round(config.rules.maxAcosPercent)}
              min={5}
              max={200}
              step={5}
              onCommit={(v) =>
                onConfigChange({ ...config, rules: { ...config.rules, maxAcosPercent: v } })
              }
            />
          </Field>
          <Field className="min-w-0 justify-end">
            <FieldLabel htmlFor="patrol-roas">ROAS 下限（倍）</FieldLabel>
            <Input
              id="patrol-roas"
              className="h-11 text-center tabular-nums sm:h-10"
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
            />
          </Field>
          <Field className="min-w-0 justify-end">
            <FieldLabel htmlFor="patrol-spend"
              title="单品近 30 天广告花费低于此金额时不触发 ACOS 报警，防止小样本误报">
              最小样本花费（$）
            </FieldLabel>
            <GlassStepperInput
              id="patrol-spend"
              value={Math.round(config.rules.minAdSpendForAlert)}
              min={0}
              max={1000}
              step={10}
              onCommit={(v) =>
                onConfigChange({ ...config, rules: { ...config.rules, minAdSpendForAlert: v } })
              }
            />
          </Field>
          <Field className="min-w-0 justify-end">
            <FieldLabel htmlFor="patrol-wasted"
              title="0 出单搜索词需达到此花费且点击达标才触发预警">
              未出单花费（$）
            </FieldLabel>
            <GlassStepperInput
              id="patrol-wasted"
              value={Math.round(config.rules.minWastedTermSpend)}
              min={1}
              max={500}
              step={5}
              onCommit={(v) =>
                onConfigChange({ ...config, rules: { ...config.rules, minWastedTermSpend: v } })
              }
            />
          </Field>
          <Field className="min-w-0 justify-end">
            <FieldLabel htmlFor="patrol-clicks"
              title="0 出单搜索词需至少达到此点击次数才触发预警">
              未出单点击数
            </FieldLabel>
            <GlassStepperInput
              id="patrol-clicks"
              value={Math.round(config.rules.minClicksForNegative)}
              min={1}
              max={100}
              step={1}
              onCommit={(v) =>
                onConfigChange({ ...config, rules: { ...config.rules, minClicksForNegative: v } })
              }
            />
          </Field>
        </FieldGroup>

        <FieldGroup className="grid gap-3 sm:grid-cols-2">
          <Field className="min-w-0 justify-end">
            <FieldLabel htmlFor="patrol-model">早报使用的模型</FieldLabel>
            <PatrolModelSelect
              value={llmModels.some((m) => m.id === config.modelId) ? config.modelId : ''}
              llmModels={llmModels}
              onChange={(nextId) => onConfigChange({ ...config, modelId: nextId })}
            />
          </Field>

          <Field className="min-w-0 justify-end">
            <FieldLabel htmlFor="patrol-url">通知中的工作台地址</FieldLabel>
            <Input
              id="patrol-url"
              className="h-11 sm:h-10"
              type="text"
              spellCheck={false}
              value={config.appBaseUrl}
              onChange={(e) => onConfigChange({ ...config, appBaseUrl: e.target.value })}
              placeholder="https://your-domain.com"
            />
          </Field>
        </FieldGroup>

        <Field orientation="horizontal">
          <Switch id="patrol-force" checked={forceBriefing} onCheckedChange={onForceBriefingChange} />
          <FieldLabel htmlFor="patrol-force">手动巡检时，即使没有异常也生成早报</FieldLabel>
        </Field>
      </CollapsibleContent>
    </Collapsible>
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
    <section className="flex flex-col gap-3 border-t border-divider pt-5">
      <h3 className="text-[15px] font-semibold">最近巡检</h3>
      <ItemGroup>
        {runs.slice(0, 4).map((run) => (
          <Item key={run.id} size="xs" role="listitem" className="gap-3 px-0 py-1">
            <ItemContent className="min-w-0">
              <ItemTitle>
                <time className="text-[13px] tabular-nums text-muted-foreground">{formatTime(run.createdAt)}</time>
                <Badge
                  variant={run.status === 'error' ? 'destructive' : 'outline'}
                  className={cn(
                    run.status === 'healthy' && 'text-success',
                    (run.status === 'incomplete' || run.status === 'anomalies_found') && 'text-warning'
                  )}
                >
                  {run.status === 'anomalies_found'
                    ? run.anomalyCount + ' 项异常'
                    : run.status === 'error' ? '失败' : run.status === 'incomplete' ? '数据不完整' : '健康'}
                </Badge>
              </ItemTitle>
              <ItemDescription className="line-clamp-none wrap-anywhere">{run.summary}</ItemDescription>
            </ItemContent>
            {run.sessionId && onOpenPatrolSession && (
              <ItemActions>
                <Button
                  variant="link"
                  size="sm"
                  className="max-sm:min-h-11"
                  type="button"
                  onClick={() => onOpenPatrolSession(run.sessionId!)}
                >
                  早报
                  <ArrowUpRight data-icon="inline-end" />
                </Button>
              </ItemActions>
            )}
          </Item>
        ))}
      </ItemGroup>
    </section>
  );
}
