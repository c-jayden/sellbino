import { ModelMessage } from 'ai';
import { HarnessMessage } from '../protocol';
import { compactToolResultForLlm } from './tool-compactors';
import { EmitFn } from './types';

/**
 * 渐进式上下文治理管道（Pipeline Pattern）：
 * - Level 1（无损优先）：仅对最近 2 条历史消息保留完整工具结果缓存，更早轮次的工具输出折叠为极短占位符，
 *   完整保留用户与 AI 原始对话，零语义改写；
 * - Level 2（兜底压缩）：折叠工具后纯文本历史仍超 10 条且超 12000 字符时，浓缩极早期消息并保留最近 6 条原文。
 */
export function buildLlmContextMessages(params: {
  history: HarnessMessage[];
  prompt?: string;
  resumedMessages?: ModelMessage[];
  emit: EmitFn;
}): ModelMessage[] {
  const { history, prompt, resumedMessages, emit } = params;
  if (resumedMessages) {
    return [...resumedMessages];
  }

  const historyList = history.filter((m) => m.role === 'user' || m.role === 'assistant');
  let foldedToolCount = 0;

  const rawHistoryMessages: ModelMessage[] = [
    ...historyList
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
      .filter((m) => m.content.length > 0),
    ...(prompt ? [{ role: 'user' as const, content: prompt }] : []),
  ];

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
