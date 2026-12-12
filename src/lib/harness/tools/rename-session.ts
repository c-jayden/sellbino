import { z } from 'zod';
import type { RegisteredTool } from './types';

/**
 * 端侧 UI 动作工具（Client-Side Action Tool）：修改当前会话标题
 * 服务端校验通过后，通过 SSE 下发 session_renamed 事件实时更新前端侧边栏并落盘 SQLite。
 */
export const renameCurrentSessionTool: RegisteredTool = {
  name: 'rename_current_session',
  description:
    '仅在用户明确要求重命名当前会话时调用。给出 2–24 字的业务标题，不包含密钥和隐私。',
  riskLevel: 'safe_read',
  parameters: z.object({
    title: z.string().trim().min(2).max(24).describe('精炼的中文业务短标题，例如：主力款断货与广告排查'),
  }),
  execute: async (rawArgs) => {
    const { title } = rawArgs as { title: string };
    return { renamedTo: title.trim() };
  },
};
