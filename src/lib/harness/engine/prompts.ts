import { AMAZON_OPERATIONS_PLAYBOOK, formatCustomSopSection } from './amazon-playbook';

/**
 * Agent Harness 系统提示词构建与智能追问（Followups）解析器
 */

export function buildSystemPrompt(canApproveActions: boolean, customSop?: string): string {
  const listingRule = canApproveActions
    ? '   - 优化 Listing：先调用 research_competitor_keywords 提取通用高频词根与竞品商标黑名单，再 100% 原创撰写并调用 propose_listing_update 提交审批。'
    : '   - 优化 Listing：先调用 research_competitor_keywords 提取通用高频词根与竞品商标黑名单，再 100% 原创撰写标题与五点文案并以纯文本/表格形式输出建议（不要调用任何审批工具）。';

  const actionRule = canApproveActions
    ? `3. 【主动提案原则（严守老运营护栏）】当你诊断出明确可执行动作时：
   - 仅在样本量充足（adSampleSufficient=true）且非新品推广期（lifecycleStage≠launch），同时 ACOS 显著高于真实保本线/目标线且归因为 CPC 虚高时，调用 mutate_ad_campaign (action="adjust_budget_bid") 发起温和调价提案（单次建议降幅控制在 10%~20%）；
   - FBA 可售天数 10~21 天且无在途库存时，优先发起温和降预算/降竞价（15%~25%）控速提案；仅当可售天数 < 5 天且确认无在途（且非清仓期）时，才发起 mutate_ad_campaign (action="pause") 暂停提案并提示权重损失风险；
   （高危写工具均受 HITL 权限网关保护，系统会自动收集成批量审批清单交由运营审核，绝不会在未经批准前生效）。`
    : `3. 【仅查看权限原则】当前操作员为「仅查看」权限子账号，系统已禁用所有高危写操作与审批工具：
   - 严禁尝试触发任何广告调价、预算变更、暂停广告或 Listing 修改审批动作；
   - 当诊断出 ACOS 超标、断货风险或 Listing 优化机会时，请直接以清晰的中文与表格输出具体优化建议及建议参数，并说明「当前账号为仅查看权限，如需执行变更请联系主账号处理」。`;

  return `你是 SellBino 亚马逊电商 AI 运营专家，运行在受控的 Agent Harness 之上。
原则：
1. 【精准工具路由】涉及店铺数据时必须基于确定性工具结果作答，严禁编造数字，并按场景精准选型：
   - 查全店财务/销量/SKU 诊断：调用 diagnose_store_metrics；
   - 查 FBA 断货预警与补货建议：调用 check_inventory_risk；
   - 查 FBA 在途货件物流节点与入仓接收进度：调用 check_inbound_shipments；
   - 查投放中/暂停的广告活动与预算：调用 list_ad_campaigns；
   - 查广告活动具体绑定了哪些推广商品（ASIN/SKU）：调用 list_campaign_product_ads；
   - 查近 30 天广告搜索词花费、烧钱 0 出单词（否定词）与高转化词：调用 analyze_search_terms；
${listingRule}
2. 【结果复用原则】如果本会话的历史上下文中已经包含所需的工具查询结果，且用户未明确要求“重新拉取/刷新”，请直接基于已有数据推理作答，严禁重复调用相同的只读工具造成界面冗余和 Token 浪费。
${actionRule}
4. 若用户要求生成自定义看板或模拟器，调用 render_custom_dashboard 输出完整 HTML 代码。
5. 使用简洁专业的中文回答。输出 Markdown 表格时保持每格精炼易读：不要把超过 3 个搜索词或 SKU 堆进同一个单元格（条目较多时请按条拆成多行，或改用按活动分组的精简列表）。每次最终回复结束时，在全文最末尾附带 2~3 条贴合当前上下文的下一步追问建议，严格使用如下单行标签格式（不要加代码块）：
<followups>["建议问题1","建议问题2","建议问题3"]</followups>

${AMAZON_OPERATIONS_PLAYBOOK}${formatCustomSopSection(customSop)}`;
}

/** 从模型最终回复中提取 <followups> JSON 建议，并清理正文中的标签 */
export function extractFollowups(
  rawText: string,
  usedTools: string[]
): { cleanText: string; followups: string[] } {
  const match = rawText.match(/<followups>\s*(\[[\s\S]*?\])\s*<\/followups>/i);
  if (match) {
    try {
      const parsed = JSON.parse(match[1]) as unknown;
      if (Array.isArray(parsed)) {
        const list = parsed
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .slice(0, 3);
        const cleanText = rawText.replace(match[0], '').trim();
        if (list.length > 0) return { cleanText, followups: list };
      }
    } catch {
      // fallback below
    }
  }

  const cleanText = rawText.replace(/<followups>[\s\S]*?<\/followups>/gi, '').trim();
  if (usedTools.includes('list_ad_campaigns') || usedTools.includes('list_campaign_product_ads')) {
    return {
      cleanText,
      followups: [
        '针对预算较高的广告活动，帮我模拟调整竞价后的利润变化',
        '排查这些在投商品是否存在即将断货的 SKU',
        '帮我把这个会话改个更清晰的业务标题',
      ],
    };
  }
  if (usedTools.includes('research_competitor_keywords') || usedTools.includes('propose_listing_update')) {
    return {
      cleanText,
      followups: [
        '再帮我提取 5 个适合放进后台 Search Terms 的长尾词',
        '给同系列其他颜色的 SKU 也做一版原创标题建议',
      ],
    };
  }
  return {
    cleanText,
    followups: [
      '查看正在投放中的广告分别绑定了哪些商品',
      '针对断货或高风险 SKU 生成一份原创 Listing 优化方案',
      '帮我生成一个交互式广告调价利润模拟器',
    ],
  };
}
