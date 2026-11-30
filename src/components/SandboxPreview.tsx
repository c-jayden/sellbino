'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertOctagon, CheckCircle2, Code, Eye, RefreshCw } from 'lucide-react';
import { SandboxArtifact } from '@/lib/harness/protocol';
import { ThemeMode } from '@/hooks/useTheme';

const SANDBOX_DESIGN_TOKENS_CSS = `<style id="sellbino-host-tokens">
  :root, [data-theme="light"] {
    color-scheme: light;
    --sb-bg: #f5f6f8;
    --sb-text: #17191f;
    --sb-text-muted: #525866;
    --sb-text-subtle: #6e7687;
    --sb-accent: #3B66D4;
    --sb-accent-soft: rgba(59, 102, 212, 0.09);
    --sb-card-bg: #ffffff;
    --sb-card-border: rgba(23, 25, 31, 0.08);
    --sb-divider: rgba(23, 25, 31, 0.07);
    --sb-danger: #bf3f49;
    --sb-warn: #9c6b1e;
    --sb-success: #2c7a5b;
  }
  [data-theme="dark"] {
    color-scheme: dark;
    --sb-bg: #0f0f10;
    --sb-text: #ededed;
    --sb-text-muted: #a1a1a6;
    --sb-text-subtle: #82828a;
    --sb-accent: #5B86F0;
    --sb-accent-soft: rgba(91, 134, 240, 0.14);
    --sb-card-bg: #1b1b1e;
    --sb-card-border: rgba(237, 237, 237, 0.08);
    --sb-divider: rgba(237, 237, 237, 0.07);
    --sb-danger: #d97a82;
    --sb-warn: #d4a962;
    --sb-success: #5fb88f;
  }
  html, body {
    background-color: var(--sb-bg);
    color: var(--sb-text);
    transition: background-color 0.2s cubic-bezier(0.22, 1, 0.36, 1), color 0.2s cubic-bezier(0.22, 1, 0.36, 1);
  }
</style>`;

interface SandboxPreviewProps {
  artifact: SandboxArtifact | null;
  theme: ThemeMode;
  isHealing: boolean;
  onRuntimeError: (artifact: SandboxArtifact, errorMessage: string) => void;
}

/**
 * 隔离沙盒预览面板：通过 iframe srcDoc 渲染模型生成的交互式大盘/图表，
 * 并向沙盒注入主题同步与运行时错误探针脚本，捕获异常后自动回传触发 Self-Healing。
 */
export function SandboxPreview({
  artifact,
  theme,
  isHealing,
  onRuntimeError,
}: SandboxPreviewProps) {
  const [viewMode, setViewMode] = useState<'preview' | 'code'>('preview');
  const [capturedErrorState, setCapturedErrorState] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const reportedKeyRef = useRef<string>('');
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // 将捕获到的错误与当前 artifact 版本绑定：升级版本后旧错误自动失效，无需在 effect 中手动清空
  const currentArtifactKey = artifact ? `${artifact.id}:v${artifact.version}` : '';
  const capturedError =
    capturedErrorState && capturedErrorState.key === currentArtifactKey
      ? capturedErrorState.message
      : null;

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
        setCapturedErrorState({ key, message: data.error });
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
        <div
          style={{ background: 'var(--sb-pill-bg)', color: 'var(--sb-text-muted)' }}
          className="w-10 h-10 rounded-xl flex items-center justify-center mb-3"
        >
          <Code className="w-4 h-4" strokeWidth={1.75} />
        </div>
        <p className="text-xs font-medium text-[var(--sb-text)]">隔离代码沙盒待命中</p>
        <p className="text-xs text-[var(--sb-text-muted)] mt-1.5 max-w-xs leading-relaxed">
          点击左侧「调价利润推演」，即可在隔离 iframe 中实时运行并支持报错自动修复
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
            <span className="text-[11px] font-mono tabular-nums text-[var(--sb-text-subtle)]">
              v{artifact.version}
            </span>
            {artifact.healAttempts > 0 && (
              <span
                style={{ background: 'var(--sb-success-soft)', color: 'var(--sb-success)' }}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-mono tabular-nums rounded-md"
              >
                <CheckCircle2 className="w-3 h-3" />
                已自愈 {artifact.healAttempts} 次
              </span>
            )}
          </div>
          <div className="text-[11px] text-[var(--sb-text-subtle)] mt-0.5 font-mono">
            iframe sandbox=&quot;allow-scripts&quot;
          </div>
        </div>

        <div
          style={{ background: 'var(--sb-pill-bg)', border: '1px solid var(--sb-card-border)' }}
          className="flex items-center gap-0.5 rounded-lg p-0.5 shrink-0"
        >
          <button
            onClick={() => setViewMode('preview')}
            style={{ background: viewMode === 'preview' ? 'var(--sb-pill-active-bg)' : 'transparent' }}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
              viewMode === 'preview' ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
            }`}
          >
            <Eye className="w-3 h-3" />
            预览
          </button>
          <button
            onClick={() => setViewMode('code')}
            style={{ background: viewMode === 'code' ? 'var(--sb-pill-active-bg)' : 'transparent' }}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
              viewMode === 'code' ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)]'
            }`}
          >
            <Code className="w-3 h-3" />
            源码
          </button>
        </div>
      </div>

      {(capturedError || isHealing) && (
        <div
          style={{
            background: isHealing ? 'var(--sb-warn-soft)' : 'var(--sb-danger-soft)',
            color: isHealing ? 'var(--sb-warn)' : 'var(--sb-danger)',
          }}
          className="px-4 py-2 hairline-b flex items-center gap-2 text-xs"
        >
          {isHealing ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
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
