import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, runWithRequestUser } from '@/lib/auth/session';
import { resolveModelForExecution } from '@/lib/db/models-db';
import { recordUsageEvent } from '@/lib/db/usage-db';
import { approvalBatchSchema } from '@/lib/harness/suspend-store';
import { runAgentHarness } from '@/lib/harness/engine';
import type { HarnessRequestPayload, HarnessStreamEvent } from '@/lib/harness/protocol';

// 请求只接收模型 ID。模型密钥、端点、权限、运行预算和任务类型均由服务端决定。
const harnessRequest = z.object({
  config: z.object({ modelId: z.string().trim().min(1).optional() }).optional(),
  prompt: z.string().trim().min(1).optional(),
  history: z.array(z.object({
    id: z.string().default(''),
    createdAt: z.number().default(0),
    role: z.enum(['assistant', 'user', 'system']),
    content: z.string(),
    isCompactionBoundary: z.boolean().optional(),
    interrupted: z.boolean().optional(),
    isError: z.boolean().optional(),
    streaming: z.boolean().optional(),
    toolCalls: z.array(z.object({
      callId: z.string(),
      toolName: z.string(),
      riskLevel: z.enum(['safe_read', 'require_approval']),
      args: z.record(z.string(), z.unknown()).default({}),
      status: z.enum(['pending', 'awaiting_approval', 'approved', 'rejected', 'completed', 'failed']),
      result: z.unknown().optional(),
    })).optional(),
  })).default([]),
  steerContext: z.object({ unfinishedPrompts: z.array(z.string()) }).optional(),
  approvalBatch: approvalBatchSchema.optional(),
  sandboxErrorReport: z.object({
    artifactId: z.string().trim().min(1),
    title: z.string().trim().optional(),
    code: z.string().trim().min(1),
    errorMessage: z.string().min(1),
    healAttempts: z.number().int().min(1).max(2),
  }).optional(),
}).refine((r) =>
  [r.prompt, r.approvalBatch, r.sandboxErrorReport].filter(Boolean).length === 1 &&
  (!r.steerContext || !!r.prompt)
);

/**
 * POST /api/harness
 * 通过 Server-Sent Events (SSE) 将 Agent Harness 的全生命周期结构化事件实时推送至前端。
 *
 * 安全设计：
 * 1. 强校验登录态（未登录 401）。
 * 2. 模型配置与 API Key 仅由服务端按 (user.id, modelId) 从 D1 解析，绝不信任前端传入的密钥。
 * 3. 演示账号（role === 'demo'）强制锁定内置 Demo 引擎 + Mock 数据源。
 * 4. 通过 AsyncLocalStorage 绑定当前请求用户，确保深层工具调用严格按 user_id 隔离店铺凭证。
 */
export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  const parsed = harnessRequest.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: '请提交一项有效的提问、审批或沙盒修复请求。' }, { status: 400 });
  }
  const rawPayload = parsed.data;

  if (rawPayload.approvalBatch && !auth.user.canApproveActions) {
    return NextResponse.json(
      {
        ok: false,
        error: '当前子账号为「仅查看」权限，无权批准执行店铺写操作，请联系主账号在团队管理中开启审批权限',
      },
      { status: 403 }
    );
  }

  const resolvedModel = await resolveModelForExecution(
    auth.user.workspaceUserId,
    auth.user.role,
    rawPayload.config?.modelId
  );

  const requestedId = rawPayload.config?.modelId;
  const rejectOnly = rawPayload.approvalBatch?.decisions.every((item) => !item.approved);
  if (!rejectOnly && auth.user.role !== 'demo' && (
    (requestedId && requestedId !== resolvedModel.id) ||
    (resolvedModel.mode === 'llm' && (!resolvedModel.apiKey.trim() || !resolvedModel.modelName.trim()))
  )) {
    return NextResponse.json({ ok: false, error: '所选模型不可用，请在设置中核对名称和密钥或切换模型。' }, { status: 422 });
  }

  const payload: HarnessRequestPayload = {
    ...rawPayload,
    config: {
      modelId: resolvedModel.id,
      mode: resolvedModel.mode === 'llm' && resolvedModel.apiKey ? 'llm' : 'demo',
      maxSteps: resolvedModel.maxSteps,
      tokenBudget: resolvedModel.tokenBudget,
      contextWindow: resolvedModel.contextWindow,
      apiKey: resolvedModel.apiKey,
      baseUrl: resolvedModel.baseUrl,
      model: resolvedModel.modelName,
    },
  };

  const encoder = new TextEncoder();
  let streamClosed = false;
  const stream = new ReadableStream({
    async start(controller) {
      // 审批恢复的 totalTokens 包含挂起前的用量，只有本次模型调用的增量可再次入账。
      const usesModel = payload.config.mode === 'llm' && !payload.approvalBatch?.resumeToken.startsWith('demo-');
      let requestTokens = 0;
      let chatTurn = false;
      const emit = (event: HarnessStreamEvent) => {
        if (usesModel && event.type === 'token_usage' && Number.isFinite(event.tokens) && event.tokens > 0) {
          requestTokens += event.tokens;
        }
        if (streamClosed || req.signal.aborted) return;
        if (payload.prompt && (event.type === 'run_completed' || event.type === 'approvals_required')) {
          chatTurn = true;
        }
        try {
          const chunk = `data: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(chunk));
        } catch {
          streamClosed = true;
        }
      };

      try {
        await runWithRequestUser(auth.user, async () => {
          await runAgentHarness(payload, emit, req.signal);
        });
      } catch (err) {
        if (!streamClosed && !req.signal.aborted) {
          emit({
            type: 'error',
            message: err instanceof Error ? err.message : '未知服务端错误',
          });
        }
      } finally {
        // 用户提问只记一轮。审批续跑、沙盒修复和中断前已返回的消耗只记用量。
        if (auth.user.role !== 'demo' && (chatTurn || requestTokens > 0)) {
          await recordUsageEvent({
            workspaceUserId: auth.user.workspaceUserId,
            actorUserId: auth.user.id,
            eventType: chatTurn ? 'chat_turn' : 'model_tokens',
            eventKey: resolvedModel.modelName || resolvedModel.id,
            valueNum: requestTokens,
          });
        }
        if (!streamClosed) {
          streamClosed = true;
          try {
            controller.close();
          } catch {
            // 客户端已主动断开连接
          }
        }
      }
    },
    cancel() {
      // 停止 SSE 写入，已发生的模型用量仍由 finally 汇总。
      streamClosed = true;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
