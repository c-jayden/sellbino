'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Download, Loader2, Plus, Search, Sliders } from 'lucide-react';
import type { StoreSkuSummary } from '@/app/api/amazon/skus/route';
import type { SkuStrategyProfile } from '@/lib/harness/store';
import { StatusNotice } from '../ui/StatusNotice';
import { SkuProfileList } from './strategy/SkuProfileList';

type FilterMode = 'all' | 'configured' | 'launch';
const PAGE_SIZE = 6;

interface OperationsStrategySectionProps {
  skuProfiles: SkuStrategyProfile[];
  customSop: string;
  defaultExpanded?: boolean;
  onSave: (patch: { skuProfiles: SkuStrategyProfile[]; customSop: string }) => Promise<void>;
}

export function OperationsStrategySection({
  skuProfiles,
  customSop,
  defaultExpanded = false,
  onSave,
}: OperationsStrategySectionProps) {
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

  /** 从当前店铺（Live SP-API / Mock）一键拉取活跃 SKU（按销量降序 + 自动匹配初始阶段） */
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
          {expanded ? (
            <ChevronUp className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
          )}
        </button>
      </div>

      {expanded && (
        <div
          style={{ borderTop: '0.5px solid var(--sb-divider)' }}
          className="px-3 sm:px-3.5 pb-4 sm:pb-3.5 pt-3.5 sm:pt-3 space-y-4 sm:space-y-3 animate-sb-enter"
        >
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
              <SkuProfileList
                entries={pagedEntries}
                totalVisible={visibleEntries.length}
                page={safePage}
                totalPages={totalPages}
                onUpdateRow={updateRow}
                onRemoveRow={removeRow}
                onPageChange={setPage}
              />
            )}
          </div>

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
