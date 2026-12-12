'use client';

import { useEffect, useState } from 'react';
import { BarChart3, MessageSquareCheck, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { notifyUnauthorized } from '@/hooks/useAuth';
import type { UsageOverviewData, UsageRange } from '@/lib/db/usage-db';
import { Tooltip } from '../Tooltip';
import { Alert, AlertDescription } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Empty, EmptyDescription } from '../ui/empty';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '../ui/item';
import { Progress, ProgressLabel } from '../ui/progress';
import { Separator } from '../ui/separator';
import { Spinner } from '../ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';

const RANGE_OPTIONS: Array<{ value: UsageRange; label: string }> = [
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部' },
];

function formatTokensShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatRelativeTime(ts: number | null): string {
  if (!ts) return '暂无记录';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes()
  ).padStart(2, '0')}`;
}

/**
 * 系统设置 · 本地隐私使用概览页签（仅主账号可见，数据 100% 留存在私有 D1）
 */
export function UsageOverviewTab() {
  const [range, setRange] = useState<UsageRange>('30d');
  const [data, setData] = useState<UsageOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch('/api/usage?range=' + range, { cache: 'no-store', signal: controller.signal });
        if (res.status === 401) {
          notifyUnauthorized();
          return;
        }
        const json = (await res.json()) as { ok?: boolean; overview?: UsageOverviewData; error?: string };
        if (!res.ok || !json.ok || !json.overview) {
          throw new Error(json.error || '加载失败 (HTTP ' + res.status + ')');
        }
        if (!controller.signal.aborted) setData(json.overview);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '加载使用概览失败');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [range, revision]);

  const summary = data?.range === range ? data : null;
  const totals = summary ? [
    { label: '活跃天数', value: summary.activeDays, unit: '天', detail: '周期内有使用或巡检记录' },
    { label: 'AI 对话轮次', value: summary.chatTurns, unit: '轮', detail: '工具 ' + summary.toolCallsCount + ' 次 · ' + formatTokensShort(summary.totalTokens) + ' Tokens' },
    { label: '巡检发现异常', value: summary.patrolAnomalies, unit: '项', detail: '累计巡检 ' + summary.patrolRunsCount + ' 次' },
    { label: '高危操作审批', value: summary.approvalsApproved + summary.approvalsRejected, unit: '项', detail: '批准 ' + summary.approvalsApproved + ' · 拒绝 ' + summary.approvalsRejected },
  ] : [];
  const feedback = summary?.pilotFeedback;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <h3 className="font-semibold">使用概览</h3>
          <p className="mt-1 text-xs text-muted-foreground">查看团队活跃度、工具调用次数和巡检结果</p>
        </div>
        <div className="flex items-center gap-2">
          <ToggleGroup
            aria-label="统计时间范围"
            variant="outline" spacing={0} size="sm"
            value={[range]}
            onValueChange={([value]) => {
              const option = RANGE_OPTIONS.find((item) => item.value === value);
              if (option && option.value !== range) {
                setLoading(true);
                setError(null);
                setRange(option.value);
              }
            }}
          >
            {RANGE_OPTIONS.map((opt) => (
              <ToggleGroupItem key={opt.value} value={opt.value} className="min-h-11 sm:min-h-8">
                {opt.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          <Tooltip content="刷新统计">
            <Button variant="outline" size="icon"
              type="button"
              aria-label="刷新使用概览"
              disabled={loading}
              onClick={() => {
                setLoading(true);
                setError(null);
                setRevision((value) => value + 1);
              }}
            >
              {loading ? <Spinner /> : <RefreshCw />}
            </Button>
          </Tooltip>
        </div>
      </div>
      <Separator />
      <div aria-busy={loading} className="@container min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        {error && (
          <Alert variant="destructive" className="mb-4"><AlertDescription>{error}</AlertDescription></Alert>
        )}
        {loading && !summary && (
          <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <Spinner />
            正在汇总统计数据...
          </div>
        )}
        {summary && (
          <div className="flex flex-col gap-4 tabular-nums">
            <dl className="grid grid-cols-2 gap-4 pb-1 @min-[690px]:grid-cols-4">
              {totals.map(({ label, value, unit, detail }) => (
                <div key={label} className="flex min-w-0 flex-col gap-1">
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="flex flex-wrap items-baseline gap-1">
                    <span className="text-2xl font-medium">{value.toLocaleString('zh-CN')}</span>
                    <span className="text-xs text-muted-foreground">{unit}</span>
                  </dd>
                  <dd className="text-xs text-muted-foreground">{detail}</dd>
                </div>
              ))}
            </dl>

            <div className="grid gap-4 @min-[690px]:grid-cols-2">
              <Card size="sm">
                <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2">
                    <BarChart3 className="size-4 text-muted-foreground" />
                    高频诊断与执行能力
                  </CardTitle>
                  <Badge variant="secondary">共 {summary.toolCallsCount} 次</Badge>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  {summary.topFeatures.length === 0 || summary.toolCallsCount === 0 ? (
                    <Empty><EmptyDescription>该周期内暂无工具调用记录</EmptyDescription></Empty>
                  ) : summary.topFeatures.map((item) => (
                    <Progress
                      key={item.key}
                      value={item.count}
                      max={summary.toolCallsCount}
                      aria-valuetext={'共 ' + summary.toolCallsCount + ' 次，当前工具 ' + item.count + ' 次'}
                      className="gap-1.5"
                    >
                      <ProgressLabel className="min-w-0 flex-1 truncate">{item.label}</ProgressLabel>
                      <span className="text-xs text-muted-foreground">{item.count} 次</span>
                    </Progress>
                  ))}
                </CardContent>
              </Card>

              <Card size="sm">
                <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2">
                    <Users className="size-4 text-muted-foreground" />
                    团队成员活跃度
                  </CardTitle>
                  <Badge variant="secondary">{summary.members.length} 位成员</Badge>
                </CardHeader>
                <CardContent>
                  <ItemGroup>
                    {summary.members.map((member) => (
                      <Item key={member.id} size="xs" role="listitem" className="px-0 py-0">
                        <ItemContent className="min-w-0">
                          <ItemTitle className="max-w-full">
                            <span className="truncate">{member.displayName}</span>
                            <Badge variant="outline">{member.isOwner ? '主账号' : '子账号'}</Badge>
                          </ItemTitle>
                          <ItemDescription className="line-clamp-none wrap-anywhere">
                            @{member.username} · 最近活跃 {formatRelativeTime(member.lastActiveAt)}
                          </ItemDescription>
                        </ItemContent>
                        <ItemContent className="items-end">
                          <ItemTitle>{member.chatTurns} 轮对话</ItemTitle>
                          <ItemDescription>活跃 {member.activeDays} 天 · {member.toolCalls} 次工具</ItemDescription>
                        </ItemContent>
                      </Item>
                    ))}
                  </ItemGroup>
                </CardContent>
              </Card>
            </div>

            {feedback && (
              <Card size="sm">
                <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2">
                    <MessageSquareCheck className="size-4 text-muted-foreground" />
                    试点诊断反馈
                  </CardTitle>
                  <div className="flex gap-3 text-xs">
                    <span className="text-success">准确 {feedback.helpful}</span>
                    <span className="text-warning">需修正 {feedback.needsEdit}</span>
                    <span className="text-destructive">误报 {feedback.falsePositive}</span>
                  </div>
                </CardHeader>
                {feedback.total === 0 ? (
                  <CardContent className="text-sm text-muted-foreground">
                    暂无运营反馈。在对话回复下方选择「准确」「需修正」或「误报」即可记录。
                  </CardContent>
                ) : feedback.recentNotes.length > 0 && (
                  <CardContent>
                    <ItemGroup>
                      {feedback.recentNotes.map((item, idx) => (
                        <Item role="listitem" key={item.updatedAt + '-' + idx} size="xs" className="px-0 py-0">
                          <ItemContent className="min-w-0">
                            <ItemTitle className="line-clamp-none w-full flex-wrap">
                              <Badge variant={item.rating === 'false_positive' ? 'destructive' : 'outline'}>
                                {item.rating === 'helpful' ? '准确' : item.rating === 'needs_edit' ? '需修正' : '误报'}
                              </Badge>
                              <span className="min-w-0 flex-1 wrap-anywhere">{item.note || item.messageExcerpt || '无备注'}</span>
                            </ItemTitle>
                            {item.note && item.messageExcerpt && (
                              <ItemDescription className="truncate">回复摘要 · {item.messageExcerpt}</ItemDescription>
                            )}
                          </ItemContent>
                          <span className="max-w-full text-xs wrap-anywhere text-muted-foreground">
                            {item.actorName} · {formatRelativeTime(item.updatedAt)}
                          </span>
                        </Item>
                      ))}
                    </ItemGroup>
                  </CardContent>
                )}
              </Card>
            )}

            <div className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
              <ShieldCheck className="size-4 shrink-0 text-success" />
              使用统计保存在当前实例的私有 Cloudflare D1 数据库。反馈区仅在成员提交反馈后展示备注与回复摘要。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
