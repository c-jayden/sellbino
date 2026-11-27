'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  Plus,
  Search,
  Sliders,
  Trash2,
} from 'lucide-react';
import type { StoreSkuSummary } from '@/app/api/amazon/skus/route';
import type { SkuLifecycleStage, SkuStrategyProfile } from '@/lib/harness/store';
import { StatusNotice } from '../ui/StatusNotice';

const STAGE_OPTIONS: Array<{
  value: SkuLifecycleStage;
  label: string;
  dotColor: string;
}> = [
  { value: 'launch', label: '新品推广', dotColor: '#60a5fa' },
  { value: 'growth', label: '成长爬坡', dotColor: '#a78bfa' },
  { value: 'mature', label: '成熟利润', dotColor: '#34d399' },
  { value: 'clearance', label: '尾货清仓', dotColor: '#fbbf24' },
];

/** 自定义浮层阶段选择器（Portal 渲染，不被表格滚动容器裁切，替代原生 select） */
function StageSelect({
  value,
  onChange,
}: {
  value: SkuLifecycleStage;
  onChange: (next: SkuLifecycleStage) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 108,
  });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const current = STAGE_OPTIONS.find((o) => o.value === value) ?? STAGE_OPTIONS[2];

  const handleToggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const spaceBelow = window.innerHeight - rect.bottom;
      const menuHeight = 128;
      const top = spaceBelow < menuHeight + 12 ? rect.top - menuHeight - 4 : rect.bottom + 4;
      setPos({ top, left: rect.left, width: Math.max(rect.width, 108) });
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScrollOrResize = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={handleToggle}
        className="w-full min-h-[36px] sm:min-h-0 inline-flex items-center justify-between gap-1.5 rounded-lg sm:rounded-md hairline-input px-2.5 sm:px-2 py-1.5 sm:py-1 text-xs sm:text-[10.5px] text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5 truncate">
          <span
            className="w-2 h-2 sm:w-1.5 sm:h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: current.dotColor }}
          />
          <span className="truncate">{current.label}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 sm:w-3 sm:h-3 text-[var(--sb-text-subtle)] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              width: pos.width,
              zIndex: 9999,
              background: 'var(--sb-bg)',
              border: '0.5px solid var(--sb-panel-border)',
              boxShadow: '0 10px 28px -6px rgba(0, 0, 0, 0.45)',
            }}
            className="rounded-xl p-1 space-y-0.5 animate-sb-enter"
          >
            {STAGE_OPTIONS.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  style={active ? { background: 'var(--sb-pill-active-bg)' } : undefined}
                  className={`w-full flex items-center justify-between gap-1.5 px-2.5 sm:px-2 py-2.5 sm:py-1.5 rounded-lg text-xs sm:text-[11px] transition cursor-pointer ${
                    active
                      ? 'text-[var(--sb-text)] font-medium'
                      : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: opt.dotColor }}
                    />
                    <span>{opt.label}</span>
                  </span>
                  {active && <Check className="w-3 h-3 text-[var(--sb-accent)] shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}

type FilterMode = 'all' | 'configured' | 'launch';
const PAGE_SIZE = 6;

export function OperationsStrategySection({
  skuProfiles,
  customSop,
  defaultExpanded = false,
  onSave,
}: {
  skuProfiles: SkuStrategyProfile[];
  customSop: string;
  defaultExpanded?: boolean;
  onSave: (patch: { skuProfiles: SkuStrategyProfile[]; customSop: string }) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [saving, setSaving] = useState(false);
  const [syncingSkus, setSyncingSkus] = useState(false);
  const [hasSyncedStore, setHasSyncedStore] = useState(false);
  const [syncHint, setSyncHint] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [page, setPage] = useState(1);
  const [storeSkuMeta, setStoreSkuMeta] = useState<Record<string, StoreSkuSummary>>({});
  const [draftProfiles, setDraftProfiles] = useState<SkuStrategyProfile[]>(skuProfiles);
  const [draftSop, setDraftSop] = useState<string>(customSop);

  const toggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev;
      if (next) {
        setDraftProfiles(skuProfiles);
        setDraftSop(customSop);
        setSyncHint(null);
        setSearchQuery('');
        setFilterMode('all');
        setPage(1);
      }
      return next;
    });
  };

  /** 从当前店铺（Live SP-API / Mock）一键拉取活跃 SKU（按销量降序 + 自动匹配初始阶段），拉取后隐藏按钮 */
  const handleFetchStoreSkus = async () => {
    setSyncingSkus(true);
    setSyncHint(null);
    try {
      const res = await fetch('/api/amazon/skus');
      const json = (await res.json()) as {
        ok?: boolean;
        mode?: 'mock' | 'live';
        skus?: StoreSkuSummary[];
        error?: string;
      };
      if (!res.ok || !json.ok || !Array.isArray(json.skus)) {
        throw new Error(json.error || `拉取 SKU 失败 (HTTP ${res.status})`);
      }

      const metaMap: Record<string, StoreSkuSummary> = {};
      for (const s of json.skus) {
        metaMap[s.sku.toLowerCase()] = s;
      }
      setStoreSkuMeta((prev) => ({ ...prev, ...metaMap }));

      let addedCount = 0;
      setDraftProfiles((prev) => {
        const existingMap = new Map(
          prev
            .filter((p) => p.sku.trim().length > 0)
            .map((p) => [p.sku.trim().toLowerCase(), p])
        );
        const ordered: SkuStrategyProfile[] = [];
        const seen = new Set<string>();

        // 按服务端返回的 30 天销量降序排列，已有配置保留，新拉取 SKU 自动匹配初始阶段
        for (const s of json.skus ?? []) {
          const key = s.sku.trim().toLowerCase();
          if (!key || seen.has(key)) continue;
          seen.add(key);
          const existing = existingMap.get(key);
          if (existing) {
            ordered.push(existing);
          } else {
            addedCount += 1;
            ordered.push({
              sku: s.sku,
              lifecycleStage: s.suggestedStage ?? 'mature',
              unitCost: undefined,
              fbaFee: undefined,
              inboundShippingCost: undefined,
              referralFeeRate: 0.15,
              refundRate: 0.03,
              targetAcos: 25,
            });
          }
        }
        // 保留用户之前手动录入、但当前不在活跃库存里的自定义 SKU
        for (const p of prev) {
          const key = p.sku.trim().toLowerCase();
          if (key && !seen.has(key)) {
            ordered.push(p);
          }
        }
        return ordered;
      });

      setHasSyncedStore(true);
      const sourceText = json.mode === 'live' ? '真实店铺' : 'Mock 演示店铺';
      setSyncHint({
        type: 'ok',
        text:
          addedCount > 0
            ? `已按近 30 天销量拉取${sourceText} ${json.skus.length} 个活跃 SKU（新增 ${addedCount} 个并自动匹配初始阶段），确认后点击底部保存。`
            : `已按销量同步${sourceText}共 ${json.skus.length} 个活跃 SKU。`,
      });
    } catch (err) {
      setSyncHint({ type: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSyncingSkus(false);
    }
  };

  const addRow = () => {
    setFilterMode('all');
    setSearchQuery('');
    setDraftProfiles((prev) => [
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
      ...prev,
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
      setSyncHint(null);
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

  const configuredCount = useMemo(
    () =>
      draftProfiles.filter(
        (p) =>
          (p.unitCost ?? 0) > 0 ||
          (p.fbaFee ?? 0) > 0 ||
          p.lifecycleStage !== 'mature' ||
          (p.targetAcos !== undefined && p.targetAcos !== 25)
      ).length,
    [draftProfiles]
  );

  const visibleEntries = useMemo(() => {
    const kw = searchQuery.trim().toLowerCase();
    return draftProfiles
      .map((row, idx) => ({ row, idx, meta: storeSkuMeta[row.sku.trim().toLowerCase()] }))
      .filter(({ row, meta }) => {
        if (filterMode === 'configured') {
          const isConfigured =
            (row.unitCost ?? 0) > 0 ||
            (row.fbaFee ?? 0) > 0 ||
            row.lifecycleStage !== 'mature' ||
            (row.targetAcos !== undefined && row.targetAcos !== 25);
          if (!isConfigured) return false;
        } else if (filterMode === 'launch') {
          if (row.lifecycleStage !== 'launch') return false;
        }
        if (!kw) return true;
        return (
          row.sku.toLowerCase().includes(kw) ||
          (meta?.title.toLowerCase().includes(kw) ?? false) ||
          (meta?.asin.toLowerCase().includes(kw) ?? false)
        );
      });
  }, [draftProfiles, storeSkuMeta, searchQuery, filterMode]);

  const totalPages = Math.max(1, Math.ceil(visibleEntries.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedEntries = visibleEntries.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="rounded-xl glass-card overflow-hidden">
      <div className="px-3.5 py-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <Sliders className="w-4 h-4 text-[var(--sb-accent)] shrink-0" />
          <div className="min-w-0">
            <div className="font-medium text-[var(--sb-text)]">运营策略与 SKU 成本档案</div>
            <div className="text-[11px] text-[var(--sb-text-subtle)] mt-0.5 truncate">
              已保存 {skuProfiles.length} 个 SKU ·{' '}
              {customSop.trim() ? '已启用专属 SOP' : '使用默认亚马逊老运营 Playbook'}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={toggleExpanded}
          className="inline-flex items-center gap-1 px-3 sm:px-2.5 py-1.5 sm:py-1 rounded-lg glass-card glass-card-interactive text-xs sm:text-[11px] text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] cursor-pointer shrink-0"
        >
          {expanded ? '收起' : '配置'}
          {expanded ? <ChevronUp className="w-3.5 h-3.5 sm:w-3 sm:h-3" /> : <ChevronDown className="w-3.5 h-3.5 sm:w-3 sm:h-3" />}
        </button>
      </div>

      {expanded && (
        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="px-3 sm:px-3.5 pb-4 sm:pb-3.5 pt-3.5 sm:pt-3 space-y-4 sm:space-y-3 animate-sb-enter"
        >
          {/* 1. SKU 成本与生命周期档案 */}
          <div className="space-y-3 sm:space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-2">
              <div className="min-w-0">
                <div className="text-xs sm:text-[11px] font-medium text-[var(--sb-text)]">
                  SKU 生命周期与真实成本
                </div>
                <div className="text-[11px] sm:text-[10px] text-[var(--sb-text-subtle)] mt-0.5">
                  默认扣减 15% 佣金 + 3% 退货损耗
                  <span className="hidden sm:inline">；支持 Tab 键横向快速录入</span>
                </div>
              </div>
              <div className="flex items-center gap-2 sm:gap-1.5 shrink-0">
                {!hasSyncedStore && (
                  <button
                    type="button"
                    disabled={syncingSkus}
                    onClick={() => void handleFetchStoreSkus()}
                    style={{
                      background: 'var(--sb-pill-active-bg)',
                      border: '0.5px solid var(--sb-panel-border)',
                    }}
                    className="inline-flex items-center gap-1.5 sm:gap-1 h-9 sm:h-auto px-3 sm:px-2.5 py-1.5 sm:py-1 rounded-xl sm:rounded-lg text-xs sm:text-[11px] font-medium text-[var(--sb-text)] hover:brightness-110 active:scale-[0.98] disabled:opacity-50 transition cursor-pointer"
                  >
                    {syncingSkus ? (
                      <Loader2 className="w-3.5 h-3.5 sm:w-3 sm:h-3 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                    )}
                    {syncingSkus ? '拉取中...' : '从店铺拉取 SKU'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={addRow}
                  style={{
                    background: 'var(--sb-accent-soft)',
                    border: '0.5px solid transparent',
                  }}
                  className="inline-flex items-center gap-1 h-9 sm:h-auto px-3 sm:px-2.5 py-1.5 sm:py-1 rounded-xl sm:rounded-lg text-xs sm:text-[11px] font-medium text-[var(--sb-accent)] hover:brightness-110 active:scale-[0.98] transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                  新增
                </button>
              </div>
            </div>

            {syncHint && (
              <StatusNotice
                type={syncHint.type}
                text={syncHint.text}
                onClose={() => setSyncHint(null)}
              />
            )}

            {/* 搜索与筛选工具栏（超过 3 条时显示） */}
            {draftProfiles.length > 3 && (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-2">
                <div className="relative w-full sm:w-56">
                  <Search className="w-3.5 h-3.5 sm:w-3 sm:h-3 text-[var(--sb-text-subtle)] absolute left-3 sm:left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setPage(1);
                    }}
                    placeholder={`搜索 ${draftProfiles.length} 个 SKU...`}
                    className="w-full h-10 sm:h-auto rounded-xl sm:rounded-lg hairline-input pl-8 sm:pl-7 pr-3 sm:pr-2.5 py-2 sm:py-1 text-[13px] sm:text-[11px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                  />
                </div>
                <div
                  style={{ background: 'var(--sb-pill-bg)' }}
                  className="grid grid-cols-3 sm:inline-flex w-full sm:w-auto p-1 sm:p-0.5 rounded-xl sm:rounded-lg text-xs sm:text-[10.5px] shrink-0"
                >
                  {(
                    [
                      { key: 'all', label: `全部 ${draftProfiles.length}` },
                      { key: 'configured', label: `已改 ${configuredCount}` },
                      { key: 'launch', label: '新品期' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        setFilterMode(tab.key);
                        setPage(1);
                      }}
                      style={{
                        background:
                          filterMode === tab.key ? 'var(--sb-pill-active-bg)' : 'transparent',
                      }}
                      className={`px-2 py-1.5 sm:py-0.5 rounded-lg sm:rounded-md whitespace-nowrap cursor-pointer transition ${
                        filterMode === tab.key
                          ? 'text-[var(--sb-text)] font-medium'
                          : 'text-[var(--sb-text-muted)]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {draftProfiles.length === 0 ? (
              <div className="rounded-xl glass-card px-3.5 py-3.5 text-xs sm:text-[11px] text-[var(--sb-text-subtle)] leading-relaxed">
                暂无自定义 SKU 档案。点击上方「从店铺拉取 SKU」即可一键带入所有活跃商品，再按需标注新品期或填写成本。
              </div>
            ) : (
              <div
                style={{ border: '0.5px solid var(--sb-divider)' }}
                className="rounded-xl overflow-hidden"
              >
                {/* 移动端舒展卡片列表（大热区、分两排输入，无需横向滚动） */}
                <div className="sm:hidden divide-y divide-slate-400/15">
                  {pagedEntries.length === 0 ? (
                    <div className="py-6 text-center text-xs text-[var(--sb-text-subtle)]">
                      没有匹配的 SKU
                    </div>
                  ) : (
                    pagedEntries.map(({ row, idx, meta }) => (
                      <div key={idx} className="p-3.5 space-y-3">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 min-w-0">
                            <input
                              type="text"
                              placeholder="输入 SKU"
                              value={row.sku}
                              onChange={(e) => updateRow(idx, { sku: e.target.value })}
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
                              onChange={(nextStage) =>
                                updateRow(idx, { lifecycleStage: nextStage })
                              }
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => removeRow(idx)}
                            aria-label="删除 SKU"
                            title="删除"
                            className="w-9 h-9 rounded-lg flex items-center justify-center text-[var(--sb-text-subtle)] hover:text-rose-500 hover:bg-rose-500/10 transition cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1">
                              采购 ($)
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              step="0.1"
                              min="0"
                              placeholder="-"
                              value={row.unitCost ?? ''}
                              onChange={(e) =>
                                updateRow(idx, { unitCost: parseOptNum(e.target.value) })
                              }
                              className="w-full h-9 rounded-lg hairline-input px-2.5 text-center font-mono text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1">
                              FBA ($)
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              step="0.1"
                              min="0"
                              placeholder="-"
                              value={row.fbaFee ?? ''}
                              onChange={(e) =>
                                updateRow(idx, { fbaFee: parseOptNum(e.target.value) })
                              }
                              className="w-full h-9 rounded-lg hairline-input px-2.5 text-center font-mono text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1">
                              头程 ($)
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              step="0.1"
                              min="0"
                              placeholder="-"
                              value={row.inboundShippingCost ?? ''}
                              onChange={(e) =>
                                updateRow(idx, {
                                  inboundShippingCost: parseOptNum(e.target.value),
                                })
                              }
                              className="w-full h-9 rounded-lg hairline-input px-2.5 text-center font-mono text-[13px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] text-[var(--sb-text-muted)] mb-1">
                              佣金 (%)
                            </label>
                            <input
                              type="number"
                              inputMode="numeric"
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
                              onChange={(e) =>
                                updateRow(idx, { targetAcos: parseOptNum(e.target.value) })
                              }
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
                      {pagedEntries.length === 0 ? (
                        <tr>
                          <td
                            colSpan={8}
                            className="py-4 text-center text-[11px] text-[var(--sb-text-subtle)]"
                          >
                            没有匹配的 SKU
                          </td>
                        </tr>
                      ) : (
                        pagedEntries.map(({ row, idx, meta }) => (
                          <tr
                            key={idx}
                            className="hover:bg-slate-400/5 transition-colors group"
                          >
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
                                onChange={(e) => updateRow(idx, { sku: e.target.value })}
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
                                onChange={(nextStage) =>
                                  updateRow(idx, { lifecycleStage: nextStage })
                                }
                              />
                            </td>
                            <td className="py-1.5 px-1 align-middle">
                              <input
                                type="number"
                                step="0.1"
                                min="0"
                                placeholder="-"
                                value={row.unitCost ?? ''}
                                onChange={(e) =>
                                  updateRow(idx, { unitCost: parseOptNum(e.target.value) })
                                }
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
                                onChange={(e) =>
                                  updateRow(idx, { fbaFee: parseOptNum(e.target.value) })
                                }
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
                                  updateRow(idx, {
                                    inboundShippingCost: parseOptNum(e.target.value),
                                  })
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
                                  updateRow(idx, {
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
                                onChange={(e) =>
                                  updateRow(idx, { targetAcos: parseOptNum(e.target.value) })
                                }
                                className="w-full rounded-md hairline-input px-1.5 py-1 text-right font-mono text-[11px] text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none"
                              />
                            </td>
                            <td className="py-1.5 pl-0.5 pr-2 align-middle text-right">
                              <button
                                type="button"
                                onClick={() => removeRow(idx)}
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
                    <span className="whitespace-nowrap">共 {visibleEntries.length} 条</span>
                    <div className="inline-flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        style={{
                          background: 'var(--sb-pill-active-bg)',
                          border: '0.5px solid var(--sb-panel-border)',
                        }}
                        className="px-2.5 py-1 sm:py-0.5 rounded-lg sm:rounded-md text-[var(--sb-text)] whitespace-nowrap hover:brightness-110 active:scale-[0.98] disabled:opacity-35 transition cursor-pointer disabled:cursor-not-allowed"
                      >
                        上一页
                      </button>
                      <span className="font-mono text-[11px] sm:text-[10px] px-1 whitespace-nowrap">
                        {safePage} / {totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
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
            )}
          </div>

          {/* 2. 店铺专属运营 SOP */}
          <div className="space-y-1.5">
            <label className="block text-xs sm:text-[11px] font-medium text-[var(--sb-text)]">
              店铺专属运营 SOP / 广告打法规则（最高优先级注入 AI）
            </label>
            <textarea
              rows={4}
              maxLength={2000}
              value={draftSop}
              onChange={(e) => setDraftSop(e.target.value)}
              placeholder="例如：新品前两周主推精准大词，ACOS 100% 内不降价；老品全店 TACOS 控制在 15% 以内；单次调价不超过 $0.15..."
              className="w-full rounded-xl hairline-input px-3 py-2.5 sm:px-2.5 sm:py-2 text-[13px] sm:text-[11px] leading-relaxed text-[var(--sb-text)] placeholder:text-[var(--sb-text-subtle)] focus:outline-none resize-y"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              style={{ background: 'var(--sb-accent)' }}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-10 sm:h-auto px-4 sm:px-3.5 py-2 sm:py-1.5 rounded-xl text-[13px] sm:text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40 cursor-pointer"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 sm:w-3 sm:h-3 animate-spin" />}
              保存运营策略
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
