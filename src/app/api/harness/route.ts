import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, runWithRequestUser } from '@/lib/auth/session';
import { resolveModelForExecution } from '@/lib/db/models-db';
import { recordUsageEvent } from '@/lib/db/usage-db';
import { runAgentHarness } from '@/lib/harness/engine';
import { HarnessRequestPayload, HarnessStreamEvent } from '@/lib/harness/protocol';

/**
 * POST /api/harness
 * 通过 Server-Sent Events (SSE) 将 Agent Harness 的全生命周期结构化事件实时推送至前端。
 *
 * 安全设计：
 * 1. 强校验登录态（未登录 401）。
 * 2. 模型配置与 API Key 仅由服务端按 (user.id, modelId) 从 SQLite 解析，绝不信任前端传入的密钥。
 * 3. 演示账号（role === 'demo'）强制锁定内置 Demo 引擎 + Mock 数据源。
 * 4. 通过 AsyncLocalStorage 绑定当前请求用户，确保深层工具调用严格按 user_id 隔离店铺凭证。
 */
export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  const rawPayload = (await req.json()) as HarnessRequestPayload;

  // 服务端硬权限校验：仅查看权限的子账号严禁批准任何高危写操作
  const hasApprovedWrite = Boolean(
    rawPayload.approvalBatch?.decisions?.some((d) => d.approved)
  );
  if (hasApprovedWrite && !auth.user.canApproveActions) {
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

  const payload: HarnessRequestPayload = {
    ...rawPayload,
    config: {
      modelId: resolvedModel.id,
      mode: resolvedModel.mode === 'llm' && resolvedModel.apiKey ? 'llm' : 'demo',
      maxSteps: resolvedModel.maxSteps,
      tokenBudget: resolvedModel.tokenBudget,
      apiKey: resolvedModel.apiKey,
      baseUrl: resolvedModel.baseUrl,
      model: resolvedModel.modelName,
    },
  };

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let completedTokens: number | null = null;
      let streamClosed = false;
      const emit = (event: HarnessStreamEvent) => {
        if (streamClosed || req.signal.aborted) return;
        if (event.type === 'run_completed') {
          completedTokens = event.totalTokens ?? 0;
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
        if (completedTokens !== null && auth.user.role !== 'demo') {
          await recordUsageEvent({
            workspaceUserId: auth.user.workspaceUserId,
            actorUserId: auth.user.id,
            eventType: 'chat_turn',
            eventKey: resolvedModel.modelName || resolvedModel.id,
            valueNum: completedTokens,
          });
        }
      } catch (err) {
        if (!streamClosed && !req.signal.aborted) {
          emit({
            type: 'error',
            message: err instanceof Error ? err.message : '未知服务端错误',
          });
        }
      } finally {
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
      // 客户端中止流时静默清理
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
