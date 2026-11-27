'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Bell,
  Check,
  ChevronDown,
  Loader2,
  Play,
  Radar,
  Send,
  SlidersHorizontal,
} from 'lucide-react';
import { ModelProfile } from '@/hooks/useHarnessSession';
import { MaskedPatrolConfig, PatrolRunRecord, WebhookChannelType } from '@/lib/patrol/types';
import { GlassStepperInput } from './GlassStepperInput';
import { PasswordInput } from '../ui/PasswordInput';
import { StatusNotice } from '../ui/StatusNotice';

const CHANNEL_OPTIONS: Array<{
  id: WebhookChannelType;
  label: string;
  placeholder: string;
  needsSecret: boolean;
}> = [
  {
    id: 'wecom',
    label: '企业微信群',
    placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
    needsSecret: false,
  },
  {
    id: 'feishu',
    label: '飞书群',
    placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...',
    needsSecret: true,
  },
  {
    id: 'dingtalk',
    label: '钉钉群',
    placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...',
    needsSecret: true,
  },
];

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 自定义毛玻璃浮层模型下拉框（仅展示真实 LLM 模型，排除静态 Demo 引擎） */
function ModelSelect({
  value,
  llmModels,
  onChange,
}: {
  value: string;
  llmModels: ModelProfile[];
  onChange: (nextId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 200,
  });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const options = useMemo(
    () => [
      { id: '', label: '自动优选（首选可用模型）', sub: '' },
      ...llmModels.map((m) => ({
        id: m.id,
        label: m.label,
        sub: m.modelName !== m.label ? m.modelName : '',
      })),
    ],
    [llmModels]
  );

  const selected = options.find((o) => o.id === value) ?? options[0];

  const handleToggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const estHeight = Math.min(220, options.length * 36 + 12);
      const spaceBelow = window.innerHeight - rect.bottom;
      const top = spaceBelow < estHeight + 12 ? rect.top - estHeight - 4 : rect.bottom + 4;
      setPos({ top, left: rect.left, width: Math.max(rect.width, 200) });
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
        className="w-full min-h-[38px] sm:min-h-0 inline-flex items-center justify-between gap-2 rounded-xl hairline-input px-3 py-2 sm:py-1.5 text-[13px] sm:text-xs text-[var(--sb-text)] hover:bg-slate-400/10 transition cursor-pointer"
      >
        <span className="truncate">{selected.label}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[var(--sb-text-subtle)] shrink-0 transition-transform duration-150 ${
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
            className="rounded-xl p-1 space-y-0.5 max-h-56 overflow-y-auto animate-sb-enter"
          >
            {options.map((opt) => {
              const active = opt.id === selected.id;
              return (
                <button
                  key={opt.id || '__auto__'}
                  type="button"
                  onClick={() => {
                    onChange(opt.id);
                    setOpen(false);
                  }}
                  style={active ? { background: 'var(--sb-pill-active-bg)' } : undefined}
                  className={`w-full flex items-center justify-between gap-2 px-3 sm:px-2.5 py-2.5 sm:py-1.5 rounded-lg text-left text-xs sm:text-[11px] transition cursor-pointer ${
                    active
                      ? 'text-[var(--sb-text)] font-medium'
                      : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate">{opt.label}</div>
                    {opt.sub && (
                      <div className="text-[10px] font-mono text-[var(--sb-text-subtle)] truncate">
                        {opt.sub}
                      </div>
                    )}
                  </div>
                  {active && <Check className="w-3.5 h-3.5 text-[var(--sb-accent)] shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}

export function PatrolSettingsTab({
  models,
  onOpenPatrolSession,
}: {
  models: ModelProfile[];
  onOpenPatrolSession?: (sessionId: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [testing, setTesting] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [forceBriefing, setForceBriefing] = useState(false);

  const [config, setConfig] = useState<MaskedPatrolConfig | null>(null);
  const [runs, setRuns] = useState<PatrolRunRecord[]>([]);
  const [webhookUrlInput, setWebhookUrlInput] = useState('');
  const [webhookSecretInput, setWebhookSecretInput] = useState('');
  const [roasDraft, setRoasDraft] = useState('2.0');
  const [statusMsg, setStatusMsg] = useState<{
    type: 'ok' | 'err';
    text: string;
    sessionId?: string | null;
  } | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/patrol/settings');
      const json = (await res.json()) as {
        ok?: boolean;
        config?: MaskedPatrolConfig;
        runs?: PatrolRunRecord[];
        error?: string;
      };
      if (res.ok && json.ok && json.config) {
        const nextConfig = {
          ...json.config,
          appBaseUrl:
            json.config.appBaseUrl && json.config.appBaseUrl !== 'http://localhost:3000'
              ? json.config.appBaseUrl
              : typeof window !== 'undefined'
                ? window.location.origin
                : json.config.appBaseUrl,
        };
        setConfig(nextConfig);
        setRoasDraft(String(nextConfig.rules.minRoas));
        setRuns(Array.isArray(json.runs) ? json.runs : []);
      } else {
        setStatusMsg({ type: 'err', text: json.error || '加载主动巡检配置失败' });
      }
    } catch {
      setStatusMsg({ type: 'err', text: '网络异常，无法加载主动巡检配置' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSave = async () => {
    if (!config) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      const parsedRoas = Number(roasDraft);
      const nextRoas = Number.isFinite(parsedRoas)
        ? Math.max(0.2, Math.min(20, Number(parsedRoas.toFixed(2))))
        : config.rules.minRoas;

      const res = await fetch('/api/patrol/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: config.enabled,
          scheduleTime: config.scheduleTime,
          modelId: config.modelId,
          appBaseUrl: config.appBaseUrl,
          webhookChannel: config.webhookChannel,
          ...(webhookUrlInput.trim() ? { webhookUrl: webhookUrlInput.trim() } : {}),
          ...(webhookSecretInput.trim() ? { webhookSecret: webhookSecretInput.trim() } : {}),
          rules: {
            ...config.rules,
            minRoas: nextRoas,
          },
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        config?: MaskedPatrolConfig;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.config) {
        throw new Error(json.error || `保存失败 (HTTP ${res.status})`);
      }
      setConfig(json.config);
      setRoasDraft(String(json.config.rules.minRoas));
      setWebhookUrlInput('');
      setWebhookSecretInput('');
      setStatusMsg({ type: 'ok', text: '配置已保存' });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : '保存配置失败',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestWebhook = async () => {
    if (!config) return;
    setTesting(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/patrol/test-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookChannel: config.webhookChannel,
          ...(webhookUrlInput.trim() ? { webhookUrl: webhookUrlInput.trim() } : {}),
          ...(webhookSecretInput.trim() ? { webhookSecret: webhookSecretInput.trim() } : {}),
          appBaseUrl: config.appBaseUrl,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `测试推送失败 (HTTP ${res.status})`);
      }
      setStatusMsg({ type: 'ok', text: json.message || '测试消息已发送' });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : '测试推送失败',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleRunNow = async () => {
    if (!config) return;
    setRunning(true);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/patrol/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceBriefing }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        run?: PatrolRunRecord;
        sessionId?: string | null;
        runs?: PatrolRunRecord[];
        error?: string;
      };
      if (!res.ok || !json.ok || !json.run) {
        throw new Error(json.error || `执行巡检失败 (HTTP ${res.status})`);
      }
      if (Array.isArray(json.runs)) {
        setRuns(json.runs);
      }
      setStatusMsg({
        type: json.run.status === 'error' ? 'err' : 'ok',
        text: json.run.summary,
        sessionId: json.sessionId ?? null,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : '执行巡检失败',
      });
    } finally {
      setRunning(false);
    }
  };

  if (loading || !config) {
    return (
      <div className="p-8 flex items-center justify-center gap-2 text-xs text-[var(--sb-text-muted)]">
        <Loader2 className="w-4 h-4 animate-spin text-[var(--sb-accent)]" />
        <span>正在加载巡检配置...</span>
      </div>
    );
  }

  const activeChannel =
    CHANNEL_OPTIONS.find((c) => c.id === config.webhookChannel) ?? CHANNEL_OPTIONS[0];
  const llmModels = models.filter((m) => m.mode !== 'demo');

  return (
    <div className="p-3.5 sm:p-5 space-y-3.5 sm:space-y-3 text-xs">
      {/* 1. 极简总控栏：开关 + 每日时间 + 立即巡检 */}
      <div className="rounded-2xl glass-card px-3.5 sm:px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2 rounded-xl bg-[var(--sb-accent-soft)] text-[var(--sb-accent)] shrink-0">
            <Radar className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className="text-[13px] font-semibold text-[var(--sb-text)]">每日自动巡检</span>
              <button
                type="button"
                role="switch"
                aria-checked={config.enabled}
                onClick={() => setConfig({ ...config, enabled: !config.enabled })}
                className={`relative inline-flex h-6 w-11 sm:h-5 sm:w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  config.enabled ? 'bg-[var(--sb-accent)]' : 'bg-slate-400/30'
                }`}
              >
                <span
                  className={`inline-block h-4.5 w-4.5 sm:h-3.5 sm:w-3.5 transform rounded-full bg-white shadow transition-transform ${
                    config.enabled ? 'translate-x-5.5 sm:translate-x-4.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
            <p className="text-[11px] text-[var(--sb-text-muted)] mt-0.5 leading-relaxed">
              先用规则 0 Token 扫描，发现异常才唤醒 AI 生成早报与审批卡
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <input
            type="time"
            aria-label="每日巡检时间"
            value={config.scheduleTime}
            onChange={(e) => setConfig({ ...config, scheduleTime: e.target.value || '09:00' })}
            className="flex-1 sm:flex-none h-10 sm:h-auto rounded-xl hairline-input px-3 sm:px-2.5 py-2 sm:py-1.5 font-mono text-[13px] sm:text-xs text-[var(--sb-text)] focus:outline-none"
          />
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunNow()}
            className="flex-1 sm:flex-none h-10 sm:h-auto inline-flex items-center justify-center gap-1.5 px-3.5 sm:px-3 py-2 sm:py-1.5 rounded-xl bg-[var(--sb-accent)] text-white text-[13px] sm:text-xs font-medium whitespace-nowrap hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            <span>{running ? '巡检中...' : '立即巡检'}</span>
          </button>
        </div>
      </div>

      {statusMsg && (
        <StatusNotice
          type={statusMsg.type}
          text={statusMsg.text}
          onClose={() => setStatusMsg(null)}
          action={
            statusMsg.sessionId && onOpenPatrolSession ? (
              <button
                type="button"
                onClick={() => onOpenPatrolSession(statusMsg.sessionId!)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 font-medium transition cursor-pointer shrink-0"
              >
                <span>直达早报</span>
                <ArrowUpRight className="w-3 h-3" />
              </button>
            ) : undefined
          }
        />
      )}

      {/* 2. 通知推送 */}
      <div className="rounded-2xl glass-card px-3.5 sm:px-4 py-3.5 space-y-3 sm:space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-2">
          <div className="flex items-center gap-2 text-[13px] sm:text-[12px] font-semibold text-[var(--sb-text)]">
            <Bell className="w-3.5 h-3.5 text-[var(--sb-accent)]" />
            <span>异常推送渠道</span>
          </div>
          <div
            style={{ background: 'var(--sb-pill-bg)' }}
            className="grid grid-cols-3 sm:flex items-center gap-1 p-1 sm:p-0.5 rounded-xl sm:rounded-lg"
          >
            {CHANNEL_OPTIONS.map((ch) => {
              const active = config.webhookChannel === ch.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setConfig({ ...config, webhookChannel: ch.id })}
                  style={active ? { background: 'var(--sb-pill-active-bg)' } : undefined}
                  className={`px-2.5 py-2 sm:py-1 rounded-lg text-xs sm:text-[11px] whitespace-nowrap transition cursor-pointer ${
                    active
                      ? 'text-[var(--sb-text)] font-semibold'
                      : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] hover:bg-slate-400/10'
                  }`}
                >
                  {ch.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2.5 sm:space-y-2">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <PasswordInput
              wrapperClassName="flex-1 min-w-0"
              autoComplete="off"
              spellCheck={false}
              value={webhookUrlInput}
              onChange={(e) => setWebhookUrlInput(e.target.value)}
              placeholder={
                config.hasWebhookUrl
                  ? `已加密保存（${config.webhookUrlPreview}），留空保持不变`
                  : activeChannel.placeholder
              }
              className="w-full h-10 sm:h-auto rounded-xl hairline-input px-3 py-2 font-mono text-[13px] sm:text-xs text-[var(--sb-text)] focus:outline-none"
            />
            <button
              type="button"
              disabled={testing || (!config.hasWebhookUrl && !webhookUrlInput.trim())}
              onClick={() => void handleTestWebhook()}
              style={{
                background: 'var(--sb-pill-active-bg)',
                border: '0.5px solid var(--sb-panel-border)',
              }}
              className="h-10 sm:h-auto inline-flex items-center justify-center gap-1.5 px-3.5 sm:px-3 py-2 rounded-xl text-[13px] sm:text-xs font-medium text-[var(--sb-text)] whitespace-nowrap hover:brightness-110 active:scale-[0.98] disabled:opacity-40 transition cursor-pointer shrink-0"
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>发送测试</span>
            </button>
          </div>

          {activeChannel.needsSecret && (
            <PasswordInput
              autoComplete="off"
              spellCheck={false}
              value={webhookSecretInput}
              onChange={(e) => setWebhookSecretInput(e.target.value)}
              placeholder={
                config.hasWebhookSecret
                  ? '加签密钥已保存（留空保持不变）'
                  : '加签密钥 Secret（可选，未开启加签可留空）'
              }
              className="w-full h-10 sm:h-auto rounded-xl hairline-input px-3 py-2 font-mono text-[13px] sm:text-xs text-[var(--sb-text)] focus:outline-none"
            />
          )}
        </div>
      </div>

      {/* 3. 折叠的规则与高级选项（默认收起，保持主界面清爽） */}
      <div className="rounded-2xl glass-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-slate-400/5 transition cursor-pointer"
        >
          <div className="flex items-center gap-2 min-w-0">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--sb-text-muted)] shrink-0" />
            <span className="font-medium text-[var(--sb-text)] shrink-0">预警规则与高级选项</span>
            <span className="text-[11px] text-[var(--sb-text-subtle)] truncate">
              库存 &lt;{config.rules.minDaysOfSupply}天 · ACOS &gt;{config.rules.maxAcosPercent}% ·
              样本 ≥${config.rules.minAdSpendForAlert} · 废词 ≥${config.rules.minWastedTermSpend}/{config.rules.minClicksForNegative}点击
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
                    setConfig({ ...config, rules: { ...config.rules, minDaysOfSupply: v } })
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
                    setConfig({ ...config, rules: { ...config.rules, maxAcosPercent: v } })
                  }
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] text-[var(--sb-text-muted)]">
                  ROAS 下限（倍）
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={roasDraft}
                  onChange={(e) => setRoasDraft(e.target.value.replace(/[^\d.]/g, ''))}
                  onBlur={() => {
                    const n = Number(roasDraft);
                    if (Number.isFinite(n) && n >= 0.2 && n <= 20) {
                      const fixed = Number(n.toFixed(2));
                      setRoasDraft(String(fixed));
                      setConfig({ ...config, rules: { ...config.rules, minRoas: fixed } });
                    } else {
                      setRoasDraft(String(config.rules.minRoas));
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
                    setConfig({ ...config, rules: { ...config.rules, minAdSpendForAlert: v } })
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
                    setConfig({ ...config, rules: { ...config.rules, minWastedTermSpend: v } })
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
                    setConfig({ ...config, rules: { ...config.rules, minClicksForNegative: v } })
                  }
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 hairline-t">
              <div className="space-y-1 pt-2">
                <label className="block text-[11px] text-[var(--sb-text-muted)]">早报推理模型</label>
                <ModelSelect
                  value={
                    llmModels.some((m) => m.id === config.modelId) ? config.modelId : ''
                  }
                  llmModels={llmModels}
                  onChange={(nextId) => setConfig({ ...config, modelId: nextId })}
                />
              </div>

              <div className="space-y-1 pt-2">
                <label className="block text-[11px] text-[var(--sb-text-muted)]">
                  推送回链域名
                </label>
                <input
                  type="text"
                  spellCheck={false}
                  value={config.appBaseUrl}
                  onChange={(e) => setConfig({ ...config, appBaseUrl: e.target.value })}
                  placeholder="https://your-domain.com"
                  className="w-full rounded-xl hairline-input px-3 py-1.5 font-mono text-xs text-[var(--sb-text)] focus:outline-none"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-[11px] text-[var(--sb-text-muted)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={forceBriefing}
                onChange={(e) => setForceBriefing(e.target.checked)}
                className="rounded accent-[var(--sb-accent)]"
              />
              <span>手动巡检时即使 0 异常也强制生成经营早报</span>
            </label>
          </div>
        )}
      </div>

      {/* 统一底部保存栏（修改上方开关、时间、推送渠道或预警规则后顺手点击保存） */}
      <div className="flex items-center justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="w-full sm:w-auto h-10 sm:h-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--sb-accent)] text-white text-[13px] sm:text-xs font-medium hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
        >
          {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>保存巡检配置</span>
        </button>
      </div>

      {/* 4. 最近巡检记录（仅在有记录时展示，最多 4 条） */}
      {runs.length > 0 && (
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
      )}
    </div>
  );
}
