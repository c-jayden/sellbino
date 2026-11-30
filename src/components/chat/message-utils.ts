import { HarnessMessage } from '@/lib/harness/protocol';

const PROMPT_HISTORY_STORAGE_PREFIX = 'sellbino_prompt_history_v1';
export const MAX_PROMPT_HISTORY = 50;

function promptHistoryKey(userId?: string): string {
  return userId ? `${PROMPT_HISTORY_STORAGE_PREFIX}_${userId}` : PROMPT_HISTORY_STORAGE_PREFIX;
}

/** 读取按用户隔离的全局历史提示词列表（供输入框上下方向键翻阅） */
export function loadGlobalPromptHistory(userId?: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(promptHistoryKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

/** 持久化用户历史提示词（截断保留最近 MAX_PROMPT_HISTORY 条） */
export function saveGlobalPromptHistory(list: string[], userId?: string) {
  try {
    window.localStorage.setItem(
      promptHistoryKey(userId),
      JSON.stringify(list.slice(0, MAX_PROMPT_HISTORY))
    );
  } catch {
    // ignore
  }
}

const SESSION_DRAFTS_STORAGE_PREFIX = 'sellbino_drafts_v1';
const MAX_SAVED_DRAFTS = 40;
export const NEW_SESSION_DRAFT_KEY = '__new__';

function sessionDraftsStorageKey(userId?: string): string {
  return userId ? `${SESSION_DRAFTS_STORAGE_PREFIX}_${userId}` : SESSION_DRAFTS_STORAGE_PREFIX;
}

function readDraftMap(userId?: string): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(sessionDraftsStorageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.length > 0) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

/** 写入按最近活跃排序的会话草稿映射，超出 MAX_SAVED_DRAFTS 时淘汰最旧条目 */
function writeDraftMap(map: Record<string, string>, userId?: string) {
  if (typeof window === 'undefined') return;
  try {
    const key = sessionDraftsStorageKey(userId);
    const entries = Object.entries(map).filter(([, v]) => v.length > 0);
    if (entries.length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    const trimmed = Object.fromEntries(entries.slice(-MAX_SAVED_DRAFTS));
    window.localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // ignore
  }
}

export function loadSessionDraft(
  userId: string | undefined,
  sessionId: string | null | undefined
): string {
  const slot = sessionId || NEW_SESSION_DRAFT_KEY;
  return readDraftMap(userId)[slot] ?? '';
}

export function saveSessionDraft(
  userId: string | undefined,
  sessionId: string | null | undefined,
  text: string
) {
  const slot = sessionId || NEW_SESSION_DRAFT_KEY;
  const map = readDraftMap(userId);
  if (!text) {
    if (!(slot in map)) return;
    delete map[slot];
  } else {
    // 重新插入到末尾，便于按最近活跃淘汰超出上限的旧草稿
    delete map[slot];
    map[slot] = text;
  }
  writeDraftMap(map, userId);
}

export function clearSessionDraft(
  userId: string | undefined,
  sessionId: string | null | undefined
) {
  saveSessionDraft(userId, sessionId, '');
}

const DEDUP_DASHBOARD_COMPONENTS = new Set([
  'metrics_dashboard',
  'inventory_alert',
  'inbound_shipments',
  'search_terms_analysis',
]);

/** 单条回复内对只读大盘类卡片做去重（优先保留无过滤的全量卡），彻底避免模型多步查询时卡片刷屏 */
export function dedupeToolCards(toolCalls: HarnessMessage['toolCalls']) {
  if (!toolCalls || toolCalls.length <= 1) return toolCalls ?? [];
  const chosenByUi = new Map<string, number>();

  toolCalls.forEach((call, idx) => {
    const ui = call.uiComponent;
    if (!ui || !DEDUP_DASHBOARD_COMPONENTS.has(ui)) return;
    const prevIdx = chosenByUi.get(ui);
    if (prevIdx === undefined) {
      chosenByUi.set(ui, idx);
      return;
    }
    const prevCall = toolCalls[prevIdx];
    const prevIsUnfiltered = Object.keys(prevCall.args ?? {}).length === 0;
    const currIsUnfiltered = Object.keys(call.args ?? {}).length === 0;
    if (currIsUnfiltered || !prevIsUnfiltered) {
      chosenByUi.set(ui, idx);
    }
  });

  return toolCalls.filter((call, idx) => {
    const ui = call.uiComponent;
    if (!ui || !DEDUP_DASHBOARD_COMPONENTS.has(ui)) return true;
    return chosenByUi.get(ui) === idx;
  });
}

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
}

/**
 * 彻底根治 CommonMark 中文/符号加粗失效的 Remark 插件（零外部依赖）：
 * - 正常被 CommonMark 解析的加粗早已成为 `strong` 节点，不会出现在 `text` 节点中；
 * - 凡是因中文字符紧贴 `$6,979.34`、全角标点、`*` 内侧空格等边界导致解析失败而残留的 `**...**`，
 *   都在 AST 层的普通 `text` 节点中被直接转换为标准 `strong` 节点；
 * - 代码块（code）与行内代码（inlineCode）不是 `text` 节点，天然 100% 免疫误伤，且不引入多余空格。
 */
export function remarkCjkStrong() {
  const SKIP_PARENT_TYPES = new Set(['code', 'inlineCode', 'strong', 'html']);
  const BOLD_RE = /\*\*([^*\n]+?)\*\*/g;

  const transformNode = (node: MdastNode) => {
    if (!node.children || SKIP_PARENT_TYPES.has(node.type)) return;

    const nextChildren: MdastNode[] = [];
    for (const child of node.children) {
      if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('**')) {
        const text = child.value;
        BOLD_RE.lastIndex = 0;
        let lastIdx = 0;
        let match: RegExpExecArray | null;
        let matched = false;

        while ((match = BOLD_RE.exec(text)) !== null) {
          const inner = match[1].trim();
          if (!inner) continue;
          matched = true;
          if (match.index > lastIdx) {
            nextChildren.push({ type: 'text', value: text.slice(lastIdx, match.index) });
          }
          nextChildren.push({
            type: 'strong',
            children: [{ type: 'text', value: inner }],
          });
          lastIdx = match.index + match[0].length;
        }

        if (matched) {
          if (lastIdx < text.length) {
            nextChildren.push({ type: 'text', value: text.slice(lastIdx) });
          }
          continue;
        }
      }

      transformNode(child);
      nextChildren.push(child);
    }

    node.children = nextChildren;
  };

  return (tree: MdastNode) => {
    transformNode(tree);
  };
}

/**
 * 预处理中文 Markdown（在送入 CommonMark 解析前消除 flanking 错配陷阱，配合 remarkCjkStrong 双保险）：
 * - 只按围栏代码块 ```...``` 拆分，严禁把单行内的 `inlineCode` 拆断（否则 `**`code`**` 会把左右 `**` 劈开导致整行错位！）
 * - 使用单次扫描正则：独立行内代码原样保留；成对 `**...**`（允许内部包含行内代码）先清理内侧多余空格，
 *   再按字符边界在必要位置补安全空格，让 CommonMark 100% 准确切分每一段加粗。
 */
export function normalizeCjkMarkdown(raw: string): string {
  const parts = raw.split(/(```[\s\S]*?```)/g);
  const WORD_CHAR = /[\u4e00-\u9fa5A-Za-z0-9]/;
  const NON_WORD_NON_SPACE = /[^\u4e00-\u9fa5A-Za-z0-9\s]/;
  const TOKEN_RE = /(`[^`\n]+`)|\*\*((?:[^*`\n]|`[^`\n]+`)+?)\*\*/g;

  return parts
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment;
      return segment.replace(
        TOKEN_RE,
        (full, inlineCode: string | undefined, rawInner: string | undefined, offset: number, str: string) => {
          if (inlineCode !== undefined) return inlineCode;
          const inner = (rawInner ?? '').trim();
          if (!inner) return full;

          const prevChar = offset > 0 ? str[offset - 1] : '';
          const nextChar = offset + full.length < str.length ? str[offset + full.length] : '';
          const firstInner = inner[0] ?? '';
          const lastInner = inner[inner.length - 1] ?? '';

          const needLeftSpace = Boolean(
            prevChar && WORD_CHAR.test(prevChar) && NON_WORD_NON_SPACE.test(firstInner)
          );
          const needRightSpace = Boolean(
            nextChar && WORD_CHAR.test(nextChar) && NON_WORD_NON_SPACE.test(lastInner)
          );

          return `${needLeftSpace ? ' ' : ''}**${inner}**${needRightSpace ? ' ' : ''}`;
        }
      );
    })
    .join('');
}

/**
 * 微信风格智能时间格式化：
 * - 今天：HH:mm
 * - 昨天：昨天 HH:mm
 * - 前天：前天 HH:mm
 * - 今年更早：M月D日 HH:mm
 * - 非今年：YYYY年M月D日 HH:mm
 */
export function formatMessageTime(ts?: number): string {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    const now = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    const hm = `${hh}:${mi}`;

    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000);

    if (diffDays === 0) return hm;
    if (diffDays === 1) return `昨天 ${hm}`;
    if (diffDays === 2) return `前天 ${hm}`;
    if (d.getFullYear() === now.getFullYear()) {
      return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
    }
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  } catch {
    return '';
  }
}

/** 两条相邻消息时间间隔阈值（5 分钟）：超过该间隔在中间插入居中时间分隔提示 */
export const TIME_DIVIDER_GAP_MS = 5 * 60 * 1000;

/** 将 Markdown 文本清洗为适合粘贴到微信/表格的整洁纯文字 */
export function stripMarkdownToPlainText(md: string): string {
  return md
    .replace(/```[\w-]*\n?([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*$/gm, '')
    .replace(/^\s*\|(.+)\|\s*$/gm, (_, row: string) =>
      row
        .split('|')
        .map((c) => c.trim())
        .join('  ')
    )
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
