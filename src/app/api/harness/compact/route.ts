import { NextRequest, NextResponse } from 'next/server';
import { generateText } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { requireAuth } from '@/lib/auth/session';
import { resolveModelForExecution } from '@/lib/db/models-db';
import { HarnessMessage } from '@/lib/harness/protocol';

/**
 * POST /api/harness/compact
 * 语义级上下文压缩端点（模型 API Key 由服务端按登录用户与 modelId 解析，前端不传明文密钥）
 */
export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = (await req.json()) as {
      messages: HarnessMessage[];
      config?: { modelId?: string };
    };

    const transcript = (body.messages ?? [])
      .filter((m) => !m.isCompactionBoundary && m.content.trim().length > 0)
      .map((m) => `[${m.role}]: ${m.content.slice(0, 600)}`)
      .join('\n\n');

    if (!transcript) {
      return NextResponse.json({ ok: true, summary: '早期会话无有效文本记录。', compactedTokens: 120 });
    }

    const resolvedModel = await resolveModelForExecution(
      auth.user.workspaceUserId,
      auth.user.role,
      body.config?.modelId
    );

    // 真实 LLM 模式：由服务端解析出的用户专属模型执行语义提炼
    if (resolvedModel.mode === 'llm' && resolvedModel.apiKey) {
      const openai = createOpenAI({
        apiKey: resolvedModel.apiKey,
        baseURL: resolvedModel.baseUrl || undefined,
      });
      const res = await generateText({
        model: openai(resolvedModel.modelName || 'gpt-6.1-terra'),
        system:
          '你是 Agent Harness 上下文压缩器。请将以下历史对话提炼为极度精简的结构化上下文锚点（300字以内），必须保留所有精确 SKU、ASIN、广告活动 ID、关键数据结论、已审批或已执行的动作以及未完成事项；剔除寒暄与冗余过程。',
        prompt: transcript,
      });
      return NextResponse.json({
        ok: true,
        summary: res.text.trim(),
        compactedTokens: res.usage?.outputTokens ?? Math.max(200, Math.round(res.text.length * 0.8)),
      });
    }

    // Demo 模式兜底压缩
    const fallback = (body.messages ?? [])
      .filter((m) => !m.isCompactionBoundary && m.content.trim().length > 0)
      .slice(-6)
      .map((m) => `- [${m.role}]: ${m.content.replace(/\s+/g, ' ').slice(0, 100)}`)
      .join('\n');

    return NextResponse.json({
      ok: true,
      summary: `早期会话核心摘要：\n${fallback}`,
      compactedTokens: 280,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
