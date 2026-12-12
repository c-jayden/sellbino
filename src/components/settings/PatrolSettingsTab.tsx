'use client';

import { Alert, AlertDescription } from '../ui/alert';

import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';
import { Spinner } from '../ui/spinner';

import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Play, Send } from 'lucide-react';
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
    type: 'ok' | 'err' | 'info';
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
        type: json.run.status === 'error' ? 'err' : json.run.status === 'incomplete' ? 'info' : 'ok',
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

  if (!config && !loading) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertDescription>{statusMsg?.text ?? '未能读取巡检配置，请重新打开设置重试。'}</AlertDescription>
        </Alert>
      </div>
    );
  }
  if (loading || !config) {
    return (
      <div className="p-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        <span>正在加载巡检配置...</span>
      </div>
    );
  }

  const activeChannel =
    CHANNEL_OPTIONS.find((c) => c.id === config.webhookChannel) ?? CHANNEL_OPTIONS[0];
  const llmModels = models.filter((m) => m.mode !== 'demo');

  return (
    <div className="@container flex flex-col px-5 pb-6 md:px-7">
      <header className="flex min-h-16 items-center justify-between gap-3 md:sticky md:top-0 md:z-10 md:-mx-7 md:min-h-20 md:bg-popover md:pr-16 md:pl-7">
        <h3 className="text-lg font-semibold md:text-xl">店铺巡检</h3>
        <Button
          type="button"
          variant="outline"
          disabled={running}
          onClick={() => void handleRunNow()}
          className="min-h-11 min-w-28 sm:min-h-9"
        >
          {running ? <Spinner /> : <Play data-icon="inline-start" />}
          {running ? '巡检中…' : '立即巡检'}
        </Button>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted p-4 dark:bg-control/65">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <Label htmlFor="patrol-enabled">每日自动巡检</Label>
            <Switch
              id="patrol-enabled"
              checked={config.enabled}
              onCheckedChange={(enabled) => setConfig({ ...config, enabled })}
            />
          </div>
          <p className="mt-1 text-[13px] leading-5 text-muted-foreground">发现异常时，AI 会生成早报和处理建议。</p>
        </div>
        <div className="flex w-full items-center justify-between gap-3 @min-[490px]:w-auto">
          <Label htmlFor="patrol-time" className="shrink-0 text-[13px] text-muted-foreground">巡检时间</Label>
          <Input
            id="patrol-time"
            type="time"
            className="h-11 w-32 sm:h-10"
            aria-label="每日巡检时间"
            value={config.scheduleTime}
            onChange={(e) => setConfig({ ...config, scheduleTime: e.target.value || '09:00' })}
          />
        </div>
      </div>

      {statusMsg && (
        <StatusNotice
          className="mt-4"
          type={statusMsg.type}
          text={statusMsg.text}
          onClose={() => setStatusMsg(null)}
          action={
            statusMsg.sessionId && onOpenPatrolSession ? (
              <Button
                type="button"
                onClick={() => onOpenPatrolSession(statusMsg.sessionId!)}
                variant="secondary"
                size="sm"
                className="max-sm:min-h-11"
              >
                <span>查看早报</span>
                <ArrowUpRight data-icon="inline-end" />
              </Button>
            ) : undefined
          }
        />
      )}

      <section className="flex flex-col gap-3 pt-5 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h4 className="text-[15px] font-semibold">异常通知</h4>
          <ToggleGroup
            variant="segmented" size="sm" aria-label="异常推送渠道"
            value={[config.webhookChannel]}
            onValueChange={([id]) => {
              const channel = CHANNEL_OPTIONS.find((item) => item.id === id);
              if (channel) setConfig({ ...config, webhookChannel: channel.id });
            }}
            className="w-full @min-[500px]:w-auto"
          >
            {CHANNEL_OPTIONS.map((ch) => (
              <ToggleGroupItem key={ch.id} value={ch.id} className="min-h-11 min-w-0 flex-1 @min-[500px]:min-h-8 @min-[500px]:min-w-20">
                {ch.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2 @min-[500px]:flex-row @min-[500px]:items-center">
            <PasswordInput
              wrapperClassName="min-w-0 @min-[500px]:flex-1"
              autoComplete="off"
              spellCheck={false}
              aria-label="Webhook 地址"
              value={webhookUrlInput}
              onChange={(e) => setWebhookUrlInput(e.target.value)}
              placeholder={config.hasWebhookUrl ? '已保存，留空保持不变' : activeChannel.placeholder}
            />
            <Button
              type="button"
              className="h-11 min-w-28 sm:h-10"
              disabled={testing || (!config.hasWebhookUrl && !webhookUrlInput.trim())}
              onClick={() => void handleTestWebhook()}
              variant="outline"
            >
              {testing ? <Spinner /> : <Send data-icon="inline-start" />}
              <span>发送测试</span>
            </Button>
          </div>

          {config.hasWebhookUrl && config.webhookUrlPreview && (
            <p className="text-[13px] wrap-anywhere text-muted-foreground">当前地址 · {config.webhookUrlPreview}</p>
          )}
          {activeChannel.needsSecret && (
            <PasswordInput
              autoComplete="off"
              spellCheck={false}
              aria-label="加签密钥"
              value={webhookSecretInput}
              onChange={(e) => setWebhookSecretInput(e.target.value)}
              placeholder={
                config.hasWebhookSecret
                  ? '加签密钥已保存（留空保持不变）'
                  : '加签密钥（未开启加签可留空）'
              }
            />
          )}
        </div>
      </section>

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
      <div className="flex items-center justify-end pt-4 pb-6">
        <Button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="h-11 w-full min-w-32 sm:h-9 sm:w-auto"
        >
          {saving && <Spinner />}
          <span>保存巡检设置</span>
        </Button>
      </div>

      {/* 4. 最近巡检记录 */}
      <PatrolRunsHistory runs={runs} onOpenPatrolSession={onOpenPatrolSession} />
    </div>
  );
}
