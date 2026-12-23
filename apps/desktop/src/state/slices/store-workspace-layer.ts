import type {
  AgentEngineType,
  AgentInspectDeleteSafetyRpcResult,
  AgentInstanceSummary,
  ChatFileAttachment,
  ChatImageAttachment,
  CloudDeviceSummary,
  ExecutionMode,
  ExecutionPermissionMode,
  ProjectInspectDeleteSafetyRpcResult,
  ProjectInspectGitRpcResult,
  ProjectWorkspace,
  ReasoningEffortLevel,
  SessionCompactRpcResult,
  SessionRewindToMessageRpcResult,
  SystemClearCachesRpcResult,
  SystemStorageStatsRpcResult,
  UserChoiceAnswer,
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitDiscardRpcResult,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceIsolationMode,
  WorkspaceReadFileRpcResult,
  WorkspaceRevertDiffHunkRpcResult,
  WorkspaceRunCommandRpcResult,
  WorkspaceTreeEntry,
  WorktreeDeleteAction
} from '@fugue/protocol';
import type {
  ArtifactPreviewLanguage,
  OpenWorkbenchTabSpec,
  QueuedFollowupItem,
  RightPanelTabId,
  WorkbenchPaneTab
} from '../workbench-types';
import * as projectsSlice from './projects-slice';
import * as quietPowerOps from './quiet-power-ops';
import * as sessionsSlice from './sessions-slice';
import { WorkbenchStoreBase } from './store-base';
import type {
  CreateNewChatOptions,
  CreateStandaloneChatOptions,
  CreateWorkbenchAgentInput,
  RevertDiffHunkInput,
  SendPromptOptions,
  UpdateAgentConfigPatch
} from './types';
import * as tabsSlice from './workbench-tabs-slice';

export class WorkbenchStoreWorkspaceLayer extends WorkbenchStoreBase {
  selectProject(projectId: string): void {
    projectsSlice.selectProject(this.ctx, projectId);
  }
  openProjectSettings(projectId: string | null): void {
    projectsSlice.openProjectSettings(this.ctx, projectId);
  }
  registerProject(name: string, workspaceRoot: string): Promise<ProjectWorkspace> {
    return projectsSlice.registerProject(this.ctx, name, workspaceRoot);
  }
  addProjectWorkspace(
    workspaceRoot: string,
    name?: string,
    options?: { bindToDraft?: boolean }
  ): Promise<ProjectWorkspace | undefined> {
    return projectsSlice.addProjectWorkspace(this.ctx, workspaceRoot, name, options);
  }
  renameProject(projectId: string, name: string): Promise<ProjectWorkspace | undefined> {
    return projectsSlice.renameProject(this.ctx, projectId, name);
  }
  inspectDeleteProjectSafety(
    projectId: string
  ): Promise<ProjectInspectDeleteSafetyRpcResult | null> {
    return projectsSlice.inspectDeleteProjectSafety(this.ctx, projectId);
  }
  deleteProject(projectId: string, worktreeAction?: WorktreeDeleteAction): Promise<void> {
    return projectsSlice.deleteProject(this.ctx, projectId, worktreeAction);
  }
  openProjectWithDefaultAgent(workspaceRoot: string, name?: string): Promise<void> {
    return projectsSlice.openProjectWithDefaultAgent(this.ctx, workspaceRoot, name);
  }
  inspectProjectGit(projectId: string, force = false): Promise<ProjectInspectGitRpcResult | undefined> {
    return projectsSlice.inspectProjectGit(this.ctx, projectId, force);
  }
  refreshWorkspaceDiff(
    agentId: string,
    options?: { immediate?: boolean }
  ): Promise<WorkspaceGitDiffRpcResult | null> {
    return projectsSlice.refreshWorkspaceDiff(this.ctx, agentId, options);
  }
  loadWorkspaceTree(agentId: string, subPath?: string, depth?: number): Promise<WorkspaceTreeEntry[]> {
    return projectsSlice.loadWorkspaceTree(this.ctx, agentId, subPath, depth);
  }
  readWorkspaceFile(
    agentId: string,
    filePath: string,
    maxBytes?: number
  ): Promise<WorkspaceReadFileRpcResult> {
    return projectsSlice.readWorkspaceFile(this.ctx, agentId, filePath, maxBytes);
  }
  runWorkspaceCommand(
    agentId: string,
    command: string,
    timeoutMs?: number
  ): Promise<WorkspaceRunCommandRpcResult> {
    return projectsSlice.runWorkspaceCommand(this.ctx, agentId, command, timeoutMs);
  }
  gitDiscardWorkspace(
    agentId: string,
    paths?: string[],
    filePath?: string
  ): Promise<WorkspaceGitDiscardRpcResult | null> {
    return projectsSlice.gitDiscardWorkspace(this.ctx, agentId, paths, filePath);
  }
  gitCommitWorkspace(
    agentId: string,
    message: string,
    paths?: string[]
  ): Promise<WorkspaceGitCommitRpcResult | null> {
    return projectsSlice.gitCommitWorkspace(this.ctx, agentId, message, paths);
  }
  gitGenerateCommitMessage(
    agentId: string,
    paths?: string[]
  ): Promise<WorkspaceGitGenerateCommitMessageRpcResult | null> {
    return projectsSlice.gitGenerateCommitMessage(this.ctx, agentId, paths);
  }
  revertDiffHunk(input: RevertDiffHunkInput): Promise<WorkspaceRevertDiffHunkRpcResult> {
    return projectsSlice.revertDiffHunk(this.ctx, input);
  }
  undoLastDiffRevert(): Promise<WorkspaceRevertDiffHunkRpcResult | null> {
    return projectsSlice.undoLastDiffRevert(this.ctx);
  }
  dismissDiffUndoToast(): void {
    projectsSlice.dismissDiffUndoToast(this.ctx);
  }

  selectAgent(agentId: string): void {
    sessionsSlice.selectAgent(this.ctx, agentId);
  }
  getAgentExecutionMode(agentId?: string): ExecutionMode {
    return sessionsSlice.getAgentExecutionMode(this.ctx, agentId);
  }
  setAgentExecutionMode(agentId: string, mode: ExecutionMode): void {
    sessionsSlice.setAgentExecutionMode(this.ctx, agentId, mode);
  }
  sendPrompt(text: string, options?: SendPromptOptions): Promise<void> {
    return sessionsSlice.sendPrompt(this.ctx, text, options);
  }
  sendChatMessage(
    promptText: string,
    options?: {
      swarmMode?: boolean;
      executionMode?: ExecutionMode;
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      referencedPeerAgentIds?: readonly string[];
    }
  ): Promise<void> {
    return sessionsSlice.sendChatMessage(this.ctx, promptText, options);
  }
  retryFailedMessage(errorMessageId: string, prompt: string): Promise<void> {
    return sessionsSlice.retryFailedMessage(this.ctx, errorMessageId, prompt);
  }
  abortActiveRun(agentId: string): Promise<void> {
    return sessionsSlice.abortActiveRun(this.ctx, agentId);
  }
  resolveToolApproval(
    callIdOrScopedKey: string,
    approved: boolean,
    feedback?: string,
    rememberForSession?: boolean,
    allowDirectoryScope?: string
  ): Promise<void> {
    return sessionsSlice.resolveToolApproval(
      this.ctx,
      callIdOrScopedKey,
      approved,
      feedback,
      rememberForSession,
      allowDirectoryScope
    );
  }
  submitUserChoice(
    agentId: string,
    callIdOrScopedKey: string,
    answer: UserChoiceAnswer
  ): Promise<void> {
    return sessionsSlice.submitUserChoice(this.ctx, agentId, callIdOrScopedKey, answer);
  }
  approveAgentPlan(agentId: string): Promise<void> {
    return sessionsSlice.approveAgentPlan(this.ctx, agentId);
  }
  dismissAgentPlan(agentId: string): void {
    sessionsSlice.dismissAgentPlan(this.ctx, agentId);
  }
  compactSession(agentId: string, focus?: string): Promise<SessionCompactRpcResult | null> {
    return sessionsSlice.compactSession(this.ctx, agentId, focus);
  }
  createAgent(input: CreateWorkbenchAgentInput): Promise<AgentInstanceSummary> {
    return sessionsSlice.createAgent(this.ctx, input);
  }
  createStandaloneChat(options?: CreateStandaloneChatOptions): Promise<void> {
    return sessionsSlice.createStandaloneChat(this.ctx, options);
  }
  createProjectAgent(projectId: string, options?: CreateNewChatOptions): Promise<void> {
    return sessionsSlice.createProjectAgent(this.ctx, projectId, options);
  }
  createNewChat(projectId?: string, options?: CreateNewChatOptions): Promise<void> {
    return sessionsSlice.createNewChat(this.ctx, projectId, options);
  }
  renameAgent(agentId: string, displayName: string): Promise<void> {
    return sessionsSlice.renameAgent(this.ctx, agentId, displayName);
  }
  updateAgentConfig(agentId: string, patch: UpdateAgentConfigPatch): Promise<void> {
    return sessionsSlice.updateAgentConfig(this.ctx, agentId, patch);
  }
  archiveAgent(agentId: string, archived: boolean): Promise<void> {
    return sessionsSlice.archiveAgent(this.ctx, agentId, archived);
  }
  inspectDeleteAgentSafety(agentId: string): Promise<AgentInspectDeleteSafetyRpcResult | null> {
    return sessionsSlice.inspectDeleteAgentSafety(this.ctx, agentId);
  }
  deleteAgent(agentId: string, worktreeAction?: WorktreeDeleteAction): Promise<void> {
    return sessionsSlice.deleteAgent(this.ctx, agentId, worktreeAction);
  }
  rewindToMessage(
    agentId: string,
    messageId: string,
    currentUnsentDraft?: string,
    options?: { restoreFiles?: boolean }
  ): Promise<SessionRewindToMessageRpcResult | null> {
    return sessionsSlice.rewindToMessage(
      this.ctx,
      agentId,
      messageId,
      currentUnsentDraft,
      options
    );
  }
  forkAgent(
    agentId: string,
    options?:
      | string
      | {
          upToMessageId?: string;
          lastMessageId?: string;
          runId?: string;
          isolationMode?: WorkspaceIsolationMode;
          displayName?: string;
        }
  ): Promise<AgentInstanceSummary | null> {
    return sessionsSlice.forkAgent(this.ctx, agentId, options);
  }
  startNewChatDraft(projectId?: string | null): void {
    sessionsSlice.startNewChatDraft(this.ctx, projectId);
  }
  setDraftProject(projectId: string | null): void {
    sessionsSlice.setDraftProject(this.ctx, projectId);
  }
  setDraftBranch(branch: string | null): void {
    sessionsSlice.setDraftBranch(this.ctx, branch);
  }
  setDraftIsolationMode(isolationMode: WorkspaceIsolationMode): void {
    sessionsSlice.setDraftIsolationMode(this.ctx, isolationMode);
  }
  setDraftModel(engineType: AgentEngineType, modelId: string, providerId?: string): void {
    sessionsSlice.setDraftModel(this.ctx, engineType, modelId, providerId);
  }
  setDraftReasoningEffort(effort: ReasoningEffortLevel): void {
    sessionsSlice.setDraftReasoningEffort(this.ctx, effort);
  }
  setDraftAcpConfigOption(
    engineType: AgentEngineType,
    configId: string,
    value: string,
    targetModelId?: string,
    maybeEffort?: ReasoningEffortLevel
  ): void {
    sessionsSlice.setDraftAcpConfigOption(this.ctx, engineType, configId, value, targetModelId, maybeEffort);
  }
  setDraftPermissionMode(mode?: ExecutionPermissionMode): void {
    sessionsSlice.setDraftPermissionMode(this.ctx, mode);
  }
  cancelNewChatDraft(): void {
    sessionsSlice.cancelNewChatDraft(this.ctx);
  }
  submitDraftPrompt(
    text: string,
    options?: {
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      referencedPeerAgentIds?: readonly string[];
    }
  ): Promise<void> {
    return sessionsSlice.submitDraftPrompt(this.ctx, text, options);
  }
  sendSideChatPrompt(agentId: string, prompt: string): Promise<void> {
    return sessionsSlice.sendSideChatPrompt(this.ctx, agentId, prompt);
  }
  clearSideChat(agentId: string): void {
    sessionsSlice.clearSideChat(this.ctx, agentId);
  }

  openWorkbenchTab(agentId: string, spec: OpenWorkbenchTabSpec): WorkbenchPaneTab {
    return tabsSlice.openWorkbenchTab(this.ctx, agentId, spec);
  }
  selectWorkbenchTab(agentId: string, tabId: string): void {
    tabsSlice.selectWorkbenchTab(this.ctx, agentId, tabId);
  }
  closeWorkbenchTab(agentId: string, tabId: string): void {
    tabsSlice.closeWorkbenchTab(this.ctx, agentId, tabId);
  }
  updateWorkbenchTab(
    agentId: string,
    tabId: string,
    patch: Partial<
      Pick<
        WorkbenchPaneTab,
        'kind' | 'title' | 'filePath' | 'scrollLine' | 'url' | 'ptySessionId' | 'artifactLang' | 'artifactCode'
      >
    >
  ): void {
    tabsSlice.updateWorkbenchTab(this.ctx, agentId, tabId, patch);
  }
  openArtifactPreview(
    agentId: string,
    spec: { lang: ArtifactPreviewLanguage; code: string; title?: string }
  ): WorkbenchPaneTab {
    return tabsSlice.openArtifactPreview(this.ctx, agentId, spec);
  }
  openRightPanel(tab: RightPanelTabId): void {
    tabsSlice.openRightPanel(this.ctx, tab);
  }
  toggleRightPanelTab(tab: RightPanelTabId): void {
    tabsSlice.toggleRightPanelTab(this.ctx, tab);
  }
  setRightPanelWidth(width: number): void {
    tabsSlice.setRightPanelWidth(this.ctx, width);
  }
  toggleInspector(open?: boolean): void {
    tabsSlice.toggleInspector(this.ctx, open);
  }
  setPreviewUrl(agentId: string, url: string | null): void {
    tabsSlice.setPreviewUrl(this.ctx, agentId, url);
  }

  loadOlderAgentHistory(agentId: string): Promise<number> {
    return quietPowerOps.loadOlderAgentHistory(this.ctx, agentId);
  }
  enqueueMidRunFollowup(
    agentId: string,
    input: {
      text: string;
      attachments?: readonly ChatImageAttachment[];
      fileAttachments?: readonly ChatFileAttachment[];
      referencedPeerAgentIds?: readonly string[];
    }
  ): QueuedFollowupItem | null {
    return quietPowerOps.enqueueMidRunFollowup(this.ctx, agentId, input);
  }
  steerQueuedFollowup(agentId: string, itemId: string): Promise<void> {
    return quietPowerOps.steerQueuedFollowup(this.ctx, agentId, itemId);
  }
  editQueuedFollowup(agentId: string, itemId: string): void {
    quietPowerOps.editQueuedFollowup(this.ctx, agentId, itemId);
  }
  retryTurnWithEngine(
    agentId: string,
    assistantMessageId: string,
    targetEngineType: AgentEngineType,
    targetModelId: string,
    targetProviderId?: string
  ): Promise<void> {
    return quietPowerOps.retryTurnWithEngine(
      this.ctx,
      agentId,
      assistantMessageId,
      targetEngineType,
      targetModelId,
      targetProviderId
    );
  }
  selectTurnVersion(versionKey: string, activeIndex: number): void {
    quietPowerOps.selectTurnVersion(this.ctx, versionKey, activeIndex);
  }
  insertComposerChip(
    agentId: string,
    chip: { peerAgentId?: string; workspaceFilePath?: string; quoteText?: string }
  ): void {
    quietPowerOps.insertComposerChip(this.ctx, agentId, chip);
  }
  jumpToPeerAgent(peerAgentId: string): void {
    quietPowerOps.jumpToPeerAgent(this.ctx, peerAgentId);
  }
  dismissPeerJumpBack(): void {
    quietPowerOps.dismissPeerJumpBack(this.ctx);
  }
  dismissRelayDevice(deviceId: string): void {
    quietPowerOps.dismissRelayDevice(this.ctx, deviceId);
  }
  takeOverRemoteDevice(device: CloudDeviceSummary): Promise<boolean> {
    return quietPowerOps.takeOverRemoteDevice(this.ctx, device);
  }
  getSystemStorageStats(): Promise<SystemStorageStatsRpcResult> {
    return quietPowerOps.getSystemStorageStats(this.ctx);
  }
  clearSystemSafeCaches(): Promise<SystemClearCachesRpcResult> {
    return quietPowerOps.clearSystemSafeCaches(this.ctx);
  }
}
