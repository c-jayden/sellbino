'use client';

import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, Plus, Sliders, Trash2 } from 'lucide-react';
import type { SkuLifecycleStage, SkuStrategyProfile } from '@/lib/harness/store';

const STAGE_OPTIONS: Array<{ value: SkuLifecycleStage; label: string }> = [
  { value: 'launch', label: '新品推广期' },
  { value: 'growth', label: '成长爬坡期' },
  { value: 'mature', label: '成熟利润期' },
  { value: 'clearance', label: '尾货清仓期' },
];

export function OperationsStrategySection({
  skuProfiles,
  customSop,
  onSave,
}: {
  skuProfiles: SkuStrategyProfile[];
  customSop: string;
  onSave: (patch: { skuProfiles: SkuStrategyProfile[]; customSop: string }) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draftProfiles, setDraftProfiles] = useState<SkuStrategyProfile[]>(skuProfiles);
  const [draftSop, setDraftSop] = useState<string>(customSop);

  const toggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev;
      if (next) {
        setDraftProfiles(skuProfiles);
        setDraftSop(customSop);
      }
      return next;
    });
  };

  const addRow = () => {
    setDraftProfiles((prev) => [
      ...prev,
      {
        sku: '',
        lifecycleStage: 'mature',
        unitCost: undefined,
        fbaFee: undefined,
        inboundShippingCost: undefined,
        referralFeeRate: 0.15,
        refundRate: 0.03,
        targetAcos: 25,
      },
    ]);
  };

  const updateRow = (idx: number, patch: Partial<SkuStrategyProfile>) => {
    setDraftProfiles((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const removeRow = (idx: number) => {
    setDraftProfiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const cleaned = draftProfiles
        .map((p) => ({ ...p, sku: p.sku.trim() }))
        .filter((p) => p.sku.length > 0);
      await onSave({
        skuProfiles: cleaned,
        customSop: draftSop.trim(),
      });
      setDraftProfiles(cleaned);
    } finally {
      setSaving(false);
    }
  };

  const parseOptNum = (val: string): number | undefined => {
    const trimmed = val.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  };

  return (
    <div className="rounded-xl glass-card overflow-hidden">
      <div className="px-3.5 py-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <Sliders className="w-4 h-4 text-[var(--sb-accent)] shrink-0" />
          <div className="min-w-0">
            <div className="font-medium text-[var(--sb-text)]">运营策略与 SKU 成本档案</div>
            <div className="text-[11px] text-[var(--sb-text-subtle)] mt-0.5 truncate">
              已配置 {skuProfiles.length} 个 SKU 阶段/成本 ·{' '}
              {customSop.trim() ? '已启用专属 SOP' : '使用默认亚马逊老运营 Playbook'}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={toggleExpanded}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg glass-card glass-card-interactive text-[11px] text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] cursor-pointer shrink-0"
        >
          {expanded ? '收起' : '配置'}
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>
      </div>

      {expanded && (
        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="px-3.5 pb-3.5 pt-3 space-y-3 animate-sb-enter"
        >
          {/* 1. SKU 成本与生命周期档案 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[11px] font-medium text-[var(--sb-text)]">
                  SKU 生命周期与真实成本（用于计算真实保本 ACOS 与分层预警）
                </div>
                <div className="text-[10px] text-[var(--sb-text-subtle)]">
                  默认按 15% 佣金 + 3% 退货损耗自动扣减；只需录入主力 SKU 即可生效
                </div>
              </div>
              <button
                type="button"
                onClick={addRow}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg hairline-card text-[11px] text-[var(--sb-accent)] hover:bg-slate-400/10 cursor-pointer shrink-0"
              >
                <Plus className="w-3 h-3" />
                新增 SKU
              </button>
            </div>

            {draftProfiles.length === 0 ? (
              <div className="rounded-xl hairline-card px-3 py-2.5 text-[11px] text-[var(--sb-text-subtle)]">
                暂无自定义 SKU 档案。未配置时默认按「成熟利润期」评估；点击右上角「新增 SKU」可录入新品推广期或真实采购/FBA 成本。
              </div>
            ) : (
              <div className="space-y-2">
                {draftProfiles.map((row, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl hairline-card p-2.5 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="Seller SKU（如 MY-SKU-01）"
                        value={row.sku}
                        onChange={(e) => updateRow(idx, { sku: e.target.value })}
                        className="flex-1 min-w-0 rounded-lg hairline-input px-2 py-1 font-mono text-[11px] text-[var(--sb-text)] focus:outline-none"
                      />
                      <select
                        value={row.lifecycleStage}
                        onChange={(e) =>
                          updateRow(idx, {
                            lifecycleStage: e.target.value as SkuLifecycleStage,
                          })
                        }
                        className="rounded-lg hairline-input px-2 py-1 text-[11px] text-[var(--sb-text)] focus:outline-none"
                      >
                        {STAGE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => removeRow(idx)}
                        title="删除此 SKU"
                        className="p-1 rounded-lg text-[var(--sb-text-subtle)] hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="grid grid-cols-5 gap-1.5">
                      <div>
                        <label className="block text-[9px] text-[var(--sb-text-subtle)] mb-0.5">
                          采购价($)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          placeholder="0"
                          value={row.unitCost ?? ''}
                          onChange={(e) => updateRow(idx, { unitCost: parseOptNum(e.target.value) })}
                          className="w-full rounded-lg hairline-input px-1.5 py-1 font-mono text-[11px] text-[var(--sb-text)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] text-[var(--sb-text-subtle)] mb-0.5">
                          FBA费($)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          placeholder="0"
                          value={row.fbaFee ?? ''}
                          onChange={(e) => updateRow(idx, { fbaFee: parseOptNum(e.target.value) })}
                          className="w-full rounded-lg hairline-input px-1.5 py-1 font-mono text-[11px] text-[var(--sb-text)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] text-[var(--sb-text-subtle)] mb-0.5">
                          头程($)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          placeholder="0"
                          value={row.inboundShippingCost ?? ''}
                          onChange={(e) =>
                            updateRow(idx, { inboundShippingCost: parseOptNum(e.target.value) })
                          }
                          className="w-full rounded-lg hairline-input px-1.5 py-1 font-mono text-[11px] text-[var(--sb-text)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] text-[var(--sb-text-subtle)] mb-0.5">
                          佣金(%)
                        </label>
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
                            updateRow(idx, {
                              referralFeeRate: n !== undefined ? Number((n / 100).toFixed(3)) : undefined,
                            });
                          }}
                          className="w-full rounded-lg hairline-input px-1.5 py-1 font-mono text-[11px] text-[var(--sb-text)] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] text-[var(--sb-text-subtle)] mb-0.5">
                          目标ACOS(%)
                        </label>
                        <input
                          type="number"
                          step="1"
                          min="1"
                          max="300"
                          placeholder="25"
                          value={row.targetAcos ?? ''}
                          onChange={(e) =>
                            updateRow(idx, { targetAcos: parseOptNum(e.target.value) })
                          }
                          className="w-full rounded-lg hairline-input px-1.5 py-1 font-mono text-[11px] text-[var(--sb-text)] focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 2. 店铺专属运营 SOP */}
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-[var(--sb-text)]">
              店铺专属运营 SOP / 广告打法规则（最高优先级注入 AI）
            </label>
            <textarea
              rows={3}
              maxLength={2000}
              value={draftSop}
              onChange={(e) => setDraftSop(e.target.value)}
              placeholder="例如：新品前两周主推精准大词，ACOS 100% 内不降价；老品全店 TACOS 控制在 15% 以内；单次调价不超过 $0.15..."
              className="w-full rounded-xl hairline-input px-2.5 py-2 text-[11px] leading-relaxed text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none resize-y"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              style={{ background: 'var(--sb-accent)' }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40 cursor-pointer"
            >
              {saving && <Loader2 className="w-3 h-3 animate-spin" />}
              保存运营策略
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
