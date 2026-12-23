import { createPortal } from 'react-dom';
import {
  Archive,
  CaretDown,
  CaretRight,
  CheckCircle,
  MagnifyingGlass,
  NotePencil,
  PushPinSimple
} from '@phosphor-icons/react';
import type { AgentInstanceSummary } from '@fugue/protocol';
import { getMessages, modKeyLabel } from '../i18n';
import {
  AgentContextMenuPanel,
  AgentContextMenuPortal,
  copyTextToClipboard
} from './sidebar/AgentContextMenu';
import { CrossDeviceRelayBar } from './sidebar/CrossDeviceRelayBar';
import { DirtyWorktreeDeleteModal } from './sidebar/DirtyWorktreeDeleteModal';
import { ProjectTreeSection } from './sidebar/ProjectTreeSection';
import { SidebarFooter } from './sidebar/SidebarFooter';
import { ThreadRow } from './sidebar/ThreadRow';
import type { SidebarProps } from './sidebar/types';
import { useSidebarController } from './sidebar/useSidebarController';
import { FugueMark } from './ui/FugueMark';

export { AgentContextMenuPanel, type SidebarProps };

export function Sidebar(props: SidebarProps) {
  const {
    locale,
    isOpen,
    macOverlay,
    getProjectAgents,
    activeProjectId,
    activeAgentId,
    draftProjectId = null,
    isStandaloneDraft = false,
    collabGroups,
    collabMembers,
    pendingApprovalAgentIds,
    onSelectProject,
    onSelectAgent,
    onNewStandaloneChat,
    onAddProject,
    onCreateProjectAgent,
    onOpenProjectSettings,
    onTogglePinAgent,
    onTogglePinProject,
    unreadAgentIds,
    onMarkAgentUnread,
    onToggleArchiveAgent,
    onOpenCommandPalette,
    onForkAgent,
    onOpenCollab,
    onOpenSettings,
    updateState,
    onInstallUpdate,
    onOpenUpdateSettings,
    cloudStatus,
    dismissedRelayDeviceIds,
    onTakeOverRemoteDevice,
    onDismissRelayDevice,
    onOpenAccountSync
  } = props;

  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const mod = modKeyLabel();
  const ctrl = useSidebarController(props);

  const renderThreadRow = (agent: AgentInstanceSummary, badgeText?: string) => {
    const isActive = !isStandaloneDraft && !draftProjectId && agent.agentId === activeAgentId;
    return (
      <ThreadRow
        key={agent.agentId}
        agent={agent}
        locale={locale}
        m={m}
        isActive={isActive}
        isRenaming={ctrl.renamingAgentId === agent.agentId}
        renameDraft={ctrl.renameDraft}
        isConfirmingDelete={ctrl.confirmDeleteId === agent.agentId}
        deletingAgentId={ctrl.deletingAgentId}
        isMenuOpen={ctrl.contextMenu?.agent.agentId === agent.agentId}
        isPinned={ctrl.pinnedSet.has(agent.agentId)}
        isUnread={Boolean(unreadAgentIds?.has(agent.agentId) && !isActive)}
        needsApproval={pendingApprovalAgentIds.has(agent.agentId)}
        badgeText={badgeText}
        confirmActionsRef={ctrl.confirmActionsRef}
        onSelect={(id) => {
          ctrl.setConfirmDeleteId(null);
          ctrl.setContextMenu(null);
          onSelectAgent(id);
        }}
        onRenameDraftChange={ctrl.setRenameDraft}
        onCommitRename={ctrl.commitRename}
        onCancelRename={() => ctrl.setRenamingAgentId(null)}
        onConfirmDelete={(a) => void ctrl.handleRequestDeleteAgent(a)}
        onCancelDelete={() => ctrl.setConfirmDeleteId(null)}
        onOpenContextMenu={ctrl.openAgentContextMenu}
        onCloseContextMenu={() => ctrl.setContextMenu(null)}
      />
    );
  };

  return (
    <nav
      aria-label={m.sidebar.projectsSection}
      aria-hidden={!isOpen}
      data-testid="sidebar-nav"
      className="min-w-0 min-h-0 overflow-hidden bg-[var(--surface-rail)] select-none"
    >
      <div
        className={`flex h-full w-[var(--sidebar-width,240px)] flex-col transition-opacity duration-200 ${
          isOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* 40px Titlebar Drag Header with macOS traffic-light clearance */}
        <div
          className={`fg-drag-region flex h-[40px] shrink-0 items-center pr-3 ${
            macOverlay ? 'pl-[112px]' : 'pl-[46px]'
          }`}
        >
          <div className="pointer-events-none flex items-center gap-2 text-[var(--ink-primary)]">
            <FugueMark size={15} />
            <span className="text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
              Fugue
            </span>
          </div>
        </div>

        {/* Top: STRICTLY Two Lightweight Buttons — New Chat + Search (Cmd/Ctrl+K) */}
        <div className="flex items-center gap-1.5 px-3 pt-1.5 pb-3" data-testid="sidebar-top-actions">
          <button
            type="button"
            aria-current={isStandaloneDraft ? 'page' : undefined}
            data-testid="sidebar-new-chat-btn"
            onClick={onNewStandaloneChat}
            className={`flex h-[34px] min-w-0 flex-1 items-center justify-between rounded-[10px] px-3 text-[13px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] transition-colors duration-150 cursor-pointer ${
              isStandaloneDraft
                ? 'bg-[var(--surface-active)] ring-[var(--accent-focus-ring)]'
                : 'bg-[var(--surface-elevated)]/75 hover:bg-[var(--surface-elevated)]'
            }`}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <NotePencil size={14.5} weight="regular" className="shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />
              <span className="truncate">{m.sidebar.newChat}</span>
            </span>
            <span className="shrink-0 font-mono text-[11px] text-[var(--ink-muted)]">{mod}N</span>
          </button>

          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label={zh ? `搜索 (${mod}K)` : `Search (${mod}K)`}
            title={zh ? `搜索 (${mod}K)` : `Search (${mod}K)`}
            data-testid="sidebar-cmdk-trigger"
            className="inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[10px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors duration-150 cursor-pointer"
          >
            <MagnifyingGlass size={15} weight="regular" aria-hidden="true" />
          </button>
        </div>

        {/* Quiet Cross-Device Live Relay Bar (rendered ONLY when another paired device is running) */}
        {cloudStatus && onTakeOverRemoteDevice && onDismissRelayDevice && (
          <CrossDeviceRelayBar
            locale={locale}
            cloudStatus={cloudStatus}
            dismissedDeviceIds={dismissedRelayDeviceIds}
            onTakeOverDevice={onTakeOverRemoteDevice}
            onDismissDevice={onDismissRelayDevice}
          />
        )}

        {/* Body: Pinned -> Projects (<= 2 levels) -> Standalone -> Archived */}
        <div className="fg-scroll-contain flex-1 min-h-0 overflow-y-auto px-3 pb-4 flex flex-col gap-5">
          {ctrl.pinnedEntries.length > 0 && (
            <section className="flex flex-col gap-1" data-testid="sidebar-pinned-section">
              <div className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium tracking-[0.03em] text-[var(--ink-muted)]">
                <PushPinSimple size={11} weight="regular" aria-hidden="true" />
                <span>{zh ? '置顶' : 'Pinned'}</span>
              </div>
              <ul className="flex flex-col gap-0.5" role="list">
                {ctrl.pinnedEntries.map(({ agent, projectName }) =>
                  renderThreadRow(agent, projectName)
                )}
              </ul>
            </section>
          )}

          <ProjectTreeSection
            locale={locale}
            m={m}
            projects={ctrl.sortedProjects}
            pinnedProjectSet={ctrl.pinnedProjectSet}
            pinnedAgentSet={ctrl.pinnedSet}
            collapsedProjects={ctrl.collapsedProjects}
            activeProjectId={activeProjectId}
            draftProjectId={draftProjectId}
            isStandaloneDraft={isStandaloneDraft}
            collabGroups={collabGroups}
            collabMembers={collabMembers}
            getProjectAgents={getProjectAgents}
            onAddProject={onAddProject}
            onSelectProject={onSelectProject}
            onToggleCollapseProject={(id, nextCollapsed) =>
              ctrl.setCollapsedProjects((prev) => ({ ...prev, [id]: nextCollapsed }))
            }
            onTogglePinProject={onTogglePinProject}
            onCreateProjectAgent={onCreateProjectAgent}
            onOpenProjectSettings={onOpenProjectSettings}
            onOpenCollab={onOpenCollab}
            renderThreadRow={renderThreadRow}
          />

          <section className="flex flex-col gap-1" data-testid="sidebar-standalone-section">
            <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium tracking-[0.03em] text-[var(--ink-muted)]">
              <span>{zh ? '独立对话' : m.sidebar.chatsSection}</span>
            </div>
            {ctrl.unpinnedStandaloneChats.length === 0 ? (
              <p className="px-2.5 py-1 text-[12px] text-[var(--ink-muted)]">
                {m.sidebar.emptyChats}
              </p>
            ) : (
              <ul className="flex flex-col gap-0.5" role="list">
                {ctrl.unpinnedStandaloneChats.map((agent) => renderThreadRow(agent))}
              </ul>
            )}
          </section>

          {ctrl.allArchivedAgents.length > 0 && (
            <section className="flex flex-col gap-1 border-t border-[var(--edge-whisper)] pt-3">
              <button
                type="button"
                aria-expanded={ctrl.archivedSectionOpen}
                data-testid="sidebar-archived-toggle"
                onClick={() => ctrl.setArchivedSectionOpen((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-[11px] font-medium tracking-[0.02em] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)] transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  {ctrl.archivedSectionOpen ? (
                    <CaretDown size={10} weight="bold" aria-hidden="true" />
                  ) : (
                    <CaretRight size={10} weight="bold" aria-hidden="true" />
                  )}
                  <Archive size={12} weight="regular" aria-hidden="true" />
                  <span>
                    {zh
                      ? `已归档 (${ctrl.allArchivedAgents.length})`
                      : `Archived (${ctrl.allArchivedAgents.length})`}
                  </span>
                </span>
              </button>
              {ctrl.archivedSectionOpen && (
                <ul className="flex flex-col gap-0.5 opacity-80" role="list">
                  {ctrl.allArchivedAgents.map((agent) =>
                    renderThreadRow(agent, ctrl.projectNameById.get(agent.projectId))
                  )}
                </ul>
              )}
            </section>
          )}
        </div>

        <SidebarFooter
          locale={locale}
          m={m}
          modKey={mod}
          cloudStatus={cloudStatus}
          updateState={updateState}
          onOpenAccountSync={onOpenAccountSync}
          onOpenSettings={onOpenSettings}
          onInstallUpdate={onInstallUpdate}
          onOpenUpdateSettings={onOpenUpdateSettings}
        />
      </div>

      {ctrl.contextMenu && (
        <AgentContextMenuPortal
          menu={ctrl.contextMenu}
          locale={locale}
          m={m}
          isPinned={ctrl.pinnedSet.has(ctrl.contextMenu.agent.agentId)}
          menuRef={ctrl.contextMenuRef}
          onClose={() => ctrl.setContextMenu(null)}
          onBeginRename={(agent) => {
            ctrl.setConfirmDeleteId(null);
            ctrl.setRenamingAgentId(agent.agentId);
            ctrl.setRenameDraft(agent.displayName);
          }}
          onTogglePin={onTogglePinAgent}
          onMarkUnread={onMarkAgentUnread}
          onToggleArchive={onToggleArchiveAgent}
          onCopyAgentId={(agent) => {
            void copyTextToClipboard(agent.agentId).then(() =>
              ctrl.showCopyToast(m.sidebar.agentIdCopied)
            );
          }}
          onCopyTitle={(agent) => {
            void copyTextToClipboard(agent.displayName).then(() =>
              ctrl.showCopyToast(m.sidebar.chatTitleCopied)
            );
          }}
          onForkAgent={onForkAgent}
          onRequestDelete={ctrl.setConfirmDeleteId}
        />
      )}

      <DirtyWorktreeDeleteModal
        modal={ctrl.dirtyDeleteModal}
        deletingAgentId={ctrl.deletingAgentId}
        error={ctrl.dirtyDeleteError}
        m={m}
        onDismiss={() => {
          ctrl.setDirtyDeleteModal(null);
          ctrl.setDirtyDeleteError(null);
        }}
        onResolve={(action) => void ctrl.handleResolveDirtyDelete(action)}
      />

      {ctrl.copyToast &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            data-copy-toast="true"
            className="fg-popover-menu pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2 inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)]"
          >
            <CheckCircle
              size={14}
              weight="fill"
              className="shrink-0 text-[var(--tone-emerald)]"
              aria-hidden="true"
            />
            <span>{ctrl.copyToast}</span>
          </div>,
          document.body
        )}
    </nav>
  );
}
