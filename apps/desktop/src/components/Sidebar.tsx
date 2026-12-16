import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArrowCircleUp,
  CaretDown,
  CaretRight,
  Check,
  CheckCircle,
  CircleNotch,
  Copy,
  DotsThree,
  EnvelopeSimple,
  FolderSimple,
  GearSix,
  GitFork,
  MagnifyingGlass,
  NotePencil,
  PencilSimple,
  Plus,
  PushPinSimple,
  TextT,
  Trash,
  UserCircle,
  UsersThree,
  WarningCircle,
  X
} from '@phosphor-icons/react';
import type {
  AgentInspectDeleteSafetyRpcResult,
  AgentInstanceSummary,
  CloudConnectionStatus,
  CollabGroup,
  CollabGroupMember,
  ProjectWorkspace,
  WorktreeDeleteAction
} from '@fugue/protocol';
import { formatLifecycleState, getMessages, modKeyLabel, type EffectiveLocale } from '../i18n';
import type { EventStreamStatus } from '../services/daemon-client';
import type { AppUpdateState } from '../services/updater-client';
import { DialogShell } from './ui/DialogShell';
import { FugueMark } from './ui/FugueMark';

export interface SidebarProps {
  locale: EffectiveLocale;
  isOpen: boolean;
  macOverlay: boolean;
  projects: ProjectWorkspace[];
  standaloneChats: AgentInstanceSummary[];
  getProjectAgents: (projectId: string) => AgentInstanceSummary[];
  activeProjectId: string;
  activeAgentId: string;
  draftProjectId?: string | null;
  isStandaloneDraft?: boolean;
  collabGroups: CollabGroup[];
  collabMembers: CollabGroupMember[];
  pendingApprovalAgentIds: ReadonlySet<string>;
  hasAnyActiveModel: boolean;
  connectionMode: 'connecting' | 'live' | 'demo' | 'error';
  streamStatus: EventStreamStatus;
  onSelectProject: (projectId: string) => void;
  onSelectAgent: (agentId: string) => void;
  onNewStandaloneChat: () => void;
  onAddProject: () => void;
  onCreateProjectAgent: (projectId: string) => void;
  onOpenProjectSettings: (projectId: string) => void;
  onRenameAgent: (agentId: string, displayName: string) => Promise<void>;
  onDeleteAgent: (agentId: string, worktreeAction?: WorktreeDeleteAction) => Promise<void>;
  onInspectDeleteAgentSafety?: (
    agentId: string
  ) => Promise<AgentInspectDeleteSafetyRpcResult | null>;
  pinnedAgentIds?: readonly string[];
  onTogglePinAgent?: (agentId: string) => void;
  pinnedProjectIds?: readonly string[];
  onTogglePinProject?: (projectId: string) => void;
  unreadAgentIds?: ReadonlySet<string>;
  onMarkAgentUnread?: (agentId: string) => void;
  archivedAgents?: readonly AgentInstanceSummary[];
  onToggleArchiveAgent?: (agentId: string, archived: boolean) => Promise<void> | void;
  onOpenCommandPalette?: () => void;
  onForkAgent?: (agentId: string) => Promise<void> | void;
  onOpenCollab: (agentId?: string, groupId?: string) => void;
  onOpenSettings: () => void;
  onOpenProviders: () => void;
  onRetryConnection: () => void;
  onRestartDaemon?: () => void;
  updateState?: AppUpdateState;
  onDownloadUpdate?: () => void;
  onInstallUpdate?: () => void;
  onOpenUpdateSettings?: () => void;
  cloudStatus?: CloudConnectionStatus | null;
  onOpenAccountSync?: () => void;
}

interface AgentContextMenuState {
  agent: AgentInstanceSummary;
  x: number;
  y: number;
}

const CONTEXT_MENU_WIDTH = 212;
const CONTEXT_MENU_ESTIMATED_HEIGHT = 248;
const CONTEXT_MENU_EDGE_MARGIN = 8;

function shortenAgentId(agentId: string): string {
  const clean = agentId.trim();
  if (clean.length <= 10) {
    return clean;
  }
  return `${clean.slice(0, 8)}…`;
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall back to execCommand below
    }
  }
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
    } catch {
      // Ignore fallback failure
    }
    document.body.removeChild(textarea);
  }
}

export function Sidebar({
  locale,
  isOpen,
  macOverlay,
  projects,
  standaloneChats,
  getProjectAgents,
  activeProjectId,
  activeAgentId,
  draftProjectId = null,
  isStandaloneDraft = false,
  collabGroups,
  collabMembers,
  pendingApprovalAgentIds,
  hasAnyActiveModel,
  connectionMode,
  streamStatus,
  onSelectProject,
  onSelectAgent,
  onNewStandaloneChat,
  onAddProject,
  onCreateProjectAgent,
  onOpenProjectSettings,
  onRenameAgent,
  onDeleteAgent,
  onInspectDeleteAgentSafety,
  pinnedAgentIds,
  onTogglePinAgent,
  pinnedProjectIds,
  onTogglePinProject,
  unreadAgentIds,
  onMarkAgentUnread,
  archivedAgents,
  onToggleArchiveAgent,
  onOpenCommandPalette,
  onForkAgent,
  onOpenCollab,
  onOpenSettings,
  onOpenProviders,
  onRetryConnection,
  onRestartDaemon,
  updateState,
  onDownloadUpdate,
  onInstallUpdate,
  onOpenUpdateSettings,
  cloudStatus,
  onOpenAccountSync
}: SidebarProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const mod = modKeyLabel();

  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [archivedSectionOpen, setArchivedSectionOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState('');
  const [renamingAgentId, setRenamingAgentId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingAgentId, setDeletingAgentId] = useState<string | null>(null);
  const [dirtyDeleteModal, setDirtyDeleteModal] = useState<{
    agent: AgentInstanceSummary;
    safety: AgentInspectDeleteSafetyRpcResult;
  } | null>(null);
  const [dirtyDeleteError, setDirtyDeleteError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<AgentContextMenuState | null>(null);
  const [copyToast, setCopyToast] = useState<string | null>(null);
  const confirmActionsRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const copyToastTimerRef = useRef<number | null>(null);

  const pinnedSet = useMemo(() => new Set(pinnedAgentIds ?? []), [pinnedAgentIds]);
  const pinnedProjectSet = useMemo(() => new Set(pinnedProjectIds ?? []), [pinnedProjectIds]);

  // Partition active vs archived agents cleanly whether parent passes `archivedAgents` explicitly
  // or keeps archived agents (`archivedAt != null`) inside `standaloneChats` / `getProjectAgents`.
  const activeStandaloneChats = useMemo(
    () => standaloneChats.filter((agent) => !agent.archivedAt),
    [standaloneChats]
  );

  const allArchivedAgents = useMemo(() => {
    const byId = new Map<string, AgentInstanceSummary>();
    for (const agent of archivedAgents ?? []) {
      byId.set(agent.agentId, agent);
    }
    for (const agent of standaloneChats) {
      if (agent.archivedAt) {
        byId.set(agent.agentId, agent);
      }
    }
    for (const project of projects) {
      for (const agent of getProjectAgents(project.projectId)) {
        if (agent.archivedAt) {
          byId.set(agent.agentId, agent);
        }
      }
    }
    return Array.from(byId.values()).sort(
      (a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)
    );
  }, [archivedAgents, standaloneChats, projects, getProjectAgents]);

  const sortedProjects = useMemo(() => {
    if (pinnedProjectSet.size === 0) {
      return projects;
    }
    const pinned: ProjectWorkspace[] = [];
    const regular: ProjectWorkspace[] = [];
    for (const project of projects) {
      if (pinnedProjectSet.has(project.projectId)) {
        pinned.push(project);
      } else {
        regular.push(project);
      }
    }
    return [...pinned, ...regular];
  }, [projects, pinnedProjectSet]);

  const normalizedFilter = filterQuery.trim().toLowerCase();
  const totalChatCount = useMemo(
    () =>
      activeStandaloneChats.length +
      projects.reduce(
        (sum, project) =>
          sum + getProjectAgents(project.projectId).filter((a) => !a.archivedAt).length,
        0
      ),
    [activeStandaloneChats, projects, getProjectAgents]
  );
  const showFilterInput = totalChatCount > 4 || filterQuery.length > 0;

  const matchesAgentFilter = (agent: AgentInstanceSummary): boolean => {
    if (!normalizedFilter) {
      return true;
    }
    return (
      agent.displayName.toLowerCase().includes(normalizedFilter) ||
      agent.agentId.toLowerCase().includes(normalizedFilter)
    );
  };

  const filteredStandaloneChats = useMemo(
    () => (normalizedFilter ? activeStandaloneChats.filter(matchesAgentFilter) : activeStandaloneChats),
    [activeStandaloneChats, normalizedFilter]
  );

  const filteredArchivedAgents = useMemo(
    () => (normalizedFilter ? allArchivedAgents.filter(matchesAgentFilter) : allArchivedAgents),
    [allArchivedAgents, normalizedFilter]
  );

  const handleRequestDeleteAgent = async (agent: AgentInstanceSummary) => {
    if (deletingAgentId) {
      return;
    }
    setConfirmDeleteId(null);
    setDirtyDeleteError(null);
    setDeletingAgentId(agent.agentId);
    try {
      if (onInspectDeleteAgentSafety) {
        const safety = await onInspectDeleteAgentSafety(agent.agentId).catch(() => null);
        if (safety && safety.hasWorktree && !safety.safeToDelete) {
          setDirtyDeleteModal({ agent, safety });
          return;
        }
      }
      await onDeleteAgent(agent.agentId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('WORKTREE_DIRTY')) {
        setDirtyDeleteModal({
          agent,
          safety: {
            agentId: agent.agentId,
            hasWorktree: true,
            safeToDelete: false,
            dirtyFiles: [],
            untrackedFiles: [],
            unmergedCommitCount: 0,
            uninspectable: true,
            ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {})
          }
        });
      }
    } finally {
      setDeletingAgentId(null);
    }
  };

  const handleResolveDirtyDelete = async (action: 'keep' | 'discard') => {
    if (!dirtyDeleteModal || deletingAgentId) {
      return;
    }
    setDeletingAgentId(dirtyDeleteModal.agent.agentId);
    setDirtyDeleteError(null);
    try {
      await onDeleteAgent(dirtyDeleteModal.agent.agentId, action);
      setDirtyDeleteModal(null);
    } catch (err) {
      setDirtyDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingAgentId(null);
    }
  };

  const showCopyToast = (label: string) => {
    setCopyToast(label);
    if (copyToastTimerRef.current !== null) {
      window.clearTimeout(copyToastTimerRef.current);
    }
    copyToastTimerRef.current = window.setTimeout(() => {
      copyToastTimerRef.current = null;
      setCopyToast(null);
    }, 2000);
  };

  useEffect(() => {
    return () => {
      if (copyToastTimerRef.current !== null) {
        window.clearTimeout(copyToastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!contextMenu) {
      return;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null);
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && contextMenuRef.current?.contains(target)) {
        return;
      }
      setContextMenu(null);
    };
    const handleDismiss = () => {
      setContextMenu(null);
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('scroll', handleDismiss, true);
    window.addEventListener('resize', handleDismiss);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('scroll', handleDismiss, true);
      window.removeEventListener('resize', handleDismiss);
    };
  }, [contextMenu]);

  const openAgentContextMenu = (agent: AgentInstanceSummary, clientX: number, clientY: number) => {
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 900;
    const x = Math.max(
      CONTEXT_MENU_EDGE_MARGIN,
      Math.min(Math.round(clientX), viewportW - CONTEXT_MENU_WIDTH - CONTEXT_MENU_EDGE_MARGIN)
    );
    const y = Math.max(
      CONTEXT_MENU_EDGE_MARGIN,
      Math.min(
        Math.round(clientY),
        viewportH - CONTEXT_MENU_ESTIMATED_HEIGHT - CONTEXT_MENU_EDGE_MARGIN
      )
    );
    setConfirmDeleteId(null);
    setContextMenu({ agent, x, y });
  };

  useEffect(() => {
    if (!draftProjectId) {
      return;
    }
    setCollapsedProjects((prev) =>
      prev[draftProjectId] === false ? prev : { ...prev, [draftProjectId]: false }
    );
  }, [draftProjectId]);

  useEffect(() => {
    if (!confirmDeleteId) {
      return;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setConfirmDeleteId(null);
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && confirmActionsRef.current?.contains(target)) {
        return;
      }
      setConfirmDeleteId(null);
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown, true);
    };
  }, [confirmDeleteId]);

  const beginRename = (agent: AgentInstanceSummary) => {
    setConfirmDeleteId(null);
    setRenamingAgentId(agent.agentId);
    setRenameDraft(agent.displayName);
  };

  const commitRename = (agentId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingAgentId(null);
    if (trimmed) {
      void onRenameAgent(agentId, trimmed).catch(() => undefined);
    }
  };

  const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>, agentId: string) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename(agentId);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setRenamingAgentId(null);
    }
  };

  const renderThreadRow = (agent: AgentInstanceSummary, prefix?: string) => {
    const isActive = !isStandaloneDraft && !draftProjectId && agent.agentId === activeAgentId;
    const isRenaming = renamingAgentId === agent.agentId;
    const isConfirmingDelete = confirmDeleteId === agent.agentId;
    const isMenuOpen = contextMenu?.agent.agentId === agent.agentId;
    const isPinned = pinnedSet.has(agent.agentId);
    const isUnread = Boolean(unreadAgentIds?.has(agent.agentId) && !isActive);
    const needsApproval = pendingApprovalAgentIds.has(agent.agentId);
    const visualState = needsApproval ? 'AWAITING_APPROVAL' : agent.lifecycleState;

    const handleRowContextMenu = (event: ReactMouseEvent<HTMLLIElement>) => {
      if (isRenaming) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      openAgentContextMenu(agent, event.clientX, event.clientY);
    };

    const handleMoreClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      if (isMenuOpen) {
        setContextMenu(null);
        return;
      }
      const rect = event.currentTarget.getBoundingClientRect();
      openAgentContextMenu(agent, rect.right - CONTEXT_MENU_WIDTH, rect.bottom + 4);
    };

    return (
      <li
        key={agent.agentId}
        data-sidebar-agent-id={agent.agentId}
        data-pinned={isPinned ? 'true' : 'false'}
        onContextMenu={handleRowContextMenu}
        className={`group flex items-center gap-1 rounded-lg pr-1 transition-colors ${
          isActive || isMenuOpen
            ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
        }`}
      >
        {isRenaming ? (
          <input
            type="text"
            aria-label={m.sidebar.renameChat}
            value={renameDraft}
            autoFocus
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={() => commitRename(agent.agentId)}
            onKeyDown={(e) => handleRenameKeyDown(e, agent.agentId)}
            className="mx-1.5 my-0.5 flex-1 min-w-0 rounded-md bg-[var(--surface-elevated)] px-2 py-1 text-[12.5px] text-[var(--ink-primary)] outline-2 outline-[var(--accent-ink)]"
          />
        ) : (
          <>
            <button
              type="button"
              aria-current={isActive ? 'true' : undefined}
              onClick={() => {
                setConfirmDeleteId(null);
                setContextMenu(null);
                onSelectAgent(agent.agentId);
              }}
              title={`${agent.displayName} · ${formatLifecycleState(visualState, locale)}`}
              className="flex flex-1 min-w-0 items-center gap-2 px-2.5 py-1.5 text-left text-[13px] cursor-pointer"
            >
              <span className="fg-dot" data-state={visualState} aria-hidden="true" />
              <span
                className={`flex-1 truncate ${isActive || isUnread ? 'font-medium text-[var(--ink-primary)]' : 'font-normal'}`}
              >
                {agent.displayName}
              </span>
              {isUnread && (
                <span
                  data-unread-dot="true"
                  aria-label={zh ? '未读' : 'Unread'}
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-ink)]"
                />
              )}
              {isPinned && (
                <PushPinSimple
                  size={11.5}
                  weight="fill"
                  className="shrink-0 text-[var(--ink-muted)] opacity-75"
                  aria-hidden="true"
                />
              )}
              {prefix && (
                <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">{prefix}</span>
              )}
            </button>

            <div
              ref={isConfirmingDelete ? confirmActionsRef : undefined}
              className={`shrink-0 items-center gap-0.5 ${
                isConfirmingDelete || isMenuOpen
                  ? 'inline-flex'
                  : 'hidden group-hover:inline-flex group-focus-within:inline-flex'
              }`}
            >
              {isConfirmingDelete ? (
                <>
                  <button
                    type="button"
                    aria-label={m.common.delete}
                    title={m.common.delete}
                    disabled={deletingAgentId === agent.agentId}
                    onClick={() => void handleRequestDeleteAgent(agent)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--tone-rose)] hover:bg-[var(--surface-elevated)] disabled:opacity-45 cursor-pointer"
                  >
                    <Check size={13} weight="bold" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={m.common.cancel}
                    title={m.common.cancel}
                    onClick={() => setConfirmDeleteId(null)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <X size={13} weight="regular" aria-hidden="true" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  aria-label={m.sidebar.moreActions}
                  aria-haspopup="menu"
                  aria-expanded={isMenuOpen}
                  title={m.sidebar.moreActions}
                  onClick={handleMoreClick}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  <DotsThree size={15} weight="bold" aria-hidden="true" />
                </button>
              )}
            </div>
          </>
        )}
      </li>
    );
  };

  // Silent-when-healthy footer status: NEVER display fake "Engine ready" green dot.
  // Surface actionable recovery only when daemon is offline or live SSE genuinely disconnects.
  const isDaemonOffline = connectionMode === 'error';
  const isConnectionLost = connectionMode === 'live' && streamStatus === 'error';
  const updateVersion = updateState?.latestVersion;
  const isManualMenuChecking = Boolean(
    updateState?.supported &&
      updateState.status === 'checking' &&
      updateState.checkSource === 'menu'
  );
  const showUpdatePill = Boolean(
    isManualMenuChecking ||
      (updateState?.supported &&
        updateVersion &&
        (updateState.status === 'downloading' ||
          updateState.status === 'ready' ||
          updateState.status === 'available'))
  );

  return (
    <nav
      aria-label={m.sidebar.projectsSection}
      aria-hidden={!isOpen}
      className="min-w-0 min-h-0 overflow-hidden bg-[var(--surface-rail)] select-none"
    >
      <div
        className={`flex h-full w-[var(--sidebar-width,256px)] flex-col transition-opacity duration-200 ${
          isOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
      {/* Fused 40px macOS Overlay Header aligned with traffic lights & fixed toggle */}
      <div
        className={`fg-drag-region flex h-[40px] shrink-0 items-center pr-3 ${
          macOverlay ? 'pl-[114px]' : 'pl-[46px]'
        }`}
      >
        <div className="pointer-events-none flex items-center gap-2 text-[var(--ink-secondary)]">
          <FugueMark size={15} />
          <span className="text-[13px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
            Fugue
          </span>
        </div>
      </div>

      {/* Primary Action: Borderless Ghost New Chat + Compact Cmd+K Trigger + Quiet Filter */}
      <div className="flex flex-col gap-2 px-3 pt-1.5 pb-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-current={isStandaloneDraft ? 'page' : undefined}
            onClick={onNewStandaloneChat}
            className={`flex h-[34px] min-w-0 flex-1 items-center justify-between rounded-lg px-2.5 text-[13px] font-medium text-[var(--ink-primary)] transition-colors cursor-pointer ${
              isStandaloneDraft
                ? 'bg-[var(--surface-active)]'
                : 'bg-[var(--surface-hover)] hover:bg-[var(--surface-active)]'
            }`}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <NotePencil size={15} weight="regular" className="shrink-0" aria-hidden="true" />
              <span className="truncate">{m.sidebar.newChat}</span>
            </span>
            <span className="shrink-0 font-mono text-[11px] text-[var(--ink-muted)]">{mod}N</span>
          </button>

          {onOpenCommandPalette && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              aria-label={zh ? `全局搜索与命令 (${mod}K)` : `Search & Commands (${mod}K)`}
              title={zh ? `全局搜索与命令 (${mod}K)` : `Search & Commands (${mod}K)`}
              data-testid="sidebar-cmdk-trigger"
              className="inline-flex h-[34px] shrink-0 items-center gap-1 rounded-lg bg-[var(--surface-hover)] px-2.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <MagnifyingGlass size={14} weight="regular" aria-hidden="true" />
              <span className="font-mono text-[11px] text-[var(--ink-muted)]">{mod}K</span>
            </button>
          )}
        </div>

        {showFilterInput && (
          <div className="relative flex items-center">
            <MagnifyingGlass
              size={12.5}
              weight="regular"
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 text-[var(--ink-muted)]"
            />
            <input
              type="text"
              value={filterQuery}
              aria-label={m.sidebar.filterChatsPlaceholder}
              placeholder={m.sidebar.filterChatsPlaceholder}
              onChange={(e) => setFilterQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && filterQuery) {
                  e.preventDefault();
                  e.stopPropagation();
                  setFilterQuery('');
                }
              }}
              data-testid="sidebar-chat-filter"
              className="h-7 w-full rounded-lg bg-[var(--surface-field)] pl-7 pr-6 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)]"
            />
            {filterQuery && (
              <button
                type="button"
                aria-label={m.sidebar.clearFilter}
                title={m.sidebar.clearFilter}
                onClick={() => setFilterQuery('')}
                className="absolute right-1 inline-flex h-5 w-5 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                <X size={11} weight="bold" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Scrollable Navigation Tree */}
      <div className="fg-scroll-contain flex-1 min-h-0 overflow-y-auto px-3 pb-4 flex flex-col gap-5">
        {(() => {
          const matchingProjects = sortedProjects.filter((project) => {
            if (!normalizedFilter) {
              return true;
            }
            if (project.name.toLowerCase().includes(normalizedFilter)) {
              return true;
            }
            return getProjectAgents(project.projectId)
              .filter((a) => !a.archivedAt)
              .some(matchesAgentFilter);
          });

          if (
            normalizedFilter &&
            filteredStandaloneChats.length === 0 &&
            matchingProjects.length === 0 &&
            filteredArchivedAgents.length === 0
          ) {
            return (
              <p className="px-2.5 py-2 text-[12px] text-[var(--ink-muted)]">
                {m.sidebar.noFilteredChats}
              </p>
            );
          }

          return (
            <>
        {/* Standalone Chats */}
        {(!normalizedFilter || filteredStandaloneChats.length > 0) && (
        <section className="flex flex-col gap-1">
          <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium tracking-[0.03em] text-[var(--ink-muted)]">
            <span>{m.sidebar.chatsSection}</span>
          </div>
          {filteredStandaloneChats.length === 0 ? (
            <p className="px-2.5 py-1 text-[12px] text-[var(--ink-muted)]">
              {m.sidebar.emptyChats}
            </p>
          ) : (
            <ul className="flex flex-col gap-0.5" role="list">
              {filteredStandaloneChats.map((agent) => renderThreadRow(agent))}
            </ul>
          )}
        </section>
        )}

        {/* Local Projects */}
        {(!normalizedFilter || matchingProjects.length > 0) && (
        <section className="flex flex-col gap-1">
          <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium tracking-[0.03em] text-[var(--ink-muted)]">
            <span>{m.sidebar.projectsSection}</span>
            <button
              type="button"
              aria-label={m.sidebar.addProject}
              title={m.sidebar.addProject}
              onClick={onAddProject}
              className="inline-flex h-5 w-5 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <Plus size={13} weight="bold" aria-hidden="true" />
            </button>
          </div>

          {projects.length === 0 ? (
            <button
              type="button"
              onClick={onAddProject}
              className="px-2.5 py-1 text-left text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)] transition-colors cursor-pointer"
            >
              {m.sidebar.noProjects}
            </button>
          ) : (
            <div className="flex flex-col gap-1">
              {matchingProjects.map((project) => {
                const hasProjectDraft = Boolean(draftProjectId && draftProjectId === project.projectId);
                const isActiveProject =
                  hasProjectDraft ||
                  (!isStandaloneDraft && !draftProjectId && project.projectId === activeProjectId);
                const isCollapsed = normalizedFilter
                  ? false
                  : (collapsedProjects[project.projectId] ?? !isActiveProject);
                const isProjectPinned = pinnedProjectSet.has(project.projectId);
                const rawProjectAgents = getProjectAgents(project.projectId).filter(
                  (a) => !a.archivedAt
                );
                const projectNameMatches = Boolean(
                  normalizedFilter && project.name.toLowerCase().includes(normalizedFilter)
                );
                const projectAgents =
                  normalizedFilter && !projectNameMatches
                    ? rawProjectAgents.filter(matchesAgentFilter)
                    : rawProjectAgents;
                const projectGroups = collabGroups.filter((g) => g.projectId === project.projectId);

                const memberByAgentId = new Map<string, CollabGroupMember>();
                for (const member of collabMembers) {
                  if (projectGroups.some((g) => g.groupId === member.groupId)) {
                    memberByAgentId.set(member.agentId, member);
                  }
                }
                const ungroupedAgents = projectAgents.filter((a) => !memberByAgentId.has(a.agentId));
                const visibleProjectGroups = normalizedFilter
                  ? projectGroups.filter((g) =>
                      collabMembers.some(
                        (mem) =>
                          mem.groupId === g.groupId &&
                          projectAgents.some((a) => a.agentId === mem.agentId)
                      )
                    )
                  : projectGroups;
                const isProjectEmpty = visibleProjectGroups.length === 0 && ungroupedAgents.length === 0;

                return (
                  <div key={project.projectId} className="flex flex-col gap-0.5">
                    <div
                      className={`group flex items-center gap-0.5 rounded-lg pr-1 transition-colors ${
                        isActiveProject
                          ? 'bg-[var(--surface-hover)] text-[var(--ink-primary)] hover:bg-[var(--surface-active)]'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <button
                        type="button"
                        aria-expanded={!isCollapsed}
                        title={project.workspaceRoot}
                        onClick={() => {
                          if (!isActiveProject) {
                            onSelectProject(project.projectId);
                            setCollapsedProjects((prev) => ({
                              ...prev,
                              [project.projectId]: false
                            }));
                          } else {
                            setCollapsedProjects((prev) => ({
                              ...prev,
                              [project.projectId]: !isCollapsed
                            }));
                          }
                        }}
                        className="flex flex-1 min-w-0 items-center gap-1.5 px-2 py-1.5 text-left text-[13px] font-medium cursor-pointer"
                      >
                        {isCollapsed ? (
                          <CaretRight size={12} weight="bold" className="shrink-0 opacity-60" aria-hidden="true" />
                        ) : (
                          <CaretDown size={12} weight="bold" className="shrink-0 opacity-60" aria-hidden="true" />
                        )}
                        <FolderSimple
                          size={14}
                          weight={isActiveProject ? 'fill' : 'regular'}
                          className="shrink-0 opacity-75"
                          aria-hidden="true"
                        />
                        <span className="truncate">{project.name}</span>
                        {isProjectPinned && (
                          <PushPinSimple
                            size={11}
                            weight="fill"
                            className="ml-auto shrink-0 text-[var(--ink-muted)] opacity-75"
                            aria-hidden="true"
                          />
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        {onTogglePinProject && (
                          <button
                            type="button"
                            aria-label={
                              isProjectPinned
                                ? zh
                                  ? '取消置顶项目'
                                  : 'Unpin project'
                                : zh
                                  ? '置顶项目'
                                  : 'Pin project'
                            }
                            title={
                              isProjectPinned
                                ? zh
                                  ? '取消置顶项目'
                                  : 'Unpin project'
                                : zh
                                  ? '置顶项目'
                                  : 'Pin project'
                            }
                            onClick={() => onTogglePinProject(project.projectId)}
                            className="hidden group-hover:inline-flex group-focus-within:inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            <PushPinSimple
                              size={12.5}
                              weight={isProjectPinned ? 'fill' : 'regular'}
                              aria-hidden="true"
                            />
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={m.sidebar.newProjectAgent}
                          title={m.sidebar.newProjectAgent}
                          onClick={() => {
                            setCollapsedProjects((prev) => ({
                              ...prev,
                              [project.projectId]: false
                            }));
                            onCreateProjectAgent(project.projectId);
                          }}
                          className={`h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer ${
                            isActiveProject
                              ? 'inline-flex opacity-80 hover:opacity-100'
                              : 'hidden group-hover:inline-flex group-focus-within:inline-flex'
                          }`}
                        >
                          <Plus size={13} weight="bold" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={m.sidebar.projectSettings}
                          title={m.sidebar.projectSettings}
                          onClick={() => onOpenProjectSettings(project.projectId)}
                          className="hidden group-hover:inline-flex group-focus-within:inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] cursor-pointer"
                        >
                          <GearSix size={13} weight="regular" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {!isCollapsed && (
                      <div className="pl-2.5 flex flex-col gap-0.5">
                        {hasProjectDraft && !normalizedFilter && (
                          <div
                            aria-current="page"
                            className="flex items-center gap-2 rounded-lg bg-[var(--surface-active)] px-2.5 py-1.5 text-[13px] text-[var(--ink-primary)]"
                          >
                            <NotePencil
                              size={13}
                              weight="regular"
                              className="shrink-0 text-[var(--accent-ink)]"
                              aria-hidden="true"
                            />
                            <span className="flex-1 truncate font-medium">
                              {m.sidebar.draftAgent}
                            </span>
                          </div>
                        )}
                        {visibleProjectGroups.map((group) => {
                          const members = collabMembers.filter((mem) => mem.groupId === group.groupId);
                          const groupExpanded = normalizedFilter
                            ? true
                            : (expandedGroups[group.groupId] ?? false);
                          const anyWorking = members.some((mem) => {
                            const ag = projectAgents.find((a) => a.agentId === mem.agentId);
                            return ag?.lifecycleState === 'WORKING';
                          });
                          return (
                            <div key={group.groupId} className="flex flex-col gap-0.5">
                              <div className="flex items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() => onOpenCollab(members[0]?.agentId, group.groupId)}
                                  className="flex flex-1 min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <span
                                      className="fg-dot"
                                      data-state={anyWorking ? 'WORKING' : 'WAITING'}
                                      aria-hidden="true"
                                    />
                                    <UsersThree size={13} weight="regular" className="shrink-0 opacity-75" aria-hidden="true" />
                                    <span className="truncate">{group.name}</span>
                                  </span>
                                  <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                                    {m.sidebar.teamBadge(members.length)}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  aria-label={groupExpanded ? m.common.collapse : m.common.expand}
                                  aria-expanded={groupExpanded}
                                  onClick={() =>
                                    setExpandedGroups((prev) => ({
                                      ...prev,
                                      [group.groupId]: !groupExpanded
                                    }))
                                  }
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                                >
                                  {groupExpanded ? (
                                    <CaretDown size={11} weight="bold" aria-hidden="true" />
                                  ) : (
                                    <CaretRight size={11} weight="bold" aria-hidden="true" />
                                  )}
                                </button>
                              </div>

                              {groupExpanded && (
                                <ul className="flex flex-col gap-0.5 pl-2.5" role="list">
                                  {members.map((member) => {
                                    const agent = projectAgents.find((a) => a.agentId === member.agentId);
                                    if (!agent) {
                                      return null;
                                    }
                                    const tag =
                                      group.leadAgentId === agent.agentId ? m.sidebar.leadRole : undefined;
                                    return renderThreadRow(agent, tag);
                                  })}
                                </ul>
                              )}
                            </div>
                          );
                        })}

                        {ungroupedAgents.length > 0 && (
                          <ul className="flex flex-col gap-0.5" role="list">
                            {ungroupedAgents.map((agent) => renderThreadRow(agent))}
                          </ul>
                        )}

                        {isProjectEmpty && !hasProjectDraft && !normalizedFilter && (
                          <button
                            type="button"
                            onClick={() => onCreateProjectAgent(project.projectId)}
                            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                          >
                            <Plus size={12} weight="bold" aria-hidden="true" />
                            <span>{m.sidebar.emptyProjectHint}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
        )}

        {/* Collapsible Archived Chats Section (Hairline-separated, collapsed by default) */}
        {filteredArchivedAgents.length > 0 && (
          <section className="flex flex-col gap-1 border-t border-[var(--edge-whisper)] pt-3">
            <button
              type="button"
              aria-expanded={normalizedFilter ? true : archivedSectionOpen}
              data-testid="sidebar-archived-toggle"
              onClick={() => setArchivedSectionOpen((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1 text-[11px] font-medium tracking-[0.02em] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)] transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                {normalizedFilter || archivedSectionOpen ? (
                  <CaretDown size={10} weight="bold" aria-hidden="true" />
                ) : (
                  <CaretRight size={10} weight="bold" aria-hidden="true" />
                )}
                <Archive size={12} weight="regular" aria-hidden="true" />
                <span>
                  {zh
                    ? `已归档 (${filteredArchivedAgents.length})`
                    : `Archived (${filteredArchivedAgents.length})`}
                </span>
              </span>
            </button>

            {(normalizedFilter || archivedSectionOpen) && (
              <ul className="flex flex-col gap-0.5 opacity-80" role="list">
                {filteredArchivedAgents.map((agent) => renderThreadRow(agent))}
              </ul>
            )}
          </section>
        )}
            </>
          );
        })()}
      </div>

      {/* Quiet Non-Intrusive Update Pill (visible for manual menu checking / downloading / available / ready) */}
      {showUpdatePill && updateState && (
        <div className="shrink-0 px-3 pt-1" data-sidebar-update-pill={updateState.status}>
          {isManualMenuChecking ? (
            <div
              role="status"
              aria-live="polite"
              className="flex w-full items-center gap-2 rounded-lg bg-[var(--surface-hover)] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-secondary)]"
            >
              <CircleNotch
                size={13}
                weight="bold"
                className="shrink-0 animate-spin text-[var(--accent-ink)]"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">{m.updater.checking}</span>
            </div>
          ) : updateState.status === 'ready' && updateVersion ? (
            <button
              type="button"
              onClick={onInstallUpdate ?? onOpenUpdateSettings}
              className="flex w-full items-center gap-2 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1.5 text-left text-[12px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-selection)] transition-colors cursor-pointer"
            >
              <ArrowCircleUp size={14} weight="fill" className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">
                {m.updater.readySidebarCta(updateVersion)}
              </span>
            </button>
          ) : updateState.status === 'available' && updateVersion ? (
            <button
              type="button"
              onClick={onDownloadUpdate ?? onOpenUpdateSettings}
              className="flex w-full items-center gap-2 rounded-lg bg-[var(--surface-hover)] px-2.5 py-1.5 text-left text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
            >
              <ArrowCircleUp
                size={14}
                weight="regular"
                className="shrink-0 text-[var(--accent-ink)]"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">
                {m.updater.availableSidebarCta(updateVersion)}
              </span>
            </button>
          ) : updateVersion ? (
            <button
              type="button"
              onClick={onOpenUpdateSettings}
              className="flex w-full flex-col gap-1.5 rounded-lg bg-[var(--surface-hover)] px-2.5 py-1.5 text-left text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
            >
              <span className="flex w-full items-center gap-2">
                <CircleNotch
                  size={13}
                  weight="bold"
                  className="shrink-0 animate-spin text-[var(--accent-ink)]"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">
                  {m.updater.downloading(updateVersion, updateState.downloadProgress?.percent)}
                </span>
              </span>
              {updateState.downloadProgress?.percent !== undefined && (
                <span
                  aria-hidden="true"
                  className="h-[2px] w-full overflow-hidden rounded-full bg-[var(--surface-active)]"
                >
                  <span
                    className="block h-full rounded-full bg-[var(--accent-ink)] transition-[width] duration-150"
                    style={{ width: `${updateState.downloadProgress.percent}%` }}
                  />
                </span>
              )}
            </button>
          ) : null}
        </div>
      )}

      {/* Calm Flat Account & E2EE Sync Row (Optional — directly above Settings) */}
      {onOpenAccountSync && (() => {
        const signedInUser = cloudStatus?.loggedIn ? cloudStatus.user : undefined;
        if (cloudStatus && signedInUser) {
          const onlineDeviceCount =
            cloudStatus.devices.filter((d) => d.online).length ||
            (cloudStatus.relayConnected ? 1 : 0);
          const initial = (signedInUser.displayName || signedInUser.email || '?')
            .trim()
            .charAt(0)
            .toUpperCase();
          const safeAvatar =
            signedInUser.avatarUrl && /^https?:\/\//i.test(signedInUser.avatarUrl)
              ? signedInUser.avatarUrl
              : null;
          return (
            <div className="shrink-0 px-3 pt-1.5">
              <button
                type="button"
                data-testid="sidebar-account-sync-btn"
                onClick={onOpenAccountSync}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
              >
                {safeAvatar ? (
                  <img
                    src={safeAvatar}
                    alt=""
                    className="h-5 w-5 shrink-0 rounded-full object-cover bg-[var(--surface-active)]"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--surface-active)] text-[10.5px] font-semibold text-[var(--ink-primary)]"
                  >
                    {initial}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                  {signedInUser.displayName || signedInUser.email}
                </span>
                {!cloudStatus.e2eeUnlocked ? (
                  <span className="shrink-0 text-[11px] font-medium text-[var(--tone-amber)]">
                    {zh ? '需解锁同步' : 'Unlock sync'}
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--ink-muted)] tabular-nums">
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-[var(--tone-emerald)]"
                      aria-hidden="true"
                    />
                    <span>
                      {onlineDeviceCount > 0
                        ? zh
                          ? `${onlineDeviceCount} 台在线`
                          : `${onlineDeviceCount} online`
                        : zh
                          ? '已同步'
                          : 'Synced'}
                    </span>
                  </span>
                )}
              </button>
            </div>
          );
        }

        return (
          <div className="shrink-0 px-3 pt-1.5">
            <button
              type="button"
              data-testid="sidebar-account-sync-btn"
              onClick={onOpenAccountSync}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <UserCircle size={15} weight="regular" className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">
                {zh ? '登录开启多端同步' : 'Sign in to sync'}
              </span>
            </button>
          </div>
        );
      })()}

      {/* Silent-When-Healthy Sidebar Footer */}
      <div className="shrink-0 px-3 py-2.5 flex items-center justify-between gap-2">
        <button
          type="button"
          title={`${m.sidebar.settings} (${mod},)`}
          onClick={onOpenSettings}
          className="inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          <GearSix size={15} weight="regular" aria-hidden="true" />
          <span>{m.sidebar.settings}</span>
        </button>

        {isDaemonOffline ? (
          <button
            type="button"
            onClick={onRestartDaemon ?? onRetryConnection}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] transition-colors cursor-pointer"
          >
            <WarningCircle size={13} weight="fill" aria-hidden="true" />
            <span>
              {m.sidebar.daemonOffline} · {m.sidebar.restartDaemon}
            </span>
          </button>
        ) : isConnectionLost ? (
          <button
            type="button"
            onClick={onRetryConnection}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] transition-colors cursor-pointer"
          >
            <WarningCircle size={13} weight="fill" aria-hidden="true" />
            <span>
              {m.sidebar.connectionLost} · {m.sidebar.retryConnection}
            </span>
          </button>
        ) : !hasAnyActiveModel ? (
          <button
            type="button"
            onClick={onOpenProviders}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] text-[var(--tone-amber)] hover:bg-[var(--tone-amber-soft)] transition-colors cursor-pointer"
          >
            <span className="fg-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
            <span>{m.sidebar.noModelStatus}</span>
          </button>
        ) : null}
      </div>
      </div>

      {/* Portal Right-Click / More Agent Context Menu (flat, viewport-clamped, zero nested boxes) */}
      {contextMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const targetAgent = contextMenu.agent;
            const isPinned = pinnedSet.has(targetAgent.agentId);
            return (
              <div
                ref={contextMenuRef}
                role="menu"
                aria-label={targetAgent.displayName}
                data-agent-context-menu={targetAgent.agentId}
                style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
                className="fg-popover-menu fixed z-50 flex w-[212px] flex-col rounded-xl p-1.5 ring-1 ring-inset ring-[var(--edge-subtle)] select-none"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null);
                    beginRename(targetAgent);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <PencilSimple
                    size={14}
                    weight="regular"
                    className="shrink-0 text-[var(--ink-muted)]"
                    aria-hidden="true"
                  />
                  <span className="flex-1 truncate">{m.sidebar.renameChat}</span>
                </button>

                {onTogglePinAgent && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      onTogglePinAgent(targetAgent.agentId);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <PushPinSimple
                      size={14}
                      weight={isPinned ? 'fill' : 'regular'}
                      className="shrink-0 text-[var(--ink-muted)]"
                      aria-hidden="true"
                    />
                    <span className="flex-1 truncate">
                      {isPinned ? m.sidebar.unpinChat : m.sidebar.pinChat}
                    </span>
                  </button>
                )}

                {onMarkAgentUnread && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      onMarkAgentUnread(targetAgent.agentId);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <EnvelopeSimple
                      size={14}
                      weight="regular"
                      className="shrink-0 text-[var(--ink-muted)]"
                      aria-hidden="true"
                    />
                    <span className="flex-1 truncate">
                      {zh ? '标为未读' : 'Mark as unread'}
                    </span>
                  </button>
                )}

                {onToggleArchiveAgent && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      const nextArchived = !Boolean(targetAgent.archivedAt);
                      void Promise.resolve(
                        onToggleArchiveAgent(targetAgent.agentId, nextArchived)
                      ).catch(() => undefined);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <Archive
                      size={14}
                      weight="regular"
                      className="shrink-0 text-[var(--ink-muted)]"
                      aria-hidden="true"
                    />
                    <span className="flex-1 truncate">
                      {targetAgent.archivedAt
                        ? zh
                          ? '取消归档'
                          : 'Unarchive'
                        : zh
                          ? '归档对话'
                          : 'Archive'}
                    </span>
                  </button>
                )}

                <div role="separator" className="my-1 h-px bg-[var(--edge-whisper)]" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null);
                    void copyTextToClipboard(targetAgent.agentId).then(() => {
                      showCopyToast(m.sidebar.agentIdCopied);
                    });
                  }}
                  className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <Copy
                    size={14}
                    weight="regular"
                    className="shrink-0 text-[var(--ink-muted)]"
                    aria-hidden="true"
                  />
                  <span className="flex-1 truncate">{m.sidebar.copyAgentId}</span>
                  <span className="shrink-0 font-mono text-[10.5px] font-normal text-[var(--ink-muted)]">
                    {shortenAgentId(targetAgent.agentId)}
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null);
                    void copyTextToClipboard(targetAgent.displayName).then(() => {
                      showCopyToast(m.sidebar.chatTitleCopied);
                    });
                  }}
                  className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  <TextT
                    size={14}
                    weight="regular"
                    className="shrink-0 text-[var(--ink-muted)]"
                    aria-hidden="true"
                  />
                  <span className="flex-1 truncate">{m.sidebar.copyChatTitle}</span>
                </button>

                {onForkAgent && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      void Promise.resolve(onForkAgent(targetAgent.agentId)).catch(() => undefined);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <GitFork
                      size={14}
                      weight="regular"
                      className="shrink-0 text-[var(--ink-muted)]"
                      aria-hidden="true"
                    />
                    <span className="flex-1 truncate">{m.sidebar.forkChat}</span>
                  </button>
                )}

                <div role="separator" className="my-1 h-px bg-[var(--edge-whisper)]" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null);
                    setConfirmDeleteId(targetAgent.agentId);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] transition-colors cursor-pointer"
                >
                  <Trash size={14} weight="regular" className="shrink-0" aria-hidden="true" />
                  <span className="flex-1 truncate">{m.sidebar.deleteChat}</span>
                </button>
              </div>
            );
          })(),
          document.body
        )}

      {/* Flat Dirty-Worktree Safe Deletion Confirmation Modal (P0-01) */}
      <DialogShell
        open={Boolean(dirtyDeleteModal)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deletingAgentId) {
            setDirtyDeleteModal(null);
            setDirtyDeleteError(null);
          }
        }}
        title={m.sidebar.dirtyWorktreeDeleteTitle}
        description={
          dirtyDeleteModal
            ? m.sidebar.dirtyWorktreeDeleteDesc(
                dirtyDeleteModal.safety.branchName ?? dirtyDeleteModal.agent.worktreeBranch
              )
            : undefined
        }
        closeLabel={m.common.close}
        size="sm"
      >
        {dirtyDeleteModal && (() => {
          const { safety } = dirtyDeleteModal;
          const previewPaths = [...safety.dirtyFiles, ...safety.untrackedFiles];
          const shownPaths = previewPaths.slice(0, 8);
          const remainingCount = previewPaths.length - shownPaths.length;
          const busy = deletingAgentId === dirtyDeleteModal.agent.agentId;
          return (
            <div
              onKeyDown={(e) => e.stopPropagation()}
              className="flex flex-col gap-4 px-6 pb-5"
            >
              <div className="flex items-start gap-2.5 rounded-lg bg-[var(--tone-amber-soft)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[var(--tone-amber)]">
                <WarningCircle size={18} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>
                  {safety.uninspectable
                    ? m.sidebar.dirtyWorktreeUninspectable
                    : m.sidebar.dirtyWorktreeFilesSummary(
                        safety.dirtyFiles.length,
                        safety.untrackedFiles.length,
                        safety.unmergedCommitCount
                      )}
                </span>
              </div>

              {(shownPaths.length > 0 || safety.worktreePath) && (
                <div className="flex flex-col gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-2.5 font-mono text-[11.5px] text-[var(--ink-secondary)]">
                  {safety.worktreePath && (
                    <div className="truncate text-[11px] text-[var(--ink-muted)]" title={safety.worktreePath}>
                      {safety.worktreePath}
                    </div>
                  )}
                  {shownPaths.map((filePath) => (
                    <div key={filePath} className="truncate">
                      {filePath}
                    </div>
                  ))}
                  {remainingCount > 0 && (
                    <div className="text-[11px] text-[var(--ink-muted)]">+{remainingCount}</div>
                  )}
                </div>
              )}

              {dirtyDeleteError && (
                <div
                  role="alert"
                  className="rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2 text-[12px] text-[var(--tone-rose)]"
                >
                  {dirtyDeleteError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setDirtyDeleteModal(null);
                    setDirtyDeleteError(null);
                  }}
                  className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                >
                  {m.common.cancel}
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="dirty-worktree-keep-btn"
                    onClick={() => void handleResolveDirtyDelete('keep')}
                    className="rounded-lg bg-[var(--surface-active)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:brightness-105 disabled:opacity-45 transition cursor-pointer"
                  >
                    {m.sidebar.keepWorktreeDeleteChat}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="dirty-worktree-discard-btn"
                    onClick={() => void handleResolveDirtyDelete('discard')}
                    className="rounded-lg bg-[var(--tone-rose-soft)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-45 transition cursor-pointer"
                  >
                    {m.sidebar.discardWorktreeDeleteChat}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </DialogShell>

      {/* Compact 2s Copy Confirmation Pill */}
      {copyToast &&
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
            <span>{copyToast}</span>
          </div>,
          document.body
        )}
    </nav>
  );
}
