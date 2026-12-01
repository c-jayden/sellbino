'use client';

import { useState } from 'react';
import { Check, ShieldAlert, SlidersHorizontal, X } from 'lucide-react';
import { ApprovalDecisionItem, PendingApprovalBatch } from '@/lib/harness/protocol';

interface ItemDraft {
  approved: boolean;
  newBid?: string;
  newDailyBudget?: string;
  newTitle?: string;
  selectedKeywords?: string[];
}

interface ApprovalCardProps {
  batch: PendingApprovalBatch;
  disabled?: boolean;
  canApprove?: boolean;
  onSubmitBatch: (decisions: ApprovalDecisionItem[]) => void;
}

/**
 * 批量 HITL 人工审批队列卡片
 * 支持一轮推理同时拦截多个高危写操作，逐条切换「批准 / 拒绝」、微调入参，统一提交后凭 resumeToken 断点续传。
 */
export function ApprovalCard({
  batch,
  disabled,
  canApprove = true,
  onSubmitBatch,
}: ApprovalCardProps) {
  const [drafts, setDrafts] = useState<Record<string, ItemDraft>>(() => {
    const init: Record<string, ItemDraft> = {};
    for (const item of batch.approvals) {
      init[item.callId] = {
        // 默认不批准：高危写操作必须由运营显式点击「批准」，防止手滑误提交
        approved: false,
        newBid: item.args.newBid !== undefined ? String(item.args.newBid) : undefined,
        newDailyBudget:
          item.args.newDailyBudget !== undefined ? String(item.args.newDailyBudget) : undefined,
        newTitle: item.args.newTitle !== undefined ? String(item.args.newTitle) : undefined,
        selectedKeywords: Array.isArray(item.args.keywords)
          ? item.args.keywords.filter((k): k is string => typeof k === 'string')
          : undefined,
      };
    }
    return init;
  });

  const updateDraft = (callId: string, patch: Partial<ItemDraft>) => {
    setDrafts((prev) => ({ ...prev, [callId]: { ...prev[callId], ...patch } }));
  };

  const approvedCount = Object.values(drafts).filter((d) => d.approved).length;

  const handleSubmit = () => {
    const decisions: ApprovalDecisionItem[] = batch.approvals.map((item) => {
      const draft = drafts[item.callId];
      const nextArgs = { ...item.args };
      if (
        (item.toolName === 'mutate_ad_campaign' && item.args.action === 'adjust_budget_bid') &&
        draft
      ) {
        if (draft.newBid !== undefined) nextArgs.newBid = Number(draft.newBid);
        if (draft.newDailyBudget !== undefined) nextArgs.newDailyBudget = Number(draft.newDailyBudget);
      }
      if (item.toolName === 'propose_listing_update' && draft?.newTitle !== undefined) {
        nextArgs.newTitle = draft.newTitle;
      }
      if (item.toolName === 'add_negative_keywords' && draft?.selectedKeywords) {
        nextArgs.keywords = draft.selectedKeywords;
      }
      const effectiveApproved =
        canApprove &&
        (draft?.approved ?? false) &&
        (item.toolName !== 'add_negative_keywords' || (draft?.selectedKeywords?.length ?? 0) > 0);
      return {
        callId: item.callId,
        toolName: item.toolName,
        approved: effectiveApproved,
        modifiedArgs: nextArgs,
      };
    });
    onSubmitBatch(decisions);
  };

  return (
    <div className="mb-3 rounded-2xl glass-card p-4 space-y-3.5">
      {/* 队列头部 */}
      <div className="flex items-center justify-between gap-3 hairline-b pb-3">
        <div className="flex items-center gap-2.5">
          <div
            style={{ background: 'var(--sb-warn-soft)', color: 'var(--sb-warn)' }}
            className="p-2 rounded-xl shrink-0"
          >
            <ShieldAlert className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span style={{ color: 'var(--sb-warn)' }} className="text-xs font-semibold">
                HITL 权限网关已挂起（共 {batch.approvals.length} 项高危提案）
              </span>
              <span className="hidden sm:inline text-[10px] font-mono text-[var(--sb-text-subtle)]">
                {batch.resumeToken.slice(0, 14)}
              </span>
            </div>
            <p className="text-[11px] text-[var(--sb-text-muted)] mt-0.5">
              可逐条决定「批准 / 拒绝」或微调参数，提交后将自动断点续传恢复 Agent 控制环
            </p>
          </div>
        </div>
      </div>

      {/* 逐条审批提案 */}
      <div className="space-y-3">
        {batch.approvals.map((item, idx) => {
          const draft = drafts[item.callId];
          const isBidTool =
            item.toolName === 'mutate_ad_campaign' && item.args.action === 'adjust_budget_bid';
          const isListingTool = item.toolName === 'propose_listing_update';
          const isNegKwTool = item.toolName === 'add_negative_keywords';
          const allNegKeywords = Array.isArray(item.args.keywords)
            ? item.args.keywords.filter((k): k is string => typeof k === 'string')
            : [];
          const isApproved = draft?.approved ?? false;

          return (
            <div
              key={item.callId}
              className={`rounded-xl glass-card p-3.5 transition-opacity duration-200 ${
                isApproved ? 'opacity-100' : 'opacity-65'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 sm:gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      style={{ background: 'var(--sb-accent-soft)', color: 'var(--sb-accent)' }}
                      className="px-1.5 py-0.5 text-[10px] font-mono rounded"
                    >
                      #{idx + 1}
                    </span>
                    <h4 className="text-xs font-semibold text-[var(--sb-text)]">{item.title}</h4>
                  </div>
                  <p className="text-[11px] text-[var(--sb-text-muted)] mt-1 leading-relaxed">
                    {item.description}
                  </p>
                </div>

                {/* 单条批准 / 拒绝分段开关（移动端各占一半，桌面端紧凑内联） */}
                <div
                  style={{ background: 'var(--sb-pill-bg)' }}
                  className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto p-0.5 rounded-xl shrink-0 gap-0.5"
                >
                  <button
                    type="button"
                    disabled={disabled || !canApprove}
                    onClick={() => {
                      if (canApprove) updateDraft(item.callId, { approved: true });
                    }}
                    title={!canApprove ? '当前子账号为仅查看权限，无法批准执行' : undefined}
                    style={isApproved ? { background: 'var(--sb-success-soft)', color: 'var(--sb-success)' } : undefined}
                    className={`inline-flex items-center justify-center gap-1 px-2.5 py-1.5 sm:py-1 rounded-lg text-[11px] font-medium transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                      isApproved ? '' : 'text-[var(--sb-text-muted)]'
                    }`}
                  >
                    <Check className="w-3 h-3" />
                    批准
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => updateDraft(item.callId, { approved: false })}
                    style={!isApproved ? { background: 'var(--sb-danger-soft)', color: 'var(--sb-danger)' } : undefined}
                    className={`inline-flex items-center justify-center gap-1 px-2.5 py-1.5 sm:py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                      !isApproved ? '' : 'text-[var(--sb-text-muted)]'
                    }`}
                  >
                    <X className="w-3 h-3" />
                    拒绝
                  </button>
                </div>
              </div>

              {/* Diff 变更表（窄屏横向可滚动，防止 4 列挤压） */}
              {item.diffPreview && item.diffPreview.length > 0 && (
                <div className="mt-2.5 rounded-xl glass-card overflow-x-auto">
                  <div className="min-w-[400px]">
                    <div className="grid grid-cols-4 gap-2 px-3 py-1 text-[10px] font-medium text-[var(--sb-text-subtle)] hairline-b">
                      <span>变更项</span>
                      <span>变更前</span>
                      <span>变更后</span>
                      <span>影响评估</span>
                    </div>
                    {item.diffPreview.map((row, rIdx) => (
                      <div
                        key={rIdx}
                        className="grid grid-cols-4 gap-2 px-3 py-1.5 text-[11px] hairline-b last:border-none"
                      >
                        <span className="text-[var(--sb-text)] font-medium">{row.field}</span>
                        <span className="text-[var(--sb-text-subtle)] font-mono">{row.before}</span>
                        <span style={{ color: 'var(--sb-warn)' }} className="font-mono font-semibold">
                          {row.after}
                        </span>
                        <span className="text-[var(--sb-text-muted)]">{row.impact}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {isListingTool && isApproved && (
                <div style={{ background: 'var(--sb-accent-soft)' }} className="mt-2.5 rounded-xl p-2.5">
                  <div className="flex items-center justify-between text-[11px] font-medium mb-1.5">
                    <span style={{ color: 'var(--sb-accent)' }} className="inline-flex items-center gap-1.5">
                      <SlidersHorizontal className="w-3 h-3" />
                      微调新版原创标题：
                    </span>
                    <span
                      style={{
                        color: (draft?.newTitle?.length ?? 0) > 200 ? 'var(--sb-danger)' : 'var(--sb-success)',
                      }}
                      className="font-mono text-[10px]"
                    >
                      {draft?.newTitle?.length ?? 0}/200 字符
                    </span>
                  </div>
                  <textarea
                    rows={2}
                    disabled={disabled}
                    value={draft?.newTitle ?? ''}
                    onChange={(e) => updateDraft(item.callId, { newTitle: e.target.value })}
                    className="w-full rounded-lg hairline-input px-2.5 py-1.5 text-xs text-[var(--sb-text)] focus:outline-none leading-relaxed"
                  />
                </div>
              )}

              {isNegKwTool && isApproved && allNegKeywords.length > 0 && (
                <div style={{ background: 'var(--sb-accent-soft)' }} className="mt-2.5 rounded-xl p-2.5">
                  <div className="flex items-center justify-between text-[11px] font-medium mb-1.5">
                    <span style={{ color: 'var(--sb-accent)' }} className="inline-flex items-center gap-1.5">
                      <SlidersHorizontal className="w-3 h-3" />
                      勾选本次要否定的搜索词（取消勾选即跳过）：
                    </span>
                    <span className="font-mono text-[10px] text-[var(--sb-text-muted)]">
                      {draft?.selectedKeywords?.length ?? 0}/{allNegKeywords.length}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {allNegKeywords.map((kw) => {
                      const selected = (draft?.selectedKeywords ?? []).includes(kw);
                      return (
                        <button
                          key={kw}
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            const curr = draft?.selectedKeywords ?? [];
                            const next = selected
                              ? curr.filter((x) => x !== kw)
                              : [...curr, kw];
                            updateDraft(item.callId, { selectedKeywords: next });
                          }}
                          style={
                            selected
                              ? {
                                  background: 'var(--sb-card-bg)',
                                  border: '1px solid var(--sb-accent)',
                                  color: 'var(--sb-text)',
                                }
                              : {
                                  background: 'transparent',
                                  border: '1px dashed var(--sb-card-border)',
                                  color: 'var(--sb-text-subtle)',
                                }
                          }
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-mono transition cursor-pointer ${
                            selected ? '' : 'line-through opacity-60'
                          }`}
                        >
                          {selected && <Check className="w-3 h-3 text-[var(--sb-accent)]" />}
                          {kw}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 微调参数区（仅批准状态展开） */}
              {isBidTool && isApproved && (
                <div style={{ background: 'var(--sb-accent-soft)' }} className="mt-2.5 rounded-xl p-2.5">
                  <div
                    style={{ color: 'var(--sb-accent)' }}
                    className="flex items-center gap-1.5 text-[11px] font-medium mb-1.5"
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    <span>微调竞价与预算参数：</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="block">
                      <span className="text-[10px] text-[var(--sb-text-muted)]">目标 CPC ($)</span>
                      <input
                        type="number"
                        step="0.05"
                        min="0.1"
                        max="20"
                        disabled={disabled}
                        value={draft?.newBid ?? '1.35'}
                        onChange={(e) => updateDraft(item.callId, { newBid: e.target.value })}
                        className="mt-0.5 w-full rounded-lg hairline-input px-2 py-1 text-xs font-mono text-[var(--sb-text)] focus:outline-none"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[10px] text-[var(--sb-text-muted)]">每日预算 ($)</span>
                      <input
                        type="number"
                        step="5"
                        min="10"
                        max="5000"
                        disabled={disabled}
                        value={draft?.newDailyBudget ?? '95'}
                        onChange={(e) => updateDraft(item.callId, { newDailyBudget: e.target.value })}
                        className="mt-0.5 w-full rounded-lg hairline-input px-2 py-1 text-xs font-mono text-[var(--sb-text)] focus:outline-none"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!canApprove && (
        <div
          style={{
            background: 'var(--sb-warn-soft)',
            border: '1px solid var(--sb-warn-border)',
            color: 'var(--sb-warn)',
          }}
          className="rounded-xl px-3 py-2 text-[11px] leading-relaxed"
        >
          当前子账号为「仅查看」权限，无法批准执行店铺写操作；你可以拒绝本次提案，或联系主账号在「团队管理」中开启审批权限。
        </div>
      )}

      {/* 底部统一提交 */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="text-[11px] text-[var(--sb-text-muted)] tabular-nums">
          已选：批准 <strong style={{ color: 'var(--sb-success)' }}>{approvedCount}</strong> 项，拒绝{' '}
          <strong style={{ color: 'var(--sb-danger)' }}>{batch.approvals.length - approvedCount}</strong> 项
        </span>
        <button
          type="button"
          disabled={disabled || (!canApprove && approvedCount > 0)}
          onClick={handleSubmit}
          style={{ background: 'var(--sb-accent)' }}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl hover:opacity-90 text-white text-xs font-medium transition disabled:opacity-50 cursor-pointer"
        >
          <Check className="w-3.5 h-3.5" />
          {!canApprove
            ? '拒绝提案并继续'
            : approvedCount > 0
            ? `确认批准 (${approvedCount} 项) 并继续`
            : '全部拒绝并继续'}
        </button>
      </div>
    </div>
  );
}
