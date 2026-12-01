import { z } from 'zod';
import type { RegisteredTool } from './types';

export const renderCustomDashboardTool: RegisteredTool = {
  name: 'render_custom_dashboard',
  description:
    '生成一个交互式 HTML/JS 经营模拟看板代码并推送至前端安全沙盒实时预览（支持运行时报错捕获与自愈）。【视觉规范强约束】：宿主沙盒已自动注入与主站同步的浅/深主题 CSS 变量（var(--sb-bg), var(--sb-card-bg), var(--sb-card-border), var(--sb-text), var(--sb-text-muted), var(--sb-text-subtle), var(--sb-accent), var(--sb-accent-soft), var(--sb-success), var(--sb-warn), var(--sb-danger)）。生成的 HTML 必须直接使用这些 CSS 变量，采用低饱和毛玻璃（backdrop-filter: blur(18px)）、0.5px 极细边框、圆角 14px、无大阴影的极简风格，严禁硬编码刺眼色值，也严禁在沙盒内自行编写浅/深主题切换按钮！',
  riskLevel: 'safe_read',
  uiComponent: 'sandbox_artifact',
  parameters: z.object({
    title: z.string().describe('看板标题'),
    code: z.string().describe('可在隔离 iframe 沙盒中运行的完整 HTML + 内联 Script 代码'),
  }),
  execute: async (rawArgs) => {
    const args = rawArgs as { title: string; code: string };
    return {
      title: args.title,
      codeLength: args.code.length,
      deployedToSandbox: true,
    };
  },
};
