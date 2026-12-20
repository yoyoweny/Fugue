import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentInstanceSummary, ProjectWorkspace } from '@fugue/protocol';
import { ownRecordGet, withOwnRecordValue } from '../../state/helpers/preferences-storage';
import {
  CONTEXT_MENU_EDGE_MARGIN,
  CONTEXT_MENU_ESTIMATED_HEIGHT,
  CONTEXT_MENU_WIDTH,
  type AgentContextMenuState,
  type DirtyDeleteModalState,
  type SidebarProps
} from './types';

export function useSidebarController(props: SidebarProps) {
  const {
    projects,
    standaloneChats,
    getProjectAgents,
    draftProjectId = null,
    pinnedAgentIds,
    pinnedProjectIds,
    archivedAgents,
    onRenameAgent,
    onDeleteAgent,
    onInspectDeleteAgentSafety
  } = props;

  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [archivedSectionOpen, setArchivedSectionOpen] = useState(false);
  const [renamingAgentId, setRenamingAgentId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingAgentId, setDeletingAgentId] = useState<string | null>(null);
  const [dirtyDeleteModal, setDirtyDeleteModal] = useState<DirtyDeleteModalState | null>(null);
  const [dirtyDeleteError, setDirtyDeleteError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<AgentContextMenuState | null>(null);
  const [copyToast, setCopyToast] = useState<string | null>(null);

  const confirmActionsRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const copyToastTimerRef = useRef<number | null>(null);

  const pinnedSet = useMemo(() => new Set(pinnedAgentIds ?? []), [pinnedAgentIds]);
  const pinnedProjectSet = useMemo(() => new Set(pinnedProjectIds ?? []), [pinnedProjectIds]);
  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.projectId, p.name])),
    [projects]
  );

  const activeStandaloneChats = useMemo(
    () => standaloneChats.filter((agent) => !agent.archivedAt),
    [standaloneChats]
  );

  const pinnedEntries = useMemo(() => {
    if (pinnedSet.size === 0) {
      return [] as Array<{ agent: AgentInstanceSummary; projectName?: string }>;
    }
    const map = new Map<string, { agent: AgentInstanceSummary; projectName?: string }>();
    for (const agent of activeStandaloneChats) {
      if (pinnedSet.has(agent.agentId)) {
        map.set(agent.agentId, { agent });
      }
    }
    for (const project of projects) {
      for (const agent of getProjectAgents(project.projectId)) {
        if (!agent.archivedAt && pinnedSet.has(agent.agentId)) {
          map.set(agent.agentId, { agent, projectName: project.name });
        }
      }
    }
    const ordered: Array<{ agent: AgentInstanceSummary; projectName?: string }> = [];
    for (const id of pinnedAgentIds ?? []) {
      const entry = map.get(id);
      if (entry) ordered.push(entry);
    }
    return ordered;
  }, [pinnedSet, pinnedAgentIds, activeStandaloneChats, projects, getProjectAgents]);

  const unpinnedStandaloneChats = useMemo(
    () => activeStandaloneChats.filter((agent) => !pinnedSet.has(agent.agentId)),
    [activeStandaloneChats, pinnedSet]
  );

  const allArchivedAgents = useMemo(() => {
    const byId = new Map<string, AgentInstanceSummary>();
    for (const agent of archivedAgents ?? []) byId.set(agent.agentId, agent);
    for (const agent of standaloneChats) {
      if (agent.archivedAt) byId.set(agent.agentId, agent);
    }
    for (const project of projects) {
      for (const agent of getProjectAgents(project.projectId)) {
        if (agent.archivedAt) byId.set(agent.agentId, agent);
      }
    }
    return Array.from(byId.values()).sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  }, [archivedAgents, standaloneChats, projects, getProjectAgents]);

  const sortedProjects = useMemo((): ProjectWorkspace[] => {
    if (pinnedProjectSet.size === 0) return projects;
    const pinned: ProjectWorkspace[] = [];
    const regular: ProjectWorkspace[] = [];
    for (const project of projects) {
      if (pinnedProjectSet.has(project.projectId)) pinned.push(project);
      else regular.push(project);
    }
    return [...pinned, ...regular];
  }, [projects, pinnedProjectSet]);

  const showCopyToast = (label: string) => {
    setCopyToast(label);
    if (copyToastTimerRef.current !== null) window.clearTimeout(copyToastTimerRef.current);
    copyToastTimerRef.current = window.setTimeout(() => {
      copyToastTimerRef.current = null;
      setCopyToast(null);
    }, 2000);
  };

  useEffect(() => {
    return () => {
      if (copyToastTimerRef.current !== null) window.clearTimeout(copyToastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!draftProjectId) return;
    setCollapsedProjects((prev) =>
      ownRecordGet(prev, draftProjectId) === false
        ? prev
        : withOwnRecordValue(prev, draftProjectId, false)
    );
  }, [draftProjectId]);

  useEffect(() => {
    if (!contextMenu) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    const onPointer = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && contextMenuRef.current?.contains(target)) return;
      setContextMenu(null);
    };
    const dismiss = () => setContextMenu(null);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointer, true);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointer, true);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setConfirmDeleteId(null);
    };
    const onPointer = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && confirmActionsRef.current?.contains(target)) return;
      setConfirmDeleteId(null);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointer, true);
    };
  }, [confirmDeleteId]);

  const openAgentContextMenu = (agent: AgentInstanceSummary, clientX: number, clientY: number) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const x = Math.max(
      CONTEXT_MENU_EDGE_MARGIN,
      Math.min(Math.round(clientX), vw - CONTEXT_MENU_WIDTH - CONTEXT_MENU_EDGE_MARGIN)
    );
    const y = Math.max(
      CONTEXT_MENU_EDGE_MARGIN,
      Math.min(Math.round(clientY), vh - CONTEXT_MENU_ESTIMATED_HEIGHT - CONTEXT_MENU_EDGE_MARGIN)
    );
    setConfirmDeleteId(null);
    setContextMenu({ agent, x, y });
  };

  const handleRequestDeleteAgent = async (agent: AgentInstanceSummary) => {
    if (deletingAgentId) return;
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
    if (!dirtyDeleteModal || deletingAgentId) return;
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

  const commitRename = (agentId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingAgentId(null);
    if (trimmed) void onRenameAgent(agentId, trimmed).catch(() => undefined);
  };

  return {
    collapsedProjects,
    setCollapsedProjects,
    archivedSectionOpen,
    setArchivedSectionOpen,
    renamingAgentId,
    setRenamingAgentId,
    renameDraft,
    setRenameDraft,
    confirmDeleteId,
    setConfirmDeleteId,
    deletingAgentId,
    dirtyDeleteModal,
    setDirtyDeleteModal,
    dirtyDeleteError,
    setDirtyDeleteError,
    contextMenu,
    setContextMenu,
    copyToast,
    confirmActionsRef,
    contextMenuRef,
    pinnedSet,
    pinnedProjectSet,
    projectNameById,
    pinnedEntries,
    unpinnedStandaloneChats,
    allArchivedAgents,
    sortedProjects,
    showCopyToast,
    openAgentContextMenu,
    handleRequestDeleteAgent,
    handleResolveDirtyDelete,
    commitRename
  };
}
