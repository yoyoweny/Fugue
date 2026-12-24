import { useRef, type CSSProperties } from 'react';
import { DaemonErrorView } from './app/DaemonErrorView';
import { FindInPageBar } from './app/FindInPageBar';
import { MainContentRouter } from './app/MainContentRouter';
import { OverlaysHost } from './app/OverlaysHost';
import { RightWorkbenchHost } from './app/RightWorkbenchHost';
import { resolveProviderTargetForStage } from './app/selectors';
import { StatusBannerBar } from './app/StatusBannerBar';
import { TopBar, TopLeftWindowToolbar } from './app/TopBar';
import { UpdateNoticeToast } from './app/UpdateNoticeToast';
import { useAppKeyboardShortcuts } from './app/useAppKeyboardShortcuts';
import { useAppLifecycle } from './app/useAppLifecycle';
import { useAppShellController } from './app/useAppShellController';
import { Sidebar } from './components/Sidebar';
import { FugueMark } from './components/ui/FugueMark';
import { isDesktopShell } from './services/desktop-bridge';
import { WorkbenchStore } from './state/workbench-store';

export function App() {
  const storeRef = useRef<WorkbenchStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = new WorkbenchStore();
  }
  const store = storeRef.current;

  const mainRef = useRef<HTMLElement | null>(null);
  const topLeftToolbarRef = useRef<HTMLDivElement | null>(null);

  const shell = useAppShellController(store);
  const { chrome, labs, locale, m } = shell;

  const lifecycle = useAppLifecycle({
    store,
    locale,
    themePreference: chrome.themePreference,
    updateNotice: chrome.updateNotice,
    updateToastHovered: shell.updateToastHovered,
    prefUpdateChannel: chrome.generalPreferences.updateChannel,
    anyDialogOpen: shell.anyDialogOpen,
    showRightWorkbench: shell.showRightWorkbench,
    hasActiveAgent: Boolean(shell.activeAgent),
    mainRef,
    topLeftToolbarRef,
    openSettings: shell.openSettings,
    onNewStandaloneChat: shell.handleNewStandaloneChat,
    onAddProjectFlow: shell.handleAddProjectFlow
  });

  const shortcuts = useAppKeyboardShortcuts({
    store,
    activeAgentId: chrome.activeAgentId,
    hasActiveAgent: Boolean(shell.activeAgent),
    isDaemonError: shell.isDaemonError,
    anyDialogOpen: shell.anyDialogOpen,
    settingsDialogOpen: shell.settingsDialogOpen,
    projectDialogOpen: shell.projectDialogOpen,
    accountSyncDialogOpen: shell.accountSyncDialogOpen,
    hasSettingsProject: Boolean(shell.settingsProject),
    hasActiveCitation: Boolean(chrome.activeCitation),
    mainRef,
    onToggleCommandPalette: () => shell.setCommandPaletteOpen((prev) => !prev),
    onToggleSettings: () => {
      shell.setSettingsDialogOpen((prev) => {
        if (!prev) {
          shell.setSettingsSection('general');
          shell.setSettingsNotice(null);
          shell.setSettingsInitialProviderId(null);
        }
        return !prev;
      });
    },
    onNewStandaloneChat: shell.handleNewStandaloneChat
  });

  if (isDesktopShell() && chrome.connectionMode === 'connecting') {
    return (
      <div className="fg-drag-region flex h-[100dvh] w-full items-center justify-center bg-[var(--surface-canvas)]">
        <FugueMark size={24} className="pointer-events-none text-[var(--ink-muted)] opacity-50" />
      </div>
    );
  }

  if (shell.isDaemonError) {
    return (
      <DaemonErrorView
        locale={locale}
        m={m}
        connectionNote={chrome.connectionNote}
        restarting={shell.restartingDaemon}
        onRestart={() => void shell.handleRestartDaemon()}
      />
    );
  }

  return (
    <div
      className="fg-shell-grid relative"
      style={{ '--right-panel-width': `${chrome.rightPanelWidth}px` } as CSSProperties}
      data-sidebar-open={chrome.sidebarOpen ? 'true' : 'false'}
      data-inspector-open={shell.showRightWorkbench ? 'true' : 'false'}
      data-right-panel-open={shell.showRightWorkbench ? 'true' : 'false'}
    >
      <TopLeftWindowToolbar
        locale={locale}
        m={m}
        modKey={shell.mod}
        macOverlay={shell.macOverlay}
        sidebarOpen={chrome.sidebarOpen}
        toolbarRef={topLeftToolbarRef}
        onToggleSidebar={() => store.toggleSidebar()}
        onNewStandaloneChat={shell.handleNewStandaloneChat}
      />

      <Sidebar
        locale={locale}
        isOpen={chrome.sidebarOpen}
        macOverlay={shell.macOverlay}
        projects={shell.realProjects}
        standaloneChats={shell.standaloneChats}
        getProjectAgents={(projectId) => store.getProjectAgents(projectId)}
        activeProjectId={chrome.activeProjectId}
        activeAgentId={chrome.activeAgentId}
        draftProjectId={chrome.newChatDraft?.projectId ?? null}
        isStandaloneDraft={Boolean(chrome.newChatDraft && !chrome.newChatDraft.projectId)}
        collabGroups={chrome.collabGroups}
        collabMembers={chrome.collabMembers}
        pendingApprovalAgentIds={shell.pendingApprovalAgentIds}
        hasAnyActiveModel={shell.hasAnyActiveModel}
        connectionMode={chrome.connectionMode}
        streamStatus={chrome.streamStatus}
        onSelectProject={(projectId) => {
          shell.setActiveCollabGroupId(null);
          store.selectProject(projectId);
          store.setActiveMainView('chat');
        }}
        onSelectAgent={(agentId) => {
          shell.setActiveCollabGroupId(null);
          store.selectAgent(agentId);
          store.setActiveMainView('chat');
        }}
        onNewStandaloneChat={shell.handleNewStandaloneChat}
        onAddProject={() => void shell.handleAddProjectFlow(false)}
        onCreateProjectAgent={shell.handleCreateProjectAgent}
        onOpenProjectSettings={(projectId) => store.openProjectSettings(projectId)}
        onRenameAgent={(agentId, displayName) => store.renameAgent(agentId, displayName)}
        onDeleteAgent={(agentId, worktreeAction) => store.deleteAgent(agentId, worktreeAction)}
        onInspectDeleteAgentSafety={(agentId) => store.inspectDeleteAgentSafety(agentId)}
        pinnedAgentIds={chrome.pinnedAgentIds}
        onTogglePinAgent={(agentId) => store.togglePinAgent(agentId)}
        pinnedProjectIds={chrome.pinnedProjectIds}
        onTogglePinProject={(projectId) => store.togglePinProject(projectId)}
        unreadAgentIds={shell.unreadAgentIdSet}
        onMarkAgentUnread={(agentId) => store.markAgentUnread(agentId)}
        archivedAgents={shell.archivedAgents}
        onToggleArchiveAgent={(agentId, archived) => store.archiveAgent(agentId, archived)}
        onOpenCommandPalette={() => shell.setCommandPaletteOpen(true)}
        onForkAgent={async (agentId) => {
          await store.forkAgent(agentId);
        }}
        onOpenCollab={(agentId, groupId) => {
          if (groupId) shell.setActiveCollabGroupId(groupId);
          if (agentId) store.selectAgent(agentId);
          store.setActiveMainView('collab');
        }}
        onOpenSettings={() => shell.openSettings('general')}
        onOpenProviders={() => shell.openSettings('providers')}
        onRetryConnection={() => void store.bootstrap()}
        onRestartDaemon={() => void shell.handleRestartDaemon()}
        updateState={chrome.updateState}
        onDownloadUpdate={() => void store.downloadUpdate({ silent: false })}
        onInstallUpdate={() => void store.installAndRestartUpdate()}
        onOpenUpdateSettings={() => shell.openSettings('general')}
        cloudStatus={chrome.cloudStatus}
        dismissedRelayDeviceIds={chrome.dismissedRelayDeviceIds}
        onTakeOverRemoteDevice={(device) => {
          void store
            .takeOverRemoteDevice(device)
            .then((taken) => {
              if (!taken) shell.openAccountSync();
            })
            .catch(() => shell.openAccountSync());
        }}
        onDismissRelayDevice={(deviceId) => store.dismissRelayDevice(deviceId)}
        onOpenAccountSync={shell.openAccountSync}
      />

      <main
        ref={mainRef}
        className={`fg-canvas-contain relative flex min-w-0 min-h-0 flex-col overflow-hidden bg-[var(--surface-canvas)] ${
          chrome.sidebarOpen ? 'fg-canvas-framed' : ''
        }`}
      >
        <TopBar
          m={m}
          modKey={shell.mod}
          sidebarOpen={chrome.sidebarOpen}
          macOverlay={shell.macOverlay}
          windowsOverlay={shell.windowsOverlay}
          showRightWorkbench={shell.showRightWorkbench}
          activeAgent={shell.activeAgent}
          activeProject={shell.activeProject}
          isStandaloneActive={shell.isStandaloneActive}
          isDraftMode={shell.isDraftMode}
          draftProject={shell.draftProject}
          draftProjectGit={shell.draftProjectGit}
          draftBranchName={shell.draftBranchName}
          isDraftWorktree={shell.isDraftWorktree}
          activeMainView={chrome.activeMainView}
          projectGroups={shell.projectGroups}
          teamCompletedCount={shell.teamCompletedCount}
          teamTotalTasks={shell.activeGroupTasks.length}
          pendingApprovalCount={shell.sortedPendingApprovals.length}
          activeDiffCount={shell.activeDiffCount}
          activeDiffTotals={shell.activeDiffTotals}
          activeSwarmSession={chrome.activeSwarmSession}
          activeSwarmWorkingCount={shell.activeSwarmWorkingCount}
          isSwarmLive={shell.isSwarmLive}
          onJumpToPendingApproval={() => {
            const first = shell.sortedPendingApprovals[0];
            if (first) store.selectAgent(first.agentId);
            store.setActiveMainView('chat');
          }}
          onSelectMainView={(view) => store.setActiveMainView(view)}
          onToggleWorkbench={() => {
            if (shell.isSwarmLive && !shell.showRightWorkbench) store.openRightPanel('swarm');
            else store.toggleInspector();
          }}
        />

        <StatusBannerBar
          alerts={chrome.systemAlerts}
          locale={locale}
          m={m}
          onOpenSettings={() => shell.openSettings('providers')}
          onRestartDaemon={() => {
            store.dismissSystemAlert('daemon-recovery');
            void shell.handleRestartDaemon();
          }}
          onRetryHistory={(projectId, agentId) => {
            store.dismissSystemAlert('history-error');
            void store.retryLoadAgentHistory(projectId, agentId);
          }}
          onDismiss={(id) => store.dismissSystemAlert(id)}
        />

        <FindInPageBar
          open={shortcuts.findBarOpen}
          query={shortcuts.findQuery}
          matches={shortcuts.findMatches}
          inputRef={shortcuts.findInputRef}
          m={m}
          onQueryChange={(next) => {
            shortcuts.setFindQuery(next);
            shortcuts.runFindQuery(next, { forward: true, findNext: false });
          }}
          onStepMatch={(forward) =>
            shortcuts.runFindQuery(shortcuts.findQuery, { forward, findNext: true })
          }
          onClose={shortcuts.closeFindBar}
        />

        <MainContentRouter
          store={store}
          locale={locale}
          m={m}
          activeAgent={shell.activeAgent}
          activeProject={shell.activeProject}
          isStandaloneActive={shell.isStandaloneActive}
          newChatDraft={chrome.newChatDraft}
          activeMainView={chrome.activeMainView}
          realProjects={shell.realProjects}
          allAgents={chrome.agents}
          projectAgents={shell.projectAgents}
          projectGroups={shell.projectGroups}
          activeGroup={shell.activeGroup}
          collabMembers={chrome.collabMembers}
          tasks={chrome.tasks}
          enabledModels={shell.enabledModels}
          enabledBridges={shell.enabledBridges}
          acpAgents={chrome.acpAgents}
          acpHealthById={chrome.acpHealthById}
          cloudStatus={chrome.cloudStatus}
          models={chrome.models}
          configuredModels={chrome.configuredModels}
          sendShortcut={chrome.sendShortcut}
          defaultExpandThinking={chrome.generalPreferences.defaultExpandThinking}
          hasAnyActiveModel={shell.hasAnyActiveModel}
          sortedPendingApprovals={shell.sortedPendingApprovals}
          labsSwarmEnabled={labs.labsSwarmEnabled}
          developerDiagnosticsEnabled={labs.developerDiagnosticsEnabled}
          onSelectCollabGroup={shell.setActiveCollabGroupId}
          onSendPrompt={shell.handleSendFromStage}
          onOpenProviders={() => shell.openSettings('providers')}
          onOpenProviderSettings={() =>
            shell.openSettings(
              'providers',
              null,
              resolveProviderTargetForStage(
                shell.activeAgent,
                chrome.newChatDraft,
                chrome.configuredModels,
                shell.activeModel,
                chrome.models
              )
            )
          }
          onOpenPermissionSettings={() => shell.openSettings('permissions')}
          onOpenAccountSync={shell.openAccountSync}
          onNewStandaloneChat={shell.handleNewStandaloneChat}
          onAddProject={(bindToDraft) => void shell.handleAddProjectFlow(bindToDraft)}
        />
      </main>

      {shell.showRightWorkbench && shell.activeAgent ? (
        <RightWorkbenchHost
          store={store}
          locale={locale}
          activeAgent={shell.activeAgent}
          activeProject={shell.activeProject}
          isStandaloneActive={shell.isStandaloneActive}
          activeModel={shell.activeModel}
          width={chrome.rightPanelWidth}
          sidebarOpen={chrome.sidebarOpen}
          occluded={shell.anyDialogOpen}
          developerDiagnosticsEnabled={labs.developerDiagnosticsEnabled}
          labsSwarmEnabled={labs.labsSwarmEnabled}
          onSendPrompt={(prompt) => shell.handleSendFromStage(prompt)}
        />
      ) : (
        <div aria-hidden="true" className="min-w-0 min-h-0 overflow-hidden" />
      )}

      <OverlaysHost
        store={store}
        locale={locale}
        macOverlay={shell.macOverlay}
        realProjects={shell.realProjects}
        activeProject={shell.activeProject}
        activeAgent={shell.activeAgent}
        isStandaloneActive={shell.isStandaloneActive}
        enabledModels={shell.enabledModels}
        settingsProject={shell.settingsProject}
        commandPaletteOpen={shell.commandPaletteOpen}
        onCloseCommandPalette={() => shell.setCommandPaletteOpen(false)}
        projectDialogOpen={shell.projectDialogOpen}
        projectDialogBindToDraft={shell.projectDialogBindToDraft}
        onCloseProjectDialog={() => {
          shell.setProjectDialogOpen(false);
          shell.setProjectDialogBindToDraft(false);
        }}
        accountSyncDialogOpen={shell.accountSyncDialogOpen}
        onCloseAccountSync={() => shell.setAccountSyncDialogOpen(false)}
        settingsDialogOpen={shell.settingsDialogOpen}
        settingsSection={shell.settingsSection}
        settingsInitialProviderId={shell.settingsInitialProviderId}
        settingsNotice={shell.settingsNotice}
        onOpenSettings={(section) => shell.openSettings(section)}
        onCloseSettings={() => {
          shell.setSettingsDialogOpen(false);
          shell.setSettingsNotice(null);
          shell.setSettingsInitialProviderId(null);
        }}
        dataDirPath={lifecycle.dataDirPath}
        updateChannel={lifecycle.updateChannel}
        onChangeUpdateChannel={lifecycle.handleChangeUpdateChannel}
        onChangeLocale={lifecycle.handleChangeLocale}
        onSelectAgent={(agentId) => {
          shell.setActiveCollabGroupId(null);
          store.selectAgent(agentId);
          store.setActiveMainView('chat');
        }}
        onSelectProject={(projectId) => {
          shell.setActiveCollabGroupId(null);
          store.selectProject(projectId);
          store.setActiveMainView('chat');
        }}
        onNewStandaloneChat={shell.handleNewStandaloneChat}
        onRestartDaemon={shell.handleRestartDaemon}
        developerDiagnosticsEnabled={labs.developerDiagnosticsEnabled}
        onToggleDeveloperDiagnostics={labs.setDeveloperDiagnosticsEnabled}
        labsSwarmEnabled={labs.labsSwarmEnabled}
        onToggleLabsSwarm={labs.setLabsSwarmEnabled}
        activeDirectoryGrants={shell.activeDirectoryGrants}
        onRevokeDirectoryGrant={labs.revokeDirectoryGrant}
      />

      <UpdateNoticeToast
        notice={chrome.updateNotice}
        currentVersion={chrome.updateState.currentVersion}
        m={m}
        onHoverChange={shell.setUpdateToastHovered}
        onDismiss={() => store.dismissUpdateNotice()}
        onRetry={() => {
          store.dismissUpdateNotice();
          void store.checkForUpdate({ silent: false, source: 'menu' });
        }}
        onOpenManualDownload={() => {
          store.dismissUpdateNotice();
          void store.downloadUpdate({ silent: false });
        }}
      />
    </div>
  );
}
