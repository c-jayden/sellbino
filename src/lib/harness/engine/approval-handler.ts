import { runWithForcedMockConnector } from '@/lib/amazon';
import { getCurrentRequestUser } from '@/lib/auth/session';
import {
  ApprovalExecutionRecord,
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
import { HarnessGuardrails } from '../guardrails';
import { ApprovalDecisionItem, HarnessRequestPayload, ToolCallRecord } from '../protocol';
import { consumeSuspendedRun, SuspendedPendingApproval, SuspendedRunState } from '../suspend-store';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import { runRealLlmHarnessLoop } from './llm-loop';
import { EmitFn, sleep } from './types';

/**
 * 核对并收窄客户端提交的审批微调参数：
 * 始终以服务端挂起时保存的权威目标（campaignId / action / sku / blockedBrands）为准，
 * 仅允许运营人员微调白名单内的数值或文案字段，防止审批重放或篡改操作对象。
 */
function buildValidatedExecutionArgs(
  serverItem: SuspendedPendingApproval,
  modifiedArgs?: Record<string, unknown>
): Record<string, unknown> {
  const baseArgs = { ...serverItem.args };
  if (!modifiedArgs) return baseArgs;

  if (serverItem.toolName === 'mutate_ad_campaign') {
    if (baseArgs.action === 'adjust_budget_bid') {
      if (typeof modifiedArgs.newBid === 'number' && Number.isFinite(modifiedArgs.newBid)) {
        baseArgs.newBid = modifiedArgs.newBid;
      }
      if (
        typeof modifiedArgs.newDailyBudget === 'number' &&
        Number.isFinite(modifiedArgs.newDailyBudget)
      ) {
        baseArgs.newDailyBudget = modifiedArgs.newDailyBudget;
      }
    }
    return baseArgs;
  }

  if (serverItem.toolName === 'propose_listing_update') {
    if (typeof modifiedArgs.newTitle === 'string' && modifiedArgs.newTitle.trim()) {
      baseArgs.newTitle = modifiedArgs.newTitle.trim();
    }
    if (
      Array.isArray(modifiedArgs.bulletPoints) &&
      modifiedArgs.bulletPoints.every((b) => typeof b === 'string')
    ) {
      baseArgs.bulletPoints = modifiedArgs.bulletPoints;
    }
    return baseArgs;
  }

  return baseArgs;
}

/** 从挂起快照提取服务端权威待审批调用映射（兼容旧版本无 pendingApprovals 字段的历史快照） */
function extractServerPendingMap(
  suspended: SuspendedRunState
): Map<string, SuspendedPendingApproval> {
  const map = new Map<string, SuspendedPendingApproval>();
  if (suspended.pendingApprovals && suspended.pendingApprovals.length > 0) {
    for (const item of suspended.pendingApprovals) {
      map.set(item.callId, item);
    }
    return map;
  }

  for (const part of suspended.pendingAssistantParts) {
    if (part.type !== 'tool-call') continue;
    const def = TOOL_REGISTRY[part.toolName];
    if (def?.riskLevel !== 'require_approval') continue;
    const args =
      part.input && typeof part.input === 'object'
        ? (part.input as Record<string, unknown>)
        : {};
    map.set(part.toolCallId, {
      callId: part.toolCallId,
      toolName: part.toolName,
      targetKey: extractApprovalTargetKey(part.toolName, args),
      args,
    });
  }
  return map;
}

function formatExistingExecutionLine(rec: ApprovalExecutionRecord): string {
  if (rec.decision === 'rejected' || rec.executionMode === 'rejected') {
    return `- ⛔ **已拒绝** \`${rec.toolName}\`（对象：\`${rec.targetKey}\`，此前已记录）`;
  }
  if (rec.executionStatus === 'claiming') {
    return `- ⏳ **正在处理中** \`${rec.toolName}\`（对象：\`${rec.targetKey}\`，重复提交已拦截）`;
  }
  if (rec.executionMode === 'dry_run') {
    return `- 🧪 **已批准，仅演练（未写入亚马逊）** \`${rec.toolName}\`（对象：\`${rec.targetKey}\`，此前已完成）`;
  }
  if (rec.executionMode === 'not_applied') {
    return `- ⏭️ **已批准，未执行** \`${rec.toolName}\`（对象：\`${rec.targetKey}\`，状态：\`${rec.executionStatus}\`，此前未发出写请求）`;
  }
  if (rec.executionMode === 'unverified') {
    return `- ❓ **已批准，状态待确认** \`${rec.toolName}\`（对象：\`${rec.targetKey}\`，此前回执缺少明确提交凭据）`;
  }
  if (rec.executionStatus === 'FAILED') {
    return `- ⚠️ **此前执行失败** \`${rec.toolName}\`（${rec.errorMessage || '请重新发起诊断提案'}）`;
  }
  return `- ✅ **已实际提交** \`${rec.toolName}\`（对象：\`${rec.targetKey}\`，状态：\`${rec.executionStatus}\`，此前已完成）`;
}

/** Demo 演练模式专属审批路径（服务端强制锁定 MockAmazonConnector，绝对不可能触碰真实店铺） */
async function handleDemoApprovalBatch(
  decisions: ApprovalDecisionItem[],
  guardrails: HarnessGuardrails,
  emit: EmitFn
) {
  await runWithForcedMockConnector(async () => {
    const approvedCount = decisions.filter((d) => d.approved).length;
    const rejectedCount = decisions.length - approvedCount;

    emit({
      type: 'thought',
      stepIndex: 1,
      title: `HITL 批量审批演练已提交（批准 ${approvedCount} 项 / 拒绝 ${rejectedCount} 项）`,
      content: '正在隔离演练环境（强制 Mock 连接器）中生成模拟写操作回执...',
    });

    const summaryLines: string[] = [];
    for (const decision of decisions) {
      const toolDef = TOOL_REGISTRY[decision.toolName];
      if (!decision.approved) {
        summaryLines.push(`- ⛔ **已拒绝** \`${decision.toolName}\`（未做任何修改）`);
        continue;
      }

      const args = decision.modifiedArgs ?? {};
      const call: ToolCallRecord = {
        callId: decision.callId,
        toolName: decision.toolName,
        riskLevel: 'require_approval',
        args,
        status: 'approved',
        uiComponent: toolDef?.uiComponent,
      };

      emit({ type: 'tool_start', stepIndex: 1, call });
      await sleep(220);

      const { result, durationMs, uiComponent } = await executeToolViaGateway(decision.toolName, args);
      const classification = classifyToolExecutionResult(decision.toolName, result);
      const total = guardrails.recordTokens(160);
      emit({ type: 'token_usage', tokens: 160, totalTokens: total });
      emit({
        type: 'tool_result',
        stepIndex: 1,
        callId: decision.callId,
        result,
        durationMs,
        uiComponent,
      });

      summaryLines.push(
        `- 🧪 **${classification.summaryPrefix}** \`${decision.toolName}\`（入参：\`${JSON.stringify(args)}\`）`
      );
    }

    const footerNote =
      approvedCount > 0
        ? '演练回执已生成并自动保存 Checkpoint 快照（强制隔离 Mock，未触碰任何真实店铺），可在右侧「执行轨迹 → 快照」随时回滚。'
        : '本次审批队列已全部拒绝，未做任何修改。';
    const finalMessage = `### 批量 HITL 审批回执\n\n${summaryLines.join('\n')}\n\n${footerNote}`;
    emit({ type: 'text_delta', delta: finalMessage });
    emit({
      type: 'run_completed',
      finalMessage,
      totalTokens: guardrails.getStats().totalTokens,
      followups: [
        '帮我分析近 30 天广告搜索词，找出烧钱 0 出单的否定词',
        '帮我调研竞品高频词根并生成原创 Listing 优化方案',
        '帮我生成一个交互式的广告调价利润模拟器',
      ],
    });
  });
}

/**
 * 处理批量 HITL 审批队列（强安全幂等版）：
 * 1. 真实工作区模式必须原子消费属于当前工作区的挂起断点；取不到时绝不进入写工具执行循环
 *    （若是重复提交/网络重试，直接返回已记录的幂等状态；若是过期/伪造令牌，明确报错拦截）。
 * 2. 以服务端保存的 pendingApprovals 权威核对 callId、toolName 与目标对象，仅允许白名单微调字段。
 * 3. 按 callId 原子领取执行权，防止并发双击造成同一广告/Listing 写操作二次送达工具层。
 * 4. 显式区分 DRY_RUN_VALIDATED（仅演练）与实际提交生效，仅后者登记基线并进入 T+10 归因效果复盘。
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
  // 严禁信任客户端传入的 resumeToken 前缀决定分流；仅当服务端鉴权为演示账号或当前解析模型为 demo 时进入强制 Mock 演练分支
  const isDemoMode = !reqUser || reqUser.role === 'demo' || payload.config.mode === 'demo';

  if (isDemoMode) {
    await handleDemoApprovalBatch(batch.decisions, guardrails, emit);
    return;
  }

  const workspaceUserId = reqUser.workspaceUserId;
  const suspended = await consumeSuspendedRun(batch.resumeToken, workspaceUserId);

  // 取不到挂起记录时，严禁直接执行客户端传入的写操作！先检查是否属于重复提交/网络重试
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

  // 仅统计通过服务端挂起清单校验的有效决策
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

    // 按 callId 原子领取执行权，防止极端并发或重放造成写操作双执行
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

    // 向模型清晰声明“仅演练 / 未执行 / 状态待确认 / 已实际提交”，防止模型把未生效操作误说成真实已生效
    const enrichedResultForLlm =
      result && typeof result === 'object'
        ? {
            ...(result as Record<string, unknown>),
            _executionMode: classification.executionMode,
            _executionStatus: classification.executionStatus,
            _executionNotice: classification.isDryRun
              ? '【仅演练校验 DRY_RUN_VALIDATED】本次未向亚马逊线上写入任何修改，汇报时必须明确说明是演练校验而非真实生效。'
              : classification.isNotApplied
                ? classification.executionStatus === 'FAILED_UPSTREAM' ||
                  classification.executionStatus === 'REJECTED_BY_SP_API'
                  ? `【上游拒绝/未生效 ${classification.executionStatus}】亚马逊接口返回业务拒绝或全部目标失败，本次未生效，汇报时必须逐条说明失败原因，严禁声称已提交或已生效。`
                  : `【未执行 ${classification.executionStatus}】本次审批未向亚马逊发出任何实际写请求（例如目标活动下没有启用的广告组），汇报时必须明确说明未执行，严禁声称已调价/已生效。`
                : classification.isApplied
                  ? classification.executionStatus === 'PARTIALLY_APPLIED'
                    ? '【部分提交 PARTIALLY_APPLIED】本次仅部分目标成功提交、仍有失败或跳过项，汇报时必须明确区分成功与失败目标，严禁说成全部成功。'
                    : classification.executionStatus === 'ACCEPTED_BY_SP_API'
                      ? '【SP-API 已受理 ACCEPTED_BY_SP_API】亚马逊已异步受理该 Listing 变更（尚未保证前台即时生效），系统已登记基线并在后窗自动观察。'
                      : `【已实际提交 ${classification.executionStatus}】本次变更已真实提交至亚马逊，系统已记录同对象基线并在归因窗口结束后自动记录后窗观察。`
                  : `【状态待确认 ${classification.executionStatus}】本次回执缺少明确的线上提交凭据，汇报时必须标注状态待确认，严禁声称已生效。`,
          }
        : result;

    batchToolResults.push({
      type: 'tool-result',
      toolCallId: serverItem.callId,
      toolName: serverItem.toolName,
      output: { type: 'text', value: JSON.stringify(enrichedResultForLlm) },
    });

    // 登记决策台账（仅 confirmed live apply 采集同对象基线并进入 T+10 归因观测）+ 同步归档 RAG 知识库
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
      // 知识库归档异常绝不阻塞审批执行主链路；decisionRecord.kbSynced 保持 0 供定时任务自动补写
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

  // 【断点续传核心】：将已完成的 safe_read 结果 + 刚刚人类批复结果拼回上下文，无缝继续 LLM 推理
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
  if (notAppliedCount > 0) summaryNotes.push(`未执行 ${notAppliedCount} 项（无可用目标）`);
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
