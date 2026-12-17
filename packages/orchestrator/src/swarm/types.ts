import type {
  AgentInstanceSummary,
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerState,
  SwarmWorkspaceMode
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { GitWorktreeManager } from '../worktree-manager.js';

export interface SwarmRunCompletionInfo {
  projectId: string;
  agentId: string;
  runId: string;
  status: 'completed' | 'aborted' | 'failed' | 'paused';
  tokensDelta: number;
  turnsDelta: number;
}

export interface SwarmAutoResumeOptions {
  maxAgeMs?: number;
  canRunModel?: (agent: AgentInstanceSummary) => boolean;
}

export interface SwarmAutoResumeResult {
  resumedSwarmIds: string[];
  resumedAgentIds: string[];
}

export interface SwarmSessionHostBridge {
  isAgentRunning(agentId: string): boolean;
  deliverSwarmMessage(
    projectId: string,
    agentId: string,
    messageText: string
  ): Promise<{ launched: boolean; queued: boolean; runId?: string }>;
  abortAgent(params: {
    projectId: string;
    agentId: string;
    runId?: string;
  }): Promise<{ ok: boolean; aborted: boolean }>;
  clearAgentInbox(agentId: string): void;
  hasPendingHumanInteraction?(agentIds: readonly string[]): boolean;
}

export interface SwarmEngineOptions {
  orchestrator: LocalWorkspaceOrchestrator;
  sessionHost: SwarmSessionHostBridge;
  worktreeManager?: GitWorktreeManager;
  /** Maximum simultaneous active workers per swarm when getMaxWorkers is omitted. Default: 5. */
  defaultMaxWorkers?: number;
  /** Optional dynamic provider returning the configured Swarm max workers cap (clamped 3..8, default 5). */
  getMaxWorkers?: () => number | undefined;
  /** Zero-token stall watchdog delay in ms when all agents are idle while active workers remain. Default: 45_000 (0 disables timer). */
  stallTimeoutMs?: number;
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
}

export interface SwarmWorkerInternal {
  agentId: string;
  name: string;
  roleDirective: string;
  modelId: string;
  state: SwarmWorkerState;
  workspaceMode: SwarmWorkspaceMode;
  tokensUsed: number;
  turnsCompleted: number;
  lastBoardSeq?: number;
}

export interface SwarmWaiter {
  agentId: string;
  alias: string;
  sinceSeq: number;
  mentionsOnly: boolean;
  registeredAt: number;
}

export interface SwarmSessionInternal {
  swarmId: string;
  groupId: string;
  projectId: string;
  coordinatorAgentId: string;
  title: string;
  goal: string;
  status: 'active' | 'completed' | 'stopped';
  /** Monotonic cancellation generation incremented on every `stopAll` (`P1-12`). */
  stopGeneration: number;
  /** Blocks late parallel `swarm_spawn_worker` calls from a stopped coordinator run from spinning up a new session. */
  stoppedWhileCoordinatorRunning: boolean;
  maxWorkers: number;
  workersByName: Map<string, SwarmWorkerInternal>;
  workersByAgentId: Map<string, SwarmWorkerInternal>;
  boardMessages: SwarmBoardEntry[];
  waiters: Map<string, SwarmWaiter>;
  watchdogTimer?: ReturnType<typeof setTimeout>;
  watchdogLastNudgedSeq: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * Shared state and collaborator callbacks passed to decoupled Swarm domain services.
 */
export interface SwarmServiceContext {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly sessionHost: SwarmSessionHostBridge;
  readonly worktreeManager?: GitWorktreeManager;
  readonly stallTimeoutMs: number;
  readonly nowFn: () => number;
  readonly sessionsBySwarmId: Map<string, SwarmSessionInternal>;
  readonly sessionByCoordinatorId: Map<string, SwarmSessionInternal>;
  readonly sessionByAgentId: Map<string, SwarmSessionInternal>;
  readonly interruptedWorkerAgentsOnBoot: Set<string>;
  isClosed(): boolean;
  resolveMaxWorkers(): number;
  persistSession(session: SwarmSessionInternal, snapshot?: SwarmSessionSnapshot): void;
  emitSwarmUpdated(session: SwarmSessionInternal): SwarmSessionSnapshot;
  clearWatchdog(session: SwarmSessionInternal): void;
  maybeScheduleWatchdog(session: SwarmSessionInternal): void;
}
