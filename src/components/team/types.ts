export interface TeamMember {
  id: string;
  username: string;
  displayName: string;
  createdAt: number;
  mustChangePassword: boolean;
  lastLoginAt: number | null;
  canApproveActions: boolean;
  tempPassword: string | null;
}

export function formatLastLogin(ts: number | null): string {
  if (!ts) return '尚未登录';
  try {
    const d = new Date(ts);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '尚未登录';
  }
}

export function buildInviteTemplate(username: string, tempPassword: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return [
    '你的 SellBino 亚马逊智能运营工作台账号已开通：',
    origin ? `登录地址：${origin}` : null,
    `用户名：${username}`,
    `初始密码：${tempPassword}`,
    '（首次登录后系统会提示修改为你自己的专属密码）',
  ]
    .filter(Boolean)
    .join('\n');
}
