import type { AgentInstanceSummary, ProjectWorkspace } from '@fugue/protocol';
import { ownRecordGet, setOwnRecordValue } from '../helpers/preferences-storage';
import type { RightPanelTabId, WorkbenchPaneTab } from '../workbench-types';
import type {
  PersistedUnsentAttachments,
  RestoredSessionTarget,
  WorkspaceSnapshotV1
} from './types';

/**
 * Reconciles a persisted Layer-1/2/3/4 workspace snapshot against the live projects & agents
 * fetched from the daemon so app restarts and updates resume the exact open view without
 * ever pointing at deleted projects or agents.
 */
export function resolveRestoredSessionTarget(
  snapshot: WorkspaceSnapshotV1 | null,
  liveProjects: readonly ProjectWorkspace[],
  liveAgents: readonly AgentInstanceSummary[],
  generalProjectId: string
): RestoredSessionTarget {
  const projectIds = new Set(liveProjects.map((p) => p.projectId));
  const agentById = new Map(liveAgents.map((a) => [a.agentId, a]));

  const isArchived = (agent: AgentInstanceSummary): boolean =>
    typeof (agent as AgentInstanceSummary & { archivedAt?: number }).archivedAt === 'number';
  const unarchivedAgents = liveAgents.filter((a) => !isArchived(a));
  const preferredPool = unarchivedAgents.length > 0 ? unarchivedAgents : liveAgents;

  const fallbackFirstProject = liveProjects[0];
  const fallbackFirstAgent =
    (fallbackFirstProject
      ? preferredPool.find((a) => a.projectId === fallbackFirstProject.projectId)
      : undefined) ?? preferredPool[0];
  const fallbackProjectId =
    fallbackFirstAgent?.projectId === generalProjectId
      ? ''
      : (fallbackFirstAgent?.projectId ?? fallbackFirstProject?.projectId ?? '');
  const fallbackAgentId = fallbackFirstAgent?.agentId ?? '';

  if (!snapshot) {
    return {
      activeProjectId: fallbackProjectId,
      activeAgentId: fallbackAgentId,
      activeMainView: 'chat',
      newChatDraft: null,
      sidebarOpen: true,
      collapsedProjects: [],
      pinnedProjectIds: [],
      unreadAgentIds: [],
      inspectorOpen: false,
      rightPanelTab: fallbackFirstAgent?.projectId === generalProjectId ? 'inspector' : 'diff',
      workbenchTabsByAgent: {},
      activeWorkbenchTabIdByAgent: {},
      draftsByKey: {},
      unsentAttachmentsByKey: {},
      scrollTopByAgent: {}
    };
  }

  const collapsedProjects = snapshot.collapsedProjects.filter((id) => projectIds.has(id));
  const pinnedProjectIds = snapshot.pinnedProjectIds.filter((id) => projectIds.has(id));
  const unreadAgentIds = snapshot.unreadAgentIds.filter((id) => agentById.has(id));

  const workbenchTabsByAgent: Record<string, WorkbenchPaneTab[]> = {};
  const activeWorkbenchTabIdByAgent: Record<string, string> = {};
  for (const [agentId, tabs] of Object.entries(snapshot.workbenchTabsByAgent)) {
    if (!agentById.has(agentId) || tabs.length === 0) {
      continue;
    }
    setOwnRecordValue(workbenchTabsByAgent, agentId, tabs);
    const savedActiveTabId = ownRecordGet(snapshot.activeWorkbenchTabIdByAgent, agentId);
    const matched = savedActiveTabId && tabs.some((t) => t.id === savedActiveTabId);
    setOwnRecordValue(activeWorkbenchTabIdByAgent, agentId, matched ? savedActiveTabId : tabs[0]!.id);
  }

  const scrollTopByAgent: Record<string, number> = {};
  for (const [agentId, top] of Object.entries(snapshot.scrollTopByAgent)) {
    if (agentById.has(agentId) && Number.isFinite(top) && top >= 0) {
      setOwnRecordValue(scrollTopByAgent, agentId, Math.round(top));
    }
  }

  const draftsByKey: Record<string, string> = {};
  for (const [key, value] of Object.entries(snapshot.draftsByKey)) {
    if (!value) {
      continue;
    }
    if (key.startsWith('draft:')) {
      setOwnRecordValue(draftsByKey, key, value);
    } else if (key.startsWith('agent:')) {
      const agentId = key.slice('agent:'.length);
      if (agentById.has(agentId)) {
        setOwnRecordValue(draftsByKey, key, value);
      }
    }
  }

  const unsentAttachmentsByKey: Record<string, PersistedUnsentAttachments> = {};
  for (const [key, value] of Object.entries(snapshot.unsentAttachmentsByKey)) {
    if (key.startsWith('draft:')) {
      setOwnRecordValue(unsentAttachmentsByKey, key, value);
    } else if (key.startsWith('agent:')) {
      const agentId = key.slice('agent:'.length);
      if (agentById.has(agentId)) {
        setOwnRecordValue(unsentAttachmentsByKey, key, value);
      }
    }
  }

  const sharedRestored = {
    ...(snapshot.lastSelectedEngine !== undefined
      ? { lastSelectedEngine: snapshot.lastSelectedEngine }
      : {}),
    sidebarOpen: snapshot.sidebarOpen,
    collapsedProjects,
    pinnedProjectIds,
    workbenchTabsByAgent,
    activeWorkbenchTabIdByAgent,
    draftsByKey,
    unsentAttachmentsByKey,
    scrollTopByAgent
  };

  // Case 1: Restore active New-Chat Draft
  if (snapshot.newChatDraft) {
    const draftProjId =
      snapshot.newChatDraft.projectId && projectIds.has(snapshot.newChatDraft.projectId)
        ? snapshot.newChatDraft.projectId
        : null;
    return {
      ...sharedRestored,
      activeProjectId: draftProjId ?? '',
      activeAgentId: '',
      activeMainView: 'chat',
      newChatDraft: {
        ...snapshot.newChatDraft,
        projectId: draftProjId,
        baseBranch: draftProjId ? snapshot.newChatDraft.baseBranch : null
      },
      unreadAgentIds,
      inspectorOpen: false,
      rightPanelTab: snapshot.rightPanelTab
    };
  }

  // Case 2: Restore exact previously focused agent (even across standalone or secondary projects)
  const savedAgent = snapshot.activeAgentId ? agentById.get(snapshot.activeAgentId) : undefined;
  if (savedAgent) {
    const resolvedProjectId =
      savedAgent.projectId === generalProjectId ? '' : savedAgent.projectId;
    const isStandalone = savedAgent.projectId === generalProjectId;
    const resolvedRightTab: RightPanelTabId =
      isStandalone &&
      (snapshot.rightPanelTab === 'diff' ||
        snapshot.rightPanelTab === 'files' ||
        snapshot.rightPanelTab === 'terminal')
        ? 'inspector'
        : snapshot.rightPanelTab;
    return {
      ...sharedRestored,
      activeProjectId: resolvedProjectId,
      activeAgentId: savedAgent.agentId,
      activeMainView: snapshot.activeMainView,
      newChatDraft: null,
      unreadAgentIds: unreadAgentIds.filter((id) => id !== savedAgent.agentId),
      inspectorOpen: snapshot.inspectorOpen,
      rightPanelTab: resolvedRightTab
    };
  }

  // Case 3: Restore saved project if its previous agent was deleted
  if (snapshot.activeProjectId && projectIds.has(snapshot.activeProjectId)) {
    const projectAgent = preferredPool.find((a) => a.projectId === snapshot.activeProjectId);
    return {
      ...sharedRestored,
      activeProjectId: snapshot.activeProjectId,
      activeAgentId: projectAgent?.agentId ?? '',
      activeMainView: 'chat',
      newChatDraft: null,
      unreadAgentIds,
      inspectorOpen: false,
      rightPanelTab: snapshot.rightPanelTab
    };
  }

  // Case 4: Fallback to first live project/agent while preserving sidebar/pins/drafts/tabs
  return {
    ...sharedRestored,
    activeProjectId: fallbackProjectId,
    activeAgentId: fallbackAgentId,
    activeMainView: 'chat',
    newChatDraft: null,
    unreadAgentIds,
    inspectorOpen: false,
    rightPanelTab: fallbackFirstAgent?.projectId === generalProjectId ? 'inspector' : 'diff'
  };
}
