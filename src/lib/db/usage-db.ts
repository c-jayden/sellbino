import crypto from 'node:crypto';
import { getD1 } from './d1';
import { getWorkspaceFeedbackSummary, type WorkspaceFeedbackSummary } from './feedback-db';

/**
 * 本地隐私使用概览仓库（Cloudflare D1）
 * - 仅记录轻量事件类型与聚合数值，绝不存储对话原文、SKU、ASIN 或任何店铺明文。
 * - 数据 100% 留存在当前实例的私有 D1 数据库中，仅主账号可见。
 */

export type UsageEventType = 'chat_turn' | 'model_tokens' | 'tool_call' | 'approval_approved' | 'approval_rejected';
export type UsageRange = '7d' | '30d' | 'all';

export interface UsageFeatureRankItem {
  key: string;
  label: string;
  count: number;
}

export interface UsageMemberActivity {
  id: string;
  displayName: string;
  username: string;
  isOwner: boolean;
  activeDays: number;
  chatTurns: number;
  toolCalls: number;
  lastActiveAt: number | null;
}

export interface UsageOverviewData {
  range: UsageRange;
  activeDays: number;
  chatTurns: number;
  totalTokens: number;
  toolCallsCount: number;
  patrolRunsCount: number;
  patrolAnomalies: number;
  approvalsApproved: number;
  approvalsRejected: number;
  topFeatures: UsageFeatureRankItem[];
  members: UsageMemberActivity[];
  pilotFeedback?: WorkspaceFeedbackSummary;
}

const TOOL_LABELS: Record<string, string> = {
  diagnose_store_metrics: '店铺经营诊断',
  analyze_search_terms: '广告搜索词排查',
  check_inventory_risk: '断货风险预警',
  check_inbound_shipments: '在途货件追踪',
  list_ad_campaigns: '广告活动排查',
  list_campaign_product_ads: '广告商品映射',
  research_competitor_keywords: '竞品词根调研',
  search_knowledge: '知识库混合检索',
  mutate_ad_campaign: '广告调价 / 暂停',
  propose_listing_update: '原创 Listing 优化',
  render_custom_dashboard: '利润沙盒推演',
  rename_current_session: '会话智能命名',
};

function toShanghaiDayKey(ts: number): string {
  const d = new Date(ts + 8 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getSinceTimestamp(range: UsageRange): number {
  const now = Date.now();
  if (range === '7d') return now - 7 * 24 * 60 * 60 * 1000;
  if (range === '30d') return now - 30 * 24 * 60 * 60 * 1000;
  return 0;
}

/** 异步非阻塞记录一条使用事件（失败静默降级，绝不影响主流程） */
export async function recordUsageEvent(params: {
  workspaceUserId: string;
  actorUserId: string;
  eventType: UsageEventType;
  eventKey?: string;
  valueNum?: number;
}): Promise<void> {
  if (!params.workspaceUserId || !params.actorUserId) return;
  if (params.workspaceUserId === 'user-demo' || params.actorUserId === 'user-demo') return;
  try {
    const db = await getD1();
    await db
      .prepare(
        `INSERT INTO usage_events (id, workspace_user_id, actor_user_id, event_type, event_key, value_num, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        `ue-${crypto.randomUUID()}`,
        params.workspaceUserId,
        params.actorUserId,
        params.eventType,
        params.eventKey ?? '',
        Math.max(0, Math.round(params.valueNum ?? 1)),
        Date.now()
      )
      .run();
  } catch {
    // 若迁移尚未执行或瞬时异常，静默忽略，绝不阻断业务请求
  }
}

/** 查询主账号工作空间的本地使用概览（聚合主账号 + 全部子账号 + 主动巡检记录） */
export async function getWorkspaceUsageOverview(
  workspaceUserId: string,
  range: UsageRange = '30d'
): Promise<UsageOverviewData> {
  const db = await getD1();
  const since = getSinceTimestamp(range);

  // 1. 拉取工作空间内全部成员（主账号 + 子账号）
  const { results: userRows } = await db
    .prepare(
      `SELECT id, username, display_name, parent_user_id, last_login_at
       FROM users
       WHERE id = ? OR parent_user_id = ?
       ORDER BY CASE WHEN parent_user_id IS NULL THEN 0 ELSE 1 END, created_at ASC`
    )
    .bind(workspaceUserId, workspaceUserId)
    .all<{
      id: string;
      username: string;
      display_name: string;
      parent_user_id: string | null;
      last_login_at: number | null;
    }>();

  const memberMap = new Map<
    string,
    {
      id: string;
      displayName: string;
      username: string;
      isOwner: boolean;
      days: Set<string>;
      chatTurns: number;
      toolCalls: number;
      lastActiveAt: number | null;
    }
  >();

  for (const u of userRows ?? []) {
    memberMap.set(u.id, {
      id: u.id,
      displayName: u.display_name,
      username: u.username,
      isOwner: !u.parent_user_id,
      days: new Set<string>(),
      chatTurns: 0,
      toolCalls: 0,
      lastActiveAt: u.last_login_at ?? null,
    });
  }

  // 2. 拉取 usage_events（若表尚未迁移则优雅降级为空）
  let eventRows: Array<{
    actor_user_id: string;
    event_type: UsageEventType;
    event_key: string;
    value_num: number;
    created_at: number;
  }> = [];

  try {
    const res = await db
      .prepare(
        `SELECT actor_user_id, event_type, event_key, value_num, created_at
         FROM usage_events
         WHERE workspace_user_id = ? AND created_at >= ?
         ORDER BY created_at DESC
         LIMIT 5000`
      )
      .bind(workspaceUserId, since)
      .all<{
        actor_user_id: string;
        event_type: UsageEventType;
        event_key: string;
        value_num: number;
        created_at: number;
      }>();
    eventRows = res.results ?? [];
  } catch {
    eventRows = [];
  }

  // 3. 拉取主动巡检历史（patrol_runs）
  let patrolRunsCount = 0;
  let patrolAnomalies = 0;
  const workspaceDays = new Set<string>();

  try {
    const { results: patrolRows } = await db
      .prepare(
        `SELECT anomaly_count, created_at
         FROM patrol_runs
         WHERE user_id = ? AND created_at >= ?`
      )
      .bind(workspaceUserId, since)
      .all<{ anomaly_count: number; created_at: number }>();

    for (const p of patrolRows ?? []) {
      patrolRunsCount += 1;
      patrolAnomalies += Number(p.anomaly_count ?? 0);
      workspaceDays.add(toShanghaiDayKey(p.created_at));
    }
  } catch {
    // ignore
  }

  let chatTurns = 0;
  let totalTokens = 0;
  let toolCallsCount = 0;
  let approvalsApproved = 0;
  let approvalsRejected = 0;
  const featureCounts = new Map<string, number>();

  for (const ev of eventRows) {
    const dayKey = toShanghaiDayKey(ev.created_at);
    workspaceDays.add(dayKey);

    const member = memberMap.get(ev.actor_user_id);
    if (member) {
      member.days.add(dayKey);
      if (!member.lastActiveAt || ev.created_at > member.lastActiveAt) {
        member.lastActiveAt = ev.created_at;
      }
    }

    if (ev.event_type === 'chat_turn') {
      chatTurns += 1;
      totalTokens += Number(ev.value_num ?? 0);
      if (member) member.chatTurns += 1;
    } else if (ev.event_type === 'model_tokens') {
      // 旧 chat_turn 已含用量。审批续跑等仅增加 Token，不增加对话轮数。
      totalTokens += Number(ev.value_num ?? 0);
    } else if (ev.event_type === 'tool_call') {
      toolCallsCount += 1;
      if (member) member.toolCalls += 1;
      if (ev.event_key) {
        featureCounts.set(ev.event_key, (featureCounts.get(ev.event_key) ?? 0) + 1);
      }
    } else if (ev.event_type === 'approval_approved') {
      approvalsApproved += Math.max(1, Number(ev.value_num ?? 1));
    } else if (ev.event_type === 'approval_rejected') {
      approvalsRejected += Math.max(1, Number(ev.value_num ?? 1));
    }
  }

  const topFeatures: UsageFeatureRankItem[] = Array.from(featureCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([key, count]) => ({
      key,
      label: TOOL_LABELS[key] ?? key,
      count,
    }));

  const members: UsageMemberActivity[] = Array.from(memberMap.values()).map((m) => ({
    id: m.id,
    displayName: m.displayName,
    username: m.username,
    isOwner: m.isOwner,
    activeDays: m.days.size,
    chatTurns: m.chatTurns,
    toolCalls: m.toolCalls,
    lastActiveAt: m.lastActiveAt,
  }));

  const pilotFeedback = await getWorkspaceFeedbackSummary(workspaceUserId, since);

  return {
    range,
    activeDays: workspaceDays.size,
    chatTurns,
    totalTokens,
    toolCallsCount,
    patrolRunsCount,
    patrolAnomalies,
    approvalsApproved,
    approvalsRejected,
    topFeatures,
    members,
    pilotFeedback,
  };
}
