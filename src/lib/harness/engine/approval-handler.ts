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
import type { ApprovalDecisionItem, HarnessRequestPayload, ToolCallRecord } from '../protocol';
import { consumeSuspendedRun, type SuspendedPendingApproval } from '../suspend-store';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import {
  buildExecutionNoticeForLlm,
  buildValidatedExecutionArgs,
  extractServerPendingMap,
  formatExistingExecutionLine,
  handleDemoApprovalBatch,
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
  const batch = payload.approvalBatch!;
  const check = guardrails.beforeStep();
  if (!check.allowed) {
    emit({ type: 'guardrail_triggered', code: check.code!, reason: check.reason! });
    return;
  }

  const reqUser = getCurrentRequestUser();
  const isDemoMode = !reqUser || reqUser.role === 'demo' || payload.config.mode === 'demo';
  if (isDemoMode) {
    await handleDemoApprovalBatch(batch.decisions, guardrails, emit);
    return;
  }

  const workspaceUserId = reqUser.workspaceUserId;
  const suspended = await consumeSuspendedRun(batch.resumeToken, workspaceUserId);

  if (!suspended) {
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
        '该审批会话已失效、已被处理或不属于当前工作区，为防止重复或越权写操作已拦截执行；如需调整请重新发起诊断并生成新的审批提案。',
    });
    return;
  }

  const serverPendingMap = extractServerPendingMap(suspended);
  const stepIndex = (suspended.stepIndex ?? 0) + 1;

  const validPairs: Array<{ decision: ApprovalDecisionItem; serverItem: SuspendedPendingApproval }> =
    [];
  const rejectedMismatchLines: string[] = [];

  for (const decision of batch.decisions) {
    const serverItem = serverPendingMap.get(decision.callId);
    if (!serverItem || serverItem.toolName !== decision.toolName) {
      rejectedMismatchLines.push(
        `- ⚠️ **已拦截非法项** \`${decision.toolName}\`（\`${decision.callId}\` 与服务端挂起记录不匹配）`
      );
      continue;
    }
    validPairs.push({ decision, serverItem });
  }

  if (validPairs.length === 0) {
    emit({
      type: 'error',
      message: '提交的审批项均与服务端待审批清单不匹配，已拦截全部写操作。',
    });
    return;
  }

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

  const summaryLines: string[] = [...rejectedMismatchLines];
  let appliedRealCount = 0;
  let dryRunCount = 0;
  let notAppliedCount = 0;
  let unverifiedCount = 0;

  for (const { decision, serverItem } of validPairs) {
    const toolDef = TOOL_REGISTRY[serverItem.toolName];
    const safeArgs = buildValidatedExecutionArgs(serverItem, decision.modifiedArgs);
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
      const existing = claim.existing;
      batchToolResults.push({
        type: 'tool-result',
        toolCallId: serverItem.callId,
        toolName: serverItem.toolName,
        output: {
          type: 'text',
          value: JSON.stringify(
            existing?.result ?? {
              status: existing?.executionStatus ?? 'ALREADY_CLAIMED',
              deduplicated: true,
              message: '该审批调用此前已被领取处理，未重复执行写操作。',
            }
          ),
        },
      });
      summaryLines.push(
        existing
          ? formatExistingExecutionLine(existing)
          : `- ⏳ **重复提交已拦截** \`${serverItem.toolName}\`（callId: \`${serverItem.callId}\`）`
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
      const execRes = await executeToolViaGateway(serverItem.toolName, safeArgs);
      result = execRes.result;
      durationMs = execRes.durationMs;
      uiComponent = execRes.uiComponent;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await finalizeApprovalCallExecution({
        callId: serverItem.callId,
        workspaceUserId,
        executionMode: 'pending',
        executionStatus: 'FAILED',
        errorMessage: errMsg,
      });
      batchToolResults.push({
        type: 'tool-result',
        toolCallId: serverItem.callId,
        toolName: serverItem.toolName,
        output: {
          type: 'text',
          value: JSON.stringify({
            status: 'EXECUTION_FAILED',
            error: errMsg,
            message: '写操作调用失败，未生效，请向运营如实说明报错原因。',
          }),
        },
      });
      summaryLines.push(`- ⚠️ **执行失败** \`${serverItem.toolName}\`：${errMsg}`);
      continue;
    }

    const classification = classifyToolExecutionResult(serverItem.toolName, result);
    if (classification.isDryRun) dryRunCount += 1;
    else if (classification.isNotApplied) notAppliedCount += 1;
    else if (classification.isApplied) appliedRealCount += 1;
    else unverifiedCount += 1;

    await finalizeApprovalCallExecution({
      callId: serverItem.callId,
      workspaceUserId,
      executionMode: classification.executionMode,
      executionStatus: classification.executionStatus,
      result,
    });

    const total = guardrails.recordTokens(160);
    emit({ type: 'token_usage', tokens: 160, totalTokens: total });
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

    summaryLines.push(
      `- ${
        classification.isDryRun
          ? '🧪'
          : classification.isNotApplied
            ? '⏭️'
            : classification.isApplied
              ? '✅'
              : '❓'
      } **${classification.summaryPrefix}** \`${serverItem.toolName}\`（状态：\`${classification.executionStatus}\`，入参：\`${JSON.stringify(safeArgs)}\`）`
    );
  }

  if (suspended.mode === 'llm' && payload.config.apiKey) {
    const nextMessages = [
      ...suspended.messages,
      { role: 'assistant' as const, content: suspended.pendingAssistantParts },
      {
        role: 'tool' as const,
        content: [...suspended.completedToolResults, ...batchToolResults],
      },
    ];

    await runRealLlmHarnessLoop(payload, guardrails, emit, nextMessages, suspended.stepIndex);
    return;
  }

  const summaryNotes: string[] = [];
  if (appliedRealCount > 0) summaryNotes.push(`实际提交 ${appliedRealCount} 项`);
  if (notAppliedCount > 0) summaryNotes.push(`未执行/上游失败 ${notAppliedCount} 项`);
  if (dryRunCount > 0) summaryNotes.push(`仅演练校验 ${dryRunCount} 项（未写入亚马逊）`);
  if (unverifiedCount > 0) summaryNotes.push(`状态待确认 ${unverifiedCount} 项`);
  const footerNote =
    summaryNotes.length > 0
      ? `本次审批处理完成：${summaryNotes.join('，')}。`
      : '本次审批队列已全部拒绝，未对任何广告或商品做修改。';

  const finalMessage = `### 批量 HITL 审批执行回执\n\n${summaryLines.join('\n')}\n\n${footerNote}`;
  emit({ type: 'text_delta', delta: finalMessage });
  emit({
    type: 'run_completed',
    finalMessage,
    totalTokens: guardrails.getStats().totalTokens,
  });
}
