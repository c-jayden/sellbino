import type {
  DecisionExecutionMode,
  DecisionMetricSnapshot,
  DecisionOutcomeEvaluation,
  DecisionOutcomeStatus,
} from '@/lib/db/decision-outcomes-db';
import { AMAZON_OPERATIONS_PLAYBOOK } from '@/lib/harness/engine/amazon-playbook';
import type { PatrolAnomaly } from '@/lib/patrol/types';

/** 扩展版内置运营手册（按章节结构化切片入库，替代把大段长文本硬塞进 System Prompt） */
export const BUILTIN_PLAYBOOK_MARKDOWN = `# 亚马逊老运营实操知识手册

## 样本量守门与归因延迟规则
${AMAZON_OPERATIONS_PLAYBOOK.split('\n').slice(1, 2).join('\n')}
补充实操：若 7 日窗口 ACOS（acos7d）明显优于 30 日窗口（acos30d），说明近期调整已在起效，应继续观察 3~5 天，避免因旧数据拉高 30d 均值而重复降价。

## 商品生命周期分层打法（新品 / 成长 / 成熟 / 清仓）
${AMAZON_OPERATIONS_PLAYBOOK.split('\n').slice(2, 3).join('\n')}
- 新品推广期（launch）：核心目标是拿曝光、积攒出单权重与评论，可接受高于保本线的 ACOS，重点盯紧点击高且完全不相关的废词；严禁直接关停主推词广告。
- 成长爬坡期（growth）：关注全店 TACOS（广告费 / 全店总销售额）是否稳步下降，自然单占比抬升即可适度放量。
- 成熟利润期（mature）：严格锚定真实保本 ACOS（售价减去成本、FBA 费、头程、约 15% 佣金与退货损耗）和目标 ACOS。
- 尾货清仓期（clearance）：忽略断货报警，优先清库存避免长期仓储费。

## 高 ACOS 漏斗归因与温和调价原则
${AMAZON_OPERATIONS_PLAYBOOK.split('\n').slice(3, 5).join('\n')}
- 曝光低：检查竞价是否低于建议出价、预算是否过早花完或核心词未埋入标题前 80 字符。
- 点击率 CTR 偏低：优先看主图差异化、价格竞争力与评分星级，而非盲目加价。
- 转化率 CVR 偏低：检查五点卖点、A+、差评痛点及搜索词相关性，不要靠降竞价解决 Listing 转化问题。
- 温和调价：单次降竞价控制在 10%~20%，单次降幅严禁超过 25% 以免直接断流掉坑位。

## 广告搜索词否定分层（精准否定 vs 词组否定）
- 完全不相关词且 30 天点击 >= 15 次、0 出单：建议添加精准否定（Negative Exact）。
- 核心高相关大词即使暂时 0 出单或 ACOS 偏高：严禁直接否定！应改为拆出独立活动控预算、小幅降出价或优化 Listing 转化。
- 高转化长尾出单词（ACOS 低于目标线且出单 >= 2 单）：应反哺埋入 Listing 标题前 80 字符与五点开头，并考虑单独拉出精准匹配活动扩量。

## FBA 防断货控速与海运在途物流实操
${AMAZON_OPERATIONS_PLAYBOOK.split('\n').slice(5).join('\n')}
- 可售天数 10~21 天且在途海运来不及接上：优先小幅涨价（3%~8%）或温和降广告预算/竞价 15%~25% 控速保排名。
- 可售天数 < 5 天且确认短期无货可上架（非清仓期）：再评估暂停高消耗广告并提示权重损失风险。
- 已送达或接收中（DELIVERED / CHECKED_IN / RECEIVING）超过 7 天仍未转可售：检查货件差异或开 Case 催亚马逊上架。
`;

/** 将早检异常清单与诊断报告组装为可归档到知识库的 Markdown 文档（显式标明仅作历史建议，不代表已执行） */
export function buildPatrolReportDoc(params: {
  dateLabel: string;
  anomalies: PatrolAnomaly[];
  reportMarkdown: string;
}): { title: string; content: string; extraSkus: string[] } {
  const anomalySection =
    params.anomalies.length > 0
      ? `## 触发异常清单\n${params.anomalies
          .map((a) => `- [${a.severity}] ${a.title}：${a.detail}`)
          .join('\n')}`
      : '## 扫描状态\n全店未触发异常阈值。';

  const content = [
    `# 巡检早报诊断建议 · ${params.dateLabel}`,
    '- 记录性质：历史巡检诊断与建议（仅反映巡检当时的数据判断，不代表已执行变更，也不代表后续已验证有效）',
    '',
    anomalySection,
    '',
    '## AI 运营诊断结论',
    params.reportMarkdown.trim(),
  ].join('\n');

  const extraSkus = params.anomalies.map((a) => a.sku).filter((s): s is string => Boolean(s));
  return {
    title: `[巡检建议] 早检诊断 ${params.dateLabel}（${params.anomalies.length} 项异常）`,
    content,
    extraSkus,
  };
}

/** 将同对象基线或后窗指标快照格式化为可检索文本行；未匹配到单对象时仅附全店背景以免误归因 */
export function formatMetricSnapshotLines(snap: DecisionMetricSnapshot | null | undefined): string[] {
  if (!snap || (snap.metricScope !== 'sku' && snap.metricScope !== 'campaign')) {
    const lines = ['- 对象指标：未匹配到该对象的独立活动级或 SKU/ASIN 级可比报表'];
    if (snap?.storeContext) {
      const bg: string[] = [];
      if (snap.storeContext.spend7d !== undefined) bg.push(`全店7日花费 $${snap.storeContext.spend7d}`);
      if (snap.storeContext.sales7d !== undefined) bg.push(`全店7日广告销 $${snap.storeContext.sales7d}`);
      if (snap.storeContext.acos7d !== null && snap.storeContext.acos7d !== undefined) {
        bg.push(`全店7日 ACOS ${snap.storeContext.acos7d}%`);
      }
      if (bg.length > 0) {
        lines.push(`- 同期全店背景（仅供参考，不作为单对象效果结论）：${bg.join('，')}`);
      }
    }
    return lines;
  }
  const scopeLabel = snap.metricScope === 'campaign' ? '同广告活动口径' : '同 SKU/ASIN 口径';
  const parts: string[] = [];
  if (snap.spend7d !== undefined) parts.push(`7日花费 $${snap.spend7d}`);
  if (snap.sales7d !== undefined) parts.push(`7日广告销 $${snap.sales7d}`);
  if (snap.acos7d !== null && snap.acos7d !== undefined) parts.push(`7日 ACOS ${snap.acos7d}%`);
  if (snap.spend30d !== undefined) parts.push(`30日花费 $${snap.spend30d}`);
  if (snap.clicks30d !== undefined) parts.push(`30日点击 ${snap.clicks30d}`);
  if (snap.acos30d !== null && snap.acos30d !== undefined) parts.push(`30日 ACOS ${snap.acos30d}%`);
  if (snap.conversionRate !== undefined) parts.push(`30日转化率 ${snap.conversionRate}%`);
  if (snap.units30d !== undefined) parts.push(`30日销量 ${snap.units30d} 件`);
  if (snap.beforeBid !== undefined && snap.beforeBid > 0) parts.push(`原竞价 $${snap.beforeBid}`);
  if (snap.beforeDailyBudget !== undefined && snap.beforeDailyBudget > 0) {
    parts.push(`原日预算 $${snap.beforeDailyBudget}`);
  }
  const lines = [
    `- 口径与窗口：${scopeLabel}${snap.windowLabel ? `（${snap.windowLabel}）` : ''}`,
    `- 指标快照：${parts.join('，') || '无'}`,
  ];
  if (snap.reportStartDate && snap.reportEndDate) {
    lines.push(`- 报表覆盖日期：${snap.reportStartDate} ~ ${snap.reportEndDate}`);
  }
  return lines;
}

export function buildApprovalDecisionDoc(params: {
  decisionId?: string;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  executionMode?: DecisionExecutionMode;
  executionStatus?: string;
  baseline?: DecisionMetricSnapshot | null;
  outcomeStatus?: DecisionOutcomeStatus;
  outcome?: DecisionOutcomeEvaluation | null;
  outcomeSummary?: string;
  evalDueAt?: number | null;
  createdAt?: number;
}): { title: string; content: string; extraSkus: string[]; createdAt: number } {
  const createdTs = params.createdAt ?? Date.now();
  const dateStr = new Date(createdTs).toISOString().slice(0, 10);
  const resObj =
    params.result && typeof params.result === 'object'
      ? (params.result as Record<string, unknown>)
      : {};
  const rawStatus = typeof resObj.status === 'string' ? resObj.status : '';
  const connectorMode = typeof resObj.connectorMode === 'string' ? resObj.connectorMode : '';
  const executionMode: DecisionExecutionMode =
    params.executionMode ??
    (resObj.dryRun === true || rawStatus === 'DRY_RUN_VALIDATED' || connectorMode === 'mock'
      ? 'dry_run'
      : rawStatus === 'NO_ELIGIBLE_AD_GROUPS' ||
          rawStatus === 'NO_CHANGES_APPLIED' ||
          rawStatus === 'FAILED_UPSTREAM' ||
          rawStatus === 'REJECTED_BY_SP_API' ||
          (resObj.applied === false && rawStatus !== 'STATUS_UNVERIFIED')
        ? 'not_applied'
        : resObj.dryRun === false &&
            resObj.applied !== false &&
            (rawStatus === 'APPLIED_TO_AMAZON_ADS' ||
              rawStatus === 'PARTIALLY_APPLIED' ||
              rawStatus === 'PATCHED_TO_SP_API' ||
              rawStatus === 'ACCEPTED_BY_SP_API')
          ? 'applied'
          : 'unverified');
  const executionStatus =
    params.executionStatus ||
    rawStatus ||
    (executionMode === 'dry_run'
      ? 'DRY_RUN_VALIDATED'
      : executionMode === 'not_applied'
        ? 'NO_CHANGES_APPLIED'
        : executionMode === 'applied'
          ? 'APPLIED'
          : 'STATUS_UNVERIFIED');

  const skuHint =
    typeof params.args.sku === 'string'
      ? params.args.sku
      : typeof resObj.sku === 'string'
        ? resObj.sku
        : '';
  const asinHint =
    typeof resObj.asin === 'string'
      ? resObj.asin
      : typeof params.args.asin === 'string'
        ? params.args.asin
        : '';
  const campaignHint =
    typeof params.args.campaignName === 'string'
      ? params.args.campaignName
      : typeof params.args.campaignId === 'string'
        ? params.args.campaignId
        : typeof resObj.campaignId === 'string'
          ? resObj.campaignId
          : '';

  const label = [skuHint, asinHint, campaignHint].filter(Boolean).join(' / ') || params.toolName;
  const decisionId = params.decisionId || `dec-${params.callId}`;
  const extraSkus = [skuHint, asinHint].filter(Boolean);

  if (
    executionMode === 'dry_run' ||
    executionMode === 'not_applied' ||
    executionMode === 'unverified'
  ) {
    const isDry = executionMode === 'dry_run';
    const isNotApplied = executionMode === 'not_applied';
    const isUpstreamRejected =
      executionStatus === 'FAILED_UPSTREAM' || executionStatus === 'REJECTED_BY_SP_API';
    const heading = isDry
      ? `# HITL 审批演练记录（未写入亚马逊） · ${dateStr}`
      : isNotApplied
        ? isUpstreamRejected
          ? `# HITL 审批上游失败/拒绝记录（未生效） · ${dateStr}`
          : `# HITL 审批未执行记录（无可用目标） · ${dateStr}`
        : `# HITL 审批记录（状态待确认） · ${dateStr}`;
    const stateDesc = isDry
      ? `已批准，仅演练（${executionStatus}，未对亚马逊线上数据生效，不纳入后窗观察）`
      : isNotApplied
        ? isUpstreamRejected
          ? `已批准，上游拒绝/失败（${executionStatus}${
              params.outcomeSummary ? `：${params.outcomeSummary}` : ''
            }，未生效，不纳入后窗观察）`
          : `已批准，未执行（${executionStatus}${
              params.outcomeSummary ? `：${params.outcomeSummary}` : '，没有可更新的启用广告组，未发出写请求'
            }，不纳入后窗观察）`
        : `状态待确认（${executionStatus}，缺少明确线上提交凭据，暂不作为已生效变更观察）`;
    const titlePrefix = isDry
      ? '[演练未生效]'
      : isNotApplied
        ? isUpstreamRejected
          ? '[上游失败未生效]'
          : '[未执行]'
        : '[状态待确认]';

    const content = [
      heading,
      `- 决策 ID：${decisionId}`,
      `- 记录日期：${dateStr}`,
      `- 执行状态：${stateDesc}`,
      `- 写操作工具：${params.toolName}`,
      `- 关联对象：${label}`,
      `- 审批参数：${JSON.stringify(params.args)}`,
      `- 回执摘要：${JSON.stringify(params.result).slice(0, 500)}`,
    ].join('\n');

    return {
      title: `${titlePrefix} 审批记录 · ${label} (${dateStr})`,
      content,
      extraSkus,
      createdAt: createdTs,
    };
  }

  const outcomeStatus: DecisionOutcomeStatus = params.outcomeStatus ?? 'pending_observation';
  const titleTag =
    outcomeStatus === 'evaluated'
      ? '[已生效·后窗观察]'
      : outcomeStatus === 'uncomparable'
        ? '[已生效·无法比较]'
        : outcomeStatus === 'insufficient_sample'
          ? '[已生效·样本不足待观察]'
          : '[已生效·待观察]';
  const outcomeStateText =
    outcomeStatus === 'evaluated'
      ? '后窗自动观察（仅记录归因窗口后同对象指标变化，非严格因果结论，需结合同期操作与运营确认）'
      : outcomeStatus === 'uncomparable'
        ? '无法自动比较（缺少同对象前后可比基线或独立报表，请人工核实）'
        : outcomeStatus === 'insufficient_sample'
          ? '样本不足，仍待观察（请勿据此断言有效或无效）'
          : `待观察（预计 ${
              params.evalDueAt ? new Date(params.evalDueAt).toISOString().slice(0, 10) : '归因窗结束后'
            } 自动回填同期指标）`;
  const execStateLabel =
    executionStatus === 'PARTIALLY_APPLIED'
      ? `部分提交（PARTIALLY_APPLIED${
          typeof resObj.note === 'string' && resObj.note ? `：${resObj.note}` : ''
        }）`
      : executionStatus === 'ACCEPTED_BY_SP_API'
        ? '已提交 SP-API 受理（ACCEPTED_BY_SP_API，异步生效中）'
        : `已实际提交（${executionStatus}）`;

  const outcomeLines: string[] = [`- 复盘状态：${outcomeStateText}`];
  if (params.outcomeSummary) {
    outcomeLines.push(`- 后窗观察摘要：${params.outcomeSummary}`);
  }
  if (params.outcome?.postSnapshot) {
    outcomeLines.push('### 归因窗口后可比指标');
    outcomeLines.push(...formatMetricSnapshotLines(params.outcome.postSnapshot));
  }

  const content = [
    `# 真实变更决策与后窗观察 · ${dateStr}`,
    `- 决策 ID：${decisionId}`,
    `- 执行日期：${dateStr}`,
    `- 执行事实：${execStateLabel}`,
    `- 复盘状态：${outcomeStateText}`,
    ...(params.outcomeSummary ? [`- 后窗观察摘要：${params.outcomeSummary}`] : []),
    `- 写操作工具：${params.toolName}`,
    `- 关联对象：${label}`,
    `- 审批确认参数：${JSON.stringify(params.args)}`,
    '',
    '## 变更前基线快照',
    ...formatMetricSnapshotLines(params.baseline),
    '',
    '## 归因窗口后窗观察',
    ...outcomeLines,
  ].join('\n');

  return {
    title: `${titleTag} 决策变更记录 · ${label} (${dateStr})`,
    content,
    extraSkus,
    createdAt: createdTs,
  };
}
