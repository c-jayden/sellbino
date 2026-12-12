import { NextRequest, NextResponse } from 'next/server';
import { requireApproverAuth, requireAuth, requireOwnerAuth } from '@/lib/auth/session';
import { getEffectiveAmazonSettings } from '@/lib/db/amazon-settings-db';
import type { UserRole } from '@/lib/db/auth-db';
import { resolveModelForExecution } from '@/lib/db/models-db';
import {
  deleteKnowledgeDocument,
  getKnowledgeStats,
  getMaskedRagConfig,
  listKnowledgeDocuments,
  updateRagConfig,
} from '@/lib/rag/kb-repo';
import {
  backfillWorkspaceEmbeddings,
  ensureWorkspaceKnowledgeSeeded,
  hybridSearchKnowledge,
  ingestManualDocumentToKb,
} from '@/lib/rag/service';
import { KbDocType } from '@/lib/rag/types';

/**
 * SellBino Agentic RAG 知识库管理与检索调试 API
 * - GET：查看知识库统计、文档列表与脱敏后的可选 Embedding/Rerank 覆盖配置
 * - POST：支持 action = search | ingest | backfill | save_config | sync_builtin
 * - DELETE：删除指定知识文档及其全部切片与 FTS5 索引
 */

async function resolveWorkspaceRagCreds(workspaceUserId: string, role: UserRole) {
  if (role === 'demo') return {};
  const model = await resolveModelForExecution(workspaceUserId, role);
  return {
    chatBaseUrl: model.baseUrl,
    chatApiKey: model.mode === 'llm' ? model.apiKey : undefined,
    chatModel: model.modelName,
  };
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  const workspaceUserId = auth.user.workspaceUserId;
  const docType = req.nextUrl.searchParams.get('docType') as KbDocType | null;

  try {
    const [stats, docs, config] = await Promise.all([
      getKnowledgeStats(workspaceUserId),
      listKnowledgeDocuments(workspaceUserId, docType || undefined),
      auth.user.isOwner ? getMaskedRagConfig(workspaceUserId) : Promise.resolve(null),
    ]);
    return NextResponse.json({ ok: true, stats, docs, config });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as Record<string, unknown>;
  const action = String(body.action || 'search');

  if (action === 'search') {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;
    const query = String(body.query || '').trim();
    if (!query) {
      return NextResponse.json({ ok: false, error: 'query 不能为空' }, { status: 400 });
    }
    const creds = await resolveWorkspaceRagCreds(auth.user.workspaceUserId, auth.user.role);
    const settings =
      auth.user.role !== 'demo'
        ? await getEffectiveAmazonSettings(auth.user.workspaceUserId, auth.user.role)
        : null;
    await ensureWorkspaceKnowledgeSeeded({
      userId: auth.user.workspaceUserId,
      customSop: settings?.customSop,
      creds,
    });
    const result = await hybridSearchKnowledge({
      userId: auth.user.workspaceUserId,
      query,
      docTypes: Array.isArray(body.docTypes) ? (body.docTypes as KbDocType[]) : undefined,
      skuFilter: typeof body.skuFilter === 'string' ? body.skuFilter : undefined,
      topK: typeof body.topK === 'number' ? body.topK : 5,
      creds,
    });
    return NextResponse.json({ ok: true, result });
  }

  if (action === 'save_config') {
    const auth = await requireOwnerAuth(req);
    if (auth.error) return auth.error;
    const saved = await updateRagConfig(auth.user.workspaceUserId, {
      embeddingBaseUrl:
        typeof body.embeddingBaseUrl === 'string' ? body.embeddingBaseUrl : undefined,
      embeddingApiKey: typeof body.embeddingApiKey === 'string' ? body.embeddingApiKey : undefined,
      embeddingModel: typeof body.embeddingModel === 'string' ? body.embeddingModel : undefined,
      embeddingDimensions:
        body.embeddingDimensions === null
          ? null
          : typeof body.embeddingDimensions === 'number'
            ? body.embeddingDimensions
            : undefined,
      rerankBaseUrl: typeof body.rerankBaseUrl === 'string' ? body.rerankBaseUrl : undefined,
      rerankApiKey: typeof body.rerankApiKey === 'string' ? body.rerankApiKey : undefined,
      rerankModel: typeof body.rerankModel === 'string' ? body.rerankModel : undefined,
      enableLlmRerank:
        typeof body.enableLlmRerank === 'boolean' ? body.enableLlmRerank : undefined,
      clearEmbeddingApiKey: Boolean(body.clearEmbeddingApiKey),
      clearRerankApiKey: Boolean(body.clearRerankApiKey),
    });
    return NextResponse.json({ ok: true, config: saved });
  }

  if (action === 'backfill') {
    const auth = await requireOwnerAuth(req);
    if (auth.error) return auth.error;
    const creds = await resolveWorkspaceRagCreds(auth.user.workspaceUserId, auth.user.role);
    const res = await backfillWorkspaceEmbeddings(auth.user.workspaceUserId, creds);
    return NextResponse.json({ ok: true, ...res });
  }

  if (action === 'sync_builtin') {
    const auth = await requireApproverAuth(req);
    if (auth.error) return auth.error;
    const creds = await resolveWorkspaceRagCreds(auth.user.workspaceUserId, auth.user.role);
    const settings = await getEffectiveAmazonSettings(auth.user.workspaceUserId, auth.user.role);
    await ensureWorkspaceKnowledgeSeeded({
      userId: auth.user.workspaceUserId,
      customSop: settings.customSop,
      creds,
    });
    const stats = await getKnowledgeStats(auth.user.workspaceUserId);
    return NextResponse.json({ ok: true, stats });
  }

  if (action === 'ingest') {
    const auth = await requireApproverAuth(req);
    if (auth.error) return auth.error;
    const title = String(body.title || '').trim();
    const content = String(body.content || '').trim();
    const docType = (['sop', 'playbook', 'patrol', 'approval'].includes(String(body.docType))
      ? String(body.docType)
      : 'sop') as KbDocType;

    if (!title || !content) {
      return NextResponse.json({ ok: false, error: '标题和正文不能为空' }, { status: 400 });
    }
    const creds = await resolveWorkspaceRagCreds(auth.user.workspaceUserId, auth.user.role);
    const sourceRef =
      typeof body.sourceRef === 'string' && body.sourceRef.trim()
        ? body.sourceRef.trim()
        : crypto.randomUUID();

    const res = await ingestManualDocumentToKb({
      userId: auth.user.workspaceUserId,
      docType,
      sourceRef,
      title,
      content,
      creds,
      forceReindex: true,
    });
    return NextResponse.json({ ok: true, ...res });
  }

  return NextResponse.json({ ok: false, error: `未知操作: ${action}` }, { status: 400 });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireApproverAuth(req);
  if (auth.error) return auth.error;
  const docId = req.nextUrl.searchParams.get('docId')?.trim();
  if (!docId) {
    return NextResponse.json({ ok: false, error: '缺少 docId' }, { status: 400 });
  }
  await deleteKnowledgeDocument(auth.user.workspaceUserId, docId);
  return NextResponse.json({ ok: true });
}
