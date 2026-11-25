'use client';

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Code2,
  History,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  X,
} from 'lucide-react';
import { AccountModal } from '@/components/AccountModal';
import { AuthScreen } from '@/components/AuthScreen';
import { ChatPanel } from '@/components/ChatPanel';
import { HeaderBar } from '@/components/HeaderBar';
import { SandboxPreview } from '@/components/SandboxPreview';
import { SessionSidebar } from '@/components/SessionSidebar';
import { SettingsModal } from '@/components/SettingsModal';
import { TeamModal } from '@/components/TeamModal';
import { Tooltip } from '@/components/Tooltip';
import { CheckpointPanel, TraceTimeline } from '@/components/TracePanel';
import { useAuth } from '@/hooks/useAuth';
import { useHarnessSession } from '@/hooks/useHarnessSession';
import { useTheme } from '@/hooks/useTheme';

export default function SellBinoWorkspace() {
  const [rightTab, setRightTab] = useState<'trace' | 'sandbox' | 'checkpoints'>('trace');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [showTeam, setShowTeam] = useState(false);
  const { theme, preference, setThemePreference, toggleTheme } = useTheme();
  const auth = useAuth();
  const readyUserId = auth.user && !auth.user.mustChangePassword ? auth.user.id : null;
  const session = useHarnessSession(readyUserId, () => {
    setRightTab('sandbox');
    setRightCollapsed(false);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setMobileInspectorOpen(true);
    }
  });

  if (auth.loading) {
    return (
      <div className="h-dvh flex items-center justify-center">
        <div className="inline-flex items-center gap-2 text-xs text-[var(--sb-text-muted)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--sb-accent)]" />
          <span>正在验证登录状态...</span>
        </div>
      </div>
    );
  }

  if (!auth.user || auth.user.mustChangePassword) {
    return (
      <AuthScreen
        theme={theme}
        registrationOpen={auth.registrationOpen}
        sessionNotice={auth.sessionExpiredNotice}
        pendingPasswordUser={auth.user?.mustChangePassword ? auth.user : null}
        onToggleTheme={toggleTheme}
        onLogin={auth.login}
        onRegister={auth.register}
        onLoginDemo={auth.loginDemo}
        onChangePassword={auth.changePassword}
        onCancelPendingPassword={() => void auth.logout()}
      />
    );
  }

  const isDemo = auth.user.role === 'demo';
  const isOwner = !isDemo && auth.user.isOwner !== false;
  const activeSession = session.sessions.find((s) => s.id === session.activeSessionId);
  const sessionTitle = activeSession?.title || '新运营会话';

  return (
    <div className="h-dvh flex flex-col p-2 sm:p-3 gap-2 sm:gap-3 overflow-hidden">
      <HeaderBar
        user={auth.user}
        themePreference={preference}
        onChangeThemePreference={setThemePreference}
        onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
        onCreateSession={session.createSession}
        onOpenSettings={() => {
          if (isOwner) setShowSettings(true);
        }}
        onOpenAccount={() => {
          if (!isDemo) setShowAccount(true);
        }}
        onOpenTeam={() => {
          if (isOwner) setShowTeam(true);
        }}
        onLogout={() => {
          setShowSettings(false);
          setShowAccount(false);
          setShowTeam(false);
          setMobileSidebarOpen(false);
          setMobileInspectorOpen(false);
          void auth.logout();
        }}
      />

      <div className="flex-1 flex gap-2 sm:gap-3 min-h-0">
        <SessionSidebar
          user={auth.user}
          themePreference={preference}
          sessions={session.sessions}
          activeSessionId={session.activeSessionId}
          runningSessionId={session.runningSessionId}
          unreadSessionIds={session.unreadSessionIds}
          collapsed={sidebarCollapsed}
          mobileOpen={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
          onCreate={session.createSession}
          onSelect={session.switchSession}
          onDuplicate={session.duplicateSession}
          onRename={session.renameSession}
          onDelete={session.deleteSession}
          onChangeThemePreference={setThemePreference}
          onOpenSettings={() => {
            if (isOwner) setShowSettings(true);
          }}
          onOpenAccount={() => {
            if (!isDemo) setShowAccount(true);
          }}
          onOpenTeam={() => {
            if (isOwner) setShowTeam(true);
          }}
          onLogout={() => {
            setShowSettings(false);
            setShowAccount(false);
            setShowTeam(false);
            setMobileSidebarOpen(false);
            setMobileInspectorOpen(false);
            void auth.logout();
          }}
        />

        <ChatPanel
          userId={auth.user.id}
          sessionId={session.activeSessionId}
          draftReady={session.hydrated}
          sessionTitle={sessionTitle}
          messages={session.messages}
          pendingApprovalBatch={session.pendingApprovalBatch}
          status={session.status}
          isCompacting={session.isCompacting}
          totalTokens={session.totalTokens}
          models={session.modelRegistry.models}
          activeModel={session.activeModel}
          queuedPrompts={session.queuedPrompts}
          onSelectModel={session.setActiveModelId}
          onSend={session.sendPrompt}
          onRemoveQueued={session.removeQueuedPrompt}
          onSteerQueued={session.steerQueuedPrompt}
          onSubmitApprovalBatch={session.submitApprovalBatch}
          onOpenSandbox={() => {
            setRightTab('sandbox');
            setRightCollapsed(false);
            if (typeof window !== 'undefined' && window.innerWidth < 1024) {
              setMobileInspectorOpen(true);
            }
          }}
          onOpenSettings={() => {
            if (isOwner) setShowSettings(true);
          }}
          onCreateSession={session.createSession}
          onOpenMobileInspector={() => setMobileInspectorOpen(true)}
          hasInspectorActivity={session.traces.length > 0 || Boolean(session.artifact)}
          canOpenSettings={isOwner}
          canApproveActions={auth.user.canApproveActions !== false}
        />

        {rightCollapsed ? (
          <div className="hidden lg:flex flex-col items-center gap-2 glass-panel rounded-2xl py-3 px-1.5 shrink-0">
            <Tooltip content="展开右侧面板" side="left">
              <button
                type="button"
                onClick={() => setRightCollapsed(false)}
                aria-label="展开右侧面板"
                className="p-2 rounded-xl glass-card glass-card-interactive text-[var(--sb-text-muted)] hover:text-[var(--sb-text)] cursor-pointer"
              >
                <PanelRightOpen className="w-4 h-4" />
              </button>
            </Tooltip>
            <Tooltip content="查看执行轨迹" side="left">
              <button
                type="button"
                onClick={() => {
                  setRightTab('trace');
                  setRightCollapsed(false);
                }}
                aria-label="查看执行轨迹"
                className="relative p-2 rounded-xl glass-card glass-card-interactive text-[var(--sb-text-muted)] hover:text-[var(--sb-accent)] cursor-pointer"
              >
                <Activity className="w-4 h-4" />
                {session.traces.length > 0 && (
                  <span
                    style={{ background: 'var(--sb-accent)' }}
                    className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full"
                  />
                )}
              </button>
            </Tooltip>
            <Tooltip content="查看隔离沙盒" side="left">
              <button
                type="button"
                onClick={() => {
                  setRightTab('sandbox');
                  setRightCollapsed(false);
                }}
                aria-label="查看隔离沙盒"
                className="relative p-2 rounded-xl glass-card glass-card-interactive text-[var(--sb-text-muted)] hover:text-teal-500 cursor-pointer"
              >
                <Code2 className="w-4 h-4" />
                {session.artifact && (
                  <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-teal-500" />
                )}
              </button>
            </Tooltip>
            <Tooltip content="查看快照回滚" side="left">
              <button
                type="button"
                onClick={() => {
                  setRightTab('checkpoints');
                  setRightCollapsed(false);
                }}
                aria-label="查看快照回滚"
                className="p-2 rounded-xl glass-card glass-card-interactive text-[var(--sb-text-muted)] hover:text-amber-500 cursor-pointer"
              >
                <History className="w-4 h-4" />
              </button>
            </Tooltip>
          </div>
        ) : (
          <aside className="w-[36%] max-w-[520px] min-w-[330px] hidden lg:flex flex-col glass-panel rounded-2xl overflow-hidden">
            <div className="h-11 shrink-0 hairline-b px-2.5 flex items-center justify-between gap-1">
              <div className="flex items-center gap-1 min-w-0">
                <TabButton
                  active={rightTab === 'trace'}
                  onClick={() => setRightTab('trace')}
                  icon={<Activity className="w-3.5 h-3.5 text-[var(--sb-accent)]" />}
                  label="执行轨迹"
                  count={session.traces.length}
                />
                <TabButton
                  active={rightTab === 'sandbox'}
                  onClick={() => setRightTab('sandbox')}
                  icon={<Code2 className="w-3.5 h-3.5 text-teal-500" />}
                  label="隔离沙盒"
                  dot={Boolean(session.artifact)}
                />
                <TabButton
                  active={rightTab === 'checkpoints'}
                  onClick={() => setRightTab('checkpoints')}
                  icon={<History className="w-3.5 h-3.5 text-amber-500" />}
                  label="快照回滚"
                  count={session.checkpoints.length}
                />
              </div>

              <Tooltip content="收起右侧面板" side="bottom">
                <button
                  type="button"
                  onClick={() => setRightCollapsed(true)}
                  aria-label="收起右侧面板"
                  className="p-1.5 rounded-lg text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer shrink-0"
                >
                  <PanelRightClose className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            </div>

            <div className="flex-1 min-h-0">
              {rightTab === 'trace' && <TraceTimeline traces={session.traces} />}
              {rightTab === 'sandbox' && (
                <SandboxPreview
                  artifact={session.artifact}
                  theme={theme}
                  isHealing={session.status === 'self_healing'}
                  onRuntimeError={session.reportSandboxError}
                />
              )}
              {rightTab === 'checkpoints' && (
                <CheckpointPanel
                  checkpoints={session.checkpoints}
                  onRestore={session.restoreCheckpoint}
                />
              )}
            </div>
          </aside>
        )}
      </div>

      {/* 移动 / 平板端右侧检查器抽屉（< lg 可通过顶栏图标或打开沙盒触发） */}
      {mobileInspectorOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={() => setMobileInspectorOpen(false)}
            className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[4px]"
          >
            <aside
              onClick={(e) => e.stopPropagation()}
              style={{
                background: 'var(--sb-bg)',
                borderLeft: '0.5px solid var(--sb-panel-border)',
              }}
              className="w-[92vw] max-w-[460px] h-dvh flex flex-col overflow-hidden animate-sb-slide-right"
            >
              <div className="h-12 shrink-0 hairline-b px-3 flex items-center justify-between gap-1">
                <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
                  <TabButton
                    active={rightTab === 'trace'}
                    onClick={() => setRightTab('trace')}
                    icon={<Activity className="w-3.5 h-3.5 text-[var(--sb-accent)]" />}
                    label="轨迹"
                    count={session.traces.length}
                  />
                  <TabButton
                    active={rightTab === 'sandbox'}
                    onClick={() => setRightTab('sandbox')}
                    icon={<Code2 className="w-3.5 h-3.5 text-teal-500" />}
                    label="沙盒"
                    dot={Boolean(session.artifact)}
                  />
                  <TabButton
                    active={rightTab === 'checkpoints'}
                    onClick={() => setRightTab('checkpoints')}
                    icon={<History className="w-3.5 h-3.5 text-amber-500" />}
                    label="快照"
                    count={session.checkpoints.length}
                  />
                </div>
                <Tooltip content="关闭" side="bottom">
                  <button
                    type="button"
                    aria-label="关闭检查器"
                    onClick={() => setMobileInspectorOpen(false)}
                    className="p-1.5 rounded-lg text-[var(--sb-text-subtle)] hover:text-[var(--sb-text)] transition cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </Tooltip>
              </div>
              <div className="flex-1 min-h-0">
                {rightTab === 'trace' && <TraceTimeline traces={session.traces} />}
                {rightTab === 'sandbox' && (
                  <SandboxPreview
                    artifact={session.artifact}
                    theme={theme}
                    isHealing={session.status === 'self_healing'}
                    onRuntimeError={session.reportSandboxError}
                  />
                )}
                {rightTab === 'checkpoints' && (
                  <CheckpointPanel
                    checkpoints={session.checkpoints}
                    onRestore={(id) => {
                      session.restoreCheckpoint(id);
                      setMobileInspectorOpen(false);
                    }}
                  />
                )}
              </div>
            </aside>
          </div>,
          document.body
        )}

      {!isDemo && (
        <AccountModal
          open={showAccount}
          user={auth.user}
          onUpdateAccount={auth.updateAccount}
          onClose={() => setShowAccount(false)}
        />
      )}

      {isOwner && (
        <>
          <SettingsModal
            open={showSettings}
            registry={session.modelRegistry}
            onSaveRegistry={session.saveModelRegistry}
            onOpenPatrolSession={(sid) => void session.refreshSessions(sid)}
            onClose={() => setShowSettings(false)}
          />
          <TeamModal open={showTeam} onClose={() => setShowTeam(false)} />
        </>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
  count,
  dot,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  count?: number;
  dot?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      style={{ background: active ? 'var(--sb-pill-active-bg)' : 'transparent' }}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
        active ? 'text-[var(--sb-text)]' : 'text-[var(--sb-text-muted)] hover:text-[var(--sb-text)]'
      }`}
    >
      {icon}
      {label}
      {count !== undefined && count > 0 && (
        <span className="px-1.5 py-0.2 rounded-full bg-indigo-500/10 text-indigo-500 text-[10px] font-semibold">
          {count}
        </span>
      )}
      {dot && <span className="w-1.5 h-1.5 rounded-full bg-teal-500" />}
    </button>
  );
}
