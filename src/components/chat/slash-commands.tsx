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
  icon: typeof Search;
  technical?: boolean;
}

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
      '帮我调研类目高频词，避开竞品品牌词，为核心 SKU 撰写 Listing 标题和卖点并提交审批。',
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

// 首页与斜杠指令共用提示词，确保同一任务从任意入口进入相同流程。
function shortcut(command: string, label: string, desc: string, icon: typeof Search): QuickPromptItem {
  const prompt = findExactSlashCommand(command)?.prompt;
  if (!prompt) throw new Error(`Missing prompt for ${command}`);
  return { label, desc, prompt, icon };
}

const storeCheck = shortcut('/check', '开始店铺早检', '查看近 30 天销售、广告花费和库存风险', TrendingUp);
const search = shortcut('/search-terms', '广告搜索词', '找出高花费零出单词和高转化词', Search);
const inbound = shortcut('/inbound', 'FBA 在途货件', '核对预计送达时间和入仓数量', Truck);
const listing = shortcut('/listing', 'Listing 优化', '参考同类商品，优化标题和卖点', Wand2);
const simulator = shortcut('/sim', '调价利润推演', '调整竞价和转化率，估算利润变化', Zap);

export const LIVE_QUICK_PROMPTS: QuickPromptItem[] = [
  storeCheck, search, inbound,
  shortcut('/ads', '在投广告', '核对广告活动关联的商品和预算分配', Package),
  listing, simulator,
];

export const DEMO_QUICK_PROMPTS: QuickPromptItem[] = [
  storeCheck, search, inbound, listing,
  { ...simulator, label: '沙盒自动修复', desc: '观察利润模拟器如何从运行错误中恢复', technical: true },
  {
    label: '循环拦截',
    desc: '查看重复调用如何被及时中止',
    prompt: '请演示当大模型陷入重复调用死循环时，Harness Guardrail 护栏如何触发熔断。',
    icon: Minimize2,
    technical: true,
  },
];
