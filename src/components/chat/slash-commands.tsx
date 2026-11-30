'use client';

import React from 'react';
import {
  FilePlus2,
  Minimize2,
  Package,
  Search,
  TrendingUp,
  Truck,
  Wand2,
  Zap,
} from 'lucide-react';

export interface QuickPromptItem {
  label: string;
  desc: string;
  prompt: string;
}

/** 真实 LLM 模式：面向亚马逊卖家的日常高频经营场景（6 大核心入口） */
export const LIVE_QUICK_PROMPTS: QuickPromptItem[] = [
  {
    label: '店铺每日早检',
    desc: '盘点全店 30 天销售额、转化率、ACOS 与断货风险',
    prompt:
      '帮我做今天的店铺早检：用大白话告诉我全店近 30 天生意怎么样、哪些货快断货要催入仓、哪些广告词在亏钱或值得扩量。',
  },
  {
    label: '广告搜索词诊断',
    desc: '抓出烧钱 0 出单的否定词与高转化出单核心词',
    prompt: '帮我分析一下近 30 天哪些广告搜索词在烧钱不出单，哪些词转化最好。',
  },
  {
    label: '在途货件入仓进度',
    desc: '追踪 FBA 在途货件物流节点、预计送达窗与接收件数',
    prompt: '帮我查一下目前全部在途货件的入仓进度。',
  },
  {
    label: '广告与商品排查',
    desc: '查看在投广告绑定的 ASIN/SKU 与预算分布',
    prompt:
      '帮我查一下目前正在投放中（ENABLED）的广告活动分别绑了哪些商品（ASIN/SKU），哪些活动值得加预算、哪些需要温和控速或优化。',
  },
  {
    label: '原创 Listing 优化',
    desc: '调研类目高频词根，避开竞品商标生成合规文案',
    prompt:
      '帮我调研类目竞品高频词根，避开竞品品牌词，给核心 SKU 生成一份 100% 原创的优化 Listing 并提交审批。',
  },
  {
    label: '调价利润推演',
    desc: '在沙盒中实时模拟 CPC 竞价与转化率对利润的影响',
    prompt: '请帮我生成一个交互式的广告调价利润模拟器，在隔离沙盒里实时推演。',
  },
];

/** Demo 引擎模式：面向面试官与卖家演示的 6 大 Agent Harness 招牌剧本 */
export const DEMO_QUICK_PROMPTS: QuickPromptItem[] = [
  {
    label: '店铺早检 + 批量 HITL 审批',
    desc: '体验归因大盘卡片与高危调价/暂停双项挂起审批',
    prompt:
      '帮我做今天的店铺早检：用大白话告诉我全店近 30 天生意怎么样、哪些货快断货要催入仓、哪些广告词在亏钱或值得扩量。',
  },
  {
    label: '广告搜索词诊断',
    desc: '体验烧钱 0 出单否定词定位与一键复制否定词表',
    prompt: '帮我分析一下近 30 天哪些广告搜索词在烧钱不出单，哪些词转化最好。',
  },
  {
    label: 'FBA 在途货件追踪',
    desc: '体验 5 阶段物流进度条、预计送达窗与 SKU 接收进度',
    prompt: '帮我查一下目前全部在途货件的入仓进度。',
  },
  {
    label: '隔离沙盒 + 报错自愈',
    desc: '体验 v1 运行时崩溃 → 探针捕获堆栈 → 自动修复 v2 模拟器',
    prompt: '请帮我生成一个交互式的广告调价利润模拟器，在隔离沙盒里实时推演。',
  },
  {
    label: '竞品词根 + 防侵权护栏',
    desc: '体验 200 字符/禁词/竞品商标硬校验与在线微调 Listing',
    prompt: '帮我调研竞品高频词根并生成原创 Listing 优化提案。',
  },
  {
    label: '死循环检测 + 安全熔断',
    desc: '体验参数签名去重触发 LOOP_DETECTED 护栏拦截保护',
    prompt: '请演示当大模型陷入重复调用死循环时，Harness Guardrail 护栏如何触发熔断。',
  },
];

/**
 * Command Registry Pattern：声明式斜杠指令注册表
 * 新增快捷指令只需向 SLASH_COMMANDS 追加一项，无需改动 Composer 交互逻辑。
 */
export interface SlashCommandItem {
  command: string;
  label: string;
  desc: string;
  keywords: string[];
  kind: 'prompt' | 'compact' | 'new_session';
  prompt?: string;
  icon: React.ReactNode;
}

export const SLASH_COMMANDS: SlashCommandItem[] = [
  {
    command: '/check',
    label: '店铺每日早检',
    desc: '盘点近 30 天销量、断货风险与广告健康度',
    keywords: ['check', '早检', '巡检', '大盘', '库存', '销量'],
    kind: 'prompt',
    prompt:
      '帮我做今天的店铺早检：用大白话告诉我全店近 30 天生意怎么样、哪些货快断货要催入仓、哪些广告词在亏钱或值得扩量。',
    icon: <TrendingUp className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/search-terms',
    label: '广告搜索词诊断',
    desc: '定位烧钱 0 出单否定词与高转化核心词',
    keywords: ['search', 'terms', '搜索词', '否定词', '烧钱', '广告词'],
    kind: 'prompt',
    prompt: '帮我分析一下近 30 天哪些广告搜索词在烧钱不出单，哪些词转化最好。',
    icon: <Search className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/inbound',
    label: '在途货件追踪',
    desc: '查询 FBA 在途货件物流节点、预计送达窗与接收件数',
    keywords: ['inbound', '货件', '在途', '入仓', '物流', '补货'],
    kind: 'prompt',
    prompt: '帮我查一下目前全部在途货件的入仓进度。',
    icon: <Truck className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/ads',
    label: '在投广告排查',
    desc: '查看在投广告绑定的 ASIN/SKU 与预算健康度',
    keywords: ['ads', '广告', '活动', '预算', 'acos'],
    kind: 'prompt',
    prompt:
      '帮我查一下目前正在投放中（ENABLED）的广告活动分别绑了哪些商品（ASIN/SKU），哪些活动值得加预算、哪些需要温和控速或优化。',
    icon: <Package className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/listing',
    label: '原创 Listing 优化',
    desc: '调研类目高频词根，避开竞品商标生成合规文案',
    keywords: ['listing', '文案', '词根', '标题', '五点'],
    kind: 'prompt',
    prompt:
      '帮我调研类目竞品高频词根，避开竞品品牌词，给核心 SKU 生成一份 100% 原创的优化 Listing 并提交审批。',
    icon: <Wand2 className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/sim',
    label: '调价利润推演',
    desc: '在隔离沙盒中实时模拟 CPC 竞价与转化率对利润的影响',
    keywords: ['sim', '模拟', '沙盒', '利润', '调价', '推演'],
    kind: 'prompt',
    prompt: '请帮我生成一个交互式的广告调价利润模拟器，在隔离沙盒里实时推演。',
    icon: <Zap className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/compact',
    label: '优化上下文',
    desc: '提炼历史对话核心锚点，释放 Token 预算',
    keywords: ['compact', '优化', '压缩', '上下文', 'token'],
    kind: 'compact',
    icon: <Minimize2 className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/new',
    label: '新建空白会话',
    desc: '开启一段全新的运营对话',
    keywords: ['new', '新建', '新对话', '清空'],
    kind: 'new_session',
    icon: <FilePlus2 className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
];

export function filterSlashCommands(query: string): SlashCommandItem[] {
  if (!query) return SLASH_COMMANDS;
  const q = query.toLowerCase();
  return SLASH_COMMANDS.filter(
    (item) =>
      item.command.slice(1).toLowerCase().includes(q) ||
      item.label.toLowerCase().includes(q) ||
      item.keywords.some((kw) => kw.toLowerCase().includes(q))
  );
}

export function findExactSlashCommand(raw: string): SlashCommandItem | undefined {
  const lower = raw.trim().toLowerCase();
  return SLASH_COMMANDS.find((c) => c.command.toLowerCase() === lower);
}
