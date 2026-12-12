'use client';

import React from 'react';
import type { HarnessSessionRecord } from '@/hooks/useHarnessSession';
import {
  Calculator,
  FilePenLine,
  FilePlus2,
  Megaphone,
  Minimize2,
  Search,
  TrendingUp,
  Truck,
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
    label: '店铺早检',
    desc: '看近 30 天的销售、广告花费和断货风险',
    keywords: ['check', '早检', '巡检', '大盘', '库存', '销量'],
    kind: 'prompt',
    prompt:
      '做一次店铺早检。近 30 天销售怎么样？哪些商品有断货风险？哪些广告搜索词值得调整？',
    icon: <TrendingUp className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/search-terms',
    label: '广告搜索词诊断',
    desc: '找出花钱没出单的词和转化率高的词',
    keywords: ['search', 'terms', '搜索词', '否定词', '烧钱', '广告词'],
    kind: 'prompt',
    prompt: '近 30 天，哪些广告搜索词花了钱没出单？哪些词转化最好？',
    icon: <Search className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/inbound',
    label: '在途货件追踪',
    desc: '查预计送达时间和已接收件数',
    keywords: ['inbound', '货件', '在途', '入仓', '物流', '补货'],
    kind: 'prompt',
    prompt: '查一下所有在途货件的入仓进度。',
    icon: <Truck className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/ads',
    label: '在投广告排查',
    desc: '核对推广商品和预算分配',
    keywords: ['ads', '广告', '活动', '预算', 'acos'],
    kind: 'prompt',
    prompt:
      '在投广告活动分别关联了哪些商品（ASIN/SKU）？哪些活动可以加预算，哪些该减少投放或优化？',
    icon: <Megaphone className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/listing',
    label: 'Listing 优化',
    desc: '参考类目高频词，改写标题和卖点',
    keywords: ['listing', '文案', '词根', '标题', '五点'],
    kind: 'prompt',
    prompt:
      '请先和我确认要优化的 SKU 和商品卖点，再参考类目高频词改写 Listing 标题和卖点，避开竞品品牌词，提交审批。',
    icon: <FilePenLine className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/sim',
    label: '调价利润推演',
    desc: '试算竞价和转化率变化后的利润',
    keywords: ['sim', '模拟', '沙盒', '利润', '调价', '推演'],
    kind: 'prompt',
    prompt: '在沙盒里生成广告调价模拟器，让我试算不同竞价和转化率下的利润。',
    icon: <Calculator className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/compact',
    label: '优化上下文',
    desc: '保留对话要点，为后续提问腾出空间',
    keywords: ['compact', '优化', '压缩', '上下文', 'token'],
    kind: 'compact',
    icon: <Minimize2 className="w-3.5 h-3.5 text-[var(--sb-text-muted)]" />,
  },
  {
    command: '/new',
    label: '新建会话',
    desc: '另起一段对话',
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

const storeCheck = shortcut('/check', '开始店铺早检', '回顾近 30 天的销售，排查低效广告和断货风险。', TrendingUp);
const search = shortcut('/search-terms', '广告搜索词', '找出花费高却没出单的词，筛选高转化词', Search);
const inbound = shortcut('/inbound', '在途货件', '查看 FBA 货件的预计送达时间和入仓进度', Truck);
const listing = shortcut('/listing', 'Listing 优化', '参考同类商品，优化标题和卖点', FilePenLine);
const simulator = shortcut('/sim', '利润试算', '估算广告调价后的利润变化', Calculator);

export const LIVE_QUICK_PROMPTS: QuickPromptItem[] = [
  storeCheck, search, inbound,
  shortcut('/ads', '在投广告', '核对广告活动关联的商品和预算分配', Megaphone),
  listing, simulator,
];

export const DEMO_QUICK_PROMPTS: QuickPromptItem[] = [
  storeCheck, search, inbound, listing,
  { ...simulator, label: '沙盒自动修复', desc: '查看利润模拟器出错后的修复过程', technical: true },
  {
    label: '拦截重复调用',
    desc: '查看重复调用如何被及时中止',
    prompt: '请演示如何识别并中止工具调用死循环。',
    icon: Minimize2,
    technical: true,
  },
];

// 已知快捷任务显示短标题。仅匹配系统自动截取的首问，不覆盖自定义名称。
export function sessionDisplayTitle(session: HarnessSessionRecord): string {
  const first = session.messages[0];
  if (first?.role !== 'user' || session.title !== first.content.slice(0, 18)) return session.title;
  return SLASH_COMMANDS.find((item) => item.prompt === first.content)?.label ?? session.title;
}
