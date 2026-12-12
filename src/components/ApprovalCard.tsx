'use client';

import { ArrowRight, Check, ShieldCheck, X } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import {
  campaignImpact,
  MIN_CAMPAIGN_BID,
  MAX_CAMPAIGN_BID,
  MIN_DAILY_BUDGET,
  MAX_DAILY_BUDGET,
} from '@/lib/harness/campaign-diff';
import { runListingComplianceCheck } from '@/lib/harness/listing-compliance';
import type { ApprovalDecisionItem, PendingApproval, PendingApprovalBatch } from '@/lib/harness/protocol';

interface ItemDraft {
  approved: boolean;
  newBid?: string;
  newDailyBudget?: string;
  newTitle?: string;
  selectedKeywords?: string[];
}

export type ApprovalDrafts = Record<string, ItemDraft>;

interface ApprovalCardProps {
  batch: PendingApprovalBatch;
  disabled?: boolean;
  drafts: ApprovalDrafts;
  modelUnavailable: boolean;
  onChange: (drafts: ApprovalDrafts) => void;
  onSubmitBatch: (decisions: ApprovalDecisionItem[]) => void;
}

const AMOUNTS = [
  { field: 'CPC 默认竞价', key: 'newBid', min: MIN_CAMPAIGN_BID, max: MAX_CAMPAIGN_BID },
  { field: '每日广告预算', key: 'newDailyBudget', min: MIN_DAILY_BUDGET, max: MAX_DAILY_BUDGET },
] as const;

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

// 预览、校验和提交均从草稿派生。未提议的字段不添加默认值。
function prepareDecision(item: PendingApproval, draft: ItemDraft) {
  const args = { ...item.args };
  const isListing = item.toolName === 'propose_listing_update';
  const isKeywords = item.toolName === 'add_negative_keywords';
  const isBid = item.toolName === 'mutate_ad_campaign' && args.action === 'adjust_budget_bid';
  const keywords = [...new Set(strings(args.keywords))];
  const selected = draft.selectedKeywords ?? keywords;
  const title = draft.newTitle ?? String(args.newTitle ?? '');
  const bullets = strings(args.bulletPoints);
  const rows = item.diffPreview ?? [];
  const amounts = AMOUNTS.filter(({ key }) => isBid && args[key] !== undefined).map((spec) => {
    const { key, field, min, max } = spec;
    const row = rows.find((r) => r.field === field);
    const value = draft[key] ?? String(args[key]);
    const number = Number(value);
    const valid = /^\d+(?:\.\d{1,2})?$/.test(value) && number >= min && number <= max;
    const error = valid ? '' : `请输入 ${min}–${max} 美元，最多两位小数`;
    if (valid) args[key] = number;
    const impact = row?.beforeAmount && valid
      ? campaignImpact(field, row.beforeAmount, number)
      : '无法计算调幅';
    return { ...spec, before: row?.before ?? '未取得原值', value, impact, error };
  });
  let issue = '';
  if (isListing) {
    args.newTitle = title.trim();
    issue = runListingComplianceCheck({
      newTitle: title.trim(), bulletPoints: bullets, blockedBrands: strings(args.blockedBrands),
    }).violations.join('，');
  }
  if (isKeywords) {
    args.keywords = selected;
    if (!selected.length) issue = '请至少选择一个否定词，或拒绝此项变更';
  }
  const otherRows = rows.filter(({ field }) => {
    if (isBid && AMOUNTS.some((a) => a.field === field)) return false;
    if (isListing && ['商品标题', '五点描述', '合规与防侵权护栏'].includes(field)) return false;
    return !isKeywords || field !== '拟否定词清单';
  });
  const invalid = Boolean(item.blockedReason || issue || amounts.some((a) => a.error));
  const decision: ApprovalDecisionItem = {
    callId: item.callId, toolName: item.toolName, approved: draft.approved, modifiedArgs: args,
  };
  return { item, draft, decision, invalid, issue, amounts, otherRows, isListing, title, bullets, keywords, selected };
}

export function ApprovalCard({ batch, disabled, modelUnavailable, drafts, onChange, onSubmitBatch }: ApprovalCardProps) {
  const items = batch.approvals.map((item) =>
    prepareDecision(item, drafts[item.callId] ?? { approved: false })
  );
  const approvedCount = items.filter(({ decision }) => decision.approved).length;
  const invalid = (modelUnavailable && approvedCount > 0) || items.some(({ decision, invalid }) => decision.approved && invalid);
  const rehearsal = batch.executionMode === 'mock' || batch.executionMode === 'dry_run';
  const subject = items.every(({ item }) => item.toolName === 'mutate_ad_campaign') ? '广告变更' : '变更';
  const action = approvedCount === 0 ? '确认全部拒绝' : rehearsal ? '确认演练' : '确认执行';

  // shadcn AI Elements · Confirmation  https://ui.shadcn.com/docs/ai-elements/base/confirmation
  // 单项选择只更新草稿，整个批次确认后才恢复执行。
  return (
    <Card role="region" aria-label="待审批变更" className="@container gap-0">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b">
        <CardTitle className="inline-flex items-center gap-2">
          <ShieldCheck className="size-5 text-info" aria-hidden />
          {items.length} 项{subject}待确认
        </CardTitle>
        <CardDescription>
          {rehearsal ? '仅演练，不修改真实店铺' : batch.executionMode === 'live' ? '已批准的变更将提交至亚马逊' : '请核对执行模式和变更内容'}
        </CardDescription>
      </CardHeader>

      <CardContent>
        {modelUnavailable && (
          <Alert className="mt-3">
            <AlertDescription>当前模型不可用，请在输入框下方选择已配置的模型后再批准。</AlertDescription>
          </Alert>
        )}
        <ItemGroup className="gap-0 divide-y">
          {items.map(({ item, draft, invalid, issue, amounts, otherRows, isListing, title, bullets, keywords, selected }) => {
            const update = (patch: Partial<ItemDraft>) =>
              onChange({ ...drafts, [item.callId]: { ...draft, ...patch } });
            const locked = disabled || Boolean(item.blockedReason);
            const heading = item.title.replace(/^审批高危操作：/, '');
            const titleId = `title-${item.callId}`;
            return (
              <Item
                key={item.callId}
                role="listitem"
                className="grid grid-cols-1 items-start gap-x-4 gap-y-3 px-0 py-4 [overflow-wrap:anywhere] @min-[560px]:grid-cols-[minmax(0,1fr)_auto]"
              >
                <ItemContent className="min-w-0">
                  <ItemTitle className="line-clamp-none max-w-full">{heading}</ItemTitle>
                  <ItemDescription className="line-clamp-none">{item.description}</ItemDescription>
                </ItemContent>

                <div className="col-span-full flex min-w-0 flex-col gap-3">
                  {amounts.length > 0 && (
                    <FieldGroup className="gap-0 divide-y rounded-lg bg-muted/50 px-3">
                      {amounts.map(({ key, field, min, max, before, value, impact, error }) => {
                        const id = `${item.callId}-${key}`;
                        return (
                          <Field
                            key={key}
                            orientation="horizontal"
                            data-invalid={Boolean(error)}
                            data-disabled={locked}
                            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 py-2.5 tabular-nums @min-[500px]:grid-cols-[120px_100px_120px_minmax(0,1fr)]"
                          >
                            <FieldLabel htmlFor={id}>{field}</FieldLabel>
                            <span className="col-start-1 row-start-2 inline-flex items-center justify-between gap-2 pr-2 text-muted-foreground @min-[500px]:col-auto @min-[500px]:row-auto">
                              {before} <ArrowRight aria-label="调整为" className="size-4 shrink-0" />
                            </span>
                            <InputGroup className="col-start-2 row-start-2 h-11 w-28 @min-[500px]:col-auto @min-[500px]:row-auto @min-[500px]:h-9">
                              <InputGroupInput
                                id={id}
                                aria-label={`目标${field}（美元）`}
                                aria-invalid={Boolean(error)}
                                aria-describedby={`${id}-impact`}
                                type="number"
                                inputMode="decimal"
                                min={min}
                                max={max}
                                step="0.01"
                                value={value}
                                disabled={locked}
                                onChange={(event) => update({ [key]: event.target.value })}
                                className="h-full"
                              />
                              <InputGroupAddon>$</InputGroupAddon>
                            </InputGroup>
                            <div id={`${id}-impact`} aria-live="polite" className="col-span-full @min-[500px]:col-auto">
                              {error ? <FieldError>{error}</FieldError> : (
                                <span className={cn(impact.includes('超过') ? 'font-medium text-warning' : 'text-muted-foreground')}>
                                  {impact}
                                </span>
                              )}
                            </div>
                          </Field>
                        );
                      })}
                    </FieldGroup>
                  )}

                  {isListing && (
                    <>
                      <p className="leading-relaxed text-muted-foreground">原标题 · {String(item.args.currentTitle ?? '')}</p>
                      <Field data-invalid={Boolean(issue)} data-disabled={locked}>
                        <FieldLabel htmlFor={titleId} className="justify-between">
                          新标题 <span className="tabular-nums text-muted-foreground">{title.trim().length} / 200</span>
                        </FieldLabel>
                        <Textarea
                          id={titleId}
                          aria-label="新标题"
                          aria-invalid={Boolean(issue)}
                          value={title}
                          disabled={locked}
                          rows={3}
                          onChange={(event) => update({ newTitle: event.target.value })}
                        />
                      </Field>
                      <h4 className="font-medium">将替换全部卖点（{bullets.length} 条）</h4>
                      <ol className="flex list-decimal flex-col gap-2 pl-5 leading-relaxed text-muted-foreground">
                        {bullets.map((bullet, i) => <li key={i}>{bullet}</li>)}
                      </ol>
                      {!issue && <p className="text-success">已通过长度和禁用词检查</p>}
                    </>
                  )}

                  {otherRows.map(({ field, before, after, impact }, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/50 px-3 py-2.5">
                      <span className="font-medium">{field}</span>
                      <span className="text-muted-foreground">{before}</span>
                      <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
                      <span className="font-medium">{after}</span>
                      <span className="text-muted-foreground">{impact}</span>
                    </div>
                  ))}

                  {keywords.length > 0 && (
                    <FieldSet disabled={locked} className="min-w-0 gap-2">
                      <FieldLegend variant="label">选择否定词（{selected.length}/{keywords.length}）</FieldLegend>
                      <ToggleGroup
                        multiple
                        variant="outline"
                        aria-label="选择否定词"
                        value={selected}
                        disabled={locked}
                        onValueChange={(values) => update({ selectedKeywords: values })}
                        className="max-w-full flex-wrap"
                      >
                        {keywords.map((keyword) => (
                          <ToggleGroupItem
                            key={keyword}
                            value={keyword}
                            className="h-auto min-h-11 max-w-full whitespace-normal sm:min-h-9 aria-pressed:border-primary"
                          >
                            <Check data-icon="inline-start" className={cn(!selected.includes(keyword) && 'invisible')} />
                            {keyword}
                          </ToggleGroupItem>
                        ))}
                      </ToggleGroup>
                    </FieldSet>
                  )}
                  <FieldError>{item.blockedReason || issue}</FieldError>
                </div>

                <ItemActions className="@min-[560px]:col-start-2 @min-[560px]:row-start-1">
                  <ToggleGroup
                    aria-label={heading}
                    variant="outline"
                    spacing={0}
                    disabled={disabled}
                    value={[draft.approved ? 'approve' : 'reject']}
                    onValueChange={([next]) => {
                      if (next) update({ approved: next === 'approve' });
                    }}
                    className="w-full @min-[560px]:w-36"
                  >
                    <ToggleGroupItem
                      value="approve"
                      disabled={invalid || modelUnavailable}
                      className="min-h-11 flex-1 aria-pressed:bg-success/10 aria-pressed:text-success @min-[560px]:min-h-9"
                    >
                      <Check data-icon="inline-start" />批准
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="reject"
                      className="min-h-11 flex-1 aria-pressed:bg-destructive/10 aria-pressed:text-destructive @min-[560px]:min-h-9"
                    >
                      <X data-icon="inline-start" />拒绝
                    </ToggleGroupItem>
                  </ToggleGroup>
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      </CardContent>

      <CardFooter className="flex-col justify-between gap-3 @min-[460px]:flex-row">
        <span role="status" className="text-muted-foreground tabular-nums">
          批准 {approvedCount} 项 · 拒绝 {items.length - approvedCount} 项
          {invalid && <span className="text-destructive"> · 请修正上方内容</span>}
        </span>
        <Button
          type="button"
          variant={approvedCount ? 'default' : 'outline'}
          size="lg"
          disabled={disabled || invalid}
          onClick={() => onSubmitBatch(items.map(({ decision }) => decision))}
          className="min-h-11 w-full @min-[460px]:w-36 @min-[520px]:min-h-10"
        >
          {action}{approvedCount > 0 && ` ${approvedCount} 项`}
        </Button>
      </CardFooter>
    </Card>
  );
}
