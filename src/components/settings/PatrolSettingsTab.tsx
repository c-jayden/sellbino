'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Bell, Loader2, Play, Radar, Send } from 'lucide-react';
import type { ModelProfile } from '@/hooks/useHarnessSession';
import type { MaskedPatrolConfig, PatrolRunRecord, WebhookChannelType } from '@/lib/patrol/types';
import { PasswordInput } from '../ui/PasswordInput';
import { StatusNotice } from '../ui/StatusNotice';
import { PatrolAdvancedRules, PatrolRunsHistory } from './patrol/PatrolAdvancedRules';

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

interface PatrolSettingsTabProps {
  models: ModelProfile[];
  onOpenPatrolSession?: (sessionId: string) => void;
}

export function PatrolSettingsTab({
  models,
  onOpenPatrolSession,
}: PatrolSettingsTabProps) {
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

  const fetchSettingsPayload = useCallback(async () => {
    const res = await fetch('/api/patrol/settings');
    const json = (await res.json()) as {
      ok?: boolean;
      config?: MaskedPatrolConfig;
      runs?: PatrolRunRecord[];
      error?: string;
    };
    if (!res.ok || !json.ok || !json.config) {
      throw new Error(json.error || '加载主动巡检配置失败');
    }
    const nextConfig = {
      ...json.config,
      appBaseUrl:
        json.config.appBaseUrl && json.config.appBaseUrl !== 'http://localhost:3000'
          ? json.config.appBaseUrl
          : typeof window !== 'undefined'
            ? window.location.origin
            : json.config.appBaseUrl,
    };
    return {
      nextConfig,
      runs: Array.isArray(json.runs) ? json.runs : [],
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchSettingsPayload()
      .then(({ nextConfig, runs: nextRuns }) => {
        if (cancelled) return;
        setConfig(nextConfig);
        setRoasDraft(String(nextConfig.rules.minRoas));
        setRuns(nextRuns);
      })
      .catch((err) => {
        if (!cancelled) {
          setStatusMsg({
            type: 'err',
            text: err instanceof Error ? err.message : '网络异常，无法加载主动巡检配置',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchSettingsPayload]);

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

      {/* 3. 折叠的规则与高级选项 */}
      <PatrolAdvancedRules
        config={config}
        llmModels={llmModels}
        roasDraft={roasDraft}
        forceBriefing={forceBriefing}
        showAdvanced={showAdvanced}
        onToggleAdvanced={() => setShowAdvanced((v) => !v)}
        onConfigChange={setConfig}
        onRoasDraftChange={setRoasDraft}
        onForceBriefingChange={setForceBriefing}
      />

      {/* 统一底部保存栏 */}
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

      {/* 4. 最近巡检记录 */}
      <PatrolRunsHistory runs={runs} onOpenPatrolSession={onOpenPatrolSession} />
    </div>
  );
}
