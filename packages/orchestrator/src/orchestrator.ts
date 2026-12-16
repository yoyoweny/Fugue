import { randomUUID } from 'node:crypto';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  isValidAgentEngineType,
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  type AgentEngineType,
  type AgentEventPayload,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type AgentUpdateConfigRpcParams,
  type BlackboardTask,
  type BoardMessage,
  type CollabGroup,
  type CollabGroupMember,
  type EventEnvelope,
  type ExecutionPermissionMode,
  type PersistedPendingApproval,
  type ProjectInspectGitRpcResult,
  type ProjectWorkspace,
  type ReasoningEffortLevel,
  type SessionGetHistoryRpcResult,
  type SessionSearchMessagesRpcParams,
  type SessionSearchMessagesRpcResult,
  type TaskStatus,
  type UserChoiceRequest,
  type WorkspaceIsolationMode
} from '@fugue/protocol';
import {
  OrchestratorStore,
  type InterruptedAgentClaim,
  type OrchestratorStoreOptions
} from './store.js';
import { inspectGitRepository } from './worktree-manager.js';

export const GENERAL_WORKSPACE_PROJECT_ID = '__general__';

export class CrossProjectIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CrossProjectIsolationError';
  }
}

export class OrchestratorValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrchestratorValidationError';
  }
}

export class OrchestratorNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrchestratorNotFoundError';
  }
}

export interface FormOrUpdateCollabGroupParams {
  groupId?: string;
  projectId: string;
  name: string;
  sharedGoal: string;
  leadAgentId?: string;
  status?: 'active' | 'archived';
  members: Array<
    Pick<CollabGroupMember, 'agentId' | 'memberAlias' | 'roleDirective' | 'focusScope'>
  >;
}

export interface WorkspaceOrchestrator {
  registerProject(name: string, workspaceRoot: string): Promise<ProjectWorkspace>;
  listProjectAgents(projectId: string): Promise<AgentInstanceSummary[]>;
  formOrUpdateCollabGroup(params: FormOrUpdateCollabGroupParams): Promise<CollabGroup>;
}

export interface CreateAgentParams {
  agentId?: string;
  projectId: string;
  displayName: string;
  engineType?: AgentEngineType;
  modelId: string;
  isolationMode?: WorkspaceIsolationMode;
  baseBranch?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  reasoningEffort?: ReasoningEffortLevel;
  permissionMode?: ExecutionPermissionMode;
  lifecycleState?: AgentLifecycleState;
}

export interface CreateTaskParams {
  taskId?: string;
  groupId: string;
  title: string;
  briefContext: string;
  contractRefs?: string[];
  acceptanceCriteria: string;
  assigneeAgentId?: string;
  dependsOn?: string[];
}

export interface UpdateTaskStatusParams {
  taskId: string;
  status: TaskStatus;
  deliverableSummary?: string;
  assigneeAgentId?: string;
  actorAgentId?: string;
}

export interface PostBoardMessageParams {
  groupId: string;
  authorAgentId?: string;
  mentions?: string[];
  relatedTaskId?: string;
  content: string;
}

export type AgentWakeupReason =
  | 'board_mention'
  | 'task_assigned'
  | 'task_unlocked'
  | 'stall_watchdog';

export interface AgentWakeupEvent {
  reason: AgentWakeupReason;
  projectId: string;
  groupId: string;
  targetAgentId: string;
  targetMemberAlias?: string;
  triggeredByAgentId?: string;
  message?: BoardMessage;
  task?: BlackboardTask;
  pendingTasks?: BlackboardTask[];
  summary: string;
  timestamp: number;
}

export type AgentWakeupHandler = (event: AgentWakeupEvent) => void | Promise<void>;
export type EventEnvelopeListener = (envelope: EventEnvelope) => void;

export interface UpdateTaskStatusResult {
  task: BlackboardTask;
  unlockedTasks: BlackboardTask[];
  wakeups: AgentWakeupEvent[];
}

export interface PostBoardMessageResult {
  message: BoardMessage;
  resolvedMentionAgentIds: string[];
  wakeups: AgentWakeupEvent[];
}

export interface StallWatchdogPulse {
  projectId: string;
  groupId: string;
  groupName: string;
  leadAgentId: string;
  incompleteTasks: BlackboardTask[];
  boardMessage: BoardMessage;
  wakeup: AgentWakeupEvent;
}

export interface StallWatchdogOptions {
  projectId?: string;
  /** Minimum interval (ms) before emitting another pulse for the same group. Default: 0. */
  cooldownMs?: number;
  /** External check returning true if the group has pending human approval prompts. */
  hasPendingApprovals?: (groupId: string) => boolean;
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
}

export interface LocalWorkspaceOrchestratorOptions {
  store?: OrchestratorStore;
  dbPath?: string;
  onWakeup?: AgentWakeupHandler;
  now?: () => number;
}

const INLINE_MENTION_REGEX = /(?:^|[\s(（【,，;；:：])@([A-Za-z0-9_.-]+)/g;
const VALID_ISOLATION_MODES = new Set<WorkspaceIsolationMode>(['shared_tree', 'git_worktree']);

function normalizeMentionToken(raw: string): string {
  return raw.trim().replace(/^@+/, '');
}

function extractInlineMentions(content: string): string[] {
  const found: string[] = [];
  INLINE_MENTION_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = INLINE_MENTION_REGEX.exec(content);
  while (match !== null) {
    const token = match[1];
    if (token) {
      found.push(token);
    }
    match = INLINE_MENTION_REGEX.exec(content);
  }
  return found;
}

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function expandLeadingTilde(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') {
    return homedir();
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function redactKeyFragments(text: string): string {
  return text
    .replace(/\b(?:sk-[A-Za-z0-9*_.-]{8,}|AIza[A-Za-z0-9*_.-]{12,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9*_.-]{8,}/gi, '$1[REDACTED_KEY]');
}

function scrubEventPayload<T extends AgentEventPayload>(payload: T): T {
  if (payload.type === 'run.finished' && typeof payload.error === 'string') {
    const scrubbed = redactKeyFragments(payload.error);
    if (scrubbed !== payload.error) {
      return { ...payload, error: scrubbed };
    }
  }
  return payload;
}

/**
 * Layer 2 workspace isolation & intent-driven multi-agent collaboration orchestrator.
 *
 * Design invariant: agents are independent solo instances by default. Only agents
 * explicitly enrolled in a dynamic CollabGroup receive group snapshots, blackboard
 * task DAG orchestration, and targeted @mention wakeups. Unenrolled agents experience
 * zero board noise and zero unsolicited wakeups.
 */
export class LocalWorkspaceOrchestrator implements WorkspaceOrchestrator {
  readonly store: OrchestratorStore;
  private readonly ownsStore: boolean;
  private readonly nowFn: () => number;
  private readonly wakeupHandlers = new Set<AgentWakeupHandler>();
  private readonly eventListeners = new Set<EventEnvelopeListener>();

  constructor(options: LocalWorkspaceOrchestratorOptions = {}) {
    if (options.store) {
      this.store = options.store;
      this.ownsStore = false;
    } else {
      const storeOpts: OrchestratorStoreOptions = { dbPath: options.dbPath ?? ':memory:' };
      this.store = new OrchestratorStore(storeOpts);
      this.ownsStore = true;
    }
    this.nowFn = options.now ?? (() => Date.now());
    if (options.onWakeup) {
      this.wakeupHandlers.add(options.onWakeup);
    }
  }

  close(): void {
    if (this.ownsStore) {
      this.store.close();
    }
  }

  onWakeup(handler: AgentWakeupHandler): () => void {
    this.wakeupHandlers.add(handler);
    return () => {
      this.wakeupHandlers.delete(handler);
    };
  }

  onEvent(listener: EventEnvelopeListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  private emitEvent(envelope: EventEnvelope): void {
    for (const listener of this.eventListeners) {
      listener(envelope);
    }
  }

  private async dispatchWakeups(wakeups: readonly AgentWakeupEvent[]): Promise<void> {
    if (wakeups.length === 0 || this.wakeupHandlers.size === 0) {
      return;
    }
    for (const event of wakeups) {
      for (const handler of this.wakeupHandlers) {
        await handler(event);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 1. Project Isolation Domain Management
  // ---------------------------------------------------------------------------

  async registerProject(name: string, workspaceRoot: string): Promise<ProjectWorkspace> {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new OrchestratorValidationError('Project name must be non-empty.');
    }
    const expandedRoot = expandLeadingTilde(workspaceRoot);
    if (!expandedRoot) {
      throw new OrchestratorValidationError('workspaceRoot must be non-empty.');
    }

    const canonicalRoot = await realpath(expandedRoot);
    const info = await stat(canonicalRoot);
    if (!info.isDirectory()) {
      throw new OrchestratorValidationError(
        `workspaceRoot must point to an existing directory: ${canonicalRoot}`
      );
    }

    return this.store.withTransaction(() => {
      const existing = this.store.getProjectByWorkspaceRoot(canonicalRoot);
      if (existing) {
        if (existing.name !== trimmedName) {
          return this.store.updateProjectName(existing.projectId, trimmedName) ?? existing;
        }
        return existing;
      }

      const project: ProjectWorkspace = {
        projectId: `proj_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        name: trimmedName,
        workspaceRoot: canonicalRoot,
        createdAt: this.nowFn()
      };
      return this.store.insertProject(project);
    });
  }

  async ensureGeneralWorkspace(workspaceRoot: string): Promise<ProjectWorkspace> {
    if (!workspaceRoot.trim()) {
      throw new OrchestratorValidationError('General workspaceRoot must be non-empty.');
    }
    await mkdir(workspaceRoot, { recursive: true });
    const canonicalRoot = await realpath(workspaceRoot);

    return this.store.withTransaction(() => {
      const existingById = this.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
      if (existingById) {
        return existingById;
      }
      const existingByPath = this.store.getProjectByWorkspaceRoot(canonicalRoot);
      if (existingByPath) {
        return existingByPath;
      }
      const project: ProjectWorkspace = {
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        name: 'General Workspace',
        workspaceRoot: canonicalRoot,
        createdAt: this.nowFn()
      };
      return this.store.insertProject(project);
    });
  }

  async getProject(projectId: string): Promise<ProjectWorkspace | undefined> {
    return this.store.getProject(projectId);
  }

  async listProjects(options?: { includeGeneral?: boolean }): Promise<ProjectWorkspace[]> {
    const all = this.store.listProjects();
    if (options?.includeGeneral) {
      return all;
    }
    return all.filter((project) => project.projectId !== GENERAL_WORKSPACE_PROJECT_ID);
  }

  renameProject(projectId: string, name: string): ProjectWorkspace {
    const trimmedId = projectId.trim();
    if (!trimmedId) {
      throw new OrchestratorValidationError('projectId must be non-empty.');
    }
    if (trimmedId === GENERAL_WORKSPACE_PROJECT_ID) {
      throw new OrchestratorValidationError('Cannot rename the built-in general workspace.');
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new OrchestratorValidationError('Project name must be non-empty.');
    }
    const updated = this.store.updateProjectName(trimmedId, trimmedName);
    if (!updated) {
      throw new OrchestratorNotFoundError(`Project not found: ${trimmedId}`);
    }
    return updated;
  }

  deleteProject(projectId: string): boolean {
    const trimmedId = projectId.trim();
    if (!trimmedId) {
      return false;
    }
    if (trimmedId === GENERAL_WORKSPACE_PROJECT_ID) {
      throw new OrchestratorValidationError('Cannot delete the built-in general workspace.');
    }
    return this.store.deleteProject(trimmedId);
  }

  async inspectProjectGit(projectId: string): Promise<ProjectInspectGitRpcResult> {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
    }
    const inspection = await inspectGitRepository(project.workspaceRoot);
    return {
      projectId: project.projectId,
      ...inspection
    };
  }

  // ---------------------------------------------------------------------------
  // 2. Agent Lifecycle (Default Independent Solo Instances)
  // ---------------------------------------------------------------------------

  async createAgent(params: CreateAgentParams): Promise<AgentInstanceSummary> {
    const project = this.store.getProject(params.projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
    }

    const displayName = params.displayName.trim();
    if (!displayName) {
      throw new OrchestratorValidationError('Agent displayName must be non-empty.');
    }
    const modelId = params.modelId.trim();
    if (!modelId) {
      throw new OrchestratorValidationError('Agent modelId must be non-empty.');
    }

    let reasoningEffort: ReasoningEffortLevel | undefined;
    if (params.reasoningEffort !== undefined) {
      const normalized = normalizeReasoningEffort(params.reasoningEffort);
      if (!normalized) {
        throw new OrchestratorValidationError(
          `Unsupported reasoningEffort: ${String(params.reasoningEffort)}`
        );
      }
      reasoningEffort = normalized;
    }

    let permissionMode: ExecutionPermissionMode | undefined;
    if (params.permissionMode !== undefined) {
      const normalized = normalizeExecutionPermissionMode(params.permissionMode);
      if (!normalized) {
        throw new OrchestratorValidationError(
          `Unsupported permissionMode: ${String(params.permissionMode)}`
        );
      }
      permissionMode = normalized;
    }

    const resolvedEngineType: AgentEngineType = params.engineType ?? 'native';
    if (!isValidAgentEngineType(resolvedEngineType)) {
      throw new OrchestratorValidationError(
        `Unsupported agent engineType: ${String(params.engineType)}`
      );
    }

    const agent: AgentInstanceSummary = {
      agentId: params.agentId?.trim() || `agent_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      projectId: project.projectId,
      displayName,
      engineType: resolvedEngineType,
      modelId,
      isolationMode: params.isolationMode ?? 'shared_tree',
      lifecycleState: params.lifecycleState ?? 'WAITING',
      createdAt: this.nowFn()
    };
    if (params.baseBranch !== undefined && params.baseBranch.trim().length > 0) {
      agent.baseBranch = params.baseBranch.trim();
    }
    if (params.worktreePath !== undefined) {
      agent.worktreePath = params.worktreePath;
    }
    if (params.worktreeBranch !== undefined) {
      agent.worktreeBranch = params.worktreeBranch;
    }
    if (reasoningEffort !== undefined) {
      agent.reasoningEffort = reasoningEffort;
    }
    if (permissionMode !== undefined) {
      agent.permissionMode = permissionMode;
    }

    return this.store.insertAgent(agent);
  }

  async getAgent(agentId: string): Promise<AgentInstanceSummary | undefined> {
    return this.store.getAgent(agentId);
  }

  async listProjectAgents(projectId: string): Promise<AgentInstanceSummary[]> {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
    }
    return this.store.listProjectAgents(projectId);
  }

  async updateAgentLifecycleState(
    agentId: string,
    lifecycleState: AgentLifecycleState
  ): Promise<AgentInstanceSummary> {
    const updated = this.store.updateAgentLifecycleState(agentId, lifecycleState);
    if (!updated) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }
    return updated;
  }

  async updateAgentWorktree(
    agentId: string,
    params: {
      isolationMode: WorkspaceIsolationMode;
      worktreePath?: string | null;
      worktreeBranch?: string | null;
    }
  ): Promise<AgentInstanceSummary> {
    const updated = this.store.updateAgentWorktree(agentId, params);
    if (!updated) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }
    return updated;
  }

  updateAgentConfig(params: AgentUpdateConfigRpcParams): AgentInstanceSummary {
    const agentId = params.agentId.trim();
    if (!agentId) {
      throw new OrchestratorValidationError('agentId must be non-empty.');
    }

    const existing = this.store.getAgent(agentId);
    if (!existing) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }

    let displayName: string | undefined;
    if (params.displayName !== undefined) {
      const trimmed = params.displayName.trim();
      if (!trimmed) {
        throw new OrchestratorValidationError('Agent displayName must be non-empty.');
      }
      displayName = trimmed;
    }

    let engineType: AgentEngineType | undefined;
    if (params.engineType !== undefined) {
      if (!isValidAgentEngineType(params.engineType)) {
        throw new OrchestratorValidationError(`Unsupported agent engineType: ${String(params.engineType)}`);
      }
      engineType = params.engineType;
    }

    let modelId: string | undefined;
    if (params.modelId !== undefined) {
      const trimmed = params.modelId.trim();
      if (!trimmed) {
        throw new OrchestratorValidationError('Agent modelId must be non-empty.');
      }
      modelId = trimmed;
    }

    let isolationMode: WorkspaceIsolationMode | undefined;
    if (params.isolationMode !== undefined) {
      if (!VALID_ISOLATION_MODES.has(params.isolationMode)) {
        throw new OrchestratorValidationError(
          `Unsupported isolationMode: ${String(params.isolationMode)}`
        );
      }
      isolationMode = params.isolationMode;
    }

    let reasoningEffort: ReasoningEffortLevel | undefined;
    if (params.reasoningEffort !== undefined) {
      const normalized = normalizeReasoningEffort(params.reasoningEffort);
      if (!normalized) {
        throw new OrchestratorValidationError(
          `Unsupported reasoningEffort: ${String(params.reasoningEffort)}`
        );
      }
      reasoningEffort = normalized;
    }

    let permissionMode: ExecutionPermissionMode | undefined;
    if (params.permissionMode !== undefined) {
      const normalized = normalizeExecutionPermissionMode(params.permissionMode);
      if (!normalized) {
        throw new OrchestratorValidationError(
          `Unsupported permissionMode: ${String(params.permissionMode)}`
        );
      }
      permissionMode = normalized;
    }

    let archived: boolean | undefined;
    if (params.archived !== undefined) {
      if (typeof params.archived !== 'boolean') {
        throw new OrchestratorValidationError('Agent archived flag must be a boolean.');
      }
      archived = params.archived;
    }

    const updated = this.store.updateAgentConfig(
      {
        agentId,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(engineType !== undefined ? { engineType } : {}),
        ...(modelId !== undefined ? { modelId } : {}),
        ...(isolationMode !== undefined ? { isolationMode } : {}),
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {}),
        ...(archived !== undefined ? { archived } : {})
      },
      this.nowFn()
    );
    if (!updated) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }
    return updated;
  }

  resetStaleAgentStates(): number {
    return this.store.resetStaleAgentStates();
  }

  claimInterruptedAgents(): InterruptedAgentClaim[] {
    return this.store.claimInterruptedAgents();
  }

  deleteAgent(agentId: string): boolean {
    const trimmed = agentId.trim();
    if (!trimmed) {
      return false;
    }
    return this.store.deleteAgent(trimmed);
  }

  // ---------------------------------------------------------------------------
  // 3. Intent-Driven Dynamic Collaboration Groups
  // ---------------------------------------------------------------------------

  async formOrUpdateCollabGroup(params: FormOrUpdateCollabGroupParams): Promise<CollabGroup> {
    const project = this.store.getProject(params.projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
    }

    const name = params.name.trim();
    const sharedGoal = params.sharedGoal.trim();
    if (!name) {
      throw new OrchestratorValidationError('CollabGroup name must be non-empty.');
    }
    if (!sharedGoal) {
      throw new OrchestratorValidationError('CollabGroup sharedGoal must be non-empty.');
    }
    if (!Array.isArray(params.members) || params.members.length === 0) {
      throw new OrchestratorValidationError('CollabGroup must include at least one member.');
    }

    const now = this.nowFn();
    const seenAgentIds = new Set<string>();
    const seenAliases = new Set<string>();
    const normalizedMembers: Array<{
      agentId: string;
      memberAlias: string;
      roleDirective: string;
      focusScope?: string;
    }> = [];

    for (const rawMember of params.members) {
      const agentId = rawMember.agentId.trim();
      const memberAlias = normalizeMentionToken(rawMember.memberAlias);
      const roleDirective = rawMember.roleDirective.trim();

      if (!agentId || !memberAlias || !roleDirective) {
        throw new OrchestratorValidationError(
          'Each group member requires non-empty agentId, memberAlias, and roleDirective.'
        );
      }

      const agent = this.store.getAgent(agentId);
      if (!agent) {
        throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
      }
      if (agent.projectId !== params.projectId) {
        throw new CrossProjectIsolationError(
          `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", cannot join group in project "${params.projectId}".`
        );
      }

      if (seenAgentIds.has(agentId)) {
        throw new OrchestratorValidationError(`Duplicate member agentId in group: ${agentId}`);
      }
      const aliasKey = memberAlias.toLowerCase();
      if (seenAliases.has(aliasKey)) {
        throw new OrchestratorValidationError(
          `Duplicate memberAlias in group: "${memberAlias}"`
        );
      }

      seenAgentIds.add(agentId);
      seenAliases.add(aliasKey);

      const focusScope = rawMember.focusScope?.trim();
      normalizedMembers.push({
        agentId,
        memberAlias,
        roleDirective,
        ...(focusScope ? { focusScope } : {})
      });
    }

    let leadAgentId: string | undefined;
    if (params.leadAgentId !== undefined && params.leadAgentId.trim().length > 0) {
      leadAgentId = params.leadAgentId.trim();
      const leadAgent = this.store.getAgent(leadAgentId);
      if (!leadAgent) {
        throw new OrchestratorNotFoundError(`Lead agent not found: ${leadAgentId}`);
      }
      if (leadAgent.projectId !== params.projectId) {
        throw new CrossProjectIsolationError(
          `Cross-project isolation violation: leadAgentId "${leadAgentId}" belongs to project "${leadAgent.projectId}", not "${params.projectId}".`
        );
      }
      if (!seenAgentIds.has(leadAgentId)) {
        throw new OrchestratorValidationError(
          `leadAgentId "${leadAgentId}" must be listed in the group members.`
        );
      }
    }

    return this.store.withTransaction(() => {
      let existing: CollabGroup | undefined;
      if (params.groupId) {
        existing = this.store.getCollabGroup(params.groupId);
        if (!existing) {
          throw new OrchestratorNotFoundError(`CollabGroup not found: ${params.groupId}`);
        }
        if (existing.projectId !== params.projectId) {
          throw new CrossProjectIsolationError(
            `Cross-project isolation violation: group "${params.groupId}" belongs to project "${existing.projectId}", not "${params.projectId}".`
          );
        }
      } else {
        existing = this.store.getCollabGroupByName(params.projectId, name);
      }

      const status = params.status ?? existing?.status ?? 'active';
      let savedGroup: CollabGroup;

      if (existing) {
        const updated = this.store.updateCollabGroup({
          groupId: existing.groupId,
          name,
          sharedGoal,
          leadAgentId: leadAgentId ?? null,
          status
        });
        if (!updated) {
          throw new OrchestratorNotFoundError(`CollabGroup disappeared: ${existing.groupId}`);
        }
        savedGroup = updated;
      } else {
        const newGroup: CollabGroup = {
          groupId: `grp_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
          projectId: params.projectId,
          name,
          sharedGoal,
          status,
          createdAt: now,
          ...(leadAgentId !== undefined ? { leadAgentId } : {})
        };
        savedGroup = this.store.insertCollabGroup(newGroup);
      }

      const memberRecords: CollabGroupMember[] = normalizedMembers.map((m) => ({
        groupId: savedGroup.groupId,
        agentId: m.agentId,
        memberAlias: m.memberAlias,
        roleDirective: m.roleDirective,
        joinedAt: now,
        ...(m.focusScope !== undefined ? { focusScope: m.focusScope } : {})
      }));

      this.store.replaceCollabGroupMembers(savedGroup.groupId, memberRecords);
      return savedGroup;
    });
  }

  async getCollabGroup(groupId: string): Promise<CollabGroup | undefined> {
    return this.store.getCollabGroup(groupId);
  }

  async listProjectCollabGroups(
    projectId: string,
    status?: 'active' | 'archived'
  ): Promise<CollabGroup[]> {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
    }
    return this.store.listProjectCollabGroups(projectId, status);
  }

  async listCollabGroupMembers(groupId: string): Promise<CollabGroupMember[]> {
    const group = this.store.getCollabGroup(groupId);
    if (!group) {
      throw new OrchestratorNotFoundError(`CollabGroup not found: ${groupId}`);
    }
    return this.store.listCollabGroupMembers(groupId);
  }

  // ---------------------------------------------------------------------------
  // 4. Tier-0 Collab Group Snapshot Generator (Zero Noise for Solo Agents)
  // ---------------------------------------------------------------------------

  async buildGroupSnapshotForAgent(agentId: string): Promise<string | undefined> {
    const memberships = this.store.listActiveMembershipsForAgent(agentId);
    if (memberships.length === 0) {
      // Independent solo agent: strictly zero board/roster context injected.
      return undefined;
    }

    const sections: string[] = ['# Active Collaboration Group Snapshot'];

    for (const { group, member: self } of memberships) {
      const allMembers = this.store.listCollabGroupMembers(group.groupId);
      const aliasByAgentId = new Map<string, string>();
      const agentSummaryById = new Map<string, AgentInstanceSummary>();

      for (const m of allMembers) {
        aliasByAgentId.set(m.agentId, m.memberAlias);
        const summary = this.store.getAgent(m.agentId);
        if (summary) {
          agentSummaryById.set(m.agentId, summary);
        }
      }

      const leadLabel = group.leadAgentId
        ? `@${aliasByAgentId.get(group.leadAgentId) ?? group.leadAgentId} (\`${group.leadAgentId}\`)`
        : 'Peer-to-peer (no designated lead)';

      const lines: string[] = [
        '',
        `## Group: ${group.name} (\`${group.groupId}\`)`,
        `- **Shared Goal**: ${group.sharedGoal}`,
        `- **Lead**: ${leadLabel}`,
        '',
        '### Your Role Directive',
        `- **Member Alias**: @${self.memberAlias}`,
        `- **Role Directive**: ${self.roleDirective}`
      ];
      if (self.focusScope) {
        lines.push(`- **Focus Scope**: ${self.focusScope}`);
      }

      lines.push('', `### Group Roster (${allMembers.length} members)`);
      for (const m of allMembers) {
        const agent = agentSummaryById.get(m.agentId);
        const displayName = agent ? agent.displayName : m.agentId;
        const state = agent ? agent.lifecycleState : 'UNKNOWN';
        const scopeText = m.focusScope ? ` | scope: ${m.focusScope}` : '';
        lines.push(
          `- **@${m.memberAlias}** (\`${m.agentId}\`, "${displayName}", state=${state}): ${m.roleDirective}${scopeText}`
        );
      }

      const tasks = this.store.listGroupTasks(group.groupId);
      lines.push('', `### Blackboard Tasks & Contract References (${tasks.length})`);
      if (tasks.length === 0) {
        lines.push('- No blackboard tasks assigned yet.');
      } else {
        for (const task of tasks) {
          const assigneeLabel = task.assigneeAgentId
            ? `@${aliasByAgentId.get(task.assigneeAgentId) ?? task.assigneeAgentId}`
            : 'unassigned';
          const depsLabel = task.dependsOn.length > 0 ? task.dependsOn.join(', ') : 'none';
          const contractsLabel =
            task.contractRefs.length > 0 ? task.contractRefs.join(', ') : 'none';
          const deliverablePart = task.deliverableSummary
            ? ` | deliverable: ${task.deliverableSummary}`
            : '';
          lines.push(
            `- [${task.status}] \`${task.taskId}\` **${task.title}** (assignee: ${assigneeLabel} | dependsOn: ${depsLabel} | contracts: ${contractsLabel}) — acceptance: ${task.acceptanceCriteria}${deliverablePart}`
          );
        }
      }

      const unread = this.store.readUnreadBoardMessages(group.groupId, agentId, false);
      lines.push('', `### Board Status`, `- Unread board messages: ${unread.length}`);

      sections.push(lines.join('\n'));
    }

    return sections.join('\n');
  }

  // ---------------------------------------------------------------------------
  // 5. Group-Scoped Blackboard Task DAG & Automatic Dependency Unlocking
  // ---------------------------------------------------------------------------

  async createTask(params: CreateTaskParams): Promise<BlackboardTask> {
    const group = this.store.getCollabGroup(params.groupId);
    if (!group) {
      throw new OrchestratorNotFoundError(`CollabGroup not found: ${params.groupId}`);
    }

    const title = params.title.trim();
    const briefContext = params.briefContext.trim();
    const acceptanceCriteria = params.acceptanceCriteria.trim();
    if (!title || !briefContext || !acceptanceCriteria) {
      throw new OrchestratorValidationError(
        'Task requires non-empty title, briefContext, and acceptanceCriteria.'
      );
    }

    const taskId = params.taskId?.trim() || `task_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const dependsOn = dedupeStrings(params.dependsOn ?? []);
    const contractRefs = dedupeStrings(params.contractRefs ?? []);

    if (dependsOn.includes(taskId)) {
      throw new OrchestratorValidationError(`Task "${taskId}" cannot depend on itself.`);
    }

    let assigneeMember: CollabGroupMember | undefined;
    if (params.assigneeAgentId !== undefined && params.assigneeAgentId.trim().length > 0) {
      assigneeMember = this.assertAgentInGroup(group, params.assigneeAgentId.trim());
    }

    let allDepsCompleted = true;
    for (const depTaskId of dependsOn) {
      const depTask = this.store.getTask(depTaskId);
      if (!depTask) {
        throw new OrchestratorNotFoundError(`Prerequisite task not found: ${depTaskId}`);
      }
      if (depTask.groupId !== group.groupId) {
        const depGroup = this.store.getCollabGroup(depTask.groupId);
        if (depGroup && depGroup.projectId !== group.projectId) {
          throw new CrossProjectIsolationError(
            `Cross-project isolation violation: task "${depTaskId}" belongs to project "${depGroup.projectId}", not "${group.projectId}".`
          );
        }
        throw new OrchestratorValidationError(
          `Prerequisite task "${depTaskId}" belongs to another group ("${depTask.groupId}").`
        );
      }
      if (depTask.status !== 'completed') {
        allDepsCompleted = false;
      }
    }

    const initialStatus: TaskStatus = allDepsCompleted ? 'ready' : 'pending';
    const now = this.nowFn();

    const { createdTask, envelope, wakeups } = this.store.withTransaction(() => {
      const task: BlackboardTask = {
        taskId,
        groupId: group.groupId,
        title,
        briefContext,
        contractRefs,
        acceptanceCriteria,
        status: initialStatus,
        dependsOn,
        updatedAt: now,
        ...(assigneeMember ? { assigneeAgentId: assigneeMember.agentId } : {})
      };

      const saved = this.store.insertTask(task);
      const env = this.store.appendEvent({
        projectId: group.projectId,
        agentId: assigneeMember?.agentId ?? group.leadAgentId ?? 'orchestrator',
        groupId: group.groupId,
        runId: 'orchestrator',
        timestamp: now,
        payload: {
          type: 'collab.task_updated',
          groupId: group.groupId,
          task: saved
        }
      });

      const pendingWakeups: AgentWakeupEvent[] = [];
      if (saved.status === 'ready' && assigneeMember) {
        pendingWakeups.push({
          reason: 'task_assigned',
          projectId: group.projectId,
          groupId: group.groupId,
          targetAgentId: assigneeMember.agentId,
          targetMemberAlias: assigneeMember.memberAlias,
          task: saved,
          summary: `Task "${saved.title}" (${saved.taskId}) is ready and assigned to @${assigneeMember.memberAlias}.`,
          timestamp: now
        });
      }

      return { createdTask: saved, envelope: env, wakeups: pendingWakeups };
    });

    this.emitEvent(envelope);
    await this.dispatchWakeups(wakeups);
    return createdTask;
  }

  async listGroupTasks(groupId: string): Promise<BlackboardTask[]> {
    const group = this.store.getCollabGroup(groupId);
    if (!group) {
      throw new OrchestratorNotFoundError(`CollabGroup not found: ${groupId}`);
    }
    return this.store.listGroupTasks(groupId);
  }

  async updateTaskStatus(params: UpdateTaskStatusParams): Promise<UpdateTaskStatusResult> {
    const existingTask = this.store.getTask(params.taskId);
    if (!existingTask) {
      throw new OrchestratorNotFoundError(`Task not found: ${params.taskId}`);
    }
    const group = this.store.getCollabGroup(existingTask.groupId);
    if (!group) {
      throw new OrchestratorNotFoundError(`CollabGroup not found: ${existingTask.groupId}`);
    }

    if (params.actorAgentId !== undefined) {
      this.assertAgentInGroup(group, params.actorAgentId);
    }

    let nextAssigneeMember: CollabGroupMember | undefined;
    if (params.assigneeAgentId !== undefined) {
      nextAssigneeMember = this.assertAgentInGroup(group, params.assigneeAgentId);
    }

    const now = this.nowFn();

    const { updatedTask, unlockedTasks, envelopes, wakeups } = this.store.withTransaction(() => {
      const saved = this.store.updateTask(existingTask.taskId, {
        status: params.status,
        ...(params.deliverableSummary !== undefined
          ? { deliverableSummary: params.deliverableSummary }
          : {}),
        ...(nextAssigneeMember ? { assigneeAgentId: nextAssigneeMember.agentId } : {}),
        updatedAt: now
      });

      if (!saved) {
        throw new OrchestratorNotFoundError(`Task disappeared during update: ${existingTask.taskId}`);
      }

      const emittedEnvelopes: EventEnvelope[] = [
        this.store.appendEvent({
          projectId: group.projectId,
          agentId:
            params.actorAgentId ?? saved.assigneeAgentId ?? group.leadAgentId ?? 'orchestrator',
          groupId: group.groupId,
          runId: 'orchestrator',
          timestamp: now,
          payload: {
            type: 'collab.task_updated',
            groupId: group.groupId,
            task: saved
          }
        })
      ];

      const newlyUnlocked: BlackboardTask[] = [];
      const pendingWakeups: AgentWakeupEvent[] = [];

      const members = this.store.listCollabGroupMembers(group.groupId);
      const memberByAgentId = new Map<string, CollabGroupMember>(
        members.map((m) => [m.agentId, m])
      );

      // If reassigned or transitioned directly to ready, notify assignee.
      if (
        saved.status === 'ready' &&
        saved.assigneeAgentId &&
        (existingTask.status !== 'ready' ||
          existingTask.assigneeAgentId !== saved.assigneeAgentId)
      ) {
        const assignee = memberByAgentId.get(saved.assigneeAgentId);
        if (assignee) {
          pendingWakeups.push({
            reason: 'task_assigned',
            projectId: group.projectId,
            groupId: group.groupId,
            targetAgentId: assignee.agentId,
            targetMemberAlias: assignee.memberAlias,
            ...(params.actorAgentId ? { triggeredByAgentId: params.actorAgentId } : {}),
            task: saved,
            summary: `Task "${saved.title}" (${saved.taskId}) is now ready for @${assignee.memberAlias}.`,
            timestamp: now
          });
        }
      }

      // DAG auto-unlock: when a task completes, inspect downstream pending tasks in the same group.
      if (saved.status === 'completed') {
        const groupTasks = this.store.listGroupTasks(group.groupId);
        const taskById = new Map<string, BlackboardTask>(groupTasks.map((t) => [t.taskId, t]));

        for (const candidate of groupTasks) {
          if (candidate.status !== 'pending' || !candidate.dependsOn.includes(saved.taskId)) {
            continue;
          }

          const allPrereqsDone = candidate.dependsOn.every((depId) => {
            const dep = taskById.get(depId);
            return dep !== undefined && dep.status === 'completed';
          });

          if (!allPrereqsDone) {
            continue;
          }

          const unlocked = this.store.updateTask(candidate.taskId, {
            status: 'ready',
            updatedAt: now
          });
          if (!unlocked) {
            continue;
          }

          taskById.set(unlocked.taskId, unlocked);
          newlyUnlocked.push(unlocked);

          emittedEnvelopes.push(
            this.store.appendEvent({
              projectId: group.projectId,
              agentId: unlocked.assigneeAgentId ?? group.leadAgentId ?? 'orchestrator',
              groupId: group.groupId,
              runId: 'orchestrator',
              timestamp: now,
              payload: {
                type: 'collab.task_updated',
                groupId: group.groupId,
                task: unlocked
              }
            })
          );

          const targetAgentId = unlocked.assigneeAgentId ?? group.leadAgentId;
          if (targetAgentId) {
            const targetMember = memberByAgentId.get(targetAgentId);
            if (targetMember) {
              pendingWakeups.push({
                reason: 'task_unlocked',
                projectId: group.projectId,
                groupId: group.groupId,
                targetAgentId: targetMember.agentId,
                targetMemberAlias: targetMember.memberAlias,
                ...(params.actorAgentId ? { triggeredByAgentId: params.actorAgentId } : {}),
                task: unlocked,
                summary: `Prerequisites completed (${saved.taskId}); task "${unlocked.title}" (${unlocked.taskId}) is unlocked and ready for @${targetMember.memberAlias}.`,
                timestamp: now
              });
            }
          }
        }
      }

      return {
        updatedTask: saved,
        unlockedTasks: newlyUnlocked,
        envelopes: emittedEnvelopes,
        wakeups: pendingWakeups
      };
    });

    for (const env of envelopes) {
      this.emitEvent(env);
    }
    await this.dispatchWakeups(wakeups);

    return {
      task: updatedTask,
      unlockedTasks,
      wakeups
    };
  }

  // ---------------------------------------------------------------------------
  // 6. Group Board Messaging, Targeted @mention Wakeups & Cursor Tracking
  // ---------------------------------------------------------------------------

  async postBoardMessage(params: PostBoardMessageParams): Promise<PostBoardMessageResult> {
    const group = this.store.getCollabGroup(params.groupId);
    if (!group) {
      throw new OrchestratorNotFoundError(`CollabGroup not found: ${params.groupId}`);
    }

    const content = params.content.trim();
    if (!content) {
      throw new OrchestratorValidationError('Board message content must be non-empty.');
    }

    if (params.authorAgentId !== undefined) {
      this.assertAgentInGroup(group, params.authorAgentId);
    }

    if (params.relatedTaskId !== undefined) {
      const task = this.store.getTask(params.relatedTaskId);
      if (!task) {
        throw new OrchestratorNotFoundError(`Related task not found: ${params.relatedTaskId}`);
      }
      if (task.groupId !== group.groupId) {
        const taskGroup = this.store.getCollabGroup(task.groupId);
        if (taskGroup && taskGroup.projectId !== group.projectId) {
          throw new CrossProjectIsolationError(
            `Cross-project isolation violation: relatedTaskId "${params.relatedTaskId}" belongs to another project.`
          );
        }
        throw new OrchestratorValidationError(
          `relatedTaskId "${params.relatedTaskId}" does not belong to group "${group.groupId}".`
        );
      }
    }

    const members = this.store.listCollabGroupMembers(group.groupId);
    const memberById = new Map<string, CollabGroupMember>();
    const memberByAliasLower = new Map<string, CollabGroupMember>();
    for (const m of members) {
      memberById.set(m.agentId, m);
      memberByAliasLower.set(m.memberAlias.toLowerCase(), m);
    }

    const resolvedTargetMembers: CollabGroupMember[] = [];
    const seenTargetIds = new Set<string>();

    const tryResolveMember = (rawToken: string, strictCrossProject: boolean): void => {
      const token = normalizeMentionToken(rawToken);
      if (!token) {
        return;
      }

      const matched = memberById.get(token) ?? memberByAliasLower.get(token.toLowerCase());
      if (matched) {
        if (!seenTargetIds.has(matched.agentId)) {
          seenTargetIds.add(matched.agentId);
          resolvedTargetMembers.push(matched);
        }
        return;
      }

      if (strictCrossProject) {
        const externalAgent = this.store.getAgent(token);
        if (externalAgent && externalAgent.projectId !== group.projectId) {
          throw new CrossProjectIsolationError(
            `Cross-project isolation violation: cannot mention or wake agent "${token}" from project "${externalAgent.projectId}" inside project "${group.projectId}".`
          );
        }
      }
    };

    // 1. Validate explicit mentions (reject cross-project targets; ignore non-member solo agents).
    for (const rawMention of params.mentions ?? []) {
      tryResolveMember(rawMention, true);
    }

    // 2. Parse inline @mentions in message body (only resolve active members of this group).
    for (const inlineMention of extractInlineMentions(content)) {
      tryResolveMember(inlineMention, false);
    }

    const resolvedMentionAgentIds = resolvedTargetMembers.map((m) => m.agentId);
    const now = this.nowFn();

    const { message, envelope, wakeups } = this.store.withTransaction(() => {
      const inserted = this.store.insertBoardMessage({
        groupId: group.groupId,
        authorAgentId: params.authorAgentId,
        mentions: resolvedMentionAgentIds,
        relatedTaskId: params.relatedTaskId,
        content,
        createdAt: now
      });

      const env = this.store.appendEvent({
        projectId: group.projectId,
        agentId: params.authorAgentId ?? 'user',
        groupId: group.groupId,
        runId: 'orchestrator',
        timestamp: now,
        payload: {
          type: 'collab.board_posted',
          groupId: group.groupId,
          message: inserted
        }
      });

      const pendingWakeups: AgentWakeupEvent[] = [];
      for (const target of resolvedTargetMembers) {
        // Do not wake an agent for its own message.
        if (params.authorAgentId && target.agentId === params.authorAgentId) {
          continue;
        }
        pendingWakeups.push({
          reason: 'board_mention',
          projectId: group.projectId,
          groupId: group.groupId,
          targetAgentId: target.agentId,
          targetMemberAlias: target.memberAlias,
          ...(params.authorAgentId ? { triggeredByAgentId: params.authorAgentId } : {}),
          message: inserted,
          summary: `@${target.memberAlias} mentioned on board of "${group.name}" (seq=${inserted.msgSeq}).`,
          timestamp: now
        });
      }

      return { message: inserted, envelope: env, wakeups: pendingWakeups };
    });

    this.emitEvent(envelope);
    await this.dispatchWakeups(wakeups);

    return {
      message,
      resolvedMentionAgentIds,
      wakeups
    };
  }

  async readUnreadBoardMessages(
    groupId: string,
    agentId: string,
    advanceCursor = true
  ): Promise<BoardMessage[]> {
    const group = this.store.getCollabGroup(groupId);
    if (!group) {
      throw new OrchestratorNotFoundError(`CollabGroup not found: ${groupId}`);
    }
    this.assertAgentInGroup(group, agentId);
    return this.store.readUnreadBoardMessages(groupId, agentId, advanceCursor);
  }

  /**
   * Read-only group board history query (does not advance any agent's board cursor).
   */
  listGroupBoardMessages(
    groupId: string,
    options?: { afterSeq?: number; limit?: number }
  ): BoardMessage[] {
    const group = this.store.getCollabGroup(groupId);
    if (!group) {
      throw new OrchestratorNotFoundError(`CollabGroup not found: ${groupId}`);
    }
    return this.store.listGroupBoardMessages(groupId, options);
  }

  async listBoardMessages(
    groupId: string,
    opts?: { afterSeq?: number; limit?: number }
  ): Promise<BoardMessage[]> {
    return this.listGroupBoardMessages(groupId, opts);
  }

  // ---------------------------------------------------------------------------
  // 7. Scoped Event Log & Reconnect Catch-Up
  // ---------------------------------------------------------------------------

  recordEvent<T extends AgentEventPayload>(params: {
    projectId: string;
    agentId: string;
    groupId?: string;
    runId: string;
    payload: T;
    timestamp?: number;
  }): EventEnvelope<T> {
    const project = this.store.getProject(params.projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
    }
    const scrubbed = scrubEventPayload(params.payload);
    const timestamp = params.timestamp ?? this.nowFn();
    const envelope =
      scrubbed.type === 'message.delta'
        ? (this.store.recordEphemeralDeltaEvent({
            ...params,
            payload: scrubbed,
            timestamp
          }) as EventEnvelope<T>)
        : this.store.appendEvent({
            ...params,
            payload: scrubbed,
            timestamp
          });
    this.emitEvent(envelope);
    return envelope;
  }

  getAgentHistory(
    projectId: string,
    agentId: string,
    options?: {
      limit?: number;
      livePendingApprovals?: readonly PersistedPendingApproval[];
      livePendingChoices?: readonly UserChoiceRequest[];
    }
  ): SessionGetHistoryRpcResult {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
    }
    const agent = this.store.getAgent(agentId);
    if (!agent) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }
    if (agent.projectId !== project.projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", not "${project.projectId}".`
      );
    }
    return this.store.getAgentHistory(projectId, agentId, options);
  }

  searchMessages(params: SessionSearchMessagesRpcParams): SessionSearchMessagesRpcResult {
    if (params.projectId !== undefined && params.projectId.trim().length > 0) {
      const project = this.store.getProject(params.projectId.trim());
      if (!project) {
        throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
      }
    }
    return this.store.searchMessages(params);
  }

  listEventsSince(projectId: string, lastSeenSeq: number, limit?: number): EventEnvelope[] {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
    }
    return this.store.listEventsSince(projectId, lastSeenSeq, limit);
  }

  getLatestEventSeq(projectId: string): number {
    return this.store.getLatestEventSeq(projectId);
  }

  // ---------------------------------------------------------------------------
  // 8. Internal Helpers (used by StallWatchdog & Isolation Guards)
  // ---------------------------------------------------------------------------

  /** @internal Emits a stall watchdog pulse directly to the lead agent without waking peers. */
  async emitStallWatchdogPulse(params: {
    group: CollabGroup;
    leadMember: CollabGroupMember;
    incompleteTasks: BlackboardTask[];
    content: string;
    timestamp: number;
  }): Promise<StallWatchdogPulse> {
    const { group, leadMember, incompleteTasks, content, timestamp } = params;

    const { boardMessage, envelope, wakeup } = this.store.withTransaction(() => {
      const inserted = this.store.insertBoardMessage({
        groupId: group.groupId,
        mentions: [leadMember.agentId],
        content,
        createdAt: timestamp
      });

      const env = this.store.appendEvent({
        projectId: group.projectId,
        agentId: 'system:stall_watchdog',
        groupId: group.groupId,
        runId: 'stall_watchdog',
        timestamp,
        payload: {
          type: 'collab.board_posted',
          groupId: group.groupId,
          message: inserted
        }
      });

      const pulseWakeup: AgentWakeupEvent = {
        reason: 'stall_watchdog',
        projectId: group.projectId,
        groupId: group.groupId,
        targetAgentId: leadMember.agentId,
        targetMemberAlias: leadMember.memberAlias,
        message: inserted,
        pendingTasks: incompleteTasks,
        summary: `StallWatchdog pulse for "${group.name}": all members WAITING with ${incompleteTasks.length} incomplete task(s).`,
        timestamp
      };

      return { boardMessage: inserted, envelope: env, wakeup: pulseWakeup };
    });

    this.emitEvent(envelope);
    await this.dispatchWakeups([wakeup]);

    return {
      projectId: group.projectId,
      groupId: group.groupId,
      groupName: group.name,
      leadAgentId: leadMember.agentId,
      incompleteTasks,
      boardMessage,
      wakeup
    };
  }

  createStallWatchdog(options?: StallWatchdogOptions): StallWatchdog {
    return new StallWatchdog(this, options);
  }

  private assertAgentInGroup(group: CollabGroup, agentId: string): CollabGroupMember {
    const agent = this.store.getAgent(agentId);
    if (!agent) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }
    if (agent.projectId !== group.projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", cannot access group "${group.groupId}" in project "${group.projectId}".`
      );
    }
    const member = this.store.getCollabGroupMember(group.groupId, agentId);
    if (!member) {
      throw new OrchestratorValidationError(
        `Agent "${agentId}" is not a member of CollabGroup "${group.groupId}".`
      );
    }
    return member;
  }
}

/**
 * Zero-Token Group-Scoped Stall Watchdog.
 *
 * Pure deterministic inspection over SQLite state: whenever an active CollabGroup has
 * all members in WAITING state, zero pending human approvals, and >= 1 incomplete
 * blackboard task, it emits a lightweight wakeup pulse exclusively to the group's
 * lead_agent_id with an incomplete task snapshot.
 */
export class StallWatchdog {
  private readonly orchestrator: LocalWorkspaceOrchestrator;
  private readonly projectId?: string;
  private readonly cooldownMs: number;
  private readonly hasPendingApprovals?: (groupId: string) => boolean;
  private readonly nowFn: () => number;
  private readonly lastPulseByGroup = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(orchestrator: LocalWorkspaceOrchestrator, options: StallWatchdogOptions = {}) {
    this.orchestrator = orchestrator;
    this.projectId = options.projectId;
    this.cooldownMs = options.cooldownMs ?? 0;
    this.hasPendingApprovals = options.hasPendingApprovals;
    this.nowFn = options.now ?? (() => Date.now());
  }

  async checkStalledGroups(projectIdOverride?: string): Promise<StallWatchdogPulse[]> {
    const scopeProjectId = projectIdOverride ?? this.projectId;
    const activeGroups = this.orchestrator.store.listActiveCollabGroups(scopeProjectId);
    const now = this.nowFn();
    const pulses: StallWatchdogPulse[] = [];

    for (const group of activeGroups) {
      if (!group.leadAgentId) {
        continue;
      }

      if (this.cooldownMs > 0) {
        const prev = this.lastPulseByGroup.get(group.groupId);
        if (prev !== undefined && now - prev < this.cooldownMs) {
          continue;
        }
      }

      if (this.hasPendingApprovals?.(group.groupId)) {
        continue;
      }

      const members = this.orchestrator.store.listCollabGroupMembers(group.groupId);
      if (members.length === 0) {
        continue;
      }

      const leadMember = members.find((m) => m.agentId === group.leadAgentId);
      if (!leadMember) {
        continue;
      }

      const aliasByAgentId = new Map<string, string>(
        members.map((m) => [m.agentId, m.memberAlias])
      );

      let allWaiting = true;
      for (const m of members) {
        const agent = this.orchestrator.store.getAgent(m.agentId);
        if (!agent || agent.lifecycleState !== 'WAITING') {
          allWaiting = false;
          break;
        }
      }

      if (!allWaiting) {
        continue;
      }

      const tasks = this.orchestrator.store.listGroupTasks(group.groupId);
      const incompleteTasks = tasks.filter((t) => t.status !== 'completed');
      if (incompleteTasks.length === 0) {
        continue;
      }

      const snapshotLines = incompleteTasks.map((task) => {
        const assignee = task.assigneeAgentId
          ? `@${aliasByAgentId.get(task.assigneeAgentId) ?? task.assigneeAgentId}`
          : 'unassigned';
        const deps = task.dependsOn.length > 0 ? ` dependsOn=[${task.dependsOn.join(', ')}]` : '';
        return `- [${task.status}] ${task.taskId}: ${task.title} (assignee: ${assignee}${deps})`;
      });

      const content = [
        `[StallWatchdog] @${leadMember.memberAlias} All ${members.length} members in "${group.name}" are WAITING with no pending approvals, but ${incompleteTasks.length} task(s) remain incomplete:`,
        ...snapshotLines
      ].join('\n');

      const pulse = await this.orchestrator.emitStallWatchdogPulse({
        group,
        leadMember,
        incompleteTasks,
        content,
        timestamp: now
      });

      this.lastPulseByGroup.set(group.groupId, now);
      pulses.push(pulse);
    }

    return pulses;
  }

  start(intervalMs = 30_000): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.checkStalledGroups();
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
