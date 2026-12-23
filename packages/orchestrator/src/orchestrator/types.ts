import type {
  AgentEngineType,
  AgentInstanceSummary,
  AgentLifecycleState,
  BlackboardTask,
  BoardMessage,
  CollabGroup,
  CollabGroupMember,
  EventEnvelope,
  ExecutionPermissionMode,
  ProjectWorkspace,
  ReasoningEffortLevel,
  TaskStatus,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import type { OrchestratorStore } from '../store.js';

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
  providerId?: string;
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

/**
 * Dual-track collaboration context returned for prompt cache isolation:
 * - `staticTopology` goes into cacheable Segment 2 (`tier0_anchors`).
 * - `dynamicSnapshot` goes into non-cacheable Segment 4 (`dynamic_tail`).
 */
export interface SplitCollabContext {
  groupId?: string;
  staticTopology?: string;
  dynamicSnapshot?: string;
}

export interface OrchestratorServiceDeps {
  readonly store: OrchestratorStore;
  readonly nowFn: () => number;
  readonly emitEvent: (envelope: EventEnvelope) => void;
  readonly dispatchWakeups: (wakeups: readonly AgentWakeupEvent[]) => Promise<void>;
}
