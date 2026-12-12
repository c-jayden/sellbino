import { runWithForcedMockConnector } from '@/lib/amazon';
import { runWithRagCredentials } from '@/lib/rag/context';
import { HarnessGuardrails } from '../guardrails';
import type { HarnessRequestPayload } from '../protocol';
import { handleApprovalBatchResume } from './approval-handler';
import { runDemoHarnessLoop } from './demo-runner';
import { runRealLlmHarnessLoop } from './llm-loop';
import { handleSandboxSelfHeal } from './self-heal-handler';
import type { EmitFn } from './types';

/** Harness 统一总入口路由器（只负责分发，不含具体实现细节） */
export async function runAgentHarness(
  payload: HarnessRequestPayload,
  emit: EmitFn,
  abortSignal?: AbortSignal,
  task: 'chat' | 'patrol' = 'chat'
) {
  if (abortSignal?.aborted) return;
  if (payload.config.mode === 'llm' && !payload.config.apiKey?.trim()) {
    emit({ type: 'error', message: '当前模型缺少密钥，请在设置中配置或切换模型。' });
    return;
  }
  const runId = `run-${Date.now()}`;
  const mode = payload.config.mode === 'llm' && payload.config.apiKey ? 'llm' : 'demo';

  emit({ type: 'run_started', runId, mode });

  const guardrails = new HarnessGuardrails({
    maxSteps: payload.config.maxSteps || 6,
    tokenBudget: payload.config.tokenBudget || 8000,
  });

  const ragCreds = {
    chatBaseUrl: payload.config.baseUrl,
    chatApiKey: mode === 'llm' ? payload.config.apiKey : undefined,
    chatModel: payload.config.model,
  };

  try {
    await runWithRagCredentials(ragCreds, async () => {
      if (task === 'patrol' && (payload.sandboxErrorReport || payload.approvalBatch || mode !== 'llm')) {
        emit({ type: 'error', message: '自动巡检只支持只读分析。' });
        return;
      }
      if (payload.sandboxErrorReport) {
        await handleSandboxSelfHeal(payload, guardrails, emit, abortSignal);
        return;
      }

      if (payload.approvalBatch) {
        await handleApprovalBatchResume(payload, guardrails, emit);
        return;
      }

      if (mode === 'llm') {
        await runRealLlmHarnessLoop(payload, guardrails, emit, undefined, 0, abortSignal, task);
      } else {
        await runWithForcedMockConnector(() =>
          runDemoHarnessLoop(
            payload.prompt ?? '',
            guardrails,
            emit,
            abortSignal
          )
        );
      }
    });
  } catch (err) {
    if (abortSignal?.aborted) return;
    // 模型异常可能携带请求正文、上游地址和凭据，避免回传或保存到会话。
    const status = err instanceof Error && 'statusCode' in err ? err.statusCode : undefined;
    const message = payload.approvalBatch
      ? '未能取得完整审批回执，请先核对执行记录，不要重复提交。'
      : status === 401 || status === 403
        ? '服务授权失败，请核对模型或店铺连接配置。'
        : status === 429
          ? '服务请求过于频繁，请稍后重试。'
          : '本次分析未完成，请检查模型、代理和店铺连接后重试。';
    emit({ type: 'error', message });
  }
}
