'use client';

import { useEffect, useState } from 'react';
import {
  Activity,
  Code2,
  PanelRightClose,
  PanelRightOpen,
  X,
} from 'lucide-react';
import { AccountModal } from '@/components/AccountModal';
import { AuthScreen } from '@/components/AuthScreen';
import { sessionDisplayTitle } from '@/components/chat/slash-commands';
import { ChatPanel } from '@/components/ChatPanel';
import { HeaderBar } from '@/components/HeaderBar';
import { SandboxPreview } from '@/components/SandboxPreview';
import { SessionSidebar } from '@/components/SessionSidebar';
import { SettingsModal } from '@/components/SettingsModal';
import { TeamModal } from '@/components/TeamModal';
import { Tooltip } from '@/components/Tooltip';
import { TraceTimeline } from '@/components/TracePanel';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';
import { useHarnessSession } from '@/hooks/useHarnessSession';
import { useTheme } from '@/hooks/useTheme';

export default function SellBinoWorkspace() {
  const [rightTab, setRightTab] = useState<'trace' | 'sandbox'>('trace');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(true);
  const [drawer, setDrawer] = useState<'sessions' | 'inspector' | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [showTeam, setShowTeam] = useState(false);
  const { theme, preference, setThemePreference, toggleTheme } = useTheme();
  const auth = useAuth();
  const readyUserId = auth.user && !auth.user.mustChangePassword ? auth.user.id : null;

  const openSandbox = () => {
    setRightTab('sandbox');
    if (window.matchMedia('(min-width: 1024px)').matches) setRightCollapsed(false);
    else setDrawer('inspector');
  };
  const session = useHarnessSession(readyUserId, openSandbox);

  // Sheet 使用 Portal，跨过工作台断点时同时释放模态焦点和背景滚动锁。
  useEffect(() => {
    if (!drawer) return;
    const query = window.matchMedia(drawer === 'sessions' ? '(min-width: 768px)' : '(min-width: 1024px)');
    const closeDrawer = () => {
      if (query.matches) setDrawer(null);
    };
    query.addEventListener('change', closeDrawer);
    return () => query.removeEventListener('change', closeDrawer);
  }, [drawer]);

  if (auth.loading) {
    return (
      <div className="h-dvh flex items-center justify-center">
        <div className="inline-flex items-center gap-2 text-xs text-[var(--sb-text-muted)]">
          <Spinner aria-hidden />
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
  const canApproveActions = auth.user.canApproveActions !== false;
  const canOpenSettings = isOwner || (!isDemo && canApproveActions);
  const activeSession = session.sessions.find((s) => s.id === session.activeSessionId);
  const sessionTitle = activeSession ? sessionDisplayTitle(activeSession) : '新运营会话';

  const userMenu = {
    user: auth.user,
    themePreference: preference,
    onChangeThemePreference: setThemePreference,
    onOpenSettings: canOpenSettings ? () => {
      setDrawer(null);
      setShowSettings(true);
    } : undefined,
    onOpenAccount: !isDemo ? () => {
      setDrawer(null);
      setShowAccount(true);
    } : undefined,
    onOpenTeam: isOwner ? () => {
      setDrawer(null);
      setShowTeam(true);
    } : undefined,
    onLogout: () => {
      setShowSettings(false);
      setShowAccount(false);
      setShowTeam(false);
      setDrawer(null);
      void auth.logout();
    },
  };

  const renderInspector = (mobile: boolean) => (
    <Tabs
      value={rightTab}
      onValueChange={(value) => {
        if (value === 'trace' || value === 'sandbox') setRightTab(value);
      }}
      className="h-full min-h-0 gap-0 bg-background"
    >
      <div className="flex h-14 md:h-16 shrink-0 items-center justify-between gap-2 px-3">
        <TabsList aria-label="执行工具" className="min-w-0">
          <TabsTrigger value="trace" className="cursor-pointer">
            <Activity data-icon="inline-start" />
            执行轨迹
            {session.traces.length > 0 && (
              <span className="text-xs tabular-nums text-muted-foreground">{session.traces.length}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="sandbox" className="cursor-pointer">
            <Code2 data-icon="inline-start" />
            隔离沙盒
            {session.artifact && <span className="size-1.5 shrink-0 rounded-full bg-primary" />}
          </TabsTrigger>
        </TabsList>
        {mobile ? (
          <SheetClose
            aria-label="关闭检查器"
            render={<Button variant="ghost" size="icon" className="size-11" />}
          >
            <X />
          </SheetClose>
        ) : (
          <Tooltip content="收起右侧面板" side="bottom">
            <Button variant="ghost" size="icon" onClick={() => setRightCollapsed(true)} aria-label="收起右侧面板">
              <PanelRightClose />
            </Button>
          </Tooltip>
        )}
      </div>
      <TabsContent value="trace" className="min-h-0">
        <TraceTimeline
          traces={session.traces}
          checkpoints={session.checkpoints}
          busy={session.status === 'running' || session.status === 'self_healing'}
          onRestoreCheckpoint={(cp) => {
            session.restoreCheckpoint(cp);
            if (mobile) setDrawer(null);
          }}
        />
      </TabsContent>
      <TabsContent value="sandbox" className="min-h-0">
        <SandboxPreview
          artifact={session.artifact}
          theme={theme}
          isHealing={session.status === 'self_healing'}
          onRuntimeError={session.reportSandboxError}
        />
      </TabsContent>
    </Tabs>
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <h1 className="sr-only max-md:hidden">SellBino · 亚马逊店铺运营助手</h1>
      <HeaderBar
        onOpenMobileSidebar={() => setDrawer('sessions')}
        onCreateSession={session.createSession}
      />

      <div className="flex min-h-0 flex-1">
        <SessionSidebar
          userMenu={userMenu}
          sessions={session.sessions}
          activeSessionId={session.activeSessionId}
          runningSessionIds={session.runningSessionIds}
          unreadSessionIds={session.unreadSessionIds}
          collapsed={sidebarCollapsed}
          mobileOpen={drawer === 'sessions'}
          onCloseMobile={() => setDrawer(null)}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
          onCreate={session.createSession}
          onSelect={session.switchSession}
          onDuplicate={session.duplicateSession}
          onRename={session.renameSession}
          onDelete={session.deleteSession}
        />

        <div className="flex min-w-0 flex-1 overflow-hidden bg-background text-foreground">
          <ChatPanel
            userId={auth.user.id}
            sessionId={session.activeSessionId}
            draftReady={session.hydrated}
            sessions={session.sessions}
            onOpenSession={session.switchSession}
            sessionTitle={sessionTitle}
            messages={session.messages}
            pendingApprovalBatch={session.pendingApprovalBatch}
            status={session.status}
            isCompacting={session.isCompacting}
            models={session.modelRegistry.models}
            activeModel={session.activeModel}
            queuedPrompts={session.queuedPrompts}
            onSelectModel={session.setActiveModelId}
            onSend={session.sendPrompt}
            onStop={session.stopCurrentRun}
            onRetryMessage={session.retryMessage}
            onRemoveQueued={session.removeQueuedPrompt}
            onSteerQueued={session.steerQueuedPrompt}
            onSubmitApprovalBatch={session.submitApprovalBatch}
            inspectorActions={rightCollapsed && (
              <div className="hidden items-center gap-1 lg:flex">
                <Button
                  variant="navigation"
                  size="sm"
                  aria-label="查看执行轨迹"
                  onClick={() => { setRightTab('trace'); setRightCollapsed(false); }}
                >
                  <Activity data-icon="inline-start" />
                  执行轨迹
                  {session.traces.length > 0 && <span className="tabular-nums text-ink">{session.traces.length}</span>}
                </Button>
                <Button variant="navigation" size="sm" onClick={openSandbox} aria-label="查看隔离沙盒">
                  <Code2 data-icon="inline-start" />
                  沙盒
                  {session.artifact && <span className="size-1.5 rounded-full bg-ink" />}
                </Button>
                <Tooltip content="展开右侧面板" side="bottom">
                  <Button
                    variant="navigation" size="icon-sm"
                    onClick={() => setRightCollapsed(false)} aria-label="展开右侧面板"
                  >
                    <PanelRightOpen />
                  </Button>
                </Tooltip>
              </div>
            )}
            onOpenSandbox={openSandbox}
            onOpenSettings={() => userMenu.onOpenSettings?.()}
            onCreateSession={session.createSession}
            onOpenMobileInspector={() => setDrawer('inspector')}
            hasInspectorActivity={session.traces.length > 0 || Boolean(session.artifact)}
            canOpenSettings={canOpenSettings}
            canApproveActions={canApproveActions}
          />

          {!rightCollapsed && (
            <aside className="hidden w-[36%] min-w-[340px] max-w-[520px] shrink-0 flex-col overflow-hidden border-l border-divider lg:flex">
              {drawer !== 'inspector' && renderInspector(false)}
            </aside>
          )}
        </div>
      </div>

      <Sheet open={drawer === 'inspector'} onOpenChange={(open) => { if (!open) setDrawer(null); }}>
        <SheetContent
          side="right"
          showCloseButton={false}
          className="gap-0 overflow-hidden data-[side=right]:w-[92vw] data-[side=right]:sm:max-w-[460px]"
        >
          <SheetTitle className="sr-only">执行轨迹与沙盒</SheetTitle>
          {renderInspector(true)}
        </SheetContent>
      </Sheet>

      {!isDemo && (
        <AccountModal
          open={showAccount}
          user={auth.user}
          onUpdateAccount={auth.updateAccount}
          onClose={() => setShowAccount(false)}
        />
      )}

      {canOpenSettings && (
        <SettingsModal
          open={showSettings}
          isOwner={isOwner}
          registry={session.modelRegistry}
          onSaveRegistry={session.saveModelRegistry}
          onOpenPatrolSession={(sid) => void session.refreshSessions(sid)}
          onClose={() => setShowSettings(false)}
        />
      )}

      {isOwner && <TeamModal open={showTeam} onClose={() => setShowTeam(false)} />}
    </div>
  );
}
