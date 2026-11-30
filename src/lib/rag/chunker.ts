import { extractSkusAndAsins, tokenizeForFts } from './tokenizer';

/**
 * 结构化 Markdown 切片器（Heading-Aware Chunking + 重叠滑窗）
 *
 * 为什么不做死板的固定字数硬切？
 * 运营 SOP 和早检报告里，前置条件（如「新品期」「海运在途」）和结论（如「禁直接否大词」）通常在同一个标题/条目下。
 * 按 Markdown 标题层级与段落边界优先切分，并为超长段保留重叠上下文，能显著减少切片 Bad Case。
 */

export interface ChunkingOptions {
  maxChars?: number;
  overlapChars?: number;
}

export interface GeneratedChunk {
  chunkIndex: number;
  heading: string;
  content: string;
  ftsTokens: string;
  skus: string[];
}

interface SectionBlock {
  heading: string;
  body: string;
}

/** 按 Markdown H1~H4 标题栈切分文档，保留完整层级路径（如「新品期 / 预算策略」）作为语义上下文 */
function splitMarkdownSections(markdown: string, fallbackTitle: string): SectionBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const sections: SectionBlock[] = [];
  const headingStack: Array<{ level: number; text: string }> = [];
  let currentLines: string[] = [];

  const getCurrentHeading = () =>
    headingStack.length > 0 ? headingStack.map((h) => h.text).join(' / ') : fallbackTitle;

  const flush = () => {
    const body = currentLines.join('\n').trim();
    if (body) {
      sections.push({
        heading: getCurrentHeading(),
        body,
      });
    }
    currentLines = [];
  };

  for (const line of lines) {
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(line.trim());
    if (hMatch) {
      flush();
      const level = hMatch[1].length;
      const text = hMatch[2].replace(/[#*`]/g, '').trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text });
    } else {
      currentLines.push(line);
    }
  }
  flush();

  return sections;
}

/** 按段落/列表项贪心装箱，超长段落在句末标点处断开并携带 overlapChars 尾段重叠防语境断裂 */
function splitParagraphWithOverlap(text: string, maxChars: number, overlapChars: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  // 先按双换行或单行条目拆成语义单元，再贪心装箱并保留尾段重叠
  const units = trimmed
    .split(/\n{2,}|\n(?=(?:[-*•]|\d+\.|[A-Z]\.)\s)/)
    .map((u) => u.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let buffer = '';

  const pushOversizedUnit = (unit: string) => {
    let start = 0;
    while (start < unit.length) {
      let end = Math.min(unit.length, start + maxChars);
      if (end < unit.length) {
        // 优先在句号/分号/换行处断开，避免把完整数字或词腰斩
        const slice = unit.slice(start, end);
        const breakPos = Math.max(
          slice.lastIndexOf('。'),
          slice.lastIndexOf('；'),
          slice.lastIndexOf('\n'),
          slice.lastIndexOf('. ')
        );
        if (breakPos > maxChars * 0.5) {
          end = start + breakPos + 1;
        }
      }
      const piece = unit.slice(start, end).trim();
      if (piece) chunks.push(piece);
      if (end >= unit.length) break;
      start = Math.max(start + 1, end - overlapChars);
    }
  };

  for (const unit of units) {
    if (!buffer) {
      if (unit.length > maxChars) {
        pushOversizedUnit(unit);
      } else {
        buffer = unit;
      }
      continue;
    }

    if (buffer.length + 1 + unit.length <= maxChars) {
      buffer = `${buffer}\n${unit}`;
    } else {
      chunks.push(buffer);
      const tailOverlap = overlapChars > 0 ? buffer.slice(-overlapChars).trim() : '';
      if (unit.length > maxChars) {
        pushOversizedUnit(tailOverlap ? `${tailOverlap}\n${unit}` : unit);
        buffer = '';
      } else {
        buffer =
          tailOverlap && tailOverlap.length + 1 + unit.length <= maxChars
            ? `${tailOverlap}\n${unit}`
            : unit;
      }
    }
  }

  if (buffer) chunks.push(buffer);
  return chunks;
}

/** 将文档切分为可入库的知识切片，并为每片附加标题前缀、双语 FTS5 词元及关联 SKU/ASIN 索引 */
export function chunkDocument(
  title: string,
  content: string,
  options?: ChunkingOptions
): GeneratedChunk[] {
  const maxChars = options?.maxChars ?? 420;
  const overlapChars = options?.overlapChars ?? 60;
  const sections = splitMarkdownSections(content, title);

  const output: GeneratedChunk[] = [];
  let idx = 0;

  for (const sec of sections) {
    const pieces = splitParagraphWithOverlap(sec.body, maxChars, overlapChars);
    for (const piece of pieces) {
      const fullText = sec.heading && !piece.startsWith(sec.heading)
        ? `【${sec.heading}】\n${piece}`
        : piece;
      output.push({
        chunkIndex: idx++,
        heading: sec.heading || title,
        content: fullText,
        ftsTokens: tokenizeForFts(`${title} ${sec.heading} ${piece}`),
        skus: extractSkusAndAsins(`${title} ${sec.heading} ${piece}`),
      });
    }
  }

  return output;
}
