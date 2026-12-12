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
import type { PatrolScanResult } from './types';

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

export function buildPatrolPrompt({ anomalies, skuCount, coverageNotes }: PatrolScanResult): string {
  const scope = `【系统主动巡检触发】已检查 ${skuCount} 个 SKU。${
    coverageNotes.length ? `数据不完整，${coverageNotes.join('、')}。请先说明覆盖范围，禁止推断全店健康。` : ''
  }`;
  if (anomalies.length === 0) {
    return `${scope}已检查的项目未触发异常。请根据已有数据生成经营早报，说明仍需核对的项目。`;
  }

  const list = anomalies
    .map(
      (a, idx) =>
        `${idx + 1}. [${a.severity === 'critical' ? '严重' : '警告'}] ${a.title}\n   详情：${a.detail}`
    )
    .join('\n');

  return [
    `${scope}共发现 ${anomalies.length} 项异常：`,
    list,
    '',
    '请你作为店铺老板身边懂行、说话利索的资深亚马逊运营搭档完成以下动作：',
    '1. 按轻重缓急列出有数据支持的库存与广告问题。SKU 汇总花费不可归给单个活动，缺少对应活动报表、商品绑定或数据过期时，禁止提出调价或暂停申请。',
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
  scan: PatrolScanResult;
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
  const { scan } = params;
  const prompt = buildPatrolPrompt(scan);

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

  if (scan.connectorMode === 'live' && (model.mode !== 'llm' || !model.apiKey)) {
    // 实店缺少模型时，保留规则引擎的实际结果，不以演示店的固定剧情代替。
    assistantText = [
      `已检查 ${scan.skuCount} 个 SKU，发现 ${scan.anomalies.length} 项异常。当前未配置模型，仅展示规则巡检结果。`,
      ...scan.coverageNotes,
      ...scan.anomalies.map((item) => `- **${item.title}**　${item.detail}`),
    ].join('\n\n');
  } else {
    await runAgentHarness(harnessPayload, emit);
  }

  const assistantMsg: HarnessMessage = {
    id: `msg-patrol-ai-${Date.now()}`,
    role: 'assistant',
    content:
      assistantText.trim() ||
      `已检查 ${scan.skuCount} 个 SKU，发现 ${scan.anomalies.length} 项异常。${scan.coverageNotes.join('、')}`,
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
