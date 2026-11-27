'use client';

import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { SkuStrategyProfile } from '@/lib/harness/store';
import { StatusNotice } from '../ui/StatusNotice';
import { OperationsStrategySection } from './OperationsStrategySection';

/**
 * 面向「可审批运营子账号」的独立运营策略设置页：
 * 仅读写工作区的 SKU 生命周期/成本档案与店铺专属 SOP，彻底隔离 API 凭证、模型账单与团队管理。
 */
export function StrategySettingsTab() {
  const [loading, setLoading] = useState(true);
  const [skuProfiles, setSkuProfiles] = useState<SkuStrategyProfile[]>([]);
  const [customSop, setCustomSop] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/amazon/strategy')
      .then((r) => r.json())
      .then(
        (json: {
          ok?: boolean;
          skuProfiles?: SkuStrategyProfile[];
          customSop?: string;
          error?: string;
        }) => {
          if (!active) return;
          if (json.ok) {
            setSkuProfiles(Array.isArray(json.skuProfiles) ? json.skuProfiles : []);
            setCustomSop(typeof json.customSop === 'string' ? json.customSop : '');
          } else {
            setFeedback({ type: 'err', text: json.error || '加载运营策略失败' });
          }
        }
      )
      .catch(() => {
        if (active) setFeedback({ type: 'err', text: '网络异常，无法加载运营策略' });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async (patch: { skuProfiles: SkuStrategyProfile[]; customSop: string }) => {
    setFeedback(null);
    const res = await fetch('/api/amazon/strategy', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const json = (await res.json()) as {
      ok?: boolean;
      skuProfiles?: SkuStrategyProfile[];
      customSop?: string;
      error?: string;
    };
    if (!res.ok || !json.ok) {
      setFeedback({ type: 'err', text: json.error || `保存失败 (HTTP ${res.status})` });
      return;
    }
    setSkuProfiles(Array.isArray(json.skuProfiles) ? json.skuProfiles : []);
    setCustomSop(typeof json.customSop === 'string' ? json.customSop : '');
    setFeedback({ type: 'ok', text: '运营策略与 SKU 成本档案已保存，全团队诊断与巡检即刻生效。' });
  };

  if (loading) {
    return (
      <div className="p-10 flex items-center justify-center gap-2 text-xs text-[var(--sb-text-muted)]">
        <Loader2 className="w-4 h-4 animate-spin text-[var(--sb-accent)]" />
        <span>正在读取工作区运营策略...</span>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-5 space-y-3 text-xs">
      <OperationsStrategySection
        key={`strategy-${skuProfiles.length}-${customSop.length}`}
        skuProfiles={skuProfiles}
        customSop={customSop}
        defaultExpanded
        onSave={handleSave}
      />

      {feedback && (
        <StatusNotice
          type={feedback.type}
          text={feedback.text}
          onClose={() => setFeedback(null)}
        />
      )}
    </div>
  );
}
