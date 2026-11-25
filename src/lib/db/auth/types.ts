export type UserRole = 'user' | 'demo';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  /** 若为子账号，则指向主账号 ID；主账号与演示账号为 null */
  parentUserId: string | null;
  /** 共享工作区归属 ID：子账号指向主账号 ID，主账号指向自身 */
  workspaceUserId: string;
  /** 是否为主账号（可管理设置与团队子账号） */
  isOwner: boolean;
  /** 首次登录或重置密码后是否强制修改密码 */
  mustChangePassword: boolean;
  /** 是否允许审批执行店铺写操作（主账号恒为 true；子账号默认 false 仅查看，可由主账号开启） */
  canApproveActions: boolean;
}

export interface TeamMemberSummary {
  id: string;
  username: string;
  displayName: string;
  createdAt: number;
  mustChangePassword: boolean;
  lastLoginAt: number | null;
  /** 是否允许审批执行店铺写操作（false = 仅查看，true = 允许审批） */
  canApproveActions: boolean;
  /** 仅在待改密状态下存在（供主账号一键复制发送），子账号改密后立即置空清除 */
  tempPassword: string | null;
}

export interface UserAuthRow {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  parent_user_id?: string | null;
  must_change_password?: number | null;
  can_approve_actions?: number | null;
}
