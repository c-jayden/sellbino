'use client';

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

/** SKU 生命周期与真实成本档案列表（移动端舒展卡片 + 桌面端表格 + 分页条） */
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
    <div style={{ border: '0.5px solid var(--sb-divider)' }} className="rounded-xl overflow-hidden">
      {/* 移动端舒展卡片列表 */}
      <div className="sm:hidden divide-y divide-slate-400/15">
        {entries.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--sb-text-subtle)]">没有匹配的 SKU</div>
        ) : (
          entries.map(({ row, idx, meta }) => (
            <div key={idx} className="p-3.5 space-y-3">
              <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <input
                    type="text"
                    placeholder="输入 SKU"
                    value={row.sku}
                    onChange={(e) => onUpdateRow(idx, { sku: e.target.value })}
                    className="w-full bg-transparent border border-transparent focus:border-[var(--sb-accent)] rounded-lg px-1.5 py-1 font-mono text-[13px] font-semibold text-[var(--sb-text)] focus:outline-none truncate"
                  />
                  {meta && (
                    <div className="px-1.5 text-[11px] text-[var(--sb-text-subtle)] truncate">
                      ${meta.price.toFixed(2)} · 存{meta.fbaStock} · 售{meta.totalUnits30d}
                    </div>
                  )}
                </div>
                <div className="w-[112px] shrink-0">
                  <StageSelect
                    value={row.lifecycleStage}
                    onChange={(nextStage) => onUpdateRow(idx, { lifecycleStage: nextStage })}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => onRemoveRow(idx)}
                  aria-label="删除 SKU"
                  title="删除"
                  className="w-9 h-9 rounded-lg flex items-center justify-center text-[var(--sb-text-subtle)] hover:text-rose-500 hover:bg-rose-500/10 transition cursor-pointer shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1">采购 ($)</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.1"
                    min="0"
                    placeholder="-"
                    value={row.unitCost ?? ''}
                    onChange={(e) => onUpdateRow(idx, { unitCost: parseOptNum(e.target.value) })}
                    className="w-full h-9 rounded-lg hairline-input px-2.5 text-center font-mono text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1">FBA ($)</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.1"
                    min="0"
                    placeholder="-"
                    value={row.fbaFee ?? ''}
                    onChange={(e) => onUpdateRow(idx, { fbaFee: parseOptNum(e.target.value) })}
                    className="w-full h-9 rounded-lg hairline-input px-2.5 text-center font-mono text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1">头程 ($)</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.1"
                    min="0"
                    placeholder="-"
                    value={row.inboundShippingCost ?? ''}
                    onChange={(e) =>
                      onUpdateRow(idx, { inboundShippingCost: parseOptNum(e.target.value) })
                    }
                    className="w-full h-9 rounded-lg hairline-input px-2.5 text-center font-mono text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1">佣金 (%)</label>
                  <input
                    type="number"
                    inputMode="numeric"
                    step="1"
                    min="0"
                    max="50"
                    placeholder="15"
                    value={
                      row.referralFeeRate !== undefined ? Math.round(row.referralFeeRate * 100) : ''
                    }
                    onChange={(e) => {
                      const n = parseOptNum(e.target.value);
                      onUpdateRow(idx, {
                        referralFeeRate:
                          n !== undefined ? Number((n / 100).toFixed(3)) : undefined,
                      });
                    }}
                    className="w-full h-9 rounded-lg hairline-input px-2.5 text-center font-mono text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1">
                    目标 ACOS (%)
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    step="1"
                    min="1"
                    max="300"
                    placeholder="25"
                    value={row.targetAcos ?? ''}
                    onChange={(e) => onUpdateRow(idx, { targetAcos: parseOptNum(e.target.value) })}
                    className="w-full h-9 rounded-lg hairline-input px-2.5 text-center font-mono text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                  />
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* 桌面端完整表格 */}
      <div className="hidden sm:block overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[540px]">
          <thead
            style={{
              background: 'var(--sb-pill-bg)',
              borderBottom: '0.5px solid var(--sb-divider)',
            }}
            className="text-[10px] text-[var(--sb-text-muted)]"
          >
            <tr>
              <th className="py-2 pl-2.5 pr-1.5 font-medium w-[155px]">SKU</th>
              <th className="py-2 px-1 font-medium w-[100px]">阶段</th>
              <th className="py-2 px-1 font-medium text-right w-[56px]">采购$</th>
              <th className="py-2 px-1 font-medium text-right w-[56px]">FBA$</th>
              <th className="py-2 px-1 font-medium text-right w-[52px]">头程$</th>
              <th className="py-2 px-1 font-medium text-right w-[50px]">佣金%</th>
              <th className="py-2 px-1 font-medium text-right w-[58px]">目标ACOS</th>
              <th className="py-2 pl-1 pr-2 font-medium w-[28px]" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-400/10">
            {entries.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-4 text-center text-[11px] text-[var(--sb-text-subtle)]">
                  没有匹配的 SKU
                </td>
              </tr>
            ) : (
              entries.map(({ row, idx, meta }) => (
                <tr key={idx} className="hover:bg-slate-400/5 transition-colors group">
                  <td className="py-1.5 pl-2.5 pr-1.5 align-middle">
                    <input
                      type="text"
                      title={
                        meta
                          ? `${meta.title} | 售价 $${meta.price.toFixed(2)} | 可售 ${meta.fbaStock} 件 | 30天售 ${meta.totalUnits30d} 件`
                          : row.sku
                      }
                      placeholder="输入 SKU"
                      value={row.sku}
                      onChange={(e) => onUpdateRow(idx, { sku: e.target.value })}
                      className="w-full bg-transparent border border-transparent hover:border-slate-400/20 focus:border-[var(--sb-accent)] rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--sb-text)] focus:outline-none truncate"
                    />
                    {meta && (
                      <div className="px-1.5 text-[9.5px] text-[var(--sb-text-subtle)] truncate max-w-[148px]">
                        ${meta.price.toFixed(2)} · 存{meta.fbaStock} · 售{meta.totalUnits30d}
                      </div>
                    )}
                  </td>
                  <td className="py-1.5 px-1 align-middle">
                    <StageSelect
                      value={row.lifecycleStage}
                      onChange={(nextStage) => onUpdateRow(idx, { lifecycleStage: nextStage })}
                    />
                  </td>
                  <td className="py-1.5 px-1 align-middle">
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      placeholder="-"
                      value={row.unitCost ?? ''}
                      onChange={(e) => onUpdateRow(idx, { unitCost: parseOptNum(e.target.value) })}
                      className="w-full rounded-md hairline-input px-1.5 py-1 text-right font-mono text-[11px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                    />
                  </td>
                  <td className="py-1.5 px-1 align-middle">
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      placeholder="-"
                      value={row.fbaFee ?? ''}
                      onChange={(e) => onUpdateRow(idx, { fbaFee: parseOptNum(e.target.value) })}
                      className="w-full rounded-md hairline-input px-1.5 py-1 text-right font-mono text-[11px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                    />
                  </td>
                  <td className="py-1.5 px-1 align-middle">
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      placeholder="-"
                      value={row.inboundShippingCost ?? ''}
                      onChange={(e) =>
                        onUpdateRow(idx, { inboundShippingCost: parseOptNum(e.target.value) })
                      }
                      className="w-full rounded-md hairline-input px-1.5 py-1 text-right font-mono text-[11px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                    />
                  </td>
                  <td className="py-1.5 px-1 align-middle">
                    <input
                      type="number"
                      step="1"
                      min="0"
                      max="50"
                      placeholder="15"
                      value={
                        row.referralFeeRate !== undefined
                          ? Math.round(row.referralFeeRate * 100)
                          : ''
                      }
                      onChange={(e) => {
                        const n = parseOptNum(e.target.value);
                        onUpdateRow(idx, {
                          referralFeeRate:
                            n !== undefined ? Number((n / 100).toFixed(3)) : undefined,
                        });
                      }}
                      className="w-full rounded-md hairline-input px-1.5 py-1 text-right font-mono text-[11px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                    />
                  </td>
                  <td className="py-1.5 px-1 align-middle">
                    <input
                      type="number"
                      step="1"
                      min="1"
                      max="300"
                      placeholder="25"
                      value={row.targetAcos ?? ''}
                      onChange={(e) => onUpdateRow(idx, { targetAcos: parseOptNum(e.target.value) })}
                      className="w-full rounded-md hairline-input px-1.5 py-1 text-right font-mono text-[11px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                    />
                  </td>
                  <td className="py-1.5 pl-0.5 pr-2 align-middle text-right">
                    <button
                      type="button"
                      onClick={() => onRemoveRow(idx)}
                      title="删除"
                      className="p-1 rounded-md text-[var(--sb-text-subtle)] opacity-60 group-hover:opacity-100 hover:text-rose-500 hover:bg-rose-500/10 transition cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="px-3 py-2 flex items-center justify-between gap-2 text-[11px] sm:text-[10.5px] text-[var(--sb-text-muted)]"
        >
          <span className="whitespace-nowrap">共 {totalVisible} 条</span>
          <div className="inline-flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => onPageChange(Math.max(1, page - 1))}
              style={{
                background: 'var(--sb-pill-active-bg)',
                border: '0.5px solid var(--sb-panel-border)',
              }}
              className="px-2.5 py-1 sm:py-0.5 rounded-lg sm:rounded-md text-[var(--sb-text)] whitespace-nowrap hover:brightness-110 active:scale-[0.98] disabled:opacity-35 transition cursor-pointer disabled:cursor-not-allowed"
            >
              上一页
            </button>
            <span className="font-mono text-[11px] sm:text-[10px] px-1 whitespace-nowrap">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              style={{
                background: 'var(--sb-pill-active-bg)',
                border: '0.5px solid var(--sb-panel-border)',
              }}
              className="px-2.5 py-1 sm:py-0.5 rounded-lg sm:rounded-md text-[var(--sb-text)] whitespace-nowrap hover:brightness-110 active:scale-[0.98] disabled:opacity-35 transition cursor-pointer disabled:cursor-not-allowed"
            >
              下一页
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
