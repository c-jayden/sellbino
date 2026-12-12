import type {
  DecisionExecutionMode,
  DecisionMetricSnapshot,
  DecisionOutcomeEvaluation,
  DecisionOutcomeStatus,
} from '@/lib/db/decision-outcomes-db';
import { AMAZON_OPERATIONS_PLAYBOOK } from '@/lib/harness/engine/amazon-playbook';
import { classifyToolExecutionResult } from '@/lib/outcomes/classifier';
import type { PatrolAnomaly } from '@/lib/patrol/types';

/** 直接引用主提示使用的准则，避免以固定行号截断、错配章节。 */
export const BUILTIN_PLAYBOOK_MARKDOWN = `# 亚马逊店铺运营参考

## 运营决策准则
${AMAZON_OPERATIONS_PLAYBOOK}

## 样本量与归因
若 7 日 ACOS（acos7d）低于 30 日 ACOS（acos30d），只能说明观察窗口的比率不同。先核对归因延迟、同一对象的变更时间、花费和订单样本，不能据此认定调价起效。

## 高 ACOS 漏斗排查
- 曝光低时核对预算消耗、竞价与标题关键词，缺数据的因素列为待查。
- CTR 偏低时比较主图、价格与评分；CVR 偏低时核对 Listing、差评和搜索词相关性。
- 高转化搜索词可作为标题和卖点的候选词，需核对相关性、商品事实和商标风险。

## FBA 在途与可售库存
货件预计送达、已送达、接收中和库存可售是不同状态。先核对货件明细、接收件数与可售库存，再判断是否存在断货缺口。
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
      : '## 扫描状态\n本次已检查的项目未触发预警，未覆盖的项目仍待核对。';

  const content = [
    `# 巡检早报诊断建议 · ${params.dateLabel}`,
    '- 记录性质：历史巡检诊断与建议（仅反映巡检当时的数据判断，不代表已执行变更，也不代表后续已验证有效）',
    '',
    anomalySection,
    '',
    '## 当次巡检结果',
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
  const classification = classifyToolExecutionResult(params.toolName, params.result);
  const executionMode = params.executionMode ?? classification.executionMode;
  const executionStatus = params.executionStatus ?? classification.executionStatus;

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
  const submission = executionStatus === 'PARTIALLY_APPLIED' ? '部分提交'
    : executionStatus === 'ACCEPTED_BY_SP_API' ? '已受理' : '已生效';
  const observation = outcomeStatus === 'evaluated' ? '后窗观察'
    : outcomeStatus === 'uncomparable' ? '无法比较'
      : outcomeStatus === 'insufficient_sample' ? '样本不足待观察' : '待观察';
  const titleTag = `[${submission}·${observation}]`;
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
        ? 'SP-API 已受理（ACCEPTED_BY_SP_API），前台是否生效需另行核实'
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
