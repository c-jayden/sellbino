import { NextRequest, NextResponse } from 'next/server';
import { generateText } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';
import { requireAuth } from '@/lib/auth/session';
import { resolveModelForExecution } from '@/lib/db/models-db';
import { recordUsageEvent } from '@/lib/db/usage-db';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/harness/protocol';
import {
  buildCompactionTranscript,
  estimateMessageTokens,
  estimateTextTokens,
  SEMANTIC_COMPACTION_PROMPT,
} from '@/lib/harness/engine/context-manager';

const compactRequest = z.object({
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string(),
    isCompactionBoundary: z.boolean().optional(),
    interrupted: z.boolean().optional(),
    isError: z.boolean().optional(),
  })).min(1),
  config: z.object({ modelId: z.string().optional() }).optional(),
});

/**
 * POST /api/harness/compact
 * 语义级上下文压缩端点（模型 API Key 由服务端按登录用户与 modelId 解析，前端不传明文密钥）
 */
export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const parsed = compactRequest.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: '无效的会话记录' }, { status: 400 });
    }
    const body = parsed.data;
    const transcript = buildCompactionTranscript(body.messages);
    if (!transcript.length) {
      return NextResponse.json({ ok: false, error: '会话没有可压缩的文本' }, { status: 422 });
    }

    const resolvedModel = await resolveModelForExecution(
      auth.user.workspaceUserId,
      auth.user.role,
      body.config?.modelId
    );

    if (auth.user.role !== 'demo' && (
      (body.config?.modelId && body.config.modelId !== resolvedModel.id) ||
      (resolvedModel.mode === 'llm' && (!resolvedModel.apiKey.trim() || !resolvedModel.modelName.trim()))
    )) {
      return NextResponse.json({ ok: false, error: '所选模型不可用，已保留原会话。' }, { status: 422 });
    }

    // 真实 LLM 模式：由服务端解析出的用户专属模型执行语义提炼
    if (resolvedModel.mode === 'llm' && resolvedModel.apiKey) {
      const prompt = JSON.stringify(transcript);
      const inputTokens = estimateMessageTokens([
        { role: 'system', content: SEMANTIC_COMPACTION_PROMPT },
        { role: 'user', content: prompt },
      ]);
      const limit = Math.min(resolvedModel.contextWindow ?? DEFAULT_CONTEXT_WINDOW, resolvedModel.tokenBudget);
      const maxOutputTokens = Math.min(1500, Math.floor(limit - inputTokens));
      if (maxOutputTokens <= 0) {
        return NextResponse.json({
          ok: false, error: '压缩请求超出模型窗口或单轮预算，已保留原会话。', usageTokens: 0,
        }, { status: 422 });
      }
      const openai = createOpenAI({
        apiKey: resolvedModel.apiKey,
        baseURL: resolvedModel.baseUrl || undefined,
      });
      const res = await generateText({
        model: openai(resolvedModel.modelName),
        system: SEMANTIC_COMPACTION_PROMPT,
        prompt,
        abortSignal: req.signal,
        maxOutputTokens,
      });
      // 摘要长度影响下次上下文，实际请求用量另计；截断的结果也可能已产生开销。
      const summary = res.text.trim();
      const compactedTokens = estimateTextTokens(summary);
      const usageTokens = res.usage.totalTokens ??
        (res.usage.inputTokens ?? inputTokens) + (res.usage.outputTokens ?? compactedTokens);
      if (usageTokens > 0) {
        await recordUsageEvent({
          workspaceUserId: auth.user.workspaceUserId,
          actorUserId: auth.user.id,
          eventType: 'model_tokens',
          eventKey: resolvedModel.modelName || resolvedModel.id,
          valueNum: usageTokens,
        });
      }
      if (!summary || res.finishReason !== 'stop') {
        return NextResponse.json({ ok: false, error: '未生成完整摘要，已保留原会话', usageTokens }, { status: 502 });
      }
      return NextResponse.json({ ok: true, summary, compactedTokens, usageTokens });
    }

    // Demo 模式兜底压缩
    const recent = transcript.slice(-6);
    if (transcript[0].role === 'previous_summary' && transcript.length > recent.length) {
      recent.unshift(transcript[0]);
    }
    const fallback = recent
      .map((m) => m.role === 'previous_summary'
        ? m.content
        : `- [${m.role}]: ${m.content.replace(/\s+/g, ' ').slice(0, 100)}`)
      .join('\n');

    const summary = `早期会话核心摘要：\n${fallback}`;
    return NextResponse.json({ ok: true, summary, compactedTokens: estimateTextTokens(summary), usageTokens: 0 });
  } catch {
    return NextResponse.json(
      { ok: false, error: '上下文压缩失败，已保留原会话' },
      { status: 500 }
    );
  }
}
