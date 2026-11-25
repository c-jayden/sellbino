'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertOctagon, Code, Eye, Sparkles, RefreshCw } from 'lucide-react';
import { SandboxArtifact } from '@/lib/harness/protocol';
import { ThemeMode } from '@/hooks/useTheme';

const SANDBOX_DESIGN_TOKENS_CSS = `<style id="sellbino-host-tokens">
  :root, [data-theme="light"] {
    color-scheme: light;
    --sb-bg: #f4f6f9;
    --sb-text: #1e293b;
    --sb-text-muted: #64748b;
    --sb-text-subtle: #94a3b8;
    --sb-accent: #3B66D4;
    --sb-accent-soft: rgba(59, 102, 212, 0.10);
    --sb-card-bg: rgba(255, 255, 255, 0.72);
    --sb-card-border: rgba(30, 41, 59, 0.06);
    --sb-divider: rgba(30, 41, 59, 0.06);
    --sb-danger: #a85c62;
    --sb-warn: #9c7a44;
    --sb-success: #467d6a;
    --sb-glow-1: rgba(148, 163, 204, 0.22);
    --sb-glow-2: rgba(125, 174, 194, 0.18);
  }
  [data-theme="dark"] {
    color-scheme: dark;
    --sb-bg: #0a0a0a;
    --sb-text: #ededed;
    --sb-text-muted: #999999;
    --sb-text-subtle: #666666;
    --sb-accent: #5B86F0;
    --sb-accent-soft: rgba(91, 134, 240, 0.14);
    --sb-card-bg: rgba(26, 26, 26, 0.78);
    --sb-card-border: rgba(255, 255, 255, 0.06);
    --sb-divider: rgba(255, 255, 255, 0.065);
    --sb-danger: #cf8a90;
    --sb-warn: #ccab72;
    --sb-success: #79b39f;
    --sb-glow-1: rgba(255, 255, 255, 0.025);
    --sb-glow-2: rgba(255, 255, 255, 0.018);
  }
  html, body {
    background-color: var(--sb-bg);
    background-image:
      radial-gradient(65% 55% at 10% 10%, var(--sb-glow-1) 0%, transparent 72%),
      radial-gradient(55% 50% at 90% 15%, var(--sb-glow-2) 0%, transparent 72%);
    color: var(--sb-text);
    transition: background-color 0.25s ease, color 0.25s ease;
  }
</style>`;

export function SandboxPreview({
  artifact,
  theme,
  isHealing,
  onRuntimeError,
}: {
  artifact: SandboxArtifact | null;
  theme: ThemeMode;
  isHealing: boolean;
  onRuntimeError: (artifact: SandboxArtifact, errorMessage: string) => void;
}) {
  const [viewMode, setViewMode] = useState<'preview' | 'code'>('preview');
  const [capturedError, setCapturedError] = useState<string | null>(null);
  const reportedKeyRef = useRef<string>('');
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // 主站切换浅/深主题时，通过 postMessage 实时同步给隔离沙盒（无需重建 iframe）
  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'SELLBINO_THEME_SYNC', theme },
      '*'
    );
  }, [theme]);

  const instrumentedSrcDoc = useMemo(() => {
    if (!artifact) return '';
    const probeScript = `${SANDBOX_DESIGN_TOKENS_CSS}<script>
      (function() {
        document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)});
        window.addEventListener('message', function(ev) {
          if (ev.data && ev.data.type === 'SELLBINO_THEME_SYNC') {
            document.documentElement.setAttribute('data-theme', ev.data.theme);
          }
        });
        function report(msg) {
          window.parent.postMessage({
            type: 'SELLBINO_SANDBOX_ERROR',
            artifactId: ${JSON.stringify(artifact.id)},
            version: ${artifact.version},
            error: String(msg)
          }, '*');
        }
        window.addEventListener('error', function(e) {
          report(e.message || (e.error && e.error.message) || 'Unknown Runtime Error');
        });
        window.addEventListener('unhandledrejection', function(e) {
          report(e.reason ? String(e.reason) : 'Unhandled Promise Rejection');
        });
      })();
    </script>`;

    if (artifact.code.includes('<head>')) {
      return artifact.code.replace('<head>', `<head>${probeScript}`);
    }
    return `${probeScript}${artifact.code}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifact]);

  useEffect(() => {
    setCapturedError(null);
  }, [artifact?.id, artifact?.version]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (!artifact) return;
      const data = event.data;
      if (
        data &&
        data.type === 'SELLBINO_SANDBOX_ERROR' &&
        data.artifactId === artifact.id &&
        data.version === artifact.version
      ) {
        const key = `${artifact.id}:v${artifact.version}`;
        setCapturedError(data.error);
        if (reportedKeyRef.current !== key && artifact.healAttempts < 2) {
          reportedKeyRef.current = key;
          onRuntimeError(artifact, data.error);
        }
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [artifact, onRuntimeError]);

  if (!artifact) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center p-6">
        <div className="w-11 h-11 rounded-2xl glass-card flex items-center justify-center mb-3">
          <Code className="w-5 h-5 text-indigo-500" />
        </div>
        <p className="text-sm font-medium text-[var(--sb-text)]">隔离代码沙盒待命中</p>
        <p className="text-xs text-[var(--sb-text-muted)] mt-1.5 max-w-xs leading-relaxed">
          点击左侧「生成沙盒利润模拟器」，体验隔离 iframe 探针捕获 Runtime Error 并自动完成 Self-Healing 修复。
        </p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="px-4 py-2.5 hairline-b flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-[var(--sb-text)] truncate">{artifact.title}</span>
            <span className="px-1.5 py-0.5 text-[10px] font-mono rounded-full bg-indigo-500/10 text-indigo-500">
              v{artifact.version}
            </span>
            {artifact.healAttempts > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] rounded-full bg-emerald-500/10 text-emerald-500">
                <Sparkles className="w-2.5 h-2.5" />
                已自愈 {artifact.healAttempts} 次
              </span>
            )}
          </div>
          <div className="text-[10px] text-[var(--sb-text-subtle)] mt-0.5">
            隔离策略: iframe sandbox=&quot;allow-scripts&quot;
          </div>
        </div>

        <div className="flex items-center gap-0.5 rounded-xl p-0.5 glass-card shrink-0">
          <button
            onClick={() => setViewMode('preview')}
            style={{ background: viewMode === 'preview' ? 'var(--sb-pill-active-bg)' : 'transparent' }}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
              viewMode === 'preview' ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
            }`}
          >
            <Eye className="w-3 h-3" />
            预览
          </button>
          <button
            onClick={() => setViewMode('code')}
            style={{ background: viewMode === 'code' ? 'var(--sb-pill-active-bg)' : 'transparent' }}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
              viewMode === 'code' ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
            }`}
          >
            <Code className="w-3 h-3" />
            源码
          </button>
        </div>
      </div>

      {(capturedError || isHealing) && (
        <div className="px-4 py-2 bg-rose-500/10 hairline-b flex items-center gap-2 text-xs text-rose-500">
          {isHealing ? (
            <RefreshCw className="w-3.5 h-3.5 text-amber-500 animate-spin shrink-0" />
          ) : (
            <AlertOctagon className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="truncate">
            {isHealing
              ? '沙盒探针已将报错堆栈回传至 Agent Harness，正在自动自愈修复...'
              : `沙盒捕获异常：${capturedError}`}
          </span>
        </div>
      )}

      <div className="flex-1 overflow-hidden p-2.5">
        {viewMode === 'preview' ? (
          <iframe
            ref={iframeRef}
            key={`${artifact.id}-v${artifact.version}`}
            title={artifact.title}
            sandbox="allow-scripts"
            srcDoc={instrumentedSrcDoc}
            style={{ border: '0.5px solid var(--sb-card-border)', background: 'var(--sb-bg)' }}
            className="w-full h-full rounded-xl"
          />
        ) : (
          <pre
            style={{ border: '0.5px solid var(--sb-card-border)' }}
            className="w-full h-full overflow-auto rounded-xl bg-[#0d111a] p-4 text-[11px] font-mono text-slate-200 leading-relaxed"
          >
            {artifact.code}
          </pre>
        )}
      </div>
    </div>
  );
}
