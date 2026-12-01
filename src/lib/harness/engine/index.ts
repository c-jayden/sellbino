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
  abortSignal?: AbortSignal
) {
  if (abortSignal?.aborted) return;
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
      if (payload.sandboxErrorReport) {
        await handleSandboxSelfHeal(payload, guardrails, emit);
        return;
      }

      if (payload.approvalBatch) {
        await handleApprovalBatchResume(payload, guardrails, emit);
        return;
      }

      if (mode === 'llm') {
        await runRealLlmHarnessLoop(payload, guardrails, emit, undefined, 0, abortSignal);
      } else {
        await runWithForcedMockConnector(() =>
          runDemoHarnessLoop(
            payload.prompt || '请诊断我亚马逊店铺的广告和库存问题',
            guardrails,
            emit,
            abortSignal
          )
        );
      }
    });
  } catch (err) {
    if (abortSignal?.aborted) return;
    const message = err instanceof Error ? err.message : String(err);
    emit({ type: 'error', message: `Harness 运行时异常：${message}` });
  }
}
