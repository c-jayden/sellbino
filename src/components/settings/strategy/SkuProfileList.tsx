'use client';

import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

import { Trash2 } from 'lucide-react';
import type { StoreSkuSummary } from '@/app/api/amazon/skus/route';
import type { SkuStrategyProfile } from '@/lib/harness/store';
import { StageSelect } from './StageSelect';

export interface SkuProfileEntry {
  row: SkuStrategyProfile;
  idx: number;
  meta?: StoreSkuSummary;
}

function parseOptNum(val: string): number | undefined {
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

interface SkuProfileListProps {
  entries: SkuProfileEntry[];
  totalVisible: number;
  page: number;
  totalPages: number;
  onUpdateRow: (idx: number, patch: Partial<SkuStrategyProfile>) => void;
  onRemoveRow: (idx: number) => void;
  onPageChange: (nextPage: number) => void;
}

const fields = [
  { key: 'unitCost', label: '采购 ($)', step: 0.1, min: 0, placeholder: '-' },
  { key: 'fbaFee', label: 'FBA ($)', step: 0.1, min: 0, placeholder: '-' },
  { key: 'inboundShippingCost', label: '头程 ($)', step: 0.1, min: 0, placeholder: '-' },
  { key: 'referralFeeRate', label: '佣金 (%)', step: 1, min: 0, max: 50, placeholder: '15' },
  { key: 'targetAcos', label: '目标 ACOS (%)', step: 1, min: 1, max: 300, placeholder: '25' },
] as const;

/** 同一套字段按可用宽度切换布局，保留桌面端横向 Tab 录入顺序。 */
export function SkuProfileList({
  entries,
  totalVisible,
  page,
  totalPages,
  onUpdateRow,
  onRemoveRow,
  onPageChange,
}: SkuProfileListProps) {
  return (
    <div className="@container rounded-xl border max-sm:[&_input]:h-11 max-sm:[&_button]:min-h-11">
      {entries.length === 0 && (
        <p className="py-6 text-center text-sm text-muted-foreground">没有匹配的 SKU</p>
      )}
      {entries.map(({ row, idx, meta }, position) => (
        <div
          key={idx}
          role="group"
          aria-label={'商品 ' + (row.sku || idx + 1)}
          className="grid grid-cols-6 items-end gap-2 border-b p-3 last:border-b-0 @min-[768px]:grid-cols-[minmax(116px,1fr)_104px_repeat(4,78px)_114px_36px]"
        >
          <Field className="col-span-3 min-w-0 @min-[768px]:col-span-1">
            <FieldLabel className={position > 0 ? '@min-[768px]:sr-only' : undefined} htmlFor={'store-sku-' + idx}>SKU</FieldLabel>
            <Input
              id={'store-sku-' + idx}
              title={meta ? meta.title + ' · 售价 $' + meta.price.toFixed(2) : row.sku}
              placeholder="输入 SKU"
              value={row.sku}
              onChange={(e) => onUpdateRow(idx, { sku: e.target.value })}
            />
          </Field>
          <Field className="col-span-2 min-w-0 @min-[768px]:col-span-1">
            <FieldLabel className={position > 0 ? '@min-[768px]:sr-only' : undefined} htmlFor={'store-stage-' + idx}>阶段</FieldLabel>
            <StageSelect
              id={'store-stage-' + idx}
              value={row.lifecycleStage}
              onChange={(lifecycleStage) => onUpdateRow(idx, { lifecycleStage })}
            />
          </Field>
          {fields.map((field) => {
            const { key, label, min, step, placeholder } = field;
            const id = 'sku-' + idx + '-' + key;
            const raw = row[key];
            const percent = key === 'referralFeeRate';
            return (
              <Field
                key={key}
                className={step === 1
                  ? 'col-span-3 min-w-0 @min-[768px]:col-span-1'
                  : 'col-span-2 min-w-0 @min-[768px]:col-span-1'}
              >
                <FieldLabel className={position > 0 ? '@min-[768px]:sr-only' : undefined} htmlFor={id}>{label}</FieldLabel>
                <Input
                  id={id}
                  type="number"
                  inputMode={step === 1 ? 'numeric' : 'decimal'}
                  step={step}
                  min={min}
                  max={'max' in field ? field.max : undefined}
                  placeholder={placeholder}
                  value={percent && raw !== undefined ? Math.round(raw * 100) : raw ?? ''}
                  onChange={(e) => {
                    const n = parseOptNum(e.target.value);
                    onUpdateRow(idx, { [key]: percent && n !== undefined ? Number((n / 100).toFixed(3)) : n });
                  }}
                  className="px-2 text-right tabular-nums"
                />
              </Field>
            );
          })}
          <Button
            type="button"
            onClick={() => onRemoveRow(idx)}
            aria-label="删除 SKU"
            variant="ghost"
            size="icon"
            className="col-start-6 row-start-1 justify-self-end max-sm:min-w-11 @min-[768px]:col-start-8 @min-[768px]:self-end"
          >
            <Trash2 />
          </Button>
          {meta && (
            <div className="col-span-full text-[13px] leading-5 text-muted-foreground tabular-nums">
              ${meta.price.toFixed(2)} · 可售 {meta.fbaStock} 件 · 近 30 天售出 {meta.totalUnits30d} 件
            </div>
          )}
        </div>
      ))}
      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 text-[13px] leading-5 text-muted-foreground">
          <span>共 {totalVisible} 条</span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
              上一页
            </Button>
            <span className="tabular-nums">{page} / {totalPages}</span>
            <Button type="button" variant="outline" size="sm" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>
              下一页
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
