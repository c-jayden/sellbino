import { runWithForcedMockConnector } from '@/lib/amazon';
import {
  type ApprovalExecutionRecord,
  extractApprovalTargetKey,
} from '@/lib/db/approval-executions-db';
import {
  type ExecutionClassification,
} from '@/lib/outcomes/outcome-evaluator';
import type { HarnessGuardrails } from '../guardrails';
import { runListingComplianceCheck } from '../listing-compliance';
import type { ApprovalDecisionItem, ToolCallRecord } from '../protocol';
import type { SuspendedPendingApproval, SuspendedRunState } from '../suspend-store';
import { executeToolViaGateway, TOOL_REGISTRY } from '../tools';
import { type EmitFn, sleep } from './types';

/**
 * 核对并收窄客户端提交的审批微调参数：
 * 始终以服务端挂起时保存的权威目标（campaignId / action / sku / blockedBrands）为准，
 * 仅允许运营人员微调白名单内的数值或文案字段，防止审批重放或篡改操作对象。
 */
export function buildValidatedExecutionArgs(
  serverItem: SuspendedPendingApproval,
  modifiedArgs?: Record<string, unknown>
): Record<string, unknown> {
  const baseArgs = { ...serverItem.args };
  if (!modifiedArgs) return baseArgs;

  if (serverItem.toolName === 'mutate_ad_campaign') {
    for (const field of ['newBid', 'newDailyBudget']) {
      if (!(field in modifiedArgs)) continue;
      if (baseArgs.action !== 'adjust_budget_bid' || baseArgs[field] === undefined) {
        throw new Error('不能新增提案之外的竞价或预算。');
      }
      baseArgs[field] = modifiedArgs[field];
    }
    return baseArgs;
  }

  if (serverItem.toolName === 'propose_listing_update') {
    if ('newTitle' in modifiedArgs) {
      if (typeof modifiedArgs.newTitle !== 'string' || !modifiedArgs.newTitle.trim()) {
        throw new Error('商品标题不能为空。');
      }
      baseArgs.newTitle = modifiedArgs.newTitle.trim();
    }
    if ('bulletPoints' in modifiedArgs) baseArgs.bulletPoints = modifiedArgs.bulletPoints;
    return baseArgs;
  }

  // 否定词审批仅允许从服务端提案词列表中「删减子集」或收窄为 NEGATIVE_EXACT，严禁客户端注入未审批的新词
  if (serverItem.toolName === 'add_negative_keywords') {
    const allowedSet = new Set(
      (Array.isArray(baseArgs.keywords) ? baseArgs.keywords : [])
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim().toLowerCase())
    );
    if ('keywords' in modifiedArgs) {
      const filtered = Array.isArray(modifiedArgs.keywords) ? modifiedArgs.keywords
        .filter((k): k is string => typeof k === 'string' && allowedSet.has(k.trim().toLowerCase()))
        .map((k) => k.trim()) : [];
      // 显式清空或没有交集时绝不能退回原提案的全量词表。
      if (!filtered.length) throw new Error('请至少选择一个提案内的否定词，或拒绝该项。');
      baseArgs.keywords = Array.from(new Set(filtered));
    }
    if (modifiedArgs.matchType === 'NEGATIVE_EXACT') {
      baseArgs.matchType = 'NEGATIVE_EXACT';
    }
    return baseArgs;
  }

  return baseArgs;
}

/** 从挂起快照提取服务端权威待审批调用映射（兼容旧版本无 pendingApprovals 字段的历史快照） */
export function extractServerPendingMap(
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

/** 恢复模型上下文时，每个挂起调用都必须恰好对应一条结果。整批通过后才能领取断点。 */
export function prepareApprovalDecisions(
  suspended: SuspendedRunState,
  decisions: ApprovalDecisionItem[]
) {
  const pending = extractServerPendingMap(suspended);
  const byId = new Map(decisions.map((d) => [d.callId, d]));
  if (byId.size !== decisions.length || pending.size !== byId.size ||
      (suspended.pendingApprovals?.length && suspended.pendingApprovals.length !== pending.size)) {
    throw new Error('审批项重复或缺失，请逐项确认后再提交。');
  }
  return Array.from(pending.values(), (serverItem) => {
    const { callId, toolName, args } = serverItem;
    const decision = byId.get(callId);
    const tool = TOOL_REGISTRY[toolName];
    if (!decision || decision.toolName !== toolName || tool?.riskLevel !== 'require_approval' ||
        serverItem.targetKey !== extractApprovalTargetKey(toolName, args)) {
      throw new Error('审批项与原提案不匹配，请重新核对。');
    }
    if (!decision.approved) return { decision, serverItem, safeArgs: args };
    const edits = decision.modifiedArgs;
    for (const key of ['campaignId', 'action', 'sku', 'asin']) {
      if (edits && key in edits && edits[key] !== args[key]) {
        throw new Error('审批对象或操作已改变，请重新生成提案。');
      }
    }
    const parsed = tool.parameters.safeParse(buildValidatedExecutionArgs(serverItem, edits));
    if (!parsed.success) throw new Error('调整后的参数无效，请核对原提案的值及范围。');
    const safeArgs = parsed.data as Record<string, unknown>;
    if (toolName === 'propose_listing_update') {
      const listing = safeArgs as Parameters<typeof runListingComplianceCheck>[0];
      if (!runListingComplianceCheck(listing).passed || listing.bulletPoints.some((b) => !b.trim())) {
        throw new Error('商品标题或卖点未通过校验，请修改后再提交。');
      }
    }
    return { decision, serverItem, safeArgs };
  });
}

/** 将数据库中已有的审批执行记录格式化为幂等回显行（用于并发重放或重复点击时直接反馈状态） */
export function formatExistingExecutionLine(rec: ApprovalExecutionRecord): string {
  if (rec.decision === 'rejected' || rec.executionMode === 'rejected') {
    return `- ⛔ **已拒绝** \`${rec.toolName}\`（对象：\`${rec.targetKey}\`，此前已记录）`;
  }
  if (rec.executionStatus === 'claiming' || rec.executionMode === 'pending') {
    return `- ⏳ **正在处理中** \`${rec.toolName}\`（对象：\`${rec.targetKey}\`，重复提交已拦截）`;
  }
  if (rec.executionMode === 'dry_run') {
    return `- 🧪 **已批准，仅演练（未写入亚马逊）** \`${rec.toolName}\`（对象：\`${rec.targetKey}\`，此前已完成）`;
  }
  if (rec.executionMode === 'not_applied' || rec.executionMode === 'unverified' ||
      rec.executionStatus === 'PARTIALLY_APPLIED') {
    const note = (rec.result as { note?: string } | null)?.note;
    const state = rec.executionMode === 'unverified' ? '状态待核实'
      : rec.executionStatus === 'PARTIALLY_APPLIED' ? '部分提交'
      : rec.executionStatus === 'FAILED_UPSTREAM' || rec.executionStatus === 'REJECTED_BY_SP_API'
        ? '上游拒绝' : '未执行';
    return `- **${state}** · ${rec.targetKey}${note ? `（${note}）` : ''}`;
  }
  if (rec.executionStatus === 'FAILED') {
    return `- ⚠️ **此前执行失败** \`${rec.toolName}\`（${rec.errorMessage || '请重新发起诊断提案'}）`;
  }
  if (rec.executionStatus === 'ACCEPTED_BY_SP_API') {
    return `- **已受理，生效待核实** · ${rec.targetKey}`;
  }
  return `- **已实际提交** · ${rec.targetKey}（${rec.executionStatus}）`;
}

/** 生成注入给 LLM 的强约束执行事实提示，防止模型把演练、未执行或部分失败误报为“已全部生效” */
export function buildExecutionNoticeForLlm(classification: ExecutionClassification): string {
  if (classification.isDryRun) {
    return '【仅演练校验 DRY_RUN_VALIDATED】本次未向亚马逊线上写入任何修改，汇报时必须明确说明是演练校验而非真实生效。';
  }
  if (classification.isNotApplied) {
    return classification.executionStatus === 'FAILED_UPSTREAM' ||
      classification.executionStatus === 'REJECTED_BY_SP_API'
      ? `【上游拒绝/未生效 ${classification.executionStatus}】亚马逊接口返回业务拒绝或全部目标失败，本次未生效，汇报时必须逐条说明失败原因，严禁声称已提交或已生效。`
      : `【未执行 ${classification.executionStatus}】本次审批未向亚马逊发出任何实际写请求（例如目标活动下没有启用的广告组），汇报时必须明确说明未执行，严禁声称已调价/已生效。`;
  }
  if (classification.isApplied) {
    if (classification.executionStatus === 'PARTIALLY_APPLIED') {
      return '【部分提交 PARTIALLY_APPLIED】请按目标分别说明已提交、失败、跳过和待核实的项目，不得将未知结果视为成功或失败，不要重试整批。';
    }
    if (classification.executionStatus === 'ACCEPTED_BY_SP_API') {
      return '【SP-API 已受理 ACCEPTED_BY_SP_API】亚马逊已异步受理该 Listing 变更，尚不能确认已生效，请提示核对前台状态。';
    }
    return `【已实际提交 ${classification.executionStatus}】本次变更已提交至亚马逊。不要猜测尚未观测的经营效果、基线登记或复盘进度。`;
  }
  return `【状态待确认 ${classification.executionStatus}】本次回执缺少明确的线上提交凭据，汇报时必须标注状态待确认。核实前不要判断成败或重复提交。`;
}

/** Demo 演练模式专属审批路径（服务端强制锁定 MockAmazonConnector，绝对不可能触碰真实店铺） */
export async function handleDemoApprovalBatch(
  decisions: ApprovalDecisionItem[],
  guardrails: HarnessGuardrails,
  emit: EmitFn
) {
  if (decisions.some((d) => TOOL_REGISTRY[d.toolName]?.riskLevel !== 'require_approval')) {
    emit({ type: 'error', message: '演练只支持需要审批的变更工具。' });
    return;
  }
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
      const args = decision.modifiedArgs ?? {};
      const subject = String(args.campaignId ?? args.sku ?? '变更');
      const label = decision.toolName === 'propose_listing_update' ? '更新 Listing'
        : decision.toolName === 'add_negative_keywords' ? '添加否定词'
        : args.action === 'pause' ? '暂停广告'
        : args.action === 'enable' ? '恢复投放' : '调整广告出价与预算';
      if (!decision.approved) {
        summaryLines.push(`- **已拒绝** · ${label}（${subject}）`);
        continue;
      }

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

      summaryLines.push(`- **已演练** · ${label}（${subject}）`);
    }

    const footerNote = approvedCount > 0
      ? '本次仅模拟变更，未写入亚马逊。'
      : '全部变更已拒绝，店铺数据未改动。';
    const finalMessage = `### 审批结果\n\n${summaryLines.join('\n')}\n\n${footerNote}`;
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
