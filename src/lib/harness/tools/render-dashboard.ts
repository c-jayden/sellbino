import { z } from 'zod';
import type { RegisteredTool } from './types';

export const DASHBOARD_RULES = '返回完整 HTML 文档，仅用内联 CSS 和 JavaScript，离线运行。禁止外部请求、第三方库、跳转、表单提交和访问父窗口。不得包含凭据。明确标出假设、单位和数据来源，不将试算当成真实业绩。使用宿主 --sb-bg、--sb-card-bg、--sb-text、--sb-text-muted、--sb-accent 等主题变量。';

// 检查返回格式；实际运行隔离由 iframe sandbox 与 CSP 负责。
export const dashboardHtml = z.string().trim()
  .regex(/^(?:<!doctype\s+html>\s*)?<html\b[^>]*>[\s\S]*<body\b[^>]*>[\s\S]+<\/body>\s*<\/html>$/i);

export const renderCustomDashboardTool: RegisteredTool = {
  name: 'render_custom_dashboard',
  description: '用户明确要求看板或模拟器时才生成。' + DASHBOARD_RULES,
  riskLevel: 'safe_read',
  uiComponent: 'sandbox_artifact',
  parameters: z.object({
    title: z.string().trim().min(1).describe('看板标题'),
    code: dashboardHtml.describe('包含 html 和 body 标签的完整文档，无 Markdown 代码块'),
  }),
  execute: async (rawArgs) => {
    const args = rawArgs as { title: string; code: string };
    return {
      title: args.title,
      codeLength: args.code.length,
      status: 'generated',
    };
  },
};
