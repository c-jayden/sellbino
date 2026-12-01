import type { ModelMessage } from 'ai';
import type { HarnessMessage, HarnessRequestPayload } from '../protocol';
import { compactToolResultForLlm } from './tool-compactors';
import type { EmitFn } from './types';

/**
 * 当用户在前一轮尚未结束时触发中途引导（Steering），将未完成原请求与新引导合并为结构化提示，
 * 显式约束模型区分“并列追加 / 细化纠偏 / 明确取消”，防止静默丢失用户原始诉求。
 */
function buildSteerMergedPrompt(
  unfinishedPrompts: string[],
  directive: string,
  hasCachedToolsFromInterruptedTurn: boolean
): string {
  const unfinishedList = unfinishedPrompts
    .map((item, idx) => `${idx + 1}. ${item}`)
    .join('\n');

  const cacheNote = hasCachedToolsFromInterruptedTurn
    ? '\n- 复用说明：上一轮已拉取完成的工具结果缓存已保留在上方历史中，请直接复用，无需重复调用同一只读工具。'
    : '';

  return [
    '[中途引导指令 · 请先判断意图关系再执行]',
    '用户在前一轮尚未输出最终结论时发送了新指令：',
    `- 未完成的原请求：\n${unfinishedList}`,
    `- 中途新发出的引导指令：${directive}${cacheNote}`,
    '',
    '请先判断「新引导指令」与「未完成的原请求」的意图关系，并严格按以下规则执行：',
    '1. 【两个独立问题 / 并列追加】：若新指令是额外要查的另一件事，请同时处理「未完成的原请求」与「新引导指令」（可在单步内并行调用所需的多个只读工具），最终回答分节完整覆盖全部问题，严禁静默遗漏原请求。',
    '2. 【基于原请求的补充 / 细化 / 纠偏】：若新指令是对原请求的限定条件、追问维度或口径修正，请将两者融合成一条完整意图后执行。',
    '3. 【明确取消 / 改查】：仅当新指令包含明确的放弃表达（如“算了 / 不用查了 / 别管上一个 / 改查”）时，才放弃原请求、仅执行新指令。',
  ].join('\n');
}

/**
 * 渐进式上下文治理管道（Pipeline Pattern）：
 * - Level 1（无损优先）：仅对最近 2 条历史消息保留完整工具结果缓存，更早轮次的工具输出折叠为极短占位符，
 *   完整保留用户与 AI 原始对话，零语义改写；
 * - Level 2（兜底压缩）：折叠工具后纯文本历史仍超 10 条且超 12000 字符时，浓缩极早期消息并保留最近 6 条原文。
 */
export function buildLlmContextMessages(params: {
  history: HarnessMessage[];
  prompt?: string;
  steerContext?: HarnessRequestPayload['steerContext'];
  resumedMessages?: ModelMessage[];
  emit: EmitFn;
}): ModelMessage[] {
  const { history, prompt, steerContext, resumedMessages, emit } = params;
  if (resumedMessages) {
    return [...resumedMessages];
  }

  const historyList = history.filter((m) => m.role === 'user' || m.role === 'assistant');
  let foldedToolCount = 0;

  const historyMessages: Array<{ role: 'user' | 'assistant'; content: string }> = historyList
    .map((m, idx) => {
      const isRecentTurn = idx >= historyList.length - 2;
      const completedTools = (m.toolCalls ?? []).filter(
        (tc) => tc.status === 'completed' && tc.result !== undefined
      );

      const toolMemo = completedTools
        .map((tc) => {
          if (isRecentTurn) {
            return `[近期工具 ${tc.toolName} 结果缓存]: ${compactToolResultForLlm(tc.toolName, tc.result)}`;
          }
          foldedToolCount += 1;
          return `[已折叠早期工具输出: ${tc.toolName} (已执行完成，原文保留下方结论)]`;
        })
        .join('\n');

      const combined = [toolMemo, m.content].filter(Boolean).join('\n\n').trim();
      return { role: m.role as 'user' | 'assistant', content: combined };
    })
    .filter((m) => m.content.length > 0);

  const unfinishedPrompts = (steerContext?.unfinishedPrompts ?? [])
    .map((p) => p.trim())
    .filter(Boolean);

  let effectivePrompt = prompt;
  if (prompt && unfinishedPrompts.length > 0) {
    const lastHist = historyMessages[historyMessages.length - 1];
    const hasCachedToolsFromInterruptedTurn =
      lastHist?.role === 'assistant' && lastHist.content.includes('[近期工具 ');

    // 若尾部是尚未得到任何工具或文本回复的连续 user 消息，弹出它们避免与合并引导指令重复形成连续 user
    if (!hasCachedToolsFromInterruptedTurn) {
      while (
        historyMessages.length > 0 &&
        historyMessages[historyMessages.length - 1].role === 'user'
      ) {
        historyMessages.pop();
      }
    }

    effectivePrompt = buildSteerMergedPrompt(
      unfinishedPrompts,
      prompt,
      hasCachedToolsFromInterruptedTurn
    );
  }

  // 合并相邻同 role 的纯文本消息，确保严格符合 user / assistant 交替协议
  const rawHistoryMessages: ModelMessage[] = [];
  const appendMerged = (role: 'user' | 'assistant', content: string) => {
    const prev = rawHistoryMessages[rawHistoryMessages.length - 1];
    if (prev && prev.role === role && typeof prev.content === 'string') {
      prev.content = `${prev.content}\n\n${content}`;
      return;
    }
    rawHistoryMessages.push({ role, content });
  };

  for (const m of historyMessages) {
    appendMerged(m.role, m.content);
  }
  if (effectivePrompt) {
    appendMerged('user', effectivePrompt);
  }

  if (foldedToolCount > 0) {
    emit({
      type: 'thought',
      stepIndex: 0,
      title: `Level 1 上下文剪枝（折叠 ${foldedToolCount} 条早期工具输出）`,
      content: '优先折叠早期轮次的冗余工具载荷，完整保留所有用户与 AI 原始对话，零语义改写。',
    });
  }

  if (rawHistoryMessages.length <= 10) {
    return rawHistoryMessages;
  }

  const totalChars = rawHistoryMessages.reduce(
    (sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 500),
    0
  );
  if (totalChars <= 12000) {
    return rawHistoryMessages;
  }

  const older = rawHistoryMessages.slice(0, -6);
  const recent = rawHistoryMessages.slice(-6);
  const compactedSummary = older
    .map((m, i) => {
      const text =
        typeof m.content === 'string'
          ? m.content.replace(/\s+/g, ' ').slice(0, 180)
          : '[结构化消息]';
      return `${i + 1}. [${m.role}]: ${text}`;
    })
    .join('\n');

  emit({
    type: 'thought',
    stepIndex: 0,
    title: `Level 2 兜底摘要压缩（压缩极早期 ${older.length} 条消息）`,
    content: `折叠工具后仍达 ${totalChars} 字符，已将极早期对话浓缩并保留最近 6 条完整原文。`,
  });

  return [
    {
      role: 'assistant',
      content: `[Level 2 兜底摘要（仅压缩极早期 ${older.length} 条消息）]\n${compactedSummary}`,
    },
    ...recent,
  ];
}
