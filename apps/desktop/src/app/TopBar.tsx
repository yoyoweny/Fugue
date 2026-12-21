import type { RefObject } from 'react';
import { FolderSimple, GitBranch, NotePencil, SidebarSimple } from '@phosphor-icons/react';
import type {
  AgentInstanceSummary,
  CollabGroup,
  ProjectInspectGitRpcResult,
  ProjectWorkspace,
  SwarmSessionSnapshot
} from '@fugue/protocol';
import { WindowTitlebarControls } from '../components/WindowTitlebarControls';
import type { EffectiveLocale, Messages } from '../i18n';
import type { ActiveMainView } from '../state/workbench-store';

export interface TopLeftWindowToolbarProps {
  locale: EffectiveLocale;
  m: Messages;
  modKey: string;
  macOverlay: boolean;
  sidebarOpen: boolean;
  toolbarRef: RefObject<HTMLDivElement | null>;
  onToggleSidebar: () => void;
  onNewStandaloneChat: () => void;
}

export function TopLeftWindowToolbar({
  locale,
  m,
  modKey,
  macOverlay,
  sidebarOpen,
  toolbarRef,
  onToggleSidebar,
  onNewStandaloneChat
}: TopLeftWindowToolbarProps) {
  return (
    <>
      <WindowTitlebarControls locale={locale} />
      <div
        ref={toolbarRef}
        className={`fg-no-drag fixed top-[6px] z-30 flex items-center gap-1 ${
          macOverlay ? 'left-[76px]' : 'left-3'
        }`}
      >
        <button
          type="button"
          aria-pressed={sidebarOpen}
          aria-label={m.topbar.toggleSidebar}
          title={`${m.topbar.toggleSidebar} (${modKey}B)`}
          onClick={onToggleSidebar}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <SidebarSimple size={16} weight="regular" aria-hidden="true" />
        </button>

        {!sidebarOpen && (
          <button
            type="button"
            aria-label={m.sidebar.newChat}
            title={`${m.sidebar.newChat} (${modKey}N)`}
            onClick={onNewStandaloneChat}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <NotePencil size={16} weight="regular" aria-hidden="true" />
          </button>
        )}
      </div>
    </>
  );
}

export interface TopBarProps {
  m: Messages;
  modKey: string;
  sidebarOpen: boolean;
  macOverlay: boolean;
  windowsOverlay: boolean;
  showRightWorkbench: boolean;
  activeAgent: AgentInstanceSummary | undefined;
  activeProject: ProjectWorkspace | undefined;
  isStandaloneActive: boolean;
  isDraftMode: boolean;
  draftProject: ProjectWorkspace | null;
  draftProjectGit: ProjectInspectGitRpcResult | undefined;
  draftBranchName: string | null;
  isDraftWorktree: boolean;
  activeMainView: ActiveMainView;
  projectGroups: readonly CollabGroup[];
  teamCompletedCount: number;
  teamTotalTasks: number;
  pendingApprovalCount: number;
  activeDiffCount: number;
  activeDiffTotals: { additions: number; deletions: number };
  activeSwarmSession: SwarmSessionSnapshot | undefined;
  activeSwarmWorkingCount: number;
  isSwarmLive: boolean;
  onJumpToPendingApproval: () => void;
  onSelectMainView: (view: ActiveMainView) => void;
  onToggleWorkbench: () => void;
}

/**
 * Seamless 40px macOS Overlay / Windows 11 Frameless context bar (§1, §2.1, §3.2, §5):
 * - ZERO raw `agentId` hash or copy badge (moved to Sidebar session context menu).
 * - Hides `Chat / Team` segmented switcher when there is no active collab group for the project.
 * - Single light project·branch chip when bound to a project.
 */
export function TopBar({
  m,
  modKey,
  sidebarOpen,
  macOverlay,
  windowsOverlay,
  showRightWorkbench,
  activeAgent,
  activeProject,
  isStandaloneActive,
  isDraftMode,
  draftProject,
  draftProjectGit,
  draftBranchName,
  isDraftWorktree,
  activeMainView,
  projectGroups,
  teamCompletedCount,
  teamTotalTasks,
  pendingApprovalCount,
  activeDiffCount,
  activeDiffTotals,
  activeSwarmSession,
  activeSwarmWorkingCount,
  isSwarmLive,
  onJumpToPendingApproval,
  onSelectMainView,
  onToggleWorkbench
}: TopBarProps) {
  const stageHeaderLeftPad = sidebarOpen
    ? 'pl-7'
    : macOverlay
      ? 'pl-[148px]'
      : 'pl-[84px]';
  const hasRealWorktree = Boolean(
    activeAgent &&
      activeAgent.isolationMode === 'git_worktree' &&
      (activeAgent.worktreeBranch || activeAgent.worktreePath)
  );
  const activeBranch = hasRealWorktree
    ? (activeAgent?.worktreeBranch ?? activeAgent?.baseBranch ?? null)
    : (activeAgent?.baseBranch ?? null);
  const showCollabSwitcher = Boolean(activeAgent && projectGroups.length > 0);

  return (
    <header
      data-testid="app-topbar"
      className={`fg-drag-region flex h-[40px] shrink-0 items-center justify-between gap-3 ${
        windowsOverlay && !showRightWorkbench ? 'pr-[144px]' : 'pr-5'
      } ${stageHeaderLeftPad}`}
    >
      <div className="pointer-events-none flex min-w-0 items-center gap-2.5">
        {activeAgent ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="font-editorial min-w-[96px] truncate text-[16px] font-semibold tracking-[-0.015em] text-[var(--ink-primary)]">
              {activeAgent.displayName}
            </h1>
            {isStandaloneActive ? (
              <span className="hidden sm:inline max-w-[140px] shrink-0 truncate text-[12px] text-[var(--ink-muted)]">
                {m.chat.standaloneLabel}
              </span>
            ) : (
              <span
                data-testid="topbar-project-chip"
                className={`hidden sm:inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--surface-rail)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)] ${
                  showRightWorkbench ? 'max-w-[260px]' : 'max-w-[380px]'
                }`}
              >
                <span className="truncate">{activeProject?.name}</span>
                {activeBranch && (
                  <>
                    <span aria-hidden="true" className="text-[var(--ink-muted)]">
                      ·
                    </span>
                    <GitBranch size={11} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                    <span
                      className={`truncate font-mono text-[11px] ${
                        showRightWorkbench ? 'max-w-[140px]' : 'max-w-[240px]'
                      }`}
                    >
                      {hasRealWorktree
                        ? m.chat.isolatedBranch(activeBranch)
                        : m.chat.branchBadge(activeBranch)}
                    </span>
                  </>
                )}
              </span>
            )}
          </div>
        ) : isDraftMode && draftProject ? (
          <div
            data-testid="topbar-project-chip"
            className="inline-flex min-w-0 max-w-[280px] items-center gap-1.5 rounded-md bg-[var(--surface-field)] px-2.5 py-0.5 text-[12px] text-[var(--ink-secondary)]"
          >
            <FolderSimple
              size={13}
              weight="regular"
              className="shrink-0 text-[var(--ink-muted)]"
              aria-hidden="true"
            />
            <span className="truncate font-medium text-[var(--ink-primary)]">
              {draftProject.name}
            </span>
            {draftProjectGit?.isGitRepo && draftBranchName && (
              <>
                <span aria-hidden="true" className="text-[var(--ink-muted)]">
                  ·
                </span>
                <GitBranch size={11} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                <span className="truncate font-mono text-[11px]">
                  {isDraftWorktree
                    ? m.chat.isolatedBranch(draftBranchName)
                    : m.chat.branchBadge(draftBranchName)}
                </span>
              </>
            )}
          </div>
        ) : isDraftMode ? (
          <span className="truncate text-[13px] font-medium text-[var(--ink-secondary)]">
            {m.stage.standaloneDraftBreadcrumb}
          </span>
        ) : null}
      </div>

      <div className="fg-no-drag flex shrink-0 items-center gap-2">
        {pendingApprovalCount > 0 && (
          <button
            type="button"
            onClick={onJumpToPendingApproval}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--tone-amber-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--tone-amber)] hover:brightness-105 transition cursor-pointer"
          >
            <span className="fg-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
            <span>{m.topbar.pendingApprovalCount(pendingApprovalCount)}</span>
          </button>
        )}

        {showCollabSwitcher && (
          <div
            role="tablist"
            data-testid="topbar-collab-switcher"
            aria-label={m.topbar.viewSwitcherLabel}
            className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-rail)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeMainView === 'chat'}
              onClick={() => onSelectMainView('chat')}
              className="rounded-md px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors cursor-pointer aria-selected:bg-[var(--surface-elevated)] aria-selected:text-[var(--ink-primary)]"
            >
              {m.chat.viewChat}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeMainView === 'collab'}
              onClick={() => onSelectMainView('collab')}
              className="rounded-md px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors cursor-pointer aria-selected:bg-[var(--surface-elevated)] aria-selected:text-[var(--ink-primary)]"
            >
              {m.chat.viewTeam(teamCompletedCount, teamTotalTasks)}
            </button>
          </div>
        )}

        {activeAgent && (
          <button
            type="button"
            aria-pressed={showRightWorkbench}
            data-testid="topbar-workbench-toggle"
            title={`${!isStandaloneActive ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle} (${modKey}I)`}
            onClick={onToggleWorkbench}
            className={`inline-flex h-7 items-center gap-2 rounded-full px-3 text-[12px] font-medium ring-1 ring-inset ring-[var(--edge-whisper)] transition-colors duration-150 cursor-pointer ${
              showRightWorkbench
                ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                : 'bg-[var(--surface-rail)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {isSwarmLive && activeSwarmSession ? (
              <>
                <span className="fg-dot-pulse" data-tone="emerald" aria-hidden="true" />
                <span>
                  {activeSwarmWorkingCount > 0
                    ? m.rightPanel.swarmToggleWorking(activeSwarmWorkingCount)
                    : m.rightPanel.swarmToggleMembers(activeSwarmSession.workers.length)}
                </span>
                {!isStandaloneActive && activeDiffCount > 0 && (
                  <>
                    <span aria-hidden="true" className="text-[var(--ink-muted)]">
                      ·
                    </span>
                    <span className="text-[var(--ink-secondary)]">
                      {m.rightPanel.diffToggleBadge(activeDiffCount)}
                    </span>
                  </>
                )}
              </>
            ) : (
              <>
                <SidebarSimple
                  size={14}
                  weight="regular"
                  className="shrink-0 -scale-x-100"
                  aria-hidden="true"
                />
                {!isStandaloneActive && activeDiffCount > 0 ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span>{m.rightPanel.diffToggleBadge(activeDiffCount)}</span>
                    <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                      {activeDiffTotals.additions > 0 && (
                        <span className="text-[var(--tone-emerald)]">
                          +{activeDiffTotals.additions}
                        </span>
                      )}
                      {activeDiffTotals.deletions > 0 && (
                        <span className="text-[var(--tone-rose)]">
                          -{activeDiffTotals.deletions}
                        </span>
                      )}
                    </span>
                  </span>
                ) : (
                  <span>
                    {!isStandaloneActive ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle}
                  </span>
                )}
              </>
            )}
          </button>
        )}
      </div>
    </header>
  );
}
