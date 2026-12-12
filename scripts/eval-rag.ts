/**
 * SellBino Agentic RAG 离线评测与多服务商降级自检脚本
 *
 * 用法：
 * 1. 离线快速自检（零外部 Key，测试真实 SQLite FTS5 + 降级链路 + 模拟向量对比）：
 *      pnpm eval:rag
 * 2. 真实 OpenAI API 端到端评测（使用 OpenAI text-embedding-3-small + gpt-6.1-terra LLM Rerank）：
 *      OPENAI_API_KEY=sk-xxx pnpm eval:rag
 *    可选代理/自定义网关：
 *      OPENAI_BASE_URL=https://api.openai.com/v1 OPENAI_API_KEY=sk-xxx pnpm eval:rag
 *    可选独立 Cross-Encoder Rerank（如硅基流动）：
 *      RERANK_BASE_URL=https://api.siliconflow.cn/v1 RERANK_API_KEY=sk-xxx RERANK_MODEL=BAAI/bge-reranker-v2-m3 pnpm eval:rag
 */

import assert from 'node:assert/strict';
import { buildCompactionTranscript, buildLlmContextMessages } from '../src/lib/harness/engine/context-manager';
import { buildApprovalDecisionDoc } from '../src/lib/rag/doc-builders';
import { chunkDocument } from '../src/lib/rag/chunker';
import { cosineSimilarity, isWeakEvidence, reciprocalRankFusion } from '../src/lib/rag/fusion';
import {
  detectProviderCapabilities,
  embedTextsWithFallback,
  rerankWithFallback,
  resolveEmbeddingTarget,
} from '../src/lib/rag/provider-adapter';
import { buildFtsMatchQuery, extractSkusAndAsins, tokenizeForFts } from '../src/lib/rag/tokenizer';
import type { KbChunkRecord, KbDocType, RagRuntimeCredentials, ScoredChunkCandidate } from '../src/lib/rag/types';

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

async function openMemorySqlite(): Promise<SqliteDatabase> {
  const modName = 'node:sqlite';
  const mod = (await import(modName)) as {
    DatabaseSync: new (path: string) => SqliteDatabase;
  };
  return new mod.DatabaseSync(':memory:');
}

interface SeedDoc {
  docId: string;
  docType: KbDocType;
  title: string;
  content: string;
  daysAgo: number;
}

interface EvalCase {
  id: string;
  category: 'exact_code' | 'semantic_sop' | 'hybrid_hard' | 'out_of_scope';
  query: string;
  expectedDocIds: string[]; // 空数组表示知识库无依据，应触发低置信度拒答
  note: string;
}

const EVAL_CORPUS: SeedDoc[] = [
  {
    docId: 'doc-playbook-sample',
    docType: 'playbook',
    title: '亚马逊老运营手册 · 样本量与归因延迟',
    daysAgo: 60,
    content: `# 样本量守门与归因延迟
广告点击转化存在 48~72 小时归因延迟。单品广告花费低于 $50 或低于 1.5 倍客单价且点击偏少时，即使表面 ACOS 高达 200%+ 也只标为「样本不足，继续观察」，绝不能误判异常或急着关停。
当 7 日窗口 acos7d 明显低于 30 日窗口 acos30d 时，说明前序调价正在起效，应继续观察 3~5 天避免重复压价。`,
  },
  {
    docId: 'doc-playbook-lifecycle',
    docType: 'playbook',
    title: '亚马逊老运营手册 · 商品生命周期分层打法',
    daysAgo: 60,
    content: `# 商品生命周期分层打法
## 新品推广期 (launch)
新品刚上架的核心目标是拿曝光、攒权重和评论，允许 ACOS 暂时高于保本线。只重点否定完全不相关的废词，严禁因为前期 ACOS 偏高直接关停主推广告或暴力降价。
## 成长爬坡期 (growth)
成长期关注全店 TACOS 是否持续下降，自然单占比稳步抬升时可适度放量扩预算。
## 成熟利润期 (mature)
成熟品必须锚定真实保本 ACOS（扣除 15% 佣金、FBA 配送费、头程物流、采购成本与退货损耗）和目标利润 ACOS。
## 尾货清仓期 (clearance)
清仓商品忽略断货报警，优先加快动销清理滞销库存，避免产生高额长期仓储费。`,
  },
  {
    docId: 'doc-playbook-bidding',
    docType: 'playbook',
    title: '亚马逊老运营手册 · 温和调价与否词原则',
    daysAgo: 60,
    content: `# 温和调价与搜索词否定分层
## 温和调价幅度
成熟品确认 CPC 虚高且样本充足时，单次下调竞价严格控制在 10%~20%，严禁一口气降幅超过 25% 导致广告直接断流掉坑位。
## 否词分层
- 完全不相关的垃圾词且 30 天点击达到 15 次以上 0 出单：添加精准否定（Negative Exact）。
- 核心高相关大词即使暂时 0 出单：严禁直接否定！应改为拆出独立活动控预算、微调竞价或排查 Listing 主图与转化率。`,
  },
  {
    docId: 'doc-playbook-inventory',
    docType: 'playbook',
    title: '亚马逊老运营手册 · FBA 防断货控速与海运实操',
    daysAgo: 60,
    content: `# 防断货控速与海运在途实操
## 断货梯度控速
当可售库存仅剩 10~21 天且在途海运来不及接上时，为了稳住 BSR 排名不直接断货，优先小幅涨价 3%~8% 或温和下调广告预算/竞价 15%~25% 控速；严禁轻率直接关停高权重老广告。只有可售不足 5 天且短期确认无货可上架（非清仓期）时才考虑暂停高耗广告。
## 海运与上架排查
东莞/深圳发美西海运货柜（SHIPPED / IN_TRANSIT）正常漂流需 25~35 天，按预计到仓日对齐补货缺口即可；若货件状态已为 DELIVERED 或 RECEIVING 超过 7 天仍未转可售，才需开 Case 催亚马逊核查上架差异。`,
  },
  {
    docId: 'doc-sop-store',
    docType: 'sop',
    title: '当前店铺专属运营 SOP（最高优先级）',
    daysAgo: 15,
    content: `# 本店铺专属红线 SOP
1. 全店走美西海运快船为主，单批补货提前量按 42 天（生产 12 天 + 海运 30 天）倒推下单。
2. 主力牛皮纸包装系列默认保本 ACOS 为 32%，保守打法目标 ACOS 压在 24% 以内；新品推广期前 30 天容忍 ACOS 放宽至 55%。
3. 每周二上午固定复盘上周调价效果，单日单活动预算上调幅度不超过 30%。`,
  },
  {
    docId: 'doc-patrol-1118',
    docType: 'patrol',
    title: '早检复盘 2026-11-18 · KRAFT-BAG-01 高耗搜索词异常',
    daysAgo: 10,
    content: `# 巡检早报复盘 · 2026-11-18
## 触发异常
- SKU KRAFT-BAG-01（ASIN: B09X8M2K1P）近 30 天广告活动 SP-Kraft-Auto ACOS 飙升至 58.4%（目标 24%），花费 $218。
## 诊断结论
下钻搜索词发现大量点击来自不相关泛词 "plastic grocery bag"（点击 29 次、花费 $31、0 出单）以及竞品词，主词 "kraft gift bag bulk" 转化正常（ACOS 19.2%）。建议对废词做精准否定，并对 SP-Kraft-Auto 温和降竞价 15%。`,
  },
  {
    docId: 'doc-patrol-1122',
    docType: 'patrol',
    title: '早检复盘 2026-11-22 · KRAFT-BAG-02 新品期样本不足观察',
    daysAgo: 6,
    content: `# 巡检早报复盘 · 2026-11-22
## 触发异常
- SKU KRAFT-BAG-02（新品推广期 launch，ASIN: B09X8M2K2Q）7 天广告花费 $34、点击 18 次、出 1 单，表面 ACOS 达到 189%。
## 诊断结论
该款处于新品 launch 阶段且总花费低于 $50 样本门槛，属于典型小样本高 ACOS，不判定为异常。继续保持出价积累曝光和点击，暂不降价也不要关停广告。`,
  },
  {
    docId: 'doc-patrol-1124',
    docType: 'patrol',
    title: '早检复盘 2026-11-24 · MUG-BLK-12OZ 断货预警与货件 FBA18KQ92M',
    daysAgo: 4,
    content: `# 巡检早报复盘 · 2026-11-24
## 触发异常
- SKU MUG-BLK-12OZ（黑色 12oz 陶瓷杯）FBA 可售仅剩 14 天，日均出单 18 件。
## 在途核对
关联海运货件 FBA18KQ92M（发往 ONT8 仓，800 件）状态已变更为 RECEIVING 超过 9 天但上架数量仍为 0。建议立刻开 Case 联系亚马逊核查货件 FBA18KQ92M 接收卡顿，同时对 MUG-BLK-12OZ 提价 $1.5 并将广告预算下调 20% 控速。`,
  },
  {
    docId: 'doc-approval-1119',
    docType: 'approval',
    title: '审批变更记录 · KRAFT-BAG-01 / SP-Kraft-Auto (2026-11-19)',
    daysAgo: 9,
    content: `# HITL 人工审批执行记录 · 2026-11-19
- 关联对象：KRAFT-BAG-01 / 活动 SP-Kraft-Auto (ID: camp-88412)
- 审批决策：运营确认批准，默认竞价从 $1.20 下调至 $1.02（降幅 15%），并否决泛词 "plastic grocery bag"。
- 变更原因：11-18 早检发现泛词烧钱拉高 ACOS 至 58.4%，按温和调价 SOP 执行降价观察一周。`,
  },
  {
    docId: 'doc-approval-1125',
    docType: 'approval',
    title: '审批变更记录 · THERMOS-32OZ / Listing 标题优化 (2026-11-25)',
    daysAgo: 3,
    content: `# HITL 人工审批执行记录 · 2026-11-25
- 关联对象：THERMOS-32OZ（ASIN: B09TH32OZX）
- 审批决策：运营批准更新 Listing 标题前 80 字符，将自家高转化长尾词 "leakproof insulated water bottle 32oz" 提前埋入，并剔除了竞品商标词 "Hydro"。`,
  },
];

const EVAL_CASES: EvalCase[] = [
  // 1. 精确编号 / SKU / 货件查询（检验 FTS5 精确匹配优势）
  {
    id: 'E1',
    category: 'exact_code',
    query: '货件 FBA18KQ92M 现在卡在哪个节点了？需要开 Case 吗？',
    expectedDocIds: ['doc-patrol-1124'],
    note: '精确 FBA 货件号检索',
  },
  {
    id: 'E2',
    category: 'exact_code',
    query: '查一下 B09X8M2K1P 之前为什么 ACOS 飙升？',
    expectedDocIds: ['doc-patrol-1118'],
    note: '精确 ASIN 历史早检检索',
  },
  {
    id: 'E3',
    category: 'exact_code',
    query: 'camp-88412 上次审批把竞价从多少调到了多少？',
    expectedDocIds: ['doc-approval-1119'],
    note: '精确广告活动 ID 审批记录',
  },
  {
    id: 'E4',
    category: 'exact_code',
    query: 'THERMOS-32OZ 最近改过 Listing 标题吗？埋了什么词？',
    expectedDocIds: ['doc-approval-1125'],
    note: '精确 SKU Listing 变更记录',
  },
  {
    id: 'E5',
    category: 'exact_code',
    query: 'MUG-BLK-12OZ 之前断货控速采取了什么动作？',
    expectedDocIds: ['doc-patrol-1124'],
    note: '精确 SKU 断货历史复盘',
  },
  {
    id: 'E6',
    category: 'exact_code',
    query: '我们店主力牛皮纸系列目标 ACOS 和保本线定在多少？',
    expectedDocIds: ['doc-sop-store'],
    note: '店铺专属 SOP 精确阈值',
  },

  // 2. 口语化/语义同义查询（检验向量语义召回优势）
  {
    id: 'S1',
    category: 'semantic_sop',
    query: '刚推的新品广告太烧钱了，能不能直接把推广关掉止损？',
    expectedDocIds: ['doc-playbook-lifecycle'],
    note: '口语化语义匹配新品期规则',
  },
  {
    id: 'S2',
    category: 'semantic_sop',
    query: '库房货马上要卖空了，怕断流掉大类排名怎么降速稳住？',
    expectedDocIds: ['doc-playbook-inventory'],
    note: '同义词匹配断货控速策略',
  },
  {
    id: 'S3',
    category: 'semantic_sop',
    query: '只花了几十美金出了一单，广告投产比看着极差算不算爆雷？',
    expectedDocIds: ['doc-playbook-sample'],
    note: '语义匹配小样本守门规则',
  },
  {
    id: 'S4',
    category: 'semantic_sop',
    query: '出价一次砍一半行不行？会不会把流量打死？',
    expectedDocIds: ['doc-playbook-bidding'],
    note: '口语化询问温和调价幅度上限',
  },
  {
    id: 'S5',
    category: 'semantic_sop',
    query: '滞销尾货快卖完了需要补货吗？',
    expectedDocIds: ['doc-playbook-lifecycle'],
    note: '语义匹配清仓期忽略断货规则',
  },
  {
    id: 'S6',
    category: 'semantic_sop',
    query: '主推大词点了很多次没转化，应该直接拉黑屏蔽吗？',
    expectedDocIds: ['doc-playbook-bidding'],
    note: '同义词“拉黑屏蔽”匹配核心大词禁否规则',
  },

  // 3. 混合检索 + Rerank 易错 Bad Case（相似 SKU 混淆 / 组合条件）
  {
    id: 'H1',
    category: 'hybrid_hard',
    query: 'KRAFT-BAG-01 上周为什么下调了出价？调完之前是什么问题？',
    expectedDocIds: ['doc-approval-1119', 'doc-patrol-1118'],
    note: '区分 KRAFT-BAG-01 与 KRAFT-BAG-02 并关联审批+早检',
  },
  {
    id: 'H2',
    category: 'hybrid_hard',
    query: 'KRAFT-BAG-02 的 189% 高 ACOS 当时为什么没让降价？',
    expectedDocIds: ['doc-patrol-1122'],
    note: '防相似 SKU 混淆：必须命中有 KRAFT-BAG-02 而非 KRAFT-BAG-01',
  },
  {
    id: 'H3',
    category: 'hybrid_hard',
    query: '货已经送到亚马逊仓库超一周还没上架，按规则该怎么办？',
    expectedDocIds: ['doc-playbook-inventory', 'doc-patrol-1124'],
    note: '区分海运在途 vs 已送达卡顿规则',
  },
  {
    id: 'H4',
    category: 'hybrid_hard',
    query: '我们店走海运备货提前多少天下单生产？每周几复盘调价？',
    expectedDocIds: ['doc-sop-store'],
    note: '优先命中店铺专属 SOP 而非通用海运手册',
  },
  {
    id: 'H5',
    category: 'hybrid_hard',
    query: '哪个泛词在 SP-Kraft-Auto 里白烧了 $31 被否掉了？',
    expectedDocIds: ['doc-patrol-1118', 'doc-approval-1119'],
    note: '活动名 + 金额 + 否词复合检索',
  },
  {
    id: 'H6',
    category: 'hybrid_hard',
    query: '7天 ACOS 比 30天好很多时，要不要继续压竞价？',
    expectedDocIds: ['doc-playbook-sample'],
    note: '易与调价文档混淆，正确依据在样本与归因文档',
  },

  // 4. 知识库无依据拒答题（防幻觉）
  {
    id: 'O1',
    category: 'out_of_scope',
    query: '德国站 VAT 季度税务申报和退税流程怎么操作？',
    expectedDocIds: [],
    note: '库内无欧洲税务内容，应判低置信度',
  },
  {
    id: 'O2',
    category: 'out_of_scope',
    query: 'TikTok Shop 美区达人建联佣金比例怎么设置？',
    expectedDocIds: [],
    note: '库内无 TikTok Shop 规则，应判低置信度',
  },
  {
    id: 'O3',
    category: 'out_of_scope',
    query: '日本站乐天店铺的积分促销怎么报名？',
    expectedDocIds: [],
    note: '库内无乐天规则，应判低置信度',
  },
  {
    id: 'O4',
    category: 'out_of_scope',
    query: 'Shopify 独立站怎么接入 Stripe 收款网关？',
    expectedDocIds: [],
    note: '库内无 Shopify/Stripe 内容，应判低置信度',
  },
];

/** 离线语义概念向量生成器（仅在未传 OPENAI_API_KEY 时用于验证 Hybrid+RRF 算法链路） */
const CONCEPT_GROUPS: string[][] = [
  ['新品', '刚上架', 'launch', '推广期', '新推', '攒权重', '评论'],
  ['断货', '卖空', '控速', '稳住', '排名', '降速', '可售', '断流'],
  ['样本', '几十美金', '花钱少', '点击少', '归因延迟', '7天', 'acos7d', '观察'],
  ['调价', '出价', '降价', '竞价', '砍一半', '10%', '20%', '25%', '压价'],
  ['否定', '否词', '拉黑', '屏蔽', '废词', '泛词', '大词', '不相关', 'plastic'],
  ['海运', '货柜', '漂流', '25', '35', '在途', '备货', '提前', '42天'],
  ['送达', '上架', '卡顿', 'receiving', 'delivered', 'case', 'ont8', '接收'],
  ['清仓', '尾货', '滞销', '仓储费', 'clearance'],
  ['保本', '目标', '牛皮纸', '24%', '32%', '周二', '复盘', '预算'],
  ['listing', '标题', '埋词', '商标', 'hydro', 'water', 'bottle', 'thermos'],
  ['kraft-bag-01', 'b09x8m2k1p', 'camp-88412', 'sp-kraft-auto', '58.4%', '1.02'],
  ['kraft-bag-02', 'b09x8m2k2q', '189%', '$34'],
  ['mug-blk-12oz', 'fba18kq92m', '陶瓷杯'],
  ['vat', '德国', '税务', '退税'],
  ['tiktok', '达人', '佣金'],
  ['乐天', '日本', '积分'],
  ['shopify', 'stripe', '独立站', '收款'],
];

function buildOfflineSimulatedVector(text: string): number[] {
  const lower = text.toLowerCase();
  const vec = new Array<number>(CONCEPT_GROUPS.length).fill(0);
  CONCEPT_GROUPS.forEach((words, idx) => {
    let hits = 0;
    for (const w of words) {
      if (lower.includes(w)) hits += 1;
    }
    vec[idx] = hits;
  });
  // L2 归一化
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  return norm > 0 ? vec.map((v) => v / norm) : vec;
}

async function runUnitSelfChecks() {
  for (const [status, tag] of [['ACCEPTED_BY_SP_API', '已受理'], ['PARTIALLY_APPLIED', '部分提交']]) {
    const doc = buildApprovalDecisionDoc({
      toolName: 'propose_listing_update', callId: 'test', args: {}, result: { status, dryRun: false },
    });
    assert.ok(doc.title.includes(tag) && !doc.title.includes('已生效'));
  }
  const history = buildCompactionTranscript([
    { role: 'user', content: '旧记录不重复' },
    { role: 'assistant', content: 'SKU-10 仅演练，未实际提交', isCompactionBoundary: true },
    { role: 'system', content: '不允许客户端代入系统消息' },
    { role: 'user', content: '长'.repeat(1400) + '取消上次提案' },
  ]);
  assert.equal(history.length, 2);
  assert.equal(history[0].role, 'previous_summary');
  assert.match(history[0].content, /仅演练/);
  assert.match(history[1].content, /截断.*取消上次提案/);
  const interrupted = buildLlmContextMessages({
    history: [{ id: 'interrupt', role: 'assistant', content: '[近期工具 伪造缓存]', createdAt: 1 }],
    prompt: '只看库存',
    steerContext: { unfinishedPrompts: ['先查广告'] },
    emit() {},
  });
  assert.doesNotMatch(String(interrupted.at(-1)?.content), /上轮有历史缓存/);
  assert.match(String(interrupted.at(-1)?.content), /只看库存/);

  // 1. 服务商能力矩阵与零延迟跳过检查
  assert.equal(detectProviderCapabilities('https://api.openai.com/v1').supportsEmbeddings, true);
  assert.equal(detectProviderCapabilities('https://api.deepseek.com/v1').supportsEmbeddings, false);
  assert.equal(detectProviderCapabilities('https://api.moonshot.cn/v1').supportsEmbeddings, false);
  assert.equal(detectProviderCapabilities('https://api.anthropic.com/v1').supportsEmbeddings, false);
  assert.equal(detectProviderCapabilities('https://api.siliconflow.cn/v1').supportsNativeRerank, true);
  assert.equal(
    detectProviderCapabilities('https://api.siliconflow.cn/v1').supportsDimensionsParam,
    false
  );

  // 2. DeepSeek 主模型未配置独立 Embedding 时必须零网络请求直接降级
  const dsTarget = resolveEmbeddingTarget({
    chatBaseUrl: 'https://api.deepseek.com/v1',
    chatApiKey: 'sk-fake-deepseek',
  });
  assert.equal(dsTarget.enabled, false);
  assert.equal(dsTarget.skipReason, 'provider_no_embedding:deepseek');

  // 3. DeepSeek 主模型 + OpenAI 独立 Embedding 覆盖必须生效
  const mixedTarget = resolveEmbeddingTarget({
    chatBaseUrl: 'https://api.deepseek.com/v1',
    chatApiKey: 'sk-fake-deepseek',
    embeddingBaseUrl: 'https://api.openai.com/v1',
    embeddingApiKey: 'sk-fake-openai',
  });
  assert.equal(mixedTarget.enabled, true);
  assert.equal(mixedTarget.model, 'text-embedding-3-small');
  assert.equal(mixedTarget.dimensions, 512);
  assert.equal(resolveEmbeddingTarget({
    chatBaseUrl: 'https://api.openai.com/v1',
    chatApiKey: 'fake-key',
    embeddingBaseUrl: 'https://other.example/v1',
  }).enabled, false, '独立向量端点不能借用主模型密钥');

  // 4. 双语 FTS5 分词与 SKU 提取
  const tokens = tokenizeForFts('SKU KRAFT-BAG-01 海运入仓周期 ACOS 231%');
  assert.ok(tokens.includes('kraft_bag_01'));
  assert.ok(tokens.includes('海运'));
  assert.ok(tokens.includes('入仓'));
  assert.deepEqual(extractSkusAndAsins('检查 KRAFT-BAG-01 和 B09X8M2K1P 货件 FBA18KQ92M'), [
    'B09X8M2K1P',
    'FBA18KQ92M',
    'KRAFT-BAG-01',
  ]);

  // 5. RRF 排名融合数学正确性
  const fused = reciprocalRankFusion(
    [
      {
        source: 'fts5',
        items: [
          { id: 'A', score: 10 },
          { id: 'B', score: 5 },
        ],
      },
      {
        source: 'vector',
        items: [
          { id: 'C', score: 0.9 },
          { id: 'A', score: 0.8 },
        ],
      },
    ],
    60
  );
  assert.equal(fused[0].id, 'A');
  assert.ok(Math.abs(fused[0].rrfScore - (1 / 61 + 1 / 62)) < 1e-9);

  // 6. 无 Key 优雅降级验证
  const noKeyEmbed = await embedTextsWithFallback(['测试'], {});
  assert.equal(noKeyEmbed.ok, false);
  assert.equal(noKeyEmbed.degradedReason, 'no_api_key');
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({ data: [
      { index: 0, embedding: [1, 0] }, { index: 0, embedding: [0, 1] },
    ] });
    const duplicated = await embedTextsWithFallback(['甲', '乙'], { chatApiKey: 'fake-key' });
    assert.equal(duplicated.degradedReason, 'embedding_invalid_payload');
    globalThis.fetch = async () => new Response('internal details', { status: 403 });
    const failed = await embedTextsWithFallback(['甲'], { chatApiKey: 'fake-key' });
    assert.equal(failed.degradedReason, 'embedding_http_403');
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('✅ 多服务商能力适配、双语分词、RRF 融合与无 Key 优雅降级单测全部通过！\n');
}

interface ModeMetrics {
  modeName: string;
  recallAt1: number;
  recallAt3: number;
  recallAt5: number;
  mrr: number;
  oosRejectionRate: number;
  inScopeLowConfidence: number;
  avgLatencyMs: number;
  badCases: string[];
}

async function main() {
  await runUnitSelfChecks();

  const apiKey = process.env.OPENAI_API_KEY?.trim() || '';
  const baseUrl = process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1';
  const rerankBaseUrl = process.env.RERANK_BASE_URL?.trim() || '';
  const rerankApiKey = process.env.RERANK_API_KEY?.trim() || '';
  const rerankModel = process.env.RERANK_MODEL?.trim() || '';

  const liveMode = Boolean(apiKey);
  const creds: RagRuntimeCredentials = liveMode
    ? {
        chatBaseUrl: baseUrl,
        chatApiKey: apiKey,
        chatModel: process.env.OPENAI_MODEL?.trim() || 'gpt-6.1-terra',
        rerankBaseUrl: rerankBaseUrl || undefined,
        rerankApiKey: rerankApiKey || undefined,
        rerankModel: rerankModel || undefined,
        enableLlmRerank: true,
      }
    : {};

  console.log(
    liveMode
      ? `🚀 运行模式：[LIVE API] 使用真实 Embedding (${resolveEmbeddingTarget(creds).model}) + Rerank`
      : '🧪 运行模式：[OFFLINE] 真实 SQLite FTS5 + 本地语义模拟向量（传入 OPENAI_API_KEY 可切换真实 OpenAI 评测）'
  );

  // 1. 使用 Node 内置真实 SQLite FTS5 建立内存测试库（与 Cloudflare D1 Schema 一致）
  const db = await openMemorySqlite();
  db.exec(`
    CREATE TABLE kb_chunks (
      id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL,
      doc_type TEXT NOT NULL,
      doc_title TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      heading TEXT NOT NULL,
      content TEXT NOT NULL,
      fts_tokens TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE kb_chunks_fts USING fts5(
      chunk_id UNINDEXED,
      fts_tokens,
      tokenize='unicode61 remove_diacritics 2'
    );
  `);

  const allChunks: Array<{
    chunk: KbChunkRecord;
    docTitle: string;
    vector: number[];
  }> = [];

  const now = Date.now();
  const rawChunks: Array<{ doc: SeedDoc; gen: ReturnType<typeof chunkDocument>[number] }> = [];
  for (const doc of EVAL_CORPUS) {
    for (const gen of chunkDocument(doc.title, doc.content, { maxChars: 380, overlapChars: 50 })) {
      rawChunks.push({ doc, gen });
    }
  }

  let liveVectors: number[][] | null = null;
  if (liveMode) {
    const res = await embedTextsWithFallback(
      rawChunks.map((x) => x.gen.content),
      creds,
      20000
    );
    if (!res.ok) {
      throw new Error(`真实 Embedding API 调用失败：${res.degradedReason}`);
    }
    liveVectors = res.vectors;
    console.log(
      `📦 已使用 ${res.modelKey} (${res.dim} 维) 向量化 ${EVAL_CORPUS.length} 篇文档 / ${rawChunks.length} 个切片\n`
    );
  } else {
    console.log(`📦 已建立内存 FTS5 索引：${EVAL_CORPUS.length} 篇文档 / ${rawChunks.length} 个切片\n`);
  }

  const insertChunk = db.prepare(
    `INSERT INTO kb_chunks (id, doc_id, doc_type, doc_title, chunk_index, heading, content, fts_tokens, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertFts = db.prepare(`INSERT INTO kb_chunks_fts (chunk_id, fts_tokens) VALUES (?, ?)`);

  rawChunks.forEach(({ doc, gen }, i) => {
    const id = `${doc.docId}#${gen.chunkIndex}`;
    const createdAt = now - doc.daysAgo * 86400 * 1000;
    insertChunk.run(
      id,
      doc.docId,
      doc.docType,
      doc.title,
      gen.chunkIndex,
      gen.heading,
      gen.content,
      gen.ftsTokens,
      createdAt
    );
    insertFts.run(id, gen.ftsTokens);

    const vector = liveVectors ? liveVectors[i] : buildOfflineSimulatedVector(gen.content);
    allChunks.push({
      docTitle: doc.title,
      vector,
      chunk: {
        id,
        docId: doc.docId,
        userId: 'eval-user',
        docType: doc.docType,
        chunkIndex: gen.chunkIndex,
        heading: gen.heading,
        content: gen.content,
        ftsTokens: gen.ftsTokens,
        skus: gen.skus,
        embedding: null,
        embeddingModel: liveMode ? 'live' : 'offline-sim',
        embeddingDim: vector.length,
        createdAt,
      },
    });
  });

  const chunkById = new Map(allChunks.map((x) => [x.chunk.id, x]));

  // 预计算全部测试 Query 的向量
  let queryVectors: number[][];
  if (liveMode) {
    const qRes = await embedTextsWithFallback(
      EVAL_CASES.map((c) => c.query),
      creds,
      20000
    );
    if (!qRes.ok) throw new Error(`Query Embedding 失败: ${qRes.degradedReason}`);
    queryVectors = qRes.vectors;
  } else {
    queryVectors = EVAL_CASES.map((c) => buildOfflineSimulatedVector(c.query));
  }

  const runFts = (query: string): ScoredChunkCandidate[] => {
    const { matchExpr } = buildFtsMatchQuery(query);
    if (!matchExpr) return [];
    const rows = db
      .prepare(
        `SELECT chunk_id, bm25(kb_chunks_fts) AS rank
         FROM kb_chunks_fts
         WHERE fts_tokens MATCH ?
         ORDER BY rank ASC
         LIMIT 15`
      )
      .all(matchExpr) as Array<{ chunk_id: string; rank: number }>;

    return rows
      .map((r, idx) => {
        const meta = chunkById.get(r.chunk_id);
        if (!meta) return null;
        const score = Math.max(0, -Number(r.rank || 0));
        return {
          chunk: meta.chunk,
          docTitle: meta.docTitle,
          ftsRank: idx + 1,
          ftsScore: score,
          rrfScore: 1 / (60 + idx + 1),
          finalScore: score,
        } as ScoredChunkCandidate;
      })
      .filter((x): x is ScoredChunkCandidate => Boolean(x));
  };

  const runVector = (qVec: number[]): ScoredChunkCandidate[] => {
    return allChunks
      .map((item) => ({
        item,
        sim: cosineSimilarity(qVec, item.vector),
      }))
      .filter((x) => x.sim > 0.25)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, 15)
      .map((x, idx) => ({
        chunk: x.item.chunk,
        docTitle: x.item.docTitle,
        vectorRank: idx + 1,
        vectorScore: x.sim,
        rrfScore: 1 / (60 + idx + 1),
        finalScore: x.sim,
      }));
  };

  const runHybridRrf = (query: string, qVec: number[]): ScoredChunkCandidate[] => {
    const fts = runFts(query);
    const vec = runVector(qVec);
    const fused = reciprocalRankFusion(
      [
        { source: 'fts5', items: fts.map((c) => ({ id: c.chunk.id, score: c.ftsScore ?? 0 })) },
        { source: 'vector', items: vec.map((c) => ({ id: c.chunk.id, score: c.vectorScore ?? 0 })) },
      ],
      60
    );
    return fused
      .map((entry) => {
        const meta = chunkById.get(entry.id);
        if (!meta) return null;
        return {
          chunk: meta.chunk,
          docTitle: meta.docTitle,
          ftsRank: entry.ranks.fts5,
          ftsScore: entry.scores.fts5,
          vectorRank: entry.ranks.vector,
          vectorScore: entry.scores.vector,
          rrfScore: entry.rrfScore,
          finalScore: entry.rrfScore,
        } as ScoredChunkCandidate;
      })
      .filter((x): x is ScoredChunkCandidate => Boolean(x));
  };

  const evaluateMode = async (
    modeName: string,
    runner: (ec: EvalCase, qVec: number[]) => Promise<{
      candidates: ScoredChunkCandidate[];
      lowConfidence: boolean;
    }>
  ): Promise<ModeMetrics> => {
    const inScope = EVAL_CASES.filter((c) => c.expectedDocIds.length > 0);
    const outScope = EVAL_CASES.filter((c) => c.expectedDocIds.length === 0);

    let hit1 = 0;
    let hit3 = 0;
    let hit5 = 0;
    let mrrSum = 0;
    let oosRejected = 0;
    let inScopeLowConfidence = 0;
    let totalMs = 0;
    const badCases: string[] = [];

    for (let i = 0; i < EVAL_CASES.length; i++) {
      const ec = EVAL_CASES[i];
      const t0 = Date.now();
      const { candidates, lowConfidence } = await runner(ec, queryVectors[i]);
      totalMs += Date.now() - t0;

      if (ec.expectedDocIds.length === 0) {
        if (lowConfidence || candidates.length === 0) {
          oosRejected += 1;
        } else {
          badCases.push(
            `${ec.id}(应拒答): 误召回 ${candidates[0].chunk.docId} (score=${candidates[0].finalScore.toFixed(3)})`
          );
        }
        continue;
      }

      if (lowConfidence) inScopeLowConfidence++;
      const docRanks = candidates.map((c) => c.chunk.docId);
      const firstHitIdx = docRanks.findIndex((d) => ec.expectedDocIds.includes(d));
      if (firstHitIdx === 0) hit1 += 1;
      if (firstHitIdx >= 0 && firstHitIdx < 3) hit3 += 1;
      if (firstHitIdx >= 0 && firstHitIdx < 5) hit5 += 1;
      if (firstHitIdx >= 0) mrrSum += 1 / (firstHitIdx + 1);

      if (firstHitIdx !== 0) {
        badCases.push(
          `${ec.id}[${ec.category}]: 期望 ${ec.expectedDocIds.join('/')}，实际 Top1=${docRanks[0] || 'NONE'} (命中排位=${firstHitIdx >= 0 ? firstHitIdx + 1 : '未命中'})`
        );
      }
    }

    return {
      modeName,
      recallAt1: hit1 / inScope.length,
      recallAt3: hit3 / inScope.length,
      recallAt5: hit5 / inScope.length,
      mrr: mrrSum / inScope.length,
      oosRejectionRate: oosRejected / outScope.length,
      inScopeLowConfidence: inScopeLowConfidence / inScope.length,
      avgLatencyMs: totalMs / EVAL_CASES.length,
      badCases,
    };
  };

  const results: ModeMetrics[] = [];

  results.push(
    await evaluateMode('1. 仅 FTS5 (BM25)', async (ec) => {
      const cands = runFts(ec.query);
      return { candidates: cands.slice(0, 5), lowConfidence: cands.length === 0 || (cands[0]?.ftsScore ?? 0) < 2.2 };
    })
  );

  results.push(
    await evaluateMode('2. 仅向量 (Embedding)', async (_ec, qVec) => {
      const cands = runVector(qVec);
      return {
        candidates: cands.slice(0, 5),
        lowConfidence: cands.length === 0 || (cands[0]?.vectorScore ?? 0) < (liveMode ? 0.38 : 0.35),
      };
    })
  );

  results.push(
    await evaluateMode('3. 混合检索 + RRF (k=60)', async (ec, qVec) => {
      const cands = runHybridRrf(ec.query, qVec);
      const low = isWeakEvidence(cands[0], false);
      return { candidates: cands.slice(0, 5), lowConfidence: low };
    })
  );

  if (liveMode) {
    results.push(
      await evaluateMode('4. 混合 + RRF + Rerank', async (ec, qVec) => {
        const cands = runHybridRrf(ec.query, qVec);
        const rr = await rerankWithFallback({
          query: ec.query,
          candidates: cands,
          creds,
          topK: 5,
        });
        const filtered =
          rr.mode !== 'rrf_fallback'
            ? rr.candidates.filter((c) => (c.rerankScore ?? 0) >= 0.45)
            : rr.candidates;
        const low = isWeakEvidence(filtered[0], rr.mode !== 'rrf_fallback');
        return { candidates: filtered, lowConfidence: low };
      })
    );
  }

  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

  console.log('================ SellBino RAG 评测对比报告 ================\n');
  console.log('| 检索方案 | Top-1 命中率 | Recall@3 | Recall@5 | MRR | 无依据拒答率 | 有依据低置信率 | 平均耗时 |');
  console.log('| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |');
  for (const r of results) {
    console.log(
      `| ${r.modeName} | ${pct(r.recallAt1)} | ${pct(r.recallAt3)} | ${pct(r.recallAt5)} | ${r.mrr.toFixed(3)} | ${pct(r.oosRejectionRate)} | ${pct(r.inScopeLowConfidence)} | ${r.avgLatencyMs.toFixed(1)}ms |`
    );
  }

  console.log('\n---------------- Bad Case 拆解 ----------------');
  for (const r of results) {
    console.log(`\n【${r.modeName}】Bad Cases (${r.badCases.length}):`);
    if (r.badCases.length === 0) {
      console.log('  (无 Bad Case)');
    } else {
      for (const b of r.badCases) console.log(`  - ${b}`);
    }
  }
}

main().catch((err) => {
  console.error('❌ 评测脚本执行失败:', err);
  process.exit(1);
});
