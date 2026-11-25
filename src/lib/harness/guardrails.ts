/**
 * SellBino Agent Harness — 安全护栏与熔断器（Guardrails）
 *
 * 为什么需要 Guardrails？
 * 大模型具有不确定性，在自主 ReAct 循环中经常出现三大生产事故：
 * 1. 无限规划不收敛（超过 maxSteps）
 * 2. 重复调用同一个工具 + 相同参数陷入死循环（Loop Detection）
 * 3. 单次任务 Token 费用失控（Token Budget Exceeded）
 *
 * Harness 护栏在每次循环迭代前强制检查这三条红线，触发立即熔断并优雅降级。
 */

export interface GuardrailConfig {
  maxSteps: number;
  tokenBudget: number;
  maxRepeatedCalls?: number;
}

export interface GuardrailCheckResult {
  allowed: boolean;
  code?: 'MAX_STEPS' | 'LOOP_DETECTED' | 'TOKEN_BUDGET';
  reason?: string;
}

export class HarnessGuardrails {
  private readonly maxSteps: number;
  private readonly tokenBudget: number;
  private readonly maxRepeatedCalls: number;

  private currentStep = 0;
  private totalTokens = 0;
  private callSignatureCounts = new Map<string, number>();

  constructor(config: GuardrailConfig) {
    this.maxSteps = Math.max(1, Math.min(config.maxSteps, 15));
    this.tokenBudget = Math.max(500, config.tokenBudget);
    this.maxRepeatedCalls = config.maxRepeatedCalls ?? 2;
  }

  /** 进入新一轮推理循环前的步数与预算检查 */
  beforeStep(): GuardrailCheckResult {
    this.currentStep += 1;

    if (this.currentStep > this.maxSteps) {
      return {
        allowed: false,
        code: 'MAX_STEPS',
        reason: `触发最大步数熔断（已达上限 ${this.maxSteps} 步），已强制中止循环以防止任务发散。`,
      };
    }

    if (this.totalTokens >= this.tokenBudget) {
      return {
        allowed: false,
        code: 'TOKEN_BUDGET',
        reason: `触发 Token 预算熔断（已消耗 ${this.totalTokens} / 上限 ${this.tokenBudget} Tokens）。`,
      };
    }

    return { allowed: true };
  }

  /** 调用工具前的重复死循环检测（基于 toolName + 规范化 args 签名） */
  beforeToolCall(toolName: string, args: Record<string, unknown>): GuardrailCheckResult {
    const signature = `${toolName}:${JSON.stringify(args, Object.keys(args).sort())}`;
    const nextCount = (this.callSignatureCounts.get(signature) ?? 0) + 1;
    this.callSignatureCounts.set(signature, nextCount);

    if (nextCount > this.maxRepeatedCalls) {
      return {
        allowed: false,
        code: 'LOOP_DETECTED',
        reason: `检测到重复调用死循环：工具 "${toolName}" 使用相同参数已被连续调用 ${nextCount} 次，Harness 已自动熔断。`,
      };
    }

    return { allowed: true };
  }

  /** 累加 Token 消耗 */
  recordTokens(tokens: number): number {
    this.totalTokens += tokens;
    return this.totalTokens;
  }

  /** 判断当前单轮累计 Token 是否接近或达到预算阈值（默认 85%），用于触发运行中途自动上下文压缩 */
  isTokenBudgetNearFull(ratio = 0.85): boolean {
    return this.totalTokens >= Math.floor(this.tokenBudget * ratio);
  }

  /** 中途自动语义压缩完成后，将预算水位重置为压缩后的紧凑上下文估算值 */
  resetTokens(nextTokens: number): number {
    this.totalTokens = Math.max(0, Math.round(nextTokens));
    return this.totalTokens;
  }

  getStats() {
    return {
      currentStep: this.currentStep,
      totalTokens: this.totalTokens,
      maxSteps: this.maxSteps,
      tokenBudget: this.tokenBudget,
    };
  }
}
