export type WebhookChannelType = 'wecom' | 'feishu' | 'dingtalk';

export interface PatrolRulesConfig {
  /** FBA 可售天数低于该值触发断货预警（默认 14 天） */
  minDaysOfSupply: number;
  /** 单品广告 ACOS 超过该百分比触发高耗预警（默认 35%） */
  maxAcosPercent: number;
  /** 单品广告 ROAS 低于该倍数触发低效预警（默认 2.0x） */
  minRoas: number;
  /** 30 天搜索词花费达到该金额且 0 转化触发烧钱词预警（默认 $15） */
  minWastedTermSpend: number;
  /** 样本量守门：单品 30 天广告花费低于该值时不触发 ACOS/ROAS 报警，避免小样本误报（默认 $50） */
  minAdSpendForAlert: number;
  /** 科学否词点击门槛：烧钱 0 出单词需至少达到该点击次数才触发预警（默认 15 次） */
  minClicksForNegative: number;
}

export interface StoredPatrolConfig {
  enabled: boolean;
  /** 每日定时巡检时间（Asia/Shanghai，格式 HH:mm，如 09:00） */
  scheduleTime: string;
  /** 巡检使用的模型 ID（留空则优先使用用户的默认/首个 LLM 模型，否则回退 Demo 引擎） */
  modelId: string;
  /** 对外访问地址，用于推送消息中拼接直达会话链接（如 https://your-domain.com） */
  appBaseUrl: string;
  webhookChannel: WebhookChannelType;
  webhookUrl: string;
  /** 飞书/钉钉加签密钥（可选） */
  webhookSecret: string;
  rules: PatrolRulesConfig;
  lastRunAt: number | null;
  /** 上次定时巡检已执行的日期（Asia/Shanghai YYYY-MM-DD，防止同一天重复推送） */
  lastRunDate: string | null;
  updatedAt: number;
}

export interface MaskedPatrolConfig {
  enabled: boolean;
  scheduleTime: string;
  modelId: string;
  appBaseUrl: string;
  webhookChannel: WebhookChannelType;
  hasWebhookUrl: boolean;
  webhookUrlPreview: string;
  hasWebhookSecret: boolean;
  rules: PatrolRulesConfig;
  lastRunAt: number | null;
  lastRunDate: string | null;
  updatedAt: number;
}

export type PatrolAnomalyCategory =
  | 'inventory'
  | 'acos'
  | 'roas'
  | 'wasted_search_term';

export interface PatrolAnomaly {
  id: string;
  severity: 'critical' | 'warning';
  category: PatrolAnomalyCategory;
  title: string;
  detail: string;
  sku?: string;
  campaignId?: string;
  metricValue: string;
  thresholdValue: string;
}

export interface PatrolScanResult {
  connectorMode: 'mock' | 'live';
  skuCount: number;
  coverageNotes: string[];
  anomalies: PatrolAnomaly[];
  scannedAt: number;
}

export interface PatrolRunRecord {
  id: string;
  userId: string;
  trigger: 'cron' | 'manual';
  status: 'healthy' | 'incomplete' | 'anomalies_found' | 'error';
  anomalyCount: number;
  sessionId: string | null;
  webhookSent: boolean;
  webhookError: string | null;
  summary: string;
  createdAt: number;
}
