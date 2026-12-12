import type { DecisionExecutionMode } from '@/lib/db/decision-outcomes-db';

const CONFIRMED_LIVE_STATUSES = new Set([
  'APPLIED_TO_AMAZON_ADS',
  'PARTIALLY_APPLIED',
  'PATCHED_TO_SP_API',
  'ACCEPTED_BY_SP_API',
]);

const NOT_APPLIED_STATUSES = new Set([
  'NO_ELIGIBLE_AD_GROUPS',
  'NO_CHANGES_APPLIED',
  'FAILED_UPSTREAM',
  'REJECTED_BY_SP_API',
]);

export interface ExecutionClassification {
  executionMode: DecisionExecutionMode;
  executionStatus: string;
  isDryRun: boolean;
  isNotApplied: boolean;
  isApplied: boolean;
  isUnverified: boolean;
  summaryPrefix: string;
}

/** 严格依据底层写回执分类：区分 演练 / 未执行(空目标或上游拒绝) / 已实际提交(含部分提交与异步受理) / 状态待确认 */
export function classifyToolExecutionResult(
  _toolName: string,
  result: unknown
): ExecutionClassification {
  const obj =
    result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
  const rawStatus = typeof obj?.status === 'string' ? obj.status.trim() : '';
  const connectorMode = typeof obj?.connectorMode === 'string' ? obj.connectorMode.trim() : '';
  const note = typeof obj?.note === 'string' ? obj.note.trim() : '';

  if (obj?.dryRun === true || rawStatus === 'DRY_RUN_VALIDATED' || connectorMode === 'mock') {
    return {
      executionMode: 'dry_run',
      executionStatus: 'DRY_RUN_VALIDATED',
      isDryRun: true,
      isNotApplied: false,
      isApplied: false,
      isUnverified: false,
      summaryPrefix: '已批准，仅演练（未写入亚马逊）',
    };
  }

  if (NOT_APPLIED_STATUSES.has(rawStatus) || (obj?.applied === false && rawStatus !== 'STATUS_UNVERIFIED')) {
    return {
      executionMode: 'not_applied',
      executionStatus: rawStatus || 'NO_CHANGES_APPLIED',
      isDryRun: false,
      isNotApplied: true,
      isApplied: false,
      isUnverified: false,
      summaryPrefix:
        rawStatus === 'NO_ELIGIBLE_AD_GROUPS'
          ? '已批准，未执行（没有可更新的启用广告组）'
          : rawStatus === 'FAILED_UPSTREAM' || rawStatus === 'REJECTED_BY_SP_API'
            ? note
              ? `已批准，上游拒绝/未生效（${note}）`
              : '已批准，上游拒绝/未生效'
            : note
              ? `已批准，未执行（${note}）`
              : '已批准，未执行（未发出写请求）',
    };
  }

  if (obj?.dryRun === false && obj?.applied !== false && CONFIRMED_LIVE_STATUSES.has(rawStatus)) {
    const summaryPrefix =
      rawStatus === 'PARTIALLY_APPLIED'
        ? note
          ? `已部分提交（${note}）`
          : '已部分提交（存在失败或跳过的目标，请核对回执）'
        : rawStatus === 'ACCEPTED_BY_SP_API'
          ? '已提交 SP-API 受理（异步生效中）'
          : '已实际提交';
    return {
      executionMode: 'applied',
      executionStatus: rawStatus,
      isDryRun: false,
      isNotApplied: false,
      isApplied: true,
      isUnverified: false,
      summaryPrefix,
    };
  }

  return {
    executionMode: 'unverified',
    executionStatus: rawStatus || 'STATUS_UNVERIFIED',
    isDryRun: false,
    isNotApplied: false,
    isApplied: false,
    isUnverified: true,
    summaryPrefix: '已批准，状态待确认（缺少明确提交凭据）',
  };
}
