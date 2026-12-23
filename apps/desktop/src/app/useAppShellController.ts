import { useCallback, useMemo, useState } from 'react';
import type { ChatFileAttachment, ChatImageAttachment } from '@fugue/protocol';
import { sortPendingApprovalsForDock } from '../components/chat/ApprovalChoiceCards';
import type { SettingsSection } from '../components/SettingsDialog';
import { getMessages, modKeyLabel, resolveEffectiveLocale } from '../i18n';
import { pickWorkspaceDirectory } from '../services/daemon-client';
import {
  isDesktopShell,
  isMacDesktopShell,
  isWindowsDesktopShell
} from '../services/desktop-bridge';
import { ownRecordGet } from '../state/helpers/preferences-storage';
import { GENERAL_PROJECT_ID, type WorkbenchStore } from '../state/workbench-store';
import { computeDiffTotals, useShellChromeSlice } from './selectors';
import { deriveActiveDirectoryGrants, useLabsPrefs } from './useLabsPrefs';

export function useAppShellController(store: WorkbenchStore) {
  const chrome = useShellChromeSlice(store);
  const labs = useLabsPrefs();

  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [projectDialogBindToDraft, setProjectDialogBindToDraft] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');
  const [settingsInitialProviderId, setSettingsInitialProviderId] = useState<string | null>(null);
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [activeCollabGroupId, setActiveCollabGroupId] = useState<string | null>(null);
  const [restartingDaemon, setRestartingDaemon] = useState(false);
  const [updateToastHovered, setUpdateToastHovered] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [accountSyncDialogOpen, setAccountSyncDialogOpen] = useState(false);

  const macOverlay = useMemo(() => isMacDesktopShell(), []);
  const windowsOverlay = useMemo(() => isWindowsDesktopShell(), []);
  const mod = useMemo(() => modKeyLabel(), []);
  const locale = useMemo(
    () => resolveEffectiveLocale(chrome.localePreference),
    [chrome.localePreference]
  );
  const m = useMemo(() => getMessages(locale), [locale]);

  const realProjects = useMemo(
    () => chrome.projects.filter((p) => p.projectId !== GENERAL_PROJECT_ID),
    [chrome.projects]
  );
  const standaloneChats = useMemo(
    () => store.getStandaloneChats(),
    [store, chrome.agents, chrome.pinnedAgentIds]
  );
  const activeAgent = useMemo(
    () => chrome.agents.find((a) => a.agentId === chrome.activeAgentId),
    [chrome.agents, chrome.activeAgentId]
  );
  const activeProject = useMemo(
    () =>
      chrome.projects.find(
        (p) => p.projectId === (activeAgent?.projectId ?? chrome.activeProjectId)
      ),
    [chrome.projects, activeAgent, chrome.activeProjectId]
  );
  const isStandaloneActive = !activeAgent || activeAgent.projectId === GENERAL_PROJECT_ID;

  const enabledModels = useMemo(() => store.listEnabledModels(), [store, chrome.configuredModels]);
  const enabledBridges = useMemo(
    () => chrome.bridgeStatuses.filter((b) => b.enabled && b.available),
    [chrome.bridgeStatuses]
  );
  const enabledAcpAgents = useMemo(
    () => chrome.acpAgents.filter((a) => a.enabled && a.available),
    [chrome.acpAgents]
  );
  const hasOnlineRemoteHost = useMemo(
    () =>
      Boolean(
        chrome.cloudStatus.loggedIn &&
          chrome.cloudStatus.devices.some(
            (d) => d.online && d.isHostNode && d.deviceId !== chrome.cloudStatus.deviceId
          )
      ),
    [chrome.cloudStatus]
  );
  const hasAnyActiveModel =
    enabledModels.length > 0 ||
    enabledAcpAgents.length > 0 ||
    enabledBridges.length > 0 ||
    hasOnlineRemoteHost;

  const settingsProject = useMemo(
    () =>
      chrome.projectSettingsProjectId
        ? realProjects.find((p) => p.projectId === chrome.projectSettingsProjectId) ?? null
        : null,
    [realProjects, chrome.projectSettingsProjectId]
  );

  const anyDialogOpen =
    settingsDialogOpen ||
    projectDialogOpen ||
    commandPaletteOpen ||
    accountSyncDialogOpen ||
    Boolean(settingsProject) ||
    Boolean(chrome.activeCitation);

  const isDaemonError = chrome.connectionMode === 'error';
  const showRightWorkbench = Boolean(activeAgent && chrome.inspectorOpen);

  const openSettings = useCallback(
    (
      section: SettingsSection = 'general',
      notice: string | null = null,
      providerId: string | null = null
    ) => {
      setSettingsSection(section);
      setSettingsNotice(notice);
      setSettingsInitialProviderId(providerId);
      setSettingsDialogOpen(true);
    },
    []
  );

  const handleRestartDaemon = useCallback(async () => {
    if (restartingDaemon) return;
    setRestartingDaemon(true);
    try {
      await store.restartDaemon();
    } finally {
      setRestartingDaemon(false);
    }
  }, [restartingDaemon, store]);

  const handleNewStandaloneChat = useCallback(() => {
    if (!hasAnyActiveModel) {
      openSettings('providers', m.stage.needModelBanner);
      return;
    }
    store.startNewChatDraft(null);
  }, [hasAnyActiveModel, openSettings, m.stage.needModelBanner, store]);

  const handleCreateProjectAgent = useCallback(
    (projectId: string) => {
      if (!hasAnyActiveModel) {
        openSettings('providers', m.stage.needModelBanner);
        return;
      }
      store.startNewChatDraft(projectId);
    },
    [hasAnyActiveModel, openSettings, m.stage.needModelBanner, store]
  );

  const handleAddProjectFlow = useCallback(
    async (bindToDraft = false) => {
      if (isDesktopShell()) {
        try {
          const pickedPath = await pickWorkspaceDirectory();
          if (pickedPath) {
            await store.addProjectWorkspace(pickedPath, undefined, { bindToDraft });
          }
          return;
        } catch {
          // Fall back to manual registration dialog
        }
      }
      setProjectDialogBindToDraft(bindToDraft);
      setProjectDialogOpen(true);
    },
    [store]
  );

  const projectAgents = useMemo(() => {
    const targetProjectId = activeAgent?.projectId ?? chrome.activeProjectId;
    return targetProjectId ? store.getProjectAgents(targetProjectId) : [];
  }, [store, activeAgent, chrome.activeProjectId, chrome.agents]);

  const projectGroups = useMemo(() => {
    const targetProjectId =
      activeAgent && activeAgent.projectId !== GENERAL_PROJECT_ID
        ? activeAgent.projectId
        : chrome.activeProjectId && chrome.activeProjectId !== GENERAL_PROJECT_ID
          ? chrome.activeProjectId
          : null;
    return targetProjectId
      ? chrome.collabGroups.filter((g) => g.projectId === targetProjectId)
      : [];
  }, [chrome.collabGroups, activeAgent, chrome.activeProjectId]);

  const activeGroup = useMemo(() => {
    if (activeCollabGroupId) {
      const explicit = projectGroups.find((g) => g.groupId === activeCollabGroupId);
      if (explicit) return explicit;
    }
    if (activeAgent) {
      const mem = chrome.collabMembers.find(
        (member) =>
          member.agentId === activeAgent.agentId &&
          projectGroups.some((g) => g.groupId === member.groupId)
      );
      if (mem) return projectGroups.find((g) => g.groupId === mem.groupId);
    }
    return projectGroups[0];
  }, [activeCollabGroupId, activeAgent, chrome.collabMembers, projectGroups]);

  const activeGroupTasks = useMemo(
    () => (activeGroup ? chrome.tasks.filter((t) => t.groupId === activeGroup.groupId) : []),
    [chrome.tasks, activeGroup]
  );
  const teamCompletedCount = activeGroupTasks.filter((t) => t.status === 'completed').length;

  const sortedPendingApprovals = useMemo(
    () => sortPendingApprovalsForDock(chrome.approvals, activeAgent?.agentId),
    [chrome.approvals, activeAgent?.agentId]
  );
  const pendingApprovalAgentIds = useMemo(
    () => new Set(sortedPendingApprovals.map((a) => a.agentId)),
    [sortedPendingApprovals]
  );
  const unreadAgentIdSet = useMemo(() => new Set(chrome.unreadAgentIds), [chrome.unreadAgentIds]);
  const archivedAgents = useMemo(
    () => chrome.agents.filter((a) => a.archivedAt !== undefined),
    [chrome.agents]
  );
  const activeDirectoryGrants = useMemo(
    () => deriveActiveDirectoryGrants(chrome.approvals, labs.revokedDirectoryGrants),
    [chrome.approvals, labs.revokedDirectoryGrants]
  );
  const activeModel = useMemo(
    () => chrome.models.find((model) => model.id === activeAgent?.modelId),
    [chrome.models, activeAgent]
  );

  const handleSendFromStage = useCallback(
    async (
      prompt: string,
      attachments?: readonly ChatImageAttachment[],
      fileAttachments?: readonly ChatFileAttachment[],
      referencedPeerAgentIds?: readonly string[]
    ) => {
      if (!hasAnyActiveModel) {
        openSettings('providers', m.stage.needModelBanner);
        return;
      }
      const opts = {
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(fileAttachments && fileAttachments.length > 0 ? { fileAttachments } : {}),
        ...(referencedPeerAgentIds && referencedPeerAgentIds.length > 0
          ? { referencedPeerAgentIds }
          : {})
      };
      if (!activeAgent && chrome.newChatDraft) {
        await store.submitDraftPrompt(prompt, opts);
        return;
      }
      if (!activeAgent) return;
      await store.sendChatMessage(prompt, opts);
    },
    [hasAnyActiveModel, openSettings, m.stage.needModelBanner, activeAgent, chrome.newChatDraft, store]
  );

  const draftProjectGit = chrome.newChatDraft?.projectId
    ? ownRecordGet(chrome.projectGitById, chrome.newChatDraft.projectId)
    : undefined;
  const isDraftMode = !activeAgent && Boolean(chrome.newChatDraft);
  const draftProject = useMemo(
    () =>
      chrome.newChatDraft?.projectId
        ? realProjects.find((p) => p.projectId === chrome.newChatDraft?.projectId) ?? null
        : null,
    [realProjects, chrome.newChatDraft?.projectId]
  );
  const draftBranchName =
    chrome.newChatDraft?.baseBranch ??
    draftProjectGit?.currentBranch ??
    draftProjectGit?.branches[0] ??
    null;
  const isDraftWorktree = Boolean(
    chrome.newChatDraft?.isolationMode === 'git_worktree' &&
      draftProjectGit?.isGitRepo &&
      draftProjectGit.worktreeSupported !== false
  );

  const activeDiffCount = chrome.activeAgentGitDiff?.files.length ?? 0;
  const activeDiffTotals = useMemo(
    () => computeDiffTotals(chrome.activeAgentGitDiff),
    [chrome.activeAgentGitDiff]
  );

  const activeSwarmWorkingCount = useMemo(
    () =>
      chrome.activeSwarmSession
        ? chrome.activeSwarmSession.workers.filter((w) => w.state === 'working').length
        : 0,
    [chrome.activeSwarmSession]
  );
  const isSwarmLive = chrome.activeSwarmSession?.status === 'active';

  const openAccountSync = useCallback(() => {
    setAccountSyncDialogOpen(true);
    void store.refreshCloudStatus().catch(() => undefined);
  }, [store]);

  return {
    chrome,
    labs,
    macOverlay,
    windowsOverlay,
    mod,
    locale,
    m,
    realProjects,
    standaloneChats,
    activeAgent,
    activeProject,
    isStandaloneActive,
    enabledModels,
    enabledBridges,
    hasAnyActiveModel,
    settingsProject,
    anyDialogOpen,
    isDaemonError,
    showRightWorkbench,
    projectDialogOpen,
    setProjectDialogOpen,
    projectDialogBindToDraft,
    setProjectDialogBindToDraft,
    settingsDialogOpen,
    setSettingsDialogOpen,
    settingsSection,
    setSettingsSection,
    settingsInitialProviderId,
    setSettingsInitialProviderId,
    settingsNotice,
    setSettingsNotice,
    setActiveCollabGroupId,
    restartingDaemon,
    updateToastHovered,
    setUpdateToastHovered,
    commandPaletteOpen,
    setCommandPaletteOpen,
    accountSyncDialogOpen,
    setAccountSyncDialogOpen,
    openSettings,
    openAccountSync,
    handleRestartDaemon,
    handleNewStandaloneChat,
    handleCreateProjectAgent,
    handleAddProjectFlow,
    handleSendFromStage,
    projectAgents,
    projectGroups,
    activeGroup,
    activeGroupTasks,
    teamCompletedCount,
    sortedPendingApprovals,
    pendingApprovalAgentIds,
    unreadAgentIdSet,
    archivedAgents,
    activeDirectoryGrants,
    activeModel,
    draftProjectGit,
    isDraftMode,
    draftProject,
    draftBranchName,
    isDraftWorktree,
    activeDiffCount,
    activeDiffTotals,
    activeSwarmWorkingCount,
    isSwarmLive
  };
}
