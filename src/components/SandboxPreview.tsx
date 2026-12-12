'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertOctagon, Code, Eye } from 'lucide-react';
import { Alert, AlertDescription } from './ui/alert';
import { Badge } from './ui/badge';
import { CodeBlock, CodeBlockContent } from './ui/code-block';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from './ui/empty';
import { Spinner } from './ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { SandboxArtifact } from '@/lib/harness/protocol';
import { ThemeMode } from '@/hooks/useTheme';

const SANDBOX_DESIGN_TOKENS_CSS = `<style id="sellbino-host-tokens">
  :root, [data-theme="light"] {
    color-scheme: light;
    --sb-bg: #f5f6f8;
    --sb-text: #121623;
    --sb-text-muted: #50596b;
    --sb-text-subtle: #626c80;
    --sb-accent: #264ee5;
    --sb-accent-soft: rgba(59, 102, 212, 0.09);
    --sb-card-bg: #ffffff;
    --sb-card-border: rgba(23, 25, 31, 0.08);
    --sb-divider: rgba(23, 25, 31, 0.07);
    --sb-danger: #b12f40;
    --sb-warn: #8a5a14;
    --sb-success: #206e51;
  }
  [data-theme="dark"] {
    color-scheme: dark;
    --sb-bg: #0b0c0e;
    --sb-text: #d9dce2;
    --sb-text-muted: #a1a7b1;
    --sb-text-subtle: #9097a3;
    --sb-accent: #8da7fc;
    --sb-accent-soft: rgba(116, 150, 250, 0.12);
    --sb-card-bg: #191b1f;
    --sb-card-border: rgba(222, 226, 236, 0.06);
    --sb-divider: rgba(222, 226, 236, 0.055);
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
    const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'">`;
    const probeScript = `${policy}${SANDBOX_DESIGN_TOKENS_CSS}<script>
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

    // 保留标准文档模式，并在任何模型生成的资源之前安装策略与探针。
    const source = artifact.code.replace(/^\s*<!doctype\s+html>\s*/i, '');
    const head = /^<html\b[^>]*>\s*<head\b[^>]*>/i;
    return '<!doctype html>' + (head.test(source)
      ? source.replace(head, (start) => start + probeScript)
      : probeScript + source);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifact]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (!artifact || !iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const data = event.data;
      if (
        data &&
        data.type === 'SELLBINO_SANDBOX_ERROR' &&
        typeof data.error === 'string' && data.error.trim() &&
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
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon"><Code /></EmptyMedia>
          <EmptyTitle>暂无沙盒预览</EmptyTitle>
          <EmptyDescription>输入 /sim 生成调价利润模拟器，在这里调整参数或查看源码。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <Tabs defaultValue="preview" className="h-full min-h-0 gap-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2">
        <div className="flex min-w-0 flex-1 basis-44 items-center gap-1.5">
          <span className="truncate text-sm font-medium" title={artifact.title}>{artifact.title}</span>
          <Badge variant="secondary" title={artifact.healAttempts ? `已尝试修复 ${artifact.healAttempts} 次` : undefined}>
            v{artifact.version}
          </Badge>
        </div>
        <TabsList aria-label="沙盒视图">
          <TabsTrigger value="preview"><Eye data-icon="inline-start" />预览</TabsTrigger>
          <TabsTrigger value="code"><Code data-icon="inline-start" />源码</TabsTrigger>
        </TabsList>
      </div>
      {(capturedError || isHealing) && (
        <Alert variant={isHealing ? 'default' : 'destructive'}>
          {isHealing ? <Spinner /> : <AlertOctagon />}
          <AlertDescription>
            {isHealing ? '检测到运行错误，正在自动修复…' : `沙盒运行出错：${capturedError}`}
          </AlertDescription>
        </Alert>
      )}
      <TabsContent value="preview" className="min-h-0 p-2.5">
        <iframe
          ref={iframeRef}
          key={`${artifact.id}-v${artifact.version}`}
          title={artifact.title}
          sandbox="allow-scripts"
          srcDoc={instrumentedSrcDoc}
          className="size-full rounded-xl border bg-background"
        />
      </TabsContent>
      <TabsContent value="code" className="min-h-0 p-2.5">
        <CodeBlock size="sm" className="h-full">
          <CodeBlockContent>{artifact.code}</CodeBlockContent>
        </CodeBlock>
      </TabsContent>
    </Tabs>
  );
}
