import { runWithApprovalScope } from '@/lib/amazon';
import { getCurrentRequestUser } from '@/lib/auth/session';
import {
  claimApprovalCallExecution,
  extractApprovalTargetKey,
  finalizeApprovalCallExecution,
  listApprovalExecutionsByToken,
} from '@/lib/db/approval-executions-db';
import { markDecisionOutcomeKbSynced } from '@/lib/db/decision-outcomes-db';
import { recordUsageEvent } from '@/lib/db/usage-db';
import {
  classifyToolExecutionResult,
  recordApprovalDecisionOutcome,
} from '@/lib/outcomes/outcome-evaluator';
import { getCurrentRagCredentials } from '@/lib/rag/context';
import { ingestApprovalDecisionToKb } from '@/lib/rag/service';
import type { HarnessGuardrails } from '../guardrails';
import type { HarnessRequestPayload, ToolCallRecord } from '../protocol';
import { approvalBatchSchema, consumeSuspendedRun } from '../suspend-store';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import {
  buildExecutionNoticeForLlm,
  formatExistingExecutionLine,
  handleDemoApprovalBatch,
  prepareApprovalDecisions,
} from './approval-helpers';
import { runRealLlmHarnessLoop } from './llm-loop';
import { type EmitFn, sleep } from './types';

/**
 * 处理批量 HITL 审批队列（强安全幂等版）：
 * 1. 真实工作区模式必须原子消费属于当前工作区的挂起断点；取不到时绝不进入写工具执行循环；
 * 2. 以服务端保存的 pendingApprovals 权威核对 callId、toolName 与目标对象，仅允许白名单微调字段；
 * 3. 按 callId 原子领取执行权，防止并发双击造成同一广告/Listing 写操作二次送达工具层；
 * 4. 显式区分演练 / 未执行 / 上游拒绝 / 部分提交 / 已实际提交，仅已生效变更登记基线进入 T+10 后窗观察。
 * 参数校验、幂等回执格式化与 Demo 隔离分支已拆至 ./approval-helpers。
 */
export async function handleApprovalBatchResume(
  payload: HarnessRequestPayload,
  guardrails: HarnessGuardrails,
  emit: EmitFn
) {
  const parsed = approvalBatchSchema.safeParse(payload.approvalBatch);
  if (!parsed.success) {
    emit({ type: 'error', message: '审批数据不完整或存在重复项，请重新核对。' });
    return;
  }
  const batch = parsed.data;
  const check = guardrails.beforeStep();
  if (!check.allowed) {
    emit({ type: 'guardrail_triggered', code: check.code!, reason: check.reason! });
    return;
  }

  const reqUser = getCurrentRequestUser();
  if (reqUser && reqUser.role !== 'demo' && !reqUser.canApproveActions) {
    emit({ type: 'error', message: '当前账号只能查看，不能批准或拒绝变更。' });
    return;
  }
  // 演示剧本没有服务端断点。真实提案不能因为原模型下线就被当成演练。
  if (batch.resumeToken.startsWith('demo-')) {
    await handleDemoApprovalBatch(batch.decisions, guardrails, emit);
    return;
  }
  if (!reqUser || reqUser.role === 'demo') {
    emit({ type: 'error', message: '请使用提案所属工作区的审批账号。' });
    return;
  }

  if ((payload.config.mode !== 'llm' || !payload.config.apiKey) && batch.decisions.some((d) => d.approved)) {
    emit({ type: 'error', message: '原模型不可用，未执行任何变更。请先选择可用模型。', approvalPending: true });
    return;
  }

  const workspaceUserId = reqUser.workspaceUserId;
  let validPairs: ReturnType<typeof prepareApprovalDecisions> = [];
  let validationError = '';
  const suspended = await consumeSuspendedRun(batch.resumeToken, workspaceUserId, (state) => {
    try {
      validPairs = prepareApprovalDecisions(state, batch.decisions);
      return true;
    } catch (err) {
      validationError = err instanceof Error ? err.message : '请核对审批参数。';
      return false;
    }
  });
  if (validationError) {
    emit({ type: 'error', message: `整批未执行。${validationError}`, approvalPending: true });
    return;
  }

  if (!suspended?.approvalScope) {
    const existingExecs = await listApprovalExecutionsByToken(workspaceUserId, batch.resumeToken);
    if (existingExecs.length > 0) {
      emit({
        type: 'thought',
        stepIndex: 1,
        title: '检测到重复审批提交（已按幂等记录拦截）',
        content: '该批次审批已由先前的请求领取并处理，系统已拦截重复写入并返回已有执行状态。',
      });
      const lines = existingExecs.map(formatExistingExecutionLine);
      const finalMessage = `### 审批状态回执（幂等防重）\n\n本次提交属于重复请求，系统未再次调用写操作接口，已有处理记录如下：\n\n${lines.join('\n')}`;
      emit({ type: 'text_delta', delta: finalMessage });
      emit({
        type: 'run_completed',
        finalMessage,
        totalTokens: guardrails.getStats().totalTokens,
      });
      return;
    }

    emit({
      type: 'error',
      message:
        '该审批已处理、已失效、工作区不匹配，或站点、授权、演练模式已变更。已拦截本次执行，请重新发起诊断。',
    });
    return;
  }

  const { approvalScope } = suspended;
  guardrails.restoreProgress(suspended);
  if (suspended.totalTokens !== undefined) {
    const { totalTokens, tokenBudget } = guardrails.getStats();
    // 只同步断点进度，首次推理的用量已经入账。
    emit({ type: 'token_usage', tokens: 0, totalTokens, tokenBudget });
  }
  const stepIndex = (suspended.stepIndex ?? 0) + 1;

  const approvedCount = validPairs.filter((p) => p.decision.approved).length;
  const rejectedCount = validPairs.length - approvedCount;

  if (approvedCount > 0) {
    await recordUsageEvent({
      workspaceUserId,
      actorUserId: reqUser.id,
      eventType: 'approval_approved',
      valueNum: approvedCount,
    });
  }
  if (rejectedCount > 0) {
    await recordUsageEvent({
      workspaceUserId,
      actorUserId: reqUser.id,
      eventType: 'approval_rejected',
      valueNum: rejectedCount,
    });
  }

  emit({
    type: 'thought',
    stepIndex,
    title: `HITL 批量审批已核验（批准 ${approvedCount} 项 / 拒绝 ${rejectedCount} 项）`,
    content: '已核对服务端挂起清单与工作区归属，正在按 callId 原子领取执行权并回填上下文...',
  });

  const batchToolResults: Array<{
    type: 'tool-result';
    toolCallId: string;
    toolName: string;
    output: { type: 'text'; value: string };
  }> = [];

  const summaryLines: string[] = [];
  let appliedRealCount = 0;
  let partialCount = 0;
  let acceptedCount = 0;
  let skippedCount = 0;
  let dryRunCount = 0;
  let notAppliedCount = 0;
  let unverifiedCount = 0;

  for (const { decision, serverItem, safeArgs } of validPairs) {
    const toolDef = TOOL_REGISTRY[serverItem.toolName];
    const targetKey = extractApprovalTargetKey(serverItem.toolName, safeArgs);

    const claim = await claimApprovalCallExecution({
      callId: serverItem.callId,
      resumeToken: batch.resumeToken,
      workspaceUserId,
      actorUserId: reqUser.id,
      toolName: serverItem.toolName,
      targetKey,
      decision: decision.approved ? 'approved' : 'rejected',
      args: safeArgs,
    });

    if (!claim.claimed) {
      skippedCount += 1;
      // 模型可能在另一批次复用 callId，不能将其结果串到当前提案。
      const existing = claim.existing?.resumeToken === batch.resumeToken ? claim.existing : null;
      batchToolResults.push({
        type: 'tool-result',
        toolCallId: serverItem.callId,
        toolName: serverItem.toolName,
        output: {
          type: 'text',
          value: JSON.stringify(
            existing?.result ?? {
              status: existing?.executionStatus ?? 'SKIPPED_CALL_ID_CONFLICT',
              deduplicated: true,
              message: '调用编号已被占用，本次未执行。请核对原始记录，不要推断本项已生效。',
            }
          ),
        },
      });
      summaryLines.push(
        existing
          ? formatExistingExecutionLine(existing)
          : `- **未执行** · ${targetKey}（调用编号冲突，请核对原始记录）`
      );
      continue;
    }

    if (!decision.approved) {
      batchToolResults.push({
        type: 'tool-result',
        toolCallId: serverItem.callId,
        toolName: serverItem.toolName,
        output: {
          type: 'text',
          value: JSON.stringify({
            status: 'REJECTED_BY_HUMAN',
            message: '运营人员在 HITL 审批环节拒绝了此高危写操作，请尊重人工决策并调整后续建议。',
          }),
        },
      });
      summaryLines.push(`- ⛔ **已拒绝** \`${serverItem.toolName}\`（未对线上数据做任何修改）`);
      continue;
    }

    const call: ToolCallRecord = {
      callId: serverItem.callId,
      toolName: serverItem.toolName,
      riskLevel: 'require_approval',
      args: safeArgs,
      status: 'approved',
      uiComponent: toolDef?.uiComponent,
    };

    emit({ type: 'tool_start', stepIndex, call });
    await sleep(180);

    let result: unknown;
    let durationMs = 0;
    let uiComponent: ToolCallRecord['uiComponent'];
    try {
      const execRes = await runWithApprovalScope(approvalScope, () =>
        executeToolViaGateway(serverItem.toolName, safeArgs, serverItem.campaignBaseline)
      );
      result = execRes.result;
      durationMs = execRes.durationMs;
      uiComponent = execRes.uiComponent;
    } catch (err) {
      unverifiedCount += 1;
      const errMsg = err instanceof Error && err.message.startsWith('店铺、授权或演练模式已变更')
        ? err.message
        : '未取得完整回执，请核对平台记录后再决定是否重试。';
      await finalizeApprovalCallExecution({
        callId: serverItem.callId,
        workspaceUserId,
        executionMode: 'unverified',
        executionStatus: 'STATUS_UNVERIFIED',
        errorMessage: errMsg,
      });
      batchToolResults.push({
        type: 'tool-result',
        toolCallId: serverItem.callId,
        toolName: serverItem.toolName,
        output: {
          type: 'text',
          value: JSON.stringify({
            status: 'STATUS_UNVERIFIED',
            error: errMsg,
            message: '未取得完整执行回执。请说明报错原因，核实执行状态后再决定是否重试。',
          }),
        },
      });
      summaryLines.push(`- ⚠️ **状态待核实** \`${serverItem.toolName}\`：${errMsg}`);
      continue;
    }

    const classification = classifyToolExecutionResult(serverItem.toolName, result);
    if (classification.isDryRun) dryRunCount += 1;
    else if (classification.isNotApplied) notAppliedCount += 1;
    else if (classification.isApplied && classification.executionStatus === 'PARTIALLY_APPLIED') partialCount += 1;
    else if (classification.isApplied && classification.executionStatus === 'ACCEPTED_BY_SP_API') acceptedCount += 1;
    else if (classification.isApplied) appliedRealCount += 1;
    else unverifiedCount += 1;

    await finalizeApprovalCallExecution({
      callId: serverItem.callId,
      workspaceUserId,
      executionMode: classification.executionMode,
      executionStatus: classification.executionStatus,
      result,
    });

    emit({
      type: 'tool_result',
      stepIndex,
      callId: serverItem.callId,
      result,
      durationMs,
      uiComponent,
    });

    const enrichedResultForLlm =
      result && typeof result === 'object'
        ? {
            ...(result as Record<string, unknown>),
            _executionMode: classification.executionMode,
            _executionStatus: classification.executionStatus,
            _executionNotice: buildExecutionNoticeForLlm(classification),
          }
        : result;

    batchToolResults.push({
      type: 'tool-result',
      toolCallId: serverItem.callId,
      toolName: serverItem.toolName,
      output: { type: 'text', value: JSON.stringify(enrichedResultForLlm) },
    });

    let decisionRecord = null;
    try {
      decisionRecord = await recordApprovalDecisionOutcome({
        workspaceUserId,
        approvalScope,
        actorUserId: reqUser.id,
        callId: serverItem.callId,
        toolName: serverItem.toolName,
        args: safeArgs,
        result,
      });
    } catch {
      // 台账落库异常不阻塞审批主链路
    }

    try {
      await ingestApprovalDecisionToKb({
        userId: workspaceUserId,
        decisionId: decisionRecord?.decisionId ?? `dec-${serverItem.callId}`,
        callId: serverItem.callId,
        toolName: serverItem.toolName,
        args: safeArgs,
        result,
        executionMode: classification.executionMode,
        executionStatus: classification.executionStatus,
        baseline: decisionRecord?.baseline ?? null,
        outcomeStatus:
          decisionRecord?.outcomeStatus ??
          (classification.isApplied ? 'pending_observation' : 'not_applicable'),
        outcomeSummary: decisionRecord?.outcomeSummary ?? undefined,
        evalDueAt: decisionRecord?.evalDueAt ?? null,
        creds: getCurrentRagCredentials(),
      });
      if (decisionRecord) {
        await markDecisionOutcomeKbSynced(decisionRecord.decisionId).catch(() => undefined);
      }
    } catch {
      // 知识库归档异常由定时任务按 kb_synced = 0 自动补写
    }

    summaryLines.push(`- **${classification.summaryPrefix}** · ${targetKey}`);
  }

  const { currentStep, maxSteps, totalTokens, tokenBudget } = guardrails.getStats();
  let summaryNotice = '';
  if (suspended.mode === 'llm' && suspended.totalTokens !== undefined && payload.config.apiKey && currentStep < maxSteps && totalTokens < tokenBudget) {
    const submitted = new Map(validPairs.map(({ serverItem, safeArgs }) => [serverItem.callId, safeArgs]));
    const nextMessages = [
      ...suspended.messages,
      {
        role: 'assistant' as const,
        content: suspended.pendingAssistantParts.map((part) =>
          part.type === 'tool-call' && submitted.has(part.toolCallId)
            ? { ...part, input: submitted.get(part.toolCallId)! }
            : part
        ),
      },
      {
        role: 'tool' as const,
        content: [...suspended.completedToolResults, ...batchToolResults],
      },
    ];

    // 变更已经执行。仅汇总模型失败时，不能让用户误以为提交失败而再次操作。
    let reported = false;
    try {
      await runRealLlmHarnessLoop(payload, guardrails, (event) => {
        if (event.type === 'error') return;
        if (event.type === 'guardrail_triggered') {
          summaryNotice = '已达到推理限制，以下为系统执行回执。';
          return;
        }
        if (event.type === 'run_completed' && !event.finalMessage.trim()) return;
        if (event.type === 'run_completed' || event.type === 'approvals_required') reported = true;
        emit(event);
      }, nextMessages, suspended.stepIndex);
    } catch {
      // 不透传上游请求异常；以下直接使用逐项回执。
    }
    if (reported) return;
    summaryNotice ||= '模型未能生成总结，以下为系统执行回执。请先核对状态，避免重复操作。';
  }

  const summaryNotes: string[] = [];
  if (appliedRealCount > 0) summaryNotes.push(`实际提交 ${appliedRealCount} 项`);
  if (partialCount > 0) summaryNotes.push(`部分提交 ${partialCount} 项，请逐项核对`);
  if (acceptedCount > 0) summaryNotes.push(`异步受理 ${acceptedCount} 项，生效待核实`);
  if (skippedCount > 0) summaryNotes.push(`已跳过 ${skippedCount} 项`);
  if (notAppliedCount > 0) summaryNotes.push(`未执行/上游失败 ${notAppliedCount} 项`);
  if (dryRunCount > 0) summaryNotes.push(`仅演练校验 ${dryRunCount} 项（未写入亚马逊）`);
  if (unverifiedCount > 0) summaryNotes.push(`状态待确认 ${unverifiedCount} 项`);
  const footerNote =
    summaryNotes.length > 0
      ? `本次审批处理完成：${summaryNotes.join('，')}。`
      : '本次审批队列已全部拒绝，未对任何广告或商品做修改。';

  const finalMessage = ['### 审批结果', summaryNotice, summaryLines.join('\n'), footerNote].filter(Boolean).join('\n\n');
  emit({ type: 'text_delta', delta: finalMessage });
  emit({
    type: 'run_completed',
    finalMessage,
    totalTokens: guardrails.getStats().totalTokens,
  });
}
