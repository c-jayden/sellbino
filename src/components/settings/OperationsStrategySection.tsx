'use client';

import { Button } from '../ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '../ui/empty';
import { Field, FieldLabel } from '../ui/field';
import { InputGroup, InputGroupAddon, InputGroupInput } from '../ui/input-group';
import { Spinner } from '../ui/spinner';
import { Textarea } from '../ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Download, Plus, Search, Sliders } from 'lucide-react';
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
    <Collapsible open={expanded} onOpenChange={toggleExpanded} className="border-t">
      <div className="flex items-center justify-between gap-2 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <Sliders className="size-5 shrink-0 text-ink" />
          <div className="min-w-0">
            <div className="text-[15px] font-medium">运营策略与 SKU 成本</div>
            <div className="mt-1 text-[13px] leading-5 text-muted-foreground">
              {skuProfiles.length} 个 SKU · {customSop.trim() ? '专属 SOP' : '默认规则'}
            </div>
          </div>
        </div>
        <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="min-h-11 min-w-20 text-ink sm:min-h-9 sm:min-w-24" />}>
          {expanded ? '收起' : '配置'}
          {expanded ? <ChevronUp data-icon="inline-end" /> : <ChevronDown data-icon="inline-end" />}
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="flex flex-col gap-5 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-medium">SKU 生命周期与成本</h4>
            <p className="mt-1 text-[13px] leading-5 text-muted-foreground">默认扣减 15% 佣金和 3% 退货损耗</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 max-sm:[&_button]:min-h-11">
            {!hasSyncedStore && (
              <Button type="button" variant="outline" disabled={syncingSkus} onClick={() => void handleFetchStoreSkus()}>
                {syncingSkus ? <Spinner data-icon="inline-start" /> : <Download data-icon="inline-start" />}
                {syncingSkus ? '导入中…' : '从店铺导入 SKU'}
              </Button>
            )}
            <Button type="button" variant="secondary" onClick={addRow}>
              <Plus data-icon="inline-start" />
              新增
            </Button>
          </div>
        </div>
        {syncHint && (
          <StatusNotice type={syncHint.type} text={syncHint.text} onClose={() => setSyncHint(null)} />
        )}
        {draftProfiles.length > 3 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <InputGroup className="h-11 w-full sm:h-10 lg:w-60">
              <InputGroupAddon><Search /></InputGroupAddon>
              <InputGroupInput
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                aria-label="搜索 SKU"
                placeholder={'搜索 ' + draftProfiles.length + ' 个 SKU'}
              />
            </InputGroup>
            <ToggleGroup
              variant="segmented" size="sm" aria-label="筛选 SKU"
              value={[filterMode]}
              onValueChange={([key]) => {
                if (key === 'all' || key === 'configured' || key === 'launch') {
                  setFilterMode(key);
                  setPage(1);
                }
              }}
              className="w-full sm:w-auto"
            >
              <ToggleGroupItem value="all" className="min-h-11 flex-1 sm:min-h-9">全部 {draftProfiles.length}</ToggleGroupItem>
              <ToggleGroupItem value="configured" className="min-h-11 flex-1 sm:min-h-9">已改 {configuredCount}</ToggleGroupItem>
              <ToggleGroupItem value="launch" className="min-h-11 flex-1 sm:min-h-9">新品期</ToggleGroupItem>
            </ToggleGroup>
          </div>
        )}
        {draftProfiles.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>暂无自定义 SKU 档案</EmptyTitle>
              <EmptyDescription>从店铺导入商品或手动新增，填写成本和生命周期。</EmptyDescription>
            </EmptyHeader>
          </Empty>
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
        <Field>
          <FieldLabel htmlFor="store-sop">店铺运营 SOP 与广告规则</FieldLabel>
          <Textarea
            id="store-sop"
            rows={4}
            maxLength={2000}
            value={draftSop}
            onChange={(e) => setDraftSop(e.target.value)}
            placeholder="例如，老品 TACOS 控制在 15% 以内，每次调整竞价不超过 $0.15。"
          />
        </Field>
        <Button type="button" disabled={saving} onClick={() => void handleSave()} className="min-h-11 min-w-32 sm:min-h-9 sm:self-end">
          {saving && <Spinner data-icon="inline-start" />}
          保存运营策略
        </Button>
      </CollapsibleContent>
    </Collapsible>
  );
}
