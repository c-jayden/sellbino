/**
 * 中英双语 FTS5 索引分词器与电商实体（SKU / ASIN / 货件号）提取器
 *
 * 解决 Cloudflare D1 (SQLite) 原生 unicode61 分词器无法切分连续中文的痛点：
 * - 英文 / 数字 / SKU / ASIN / 货件编号（如 KRAFT-01、B09X8M2K1P、FBA18KQ92M、ACOS）保留完整精确词元与连字符拆分词元；
 * - 中文连续片段自动生成 2-gram 滑窗词元（如「海运入仓周期」→「海运 运入 入仓 仓周 周期」），零外部 C 扩展依赖即可精准召回。
 */

const CJK_RUN_RE = /[\u4e00-\u9fff]+/g;
const ASCII_CODE_RE = /[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*/g;

/** 中文高频停用双字词（仅在查询时降噪，减少无效 FTS 匹配） */
const CJK_QUERY_STOP_BIGRAMS = new Set([
  '什么',
  '怎么',
  '如何',
  '有没有',
  '是否',
  '可以',
  '应该',
  '一下',
  '一个',
  '我们',
  '你们',
  '这个',
  '那个',
  '哪些',
  '为什么',
  '怎样',
  '帮我',
  '请问',
  '看看',
  '查下',
  '查一',
  '最近',
]);

/** 常见电商英文停用词（过滤查询噪声，但保留 acos/tacos/roas/fba/sku/asin/cpc/ctr/cvr） */
const ASCII_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'are',
  'was',
  'were',
  'have',
  'has',
  'can',
  'how',
  'what',
  'why',
  'when',
]);

/** 将含连字符的 SKU/编号归一化为 FTS5 安全的单 token（保留下划线，unicode61 视为同一词元） */
function normalizeCodeToken(raw: string): string {
  return raw.toLowerCase().replace(/-/g, '_');
}

/** 生成用于写入 `kb_chunks_fts.fts_tokens` 的双语词元串 */
export function tokenizeForFts(text: string): string {
  if (!text) return '';
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (tok: string) => {
    const clean = tok.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    tokens.push(clean);
  };

  // 1. 提取英文词、SKU、ASIN、货件号、百分比数字
  const asciiMatches = text.match(ASCII_CODE_RE) ?? [];
  for (const raw of asciiMatches) {
    const lower = raw.toLowerCase();
    if (lower.length === 1 && !/^\d$/.test(lower)) continue;
    const normalized = normalizeCodeToken(lower);
    push(normalized);
    // 若包含连字符/下划线（如 KRAFT-01），同时拆出子段以便用户只输前缀也能命中
    if (raw.includes('-') || raw.includes('_')) {
      for (const part of lower.split(/[-_]+/)) {
        if (part.length >= 2) push(part);
      }
    }
  }

  // 2. 提取连续中文并生成 2-gram（单字直接保留，双字及以上滑窗）
  const cjkRuns = text.match(CJK_RUN_RE) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      push(run.slice(i, i + 2));
    }
  }

  return tokens.join(' ');
}

/**
 * 将用户自然语言查询转换为安全的 FTS5 MATCH 表达式
 * 策略：保留所有高价值精确编号（SKU/ASIN/术语）和去停用词后的中文 2-gram，以 OR 组合并由 BM25 自动按命中密度排序。
 */
export function buildFtsMatchQuery(query: string): {
  matchExpr: string;
  terms: string[];
  exactCodes: string[];
} {
  const exactCodes: string[] = [];
  const terms: string[] = [];
  const seen = new Set<string>();

  const addTerm = (t: string, isCode = false) => {
    const clean = t.replace(/["'*:^()]/g, '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    terms.push(clean);
    if (isCode) exactCodes.push(clean);
  };

  // 1. 精确英文/编号词元
  const asciiMatches = query.match(ASCII_CODE_RE) ?? [];
  for (const raw of asciiMatches) {
    const lower = raw.toLowerCase();
    if (ASCII_STOPWORDS.has(lower)) continue;
    if (lower.length < 2) continue;
    const normalized = normalizeCodeToken(lower);
    const looksLikeCode = /[-_]/.test(raw) || (/[a-z]/i.test(raw) && /\d/.test(raw));
    addTerm(normalized, looksLikeCode);
    if (raw.includes('-') || raw.includes('_')) {
      for (const part of lower.split(/[-_]+/)) {
        if (part.length >= 2 && !ASCII_STOPWORDS.has(part)) {
          addTerm(part, false);
        }
      }
    }
  }

  // 2. 中文 2-gram（过滤泛问句停用词）
  const cjkRuns = query.match(CJK_RUN_RE) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      addTerm(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      const bg = run.slice(i, i + 2);
      if (CJK_QUERY_STOP_BIGRAMS.has(bg)) continue;
      addTerm(bg);
    }
  }

  // 防止极端长问句触发 FTS5 表达式过长限制
  const capped = terms.slice(0, 28);
  const matchExpr = capped.map((t) => `"${t}"`).join(' OR ');
  return { matchExpr, terms: capped, exactCodes };
}

/**
 * 从文本中自动提取亚马逊 SKU / ASIN / FBA 货件编号（用于 Metadata 标签过滤）
 */
export function extractSkusAndAsins(text: string): string[] {
  if (!text) return [];
  const found = new Set<string>();

  // ASIN（B0 开头 10 位字母数字）
  for (const m of text.matchAll(/\b(B0[A-Z0-9]{8})\b/gi)) {
    found.add(m[1].toUpperCase());
  }

  // FBA 货件号（如 FBA18KQ92M）
  for (const m of text.matchAll(/\b(FBA[A-Z0-9]{6,12})\b/gi)) {
    found.add(m[1].toUpperCase());
  }

  // 带连字符/下划线的 SKU（至少含一个字母和一个数字，如 KRAFT-01、SKU-AMZ-102、MUG_BLK_02）
  for (const m of text.matchAll(/\b([A-Za-z][A-Za-z0-9]{1,12}[-_][A-Za-z0-9_-]{1,20})\b/g)) {
    const candidate = m[1].toUpperCase();
    if (/\d/.test(candidate) && !/^SP[-_]API$/i.test(candidate) && !/^GPT[-_]/i.test(candidate)) {
      found.add(candidate);
    }
  }

  return Array.from(found).slice(0, 30);
}
