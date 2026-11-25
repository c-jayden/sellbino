import { generateText } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { HarnessGuardrails } from '../guardrails';
import { HarnessRequestPayload, SandboxArtifact, ToolCallRecord } from '../protocol';
import { executeToolViaGateway } from '../tools';
import { buildHealedSimulatorCode } from './demo-templates';
import { EmitFn, sleep } from './types';

/** 处理前端隔离沙盒上报的 Runtime Error -> 触发 Self-Healing 自动修复 */
export async function handleSandboxSelfHeal(
  payload: HarnessRequestPayload,
  guardrails: HarnessGuardrails,
  emit: EmitFn
) {
  const report = payload.sandboxErrorReport!;
  const check = guardrails.beforeStep();
  if (!check.allowed) {
    emit({ type: 'guardrail_triggered', code: check.code!, reason: check.reason! });
    return;
  }

  emit({
    type: 'thought',
    stepIndex: 1,
    title: '沙盒异常探针触发 Self-Healing',
    content: `捕获到浏览器沙盒运行时异常：${report.errorMessage}。正在定位根因并重写修复代码...`,
  });

  await sleep(400);

  let healedCode = buildHealedSimulatorCode();

  if (payload.config.mode === 'llm' && payload.config.apiKey) {
    try {
      const openai = createOpenAI({
        apiKey: payload.config.apiKey,
        baseURL: payload.config.baseUrl || undefined,
      });
      const res = await generateText({
        model: openai(payload.config.model || 'gpt-4o-mini'),
        prompt: `你在浏览器沙盒中运行如下 HTML 代码时抛出了运行时错误：\n错误堆栈：${report.errorMessage}\n\n原始代码：\n${report.code}\n\n请修复该错误并直接返回完整可运行的 HTML 文档（不要用 markdown 代码块包裹）。`,
      });
      if (res.text.includes('<html') || res.text.includes('<script')) {
        healedCode = res.text.replace(/^```html\s*/i, '').replace(/```$/, '').trim();
      }
      const used = res.usage?.totalTokens ?? 420;
      const total = guardrails.recordTokens(used);
      emit({ type: 'token_usage', tokens: used, totalTokens: total });
    } catch {
      // 真实模型异常时降级到内置修复代码
    }
  } else {
    const total = guardrails.recordTokens(380);
    emit({ type: 'token_usage', tokens: 380, totalTokens: total });
  }

  const callId = `heal-${Date.now()}`;
  const call: ToolCallRecord = {
    callId,
    toolName: 'render_custom_dashboard',
    riskLevel: 'safe_read',
    args: { title: 'SB-ERG-MOUSE-01 广告调价利润模拟器 (已自愈)' },
    status: 'pending',
    uiComponent: 'sandbox_artifact',
  };

  emit({ type: 'tool_start', stepIndex: 1, call });
  const { result, durationMs, uiComponent } = await executeToolViaGateway('render_custom_dashboard', {
    title: 'SB-ERG-MOUSE-01 广告调价利润模拟器 (已自愈)',
    code: healedCode,
  });
  emit({ type: 'tool_result', stepIndex: 1, callId, result, durationMs, uiComponent });

  const artifact: SandboxArtifact = {
    id: report.artifactId,
    title: 'SB-ERG-MOUSE-01 广告调价利润模拟器',
    code: healedCode,
    version: report.healAttempts + 1,
    lastError: null,
    healAttempts: report.healAttempts,
  };
  emit({ type: 'sandbox_artifact', artifact });

  const finalMessage = `✅ **沙盒 Self-Healing 自愈完成（第 ${report.healAttempts} 次自动修复）**\n\n- **拦截到的错误**：\`${report.errorMessage}\`\n- **修复动作**：已重写为可交互的 CPC 竞价 / CVR 利润推演模拟器，并在右侧隔离沙盒重新渲染成功。`;

  emit({ type: 'text_delta', delta: finalMessage });
  emit({ type: 'run_completed', finalMessage, totalTokens: guardrails.getStats().totalTokens });
}
