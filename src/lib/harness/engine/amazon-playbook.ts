/**
 * 亚马逊老运营核心决策树（Amazon Operations Playbook）
 *
 * 将一线跨境运营经验结构化注入 Agent Harness，避免大模型用“一刀切”阈值给出外行建议：
 * 1. 样本量守门：先判断点击与花费是否达到统计门槛，杜绝小样本（如花 $35 出 1 单 ACOS 231%）误报。
 * 2. 生命周期分层：区分新品推广期 / 成长爬坡期 / 成熟利润期 / 尾货清仓期，目标与容忍度截然不同。
 * 3. 利润底线锚定：以扣除平台佣金（约 15%）、头程、退货损耗与 FBA 费后的「真实保本 ACOS」+ 全店 TACOS 为准。
 * 4. 漏斗归因诊断：曝光 → CTR → CVR → CPC/客单价，分清是图/Listing 问题还是竞价问题。
 * 5. 科学否词与控速防断货：核心大词严禁直接否；断货优先涨价/降预算控速，严禁轻率直接关停高权重老广告。
 */

export const AMAZON_OPERATIONS_PLAYBOOK = `【亚马逊老运营核心决策准则】
A. 样本量与归因延迟：广告有 48~72h 归因延迟；花费 < $50（或 < 1.5倍客单价）且点击少时，无论表面 ACOS 多高均标为「样本不足，暂作观察」，不误判异常；若有 7d 窗口数据（acos7d）需与 30d 对比趋势。
B. 生命周期分层：launch（新品期）允许高 ACOS 冲排名，只盯不相关废词与转化，禁盲目降价；growth（成长期）重全店 TACOS；mature（成熟期）锚定真实保本 ACOS（beAcos）与目标 ACOS；clearance（清仓期）忽略断货报警优先清货。
C. 高 ACOS 漏斗归因：按「样本量 → 生命周期 → 全店 TACOS 与单品保本线 → 曝光/CTR/CVR/CPC」归因；转化正常但 CPC 虚高才参考 sugBid（客单价×CVR×目标ACOS）温和微调。
D. 温和调价与否词分层：单次降竞价默认 10%~20%（禁一口气降 >25% 断流）；搜索词按相关性分层——明显不相关且高点击（≥15次）0 出单建议否精准，核心相关大词 0 出单严禁直接否（改为降价/拆分测试/查 Listing）。
E. 防断货与在途物流实操：
   - 海运在途（SHIPPED / IN_TRANSIT）正常需 25~35 天：直接写清预计到仓日即可，**不要说“催物流”或“别指望催海运”这类卖家皆知的废话**；仅当断货空窗期明显时简短提「涨价/降预算控速」或「评估空运补缺口」；
   - 仅对已送达/接收中（DELIVERED / CHECKED_IN / RECEIVING）却未转可售的货件，提醒查亚马逊上架进度或开 Case；
   - 防断货控速：可售 10~21 天且来不及接上在途货时，优先微涨价或温和降预算/竞价 15%~25% 控速；仅 <5 天确认短期无货可上架且非清仓期才考虑 pause 并提示权重损失风险。`;

export function formatCustomSopSection(customSop?: string): string {
  const trimmed = customSop?.trim();
  if (!trimmed) return '';
  // 短 SOP 直接内联；长 SOP 仅注入精简摘要并引导按需调用 search_knowledge(docTypes=["sop"]) 省 Token
  if (trimmed.length <= 600) {
    return `\n\n【当前店铺专属运营 SOP（最高优先级，若与通用策略冲突请优先遵循本店铺规则）】\n${trimmed}`;
  }
  return `\n\n【当前店铺专属运营 SOP 摘要（完整细则已入 RAG 知识库，涉及具体阈值/例外请调用 search_knowledge(docTypes=["sop"])）】\n${trimmed.slice(0, 400)}...`;
}
