import type { AuthUser } from '@/lib/db/auth-db';
import { getMaskedModelRegistry, resolveModelForExecution } from '@/lib/db/models-db';
import { runAgentHarness } from '@/lib/harness/engine';
import type {
  HarnessMessage,
  HarnessRequestPayload,
  HarnessStreamEvent,
  PendingApprovalBatch,
  SandboxArtifact,
  ToolCallRecord,
  TraceStep,
} from '@/lib/harness/protocol';
import type { PatrolAnomaly } from './types';

/** 获取上海时区当前日期与时间（YYYY-MM-DD / HH:mm） */
export function getShanghaiNow(): { dateStr: string; timeStr: string; shortLabel: string } {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  const hh = get('hour') === '24' ? '00' : get('hour');
  const mm = get('minute');
  return {
    dateStr: `${y}-${m}-${d}`,
    timeStr: `${hh}:${mm}`,
    shortLabel: `${m}/${d} ${hh}:${mm}`,
  };
}

export function buildPatrolPrompt(anomalies: PatrolAnomaly[], skuCount: number): string {
  if (anomalies.length === 0) {
    return `【系统主动巡检触发】已扫描全店 ${skuCount} 个 SKU，当前未触发任何异常阈值。请简明生成一份今日健康经营早报，总结核心表现并给出 2 条增长建议。`;
  }

  const list = anomalies
    .map(
      (a, idx) =>
        `${idx + 1}. [${a.severity === 'critical' ? '严重' : '警告'}] ${a.title}\n   详情：${a.detail}`
    )
    .join('\n');

  return [
    `【系统主动巡检触发】确定性规则引擎刚完成全店 ${skuCount} 个 SKU 扫描，共发现 ${anomalies.length} 项异常：`,
    list,
    '',
    '请你作为店铺老板身边懂行、说话利索的资深亚马逊运营搭档完成以下动作：',
    '1. 用大白话 + 精确数据给出「今日异常巡检早报」：先用一句话点透全店整体健康度，再按轻重缓急列出最该盯的库存与广告问题（顺手把 ACOS/TACOS 翻译成老板一眼秒懂的盈亏体感，少说冷冰冰的免责套话）。',
    '2. 针对最紧急的 1~2 项高耗广告或断货风险，先核对系统前置注入的「近期人工纠偏与冷却期台账」（已被标为误报的场景不再重复告警，T+10 冷却期内对象除非失控不重复调价），再按温和调价（10%~20%）或精准否定废词原则调用审批工具挂起等待人工确认，严禁越权。',
    '3. 在结尾给出 2~3 条今天立刻能动手的排查建议。',
  ].join('\n');
}

export async function pickPatrolModel(user: AuthUser, preferredModelId?: string) {
  if (preferredModelId) {
    return resolveModelForExecution(user.workspaceUserId, user.role, preferredModelId);
  }
  const masked = await getMaskedModelRegistry(user.workspaceUserId, user.role);
  const firstReadyLlm = masked.models.find((m) => m.mode === 'llm' && m.hasApiKey);
  if (firstReadyLlm) {
    return resolveModelForExecution(user.workspaceUserId, user.role, firstReadyLlm.id);
  }
  return resolveModelForExecution(user.workspaceUserId, user.role);
}

/** 唤醒 Harness 引擎执行单次巡检早报生成，并收集消息、轨迹、审批卡与沙盒产物 */
export async function executePatrolHarnessBriefing(params: {
  user: AuthUser;
  preferredModelId?: string;
  anomalies: PatrolAnomaly[];
  skuCount: number;
}): Promise<{
  model: Awaited<ReturnType<typeof pickPatrolModel>>;
  userMsg: HarnessMessage;
  assistantMsg: HarnessMessage;
  traces: TraceStep[];
  artifact: SandboxArtifact | null;
  pendingApprovalBatch: PendingApprovalBatch | null;
  totalTokens: number;
}> {
  const model = await pickPatrolModel(params.user, params.preferredModelId);
  const prompt = buildPatrolPrompt(params.anomalies, params.skuCount);

  const now = Date.now();
  const userMsg: HarnessMessage = {
    id: `msg-patrol-user-${now}`,
    role: 'user',
    content: prompt,
    createdAt: now,
  };

  let assistantText = '';
  const toolCalls: ToolCallRecord[] = [];
  const traces: TraceStep[] = [];
  let artifact: SandboxArtifact | null = null;
  let pendingApprovalBatch: PendingApprovalBatch | null = null;
  let totalTokens = 0;
  let followups: string[] | undefined;

  const emit = (event: HarnessStreamEvent) => {
    switch (event.type) {
      case 'thought':
        traces.push({
          id: `tr-thought-${event.stepIndex}-${traces.length}`,
          stepIndex: event.stepIndex,
          type: 'thought',
          title: event.title,
          detail: event.content,
          timestamp: Date.now(),
          status: 'success',
        });
        break;
      case 'tool_start':
        toolCalls.push(event.call);
        traces.push({
          id: `tr-tool-${event.call.callId}`,
          stepIndex: event.stepIndex,
          type: 'tool_call',
          title: `调用工具 ${event.call.toolName}`,
          detail: JSON.stringify(event.call.args),
          timestamp: Date.now(),
          status: 'running',
        });
        break;
      case 'tool_result': {
        const idx = toolCalls.findIndex((c) => c.callId === event.callId);
        if (idx >= 0) {
          toolCalls[idx] = {
            ...toolCalls[idx],
            status: 'completed',
            result: event.result,
            durationMs: event.durationMs,
            uiComponent: event.uiComponent,
          };
        }
        const tIdx = traces.findIndex((t) => t.id === `tr-tool-${event.callId}`);
        if (tIdx >= 0) {
          traces[tIdx] = { ...traces[tIdx], status: 'success' };
        }
        break;
      }
      case 'approvals_required':
        pendingApprovalBatch = event.batch;
        for (const ap of event.batch.approvals) {
          const idx = toolCalls.findIndex((c) => c.callId === ap.callId);
          if (idx >= 0) {
            toolCalls[idx] = { ...toolCalls[idx], status: 'awaiting_approval' };
          }
        }
        traces.push({
          id: `tr-approval-${event.stepIndex}-${traces.length}`,
          stepIndex: event.stepIndex,
          type: 'approval',
          title: `护栏挂起 ${event.batch.approvals.length} 项高危审批`,
          detail: event.batch.approvals.map((a) => a.title).join('；'),
          timestamp: Date.now(),
          status: 'paused',
        });
        break;
      case 'text_delta':
        assistantText += event.delta;
        break;
      case 'sandbox_artifact':
        artifact = event.artifact;
        break;
      case 'token_usage':
        totalTokens = event.totalTokens;
        break;
      case 'guardrail_triggered':
        traces.push({
          id: `tr-guard-${traces.length}`,
          stepIndex: traces.length + 1,
          type: 'guardrail',
          title: `护栏拦截：${event.code}`,
          detail: event.reason,
          timestamp: Date.now(),
          status: 'warning',
        });
        break;
      case 'run_completed':
        if (event.finalMessage && !assistantText) {
          assistantText = event.finalMessage;
        }
        totalTokens = event.totalTokens || totalTokens;
        followups = event.followups;
        traces.push({
          id: `tr-done-${traces.length}`,
          stepIndex: traces.length + 1,
          type: 'final_answer',
          title: '主动巡检早报生成完成',
          timestamp: Date.now(),
          tokensUsed: totalTokens,
          status: 'success',
        });
        break;
      case 'error':
        assistantText = assistantText
          ? `${assistantText}\n\n⚠️ ${event.message}`
          : `⚠️ ${event.message}`;
        break;
    }
  };

  const harnessPayload: HarnessRequestPayload = {
    prompt,
    history: [],
    config: {
      modelId: model.id,
      mode: model.mode,
      maxSteps: model.maxSteps,
      tokenBudget: model.tokenBudget,
      apiKey: model.apiKey,
      baseUrl: model.baseUrl,
      model: model.modelName,
    },
  };

  await runAgentHarness(harnessPayload, emit);

  const assistantMsg: HarnessMessage = {
    id: `msg-patrol-ai-${Date.now()}`,
    role: 'assistant',
    content:
      assistantText.trim() ||
      `已完成全店异常扫描，共发现 ${params.anomalies.length} 项异常，请查看上方工具卡片与审批建议。`,
    createdAt: Date.now(),
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    followups,
  };

  return {
    model,
    userMsg,
    assistantMsg,
    traces,
    artifact,
    pendingApprovalBatch,
    totalTokens,
  };
}
