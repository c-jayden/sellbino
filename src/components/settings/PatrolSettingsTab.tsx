'use client';

import { Alert, AlertDescription } from '../ui/alert';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '../ui/item';

import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';
import { Spinner } from '../ui/spinner';

import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Bell, Play, Radar, Send } from 'lucide-react';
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
      <div className="p-8 flex items-center justify-center gap-2 text-xs text-[var(--sb-text-muted)]">
        <Spinner />
        <span>正在加载巡检配置...</span>
      </div>
    );
  }

  const activeChannel =
    CHANNEL_OPTIONS.find((c) => c.id === config.webhookChannel) ?? CHANNEL_OPTIONS[0];
  const llmModels = models.filter((m) => m.mode !== 'demo');

  return (
    <div className="@container flex flex-col gap-4 p-4 sm:p-5">
      <Item variant="outline" className="p-4">
        <ItemMedia variant="icon"><Radar /></ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle>
            <Label htmlFor="patrol-enabled">每日自动巡检</Label>
            <Switch
              id="patrol-enabled"
              checked={config.enabled}
              onCheckedChange={(enabled) => setConfig({ ...config, enabled })}
            />
          </ItemTitle>
          <ItemDescription className="line-clamp-none">
            规则检查不消耗 Token，发现异常时才调用 AI 生成早报与审批建议。
          </ItemDescription>
        </ItemContent>
        <ItemActions className="w-full @min-[550px]:w-auto">
          <Input
            type="time"
            className="flex-1 @min-[550px]:w-auto"
            aria-label="每日巡检时间"
            value={config.scheduleTime}
            onChange={(e) => setConfig({ ...config, scheduleTime: e.target.value || '09:00' })}
          />
          <Button
            type="button"
            disabled={running}
            onClick={() => void handleRunNow()}
            className="min-w-28"
          >
            {running ? <Spinner /> : <Play data-icon="inline-start" />}
            <span>{running ? '巡检中...' : '立即巡检'}</span>
          </Button>
        </ItemActions>
      </Item>

      {statusMsg && (
        <StatusNotice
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
              >
                <span>直达早报</span>
                <ArrowUpRight data-icon="inline-end" />
              </Button>
            ) : undefined
          }
        />
      )}

      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2">
            <Bell className="size-4" />
            异常推送渠道
          </CardTitle>
          <ToggleGroup
            variant="outline" spacing={0} size="sm" aria-label="异常推送渠道"
            value={[config.webhookChannel]}
            onValueChange={([id]) => {
              const channel = CHANNEL_OPTIONS.find((item) => item.id === id);
              if (channel) setConfig({ ...config, webhookChannel: channel.id });
            }}
            className="w-full @min-[500px]:w-auto"
          >
            {CHANNEL_OPTIONS.map((ch) => (
              <ToggleGroupItem key={ch.id} value={ch.id} className="min-h-11 min-w-0 flex-1 @min-[500px]:min-h-8 @min-[500px]:flex-none">
                {ch.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-col gap-2 @min-[500px]:flex-row @min-[500px]:items-center">
            <PasswordInput
              wrapperClassName="flex-1 min-w-0"
              autoComplete="off"
              spellCheck={false}
              aria-label="Webhook 地址"
              value={webhookUrlInput}
              onChange={(e) => setWebhookUrlInput(e.target.value)}
              placeholder={
                config.hasWebhookUrl
                  ? `已加密保存（${config.webhookUrlPreview}），留空保持不变`
                  : activeChannel.placeholder
              }
            />
            <Button
              type="button"
              disabled={testing || (!config.hasWebhookUrl && !webhookUrlInput.trim())}
              onClick={() => void handleTestWebhook()}
              variant="outline"
            >
              {testing ? <Spinner /> : <Send data-icon="inline-start" />}
              <span>发送测试</span>
            </Button>
          </div>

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
                  : '加签密钥 Secret（可选，未开启加签可留空）'
              }
            />
          )}
        </CardContent>
      </Card>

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
        <Button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="w-full sm:w-auto"
        >
          {saving && <Spinner />}
          <span>保存巡检配置</span>
        </Button>
      </div>

      {/* 4. 最近巡检记录 */}
      <PatrolRunsHistory runs={runs} onOpenPatrolSession={onOpenPatrolSession} />
    </div>
  );
}
