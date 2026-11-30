'use client';

import React, { useState } from 'react';
import { Check, Copy, Search } from 'lucide-react';
import type { SearchTermRow } from '@/lib/db/reports-cache-db';

export interface SearchTermsResult {
  status: 'ready' | 'syncing' | 'not_configured';
  window?: string;
  totalRows?: number;
  filteredBy?: string;
  note?: string;
  wastedSpendTop15?: SearchTermRow[];
  topConvertingTop15?: SearchTermRow[];
}

export function SearchTermsCard({
  data,
  durationMs,
}: {
  data: SearchTermsResult;
  durationMs?: number;
}) {
  const [tab, setTab] = useState<'wasted' | 'converting'>('wasted');
  const [copied, setCopied] = useState(false);

  if (data.status !== 'ready') {
    return (
      <div className="rounded-2xl glass-card p-4 text-xs text-[var(--sb-text-muted)] flex items-center gap-2">
        <Search style={{ color: 'var(--sb-accent)' }} className="w-4 h-4 shrink-0" />
        <span>{data.note || '广告搜索词报表后台同步中，完成后即可查看。'}</span>
      </div>
    );
  }

  const wasted = data.wastedSpendTop15 ?? [];
  const converting = data.topConvertingTop15 ?? [];
  const rows = tab === 'wasted' ? wasted : converting;

  const handleCopyTerms = async () => {
    const text = rows.map((r) => r.searchTerm).join('\n');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="rounded-2xl glass-card p-4">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <Search className="w-4 h-4 text-[var(--sb-text-muted)] shrink-0" strokeWidth={1.75} />
          <span className="text-xs font-semibold text-[var(--sb-text)]">
            广告搜索词诊断
          </span>
          {data.filteredBy && (
            <span
              title={data.filteredBy}
              style={{ background: 'var(--sb-pill-bg)' }}
              className="px-2 py-0.5 text-[11px] rounded-md text-[var(--sb-text-muted)] max-w-[180px] truncate"
            >
              筛选：{data.filteredBy}
            </span>
          )}
          {durationMs !== undefined && (
            <span className="text-[11px] font-mono tabular-nums text-[var(--sb-text-subtle)]">
              {durationMs}ms
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div
            style={{
              background: 'var(--sb-pill-bg)',
              border: '1px solid var(--sb-card-border)',
            }}
            className="inline-flex p-0.5 rounded-lg text-[11px] tabular-nums"
          >
            <button
              type="button"
              onClick={() => setTab('wasted')}
              style={{
                background: tab === 'wasted' ? 'var(--sb-pill-active-bg)' : 'transparent',
                color: tab === 'wasted' ? 'var(--sb-danger)' : 'var(--sb-text-muted)',
              }}
              className="px-2 py-0.5 rounded-md font-medium transition cursor-pointer"
            >
              烧钱 0 出单 ({wasted.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('converting')}
              style={{
                background: tab === 'converting' ? 'var(--sb-pill-active-bg)' : 'transparent',
                color: tab === 'converting' ? 'var(--sb-success)' : 'var(--sb-text-muted)',
              }}
              className="px-2 py-0.5 rounded-md font-medium transition cursor-pointer"
            >
              高转化出单词 ({converting.length})
            </button>
          </div>

          {rows.length > 0 && (
            <button
              type="button"
              onClick={() => void handleCopyTerms()}
              style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-medium hover:opacity-85 transition cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copied ? '已复制' : tab === 'wasted' ? '复制否定词' : '复制词表'}
            </button>
          )}
        </div>
      </div>

      {/* 列表 */}
      {rows.length === 0 ? (
        <div className="rounded-xl glass-card p-4 text-center text-xs text-[var(--sb-text-muted)]">
          {data.filteredBy
            ? `活动「${data.filteredBy}」近 30 天暂无${tab === 'wasted' ? '高花费零出单' : '出单'}搜索词记录`
            : tab === 'wasted'
              ? '暂无高花费零出单的搜索词'
              : '暂无出单搜索词记录'}
        </div>
      ) : (
        <div className="space-y-1.5">
          {rows.slice(0, 8).map((r, idx) => (
            <div
              key={`${r.campaignId}-${r.searchTerm}-${idx}`}
              className="rounded-xl glass-card px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  {tab === 'converting' && (
                    <span
                      style={{ background: 'var(--sb-success)' }}
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                    />
                  )}
                  <span title={r.searchTerm} className="font-medium text-[var(--sb-text)] truncate">
                    {r.searchTerm}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--sb-text-subtle)] truncate mt-0.5">
                  {r.campaignName || r.campaignId}
                </div>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 font-mono tabular-nums text-[11px] pt-1 sm:pt-0 border-t sm:border-t-0 border-[var(--sb-divider)]">
                <div className="text-right">
                  <div className="text-[11px] text-[var(--sb-text-subtle)] font-sans">花费</div>
                  <span style={{ color: tab === 'wasted' ? 'var(--sb-danger)' : 'var(--sb-text)' }}>
                    ${r.spend.toFixed(2)}
                  </span>
                </div>
                <div className="text-right">
                  <div className="text-[11px] text-[var(--sb-text-subtle)] font-sans">点击</div>
                  <span className="text-[var(--sb-text-muted)]">{r.clicks}</span>
                </div>
                {tab === 'converting' && (
                  <>
                    <div className="text-right">
                      <div className="text-[11px] text-[var(--sb-text-subtle)] font-sans">归因</div>
                      <span style={{ color: 'var(--sb-success)' }}>${r.sales.toFixed(2)}</span>
                    </div>
                    <div className="text-right w-12">
                      <div className="text-[11px] text-[var(--sb-text-subtle)] font-sans">ACOS</div>
                      <span className="text-[var(--sb-text)]">{r.acos ?? 0}%</span>
                    </div>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
