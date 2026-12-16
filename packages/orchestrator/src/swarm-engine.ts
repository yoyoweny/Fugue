import { randomUUID } from 'node:crypto';
import {
  clampSwarmMaxWorkers,
  DEFAULT_SWARM_MAX_WORKERS,
  isExternalEngineType,
  isValidAgentEngineType,
  type AgentEngineType,
  type AgentInstanceSummary,
  type CollabGroupMember,
  type SandboxedTool,
  type SwarmBoardEntry,
  type SwarmSessionSnapshot,
  type SwarmWorkerState,
  type SwarmWorkerStatus,
  type SwarmWorkspaceMode,
  type ToolExecutionContext,
  type ToolExecutionResult
} from '@fugue/protocol';
import {
  CrossProjectIsolationError,
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from './orchestrator.js';
import type { GitWorktreeManager } from './worktree-manager.js';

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

interface SwarmWorkerInternal {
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

interface SwarmWaiter {
  agentId: string;
  alias: string;
  sinceSeq: number;
  mentionsOnly: boolean;
  registeredAt: number;
}

interface SwarmSessionInternal {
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

const INLINE_MENTION_REGEX = /(?:^|[\s(（【,，;；:：])@([A-Za-z0-9_.-]+)/g;
const WORKER_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const RESERVED_WORKER_NAMES = new Set(['all', 'coordinator', 'system', 'watchdog', 'user']);

function normalizeWorkerName(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  if (!WORKER_NAME_REGEX.test(cleaned) || RESERVED_WORKER_NAMES.has(cleaned)) {
    throw new OrchestratorValidationError(
      `Invalid swarm worker name "${raw}". Use 1-24 lowercase letters, digits, "-" or "_", starting with a letter/digit (cannot be "all", "coordinator", "system", "watchdog", or "user").`
    );
  }
  return cleaned;
}

function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new TypeError(`Argument "${key}" must be a string.`);
  }
  return val;
}

function readRequiredString(args: Record<string, unknown>, key: string): string {
  const val = readOptionalString(args, key);
  if (!val || val.trim().length === 0) {
    throw new TypeError(`Argument "${key}" must be a non-empty string.`);
  }
  return val.trim();
}

function readOptionalStringArray(
  args: Record<string, unknown>,
  key: string
): string[] | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!Array.isArray(val) || !val.every((item): item is string => typeof item === 'string')) {
    throw new TypeError(`Argument "${key}" must be an array of strings.`);
  }
  return val;
}

function readOptionalInt(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'number' || !Number.isInteger(val)) {
    throw new TypeError(`Argument "${key}" must be an integer.`);
  }
  return val;
}

function extractInlineMentions(content: string): string[] {
  const found: string[] = [];
  INLINE_MENTION_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = INLINE_MENTION_REGEX.exec(content);
  while (match !== null) {
    const token = match[1];
    if (token) {
      found.push(token.toLowerCase());
    }
    match = INLINE_MENTION_REGEX.exec(content);
  }
  return found;
}

function formatToolError(err: unknown): ToolExecutionResult {
  if (err instanceof Error) {
    return { ok: false, output: `${err.name}: ${err.message}` };
  }
  return { ok: false, output: `Error: ${String(err)}` };
}

function cloneSnapshot(session: SwarmSessionInternal): SwarmSessionSnapshot {
  const workers: SwarmWorkerStatus[] = Array.from(session.workersByName.values(), (w) => ({
    agentId: w.agentId,
    name: w.name,
    roleDirective: w.roleDirective,
    modelId: w.modelId,
    state: w.state,
    workspaceMode: w.workspaceMode,
    tokensUsed: w.tokensUsed,
    turnsCompleted: w.turnsCompleted,
    ...(w.lastBoardSeq !== undefined ? { lastBoardSeq: w.lastBoardSeq } : {})
  }));
  const boardMessages: SwarmBoardEntry[] = session.boardMessages.map((entry) => ({
    seq: entry.seq,
    authorName: entry.authorName,
    authorAgentId: entry.authorAgentId,
    content: entry.content,
    mentions: [...entry.mentions],
    timestamp: entry.timestamp
  }));
  return {
    swarmId: session.swarmId,
    groupId: session.groupId,
    projectId: session.projectId,
    coordinatorAgentId: session.coordinatorAgentId,
    title: session.title,
    goal: session.goal,
    status: session.status,
    maxWorkers: session.maxWorkers,
    workers,
    boardMessages,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt
  };
}

function formatBoardEntriesForWakeup(entries: readonly SwarmBoardEntry[]): string {
  return entries
    .map((entry) => {
      const mentionTag =
        entry.mentions.length > 0
          ? ` [mentions: ${entry.mentions.map((m) => `@${m}`).join(', ')}]`
          : '';
      return `#${entry.seq} @${entry.authorName}${mentionTag}:\n${entry.content}`;
    })
    .join('\n\n');
}

/**
 * Clean-room Native Multi-Agent Swarm Engine for Fugue.
 *
 * Orchestrates dynamic heterogeneous workers (cross-provider models, optional Git
 * worktree isolation), a sequential `#seq` shared board with `@mention` routing,
 * reactive zero-token `swarm_wait_board` wakeups, a zero-token Node stall watchdog,
 * and an immediate `stopAll` emergency brake.
 */
export class SwarmEngine {
  private readonly orchestrator: LocalWorkspaceOrchestrator;
  private readonly sessionHost: SwarmSessionHostBridge;
  private readonly worktreeManager?: GitWorktreeManager;
  private readonly defaultMaxWorkers: number;
  private readonly getMaxWorkers?: () => number | undefined;
  private readonly stallTimeoutMs: number;
  private readonly nowFn: () => number;

  private readonly sessionsBySwarmId = new Map<string, SwarmSessionInternal>();
  private readonly sessionByCoordinatorId = new Map<string, SwarmSessionInternal>();
  private readonly sessionByAgentId = new Map<string, SwarmSessionInternal>();
  private readonly interruptedWorkerAgentsOnBoot = new Set<string>();
  private closed = false;

  constructor(options: SwarmEngineOptions) {
    this.orchestrator = options.orchestrator;
    this.sessionHost = options.sessionHost;
    this.worktreeManager = options.worktreeManager;
    this.defaultMaxWorkers = Math.max(1, options.defaultMaxWorkers ?? DEFAULT_SWARM_MAX_WORKERS);
    this.getMaxWorkers = options.getMaxWorkers;
    this.stallTimeoutMs = Math.max(0, options.stallTimeoutMs ?? 45_000);
    this.nowFn = options.now ?? Date.now;
    this.rehydratePersistedSessions();
  }

  resolveMaxWorkers(): number {
    if (this.getMaxWorkers) {
      const configured = this.getMaxWorkers();
      if (configured !== undefined) {
        return clampSwarmMaxWorkers(configured, DEFAULT_SWARM_MAX_WORKERS);
      }
      return clampSwarmMaxWorkers(this.defaultMaxWorkers, DEFAULT_SWARM_MAX_WORKERS);
    }
    return this.defaultMaxWorkers;
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const session of this.sessionsBySwarmId.values()) {
      this.clearWatchdog(session);
      session.waiters.clear();
    }
  }

  hasSwarmForAgent(agentId: string): boolean {
    const session = this.sessionByAgentId.get(agentId);
    return session !== undefined && session.status === 'active';
  }

  getActiveSwarmRoleForAgent(agentId: string): 'coordinator' | 'worker' | undefined {
    const session = this.sessionByAgentId.get(agentId);
    if (!session || session.status !== 'active') {
      return undefined;
    }
    return session.coordinatorAgentId === agentId ? 'coordinator' : 'worker';
  }

  getSessionForAgent(projectId: string, agentId: string): SwarmSessionSnapshot | null {
    const agent = this.orchestrator.store.getAgent(agentId);
    if (agent && agent.projectId !== projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", not "${projectId}".`
      );
    }
    const session = this.sessionByAgentId.get(agentId);
    if (!session) {
      return null;
    }
    if (session.projectId !== projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: swarm "${session.swarmId}" belongs to project "${session.projectId}", not "${projectId}".`
      );
    }
    return cloneSnapshot(session);
  }

  /**
   * Returns a concise system-prompt addendum for Swarm coordinators or spawned workers,
   * or `undefined` when Swarm mode is not active for this agent.
   */
  getSwarmSystemPromptAddendum(
    projectId: string,
    agentId: string,
    swarmMode: boolean
  ): string | undefined {
    const session = this.sessionByAgentId.get(agentId);
    if (session && session.projectId === projectId && session.coordinatorAgentId !== agentId) {
      const worker = session.workersByAgentId.get(agentId);
      if (!worker) {
        return undefined;
      }
      return [
        `## Native Swarm Worker`,
        `You are @${worker.name} in Swarm "${session.title}" (${session.swarmId}).`,
        `Ownership: ${worker.roleDirective}`,
        `Goal: ${session.goal}`,
        `Focus cleanly on your owned scope. Post concise, actionable updates via swarm_post_board tagging @coordinator or @<peer> (prefix finished deliverables with "[done]", reference prior posts by #seq, and never dump huge files/logs onto the board).`,
        `Use swarm_read_board for missed posts and swarm_wait_board({ sinceSeq }) to sleep at zero token cost when waiting on a peer—then end your turn cleanly.`
      ].join('\n');
    }

    const isCoordinatorWithActive =
      session !== undefined &&
      session.projectId === projectId &&
      session.coordinatorAgentId === agentId &&
      session.status === 'active';

    if (!swarmMode && !isCoordinatorWithActive) {
      return undefined;
    }

    const maxWorkers = this.resolveMaxWorkers();
    return [
      `## Native Swarm Coordinator`,
      `You are @coordinator with tools: swarm_spawn_worker, swarm_post_board, swarm_read_board, swarm_wait_board, swarm_status, swarm_retire_worker.`,
      `On-demand spawning: spawn only the exact specialists genuinely needed (1, 2, 3… up to ${maxWorkers} concurrent — never spawn extra workers just to fill capacity).`,
      `Cold-start clean briefs: each worker starts fresh with zero parent chat history. Give each worker a tight self-contained brief, clear done criteria, disjoint file/domain ownership (use workspaceMode="worktree" for parallel code edits), and an appropriate modelId when cross-model strengths help.`,
      `Concise board discipline: keep board posts short and cite earlier posts by #seq (never paste large files or raw logs). After dispatching workers, call swarm_wait_board({ sinceSeq }) and end your turn to sleep at zero token cost until @coordinator is woken; retire finished workers and deliver the verified synthesis.`
    ].join('\n');
  }

  /**
   * Emergency brake: aborts the coordinator and every worker, cancels watchdog timers,
   * clears pending wakeups, marks the swarm `'stopped'`, and broadcasts `swarm.updated`.
   */
  async stopAll(projectId: string, coordinatorOrMemberAgentId: string): Promise<SwarmSessionSnapshot | null> {
    const agent = this.orchestrator.store.getAgent(coordinatorOrMemberAgentId);
    if (agent && agent.projectId !== projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: agent "${coordinatorOrMemberAgentId}" belongs to project "${agent.projectId}", not "${projectId}".`
      );
    }

    const session =
      this.sessionByCoordinatorId.get(coordinatorOrMemberAgentId) ??
      this.sessionByAgentId.get(coordinatorOrMemberAgentId);
    if (!session) {
      return null;
    }
    if (session.projectId !== projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: swarm "${session.swarmId}" belongs to project "${session.projectId}", not "${projectId}".`
      );
    }

    this.clearWatchdog(session);
    session.stopGeneration += 1;
    const wasAlreadyStopped = session.status === 'stopped';
    session.status = 'stopped';
    session.stoppedWhileCoordinatorRunning = this.sessionHost.isAgentRunning(
      session.coordinatorAgentId
    );
    session.waiters.clear();
    session.updatedAt = this.nowFn();

    const memberIds = this.collectAllMemberAgentIds(session);
    for (const memberId of memberIds) {
      this.sessionHost.clearAgentInbox(memberId);
    }

    for (const worker of session.workersByName.values()) {
      if (worker.state !== 'done') {
        worker.state = 'stopped';
      }
    }

    if (!wasAlreadyStopped) {
      this.appendBoardEntry(session, {
        authorName: 'system',
        authorAgentId: 'system:swarm',
        content: 'Swarm stopped by user.',
        mentions: []
      });
    }

    await Promise.all(
      memberIds.map((memberId) =>
        this.sessionHost.abortAgent({ projectId: session.projectId, agentId: memberId }).catch(() => {})
      )
    );
    for (const memberId of memberIds) {
      this.sessionHost.clearAgentInbox(memberId);
    }

    const snapshot = this.emitSwarmUpdated(session);
    return snapshot;
  }

  /**
   * Called by `AgentSessionHost` whenever any agent run finishes so SwarmEngine can
   * update worker live telemetry (tokensUsed, turnsCompleted, state) and arm the watchdog.
   */
  onAgentRunCompleted(info: SwarmRunCompletionInfo): void {
    if (this.closed) {
      return;
    }
    const session = this.sessionByAgentId.get(info.agentId);
    if (!session || session.projectId !== info.projectId) {
      return;
    }

    if (info.agentId === session.coordinatorAgentId && session.stoppedWhileCoordinatorRunning) {
      session.stoppedWhileCoordinatorRunning = false;
    }

    const worker = session.workersByAgentId.get(info.agentId);
    let mutated = false;

    if (worker) {
      if (info.tokensDelta > 0) {
        worker.tokensUsed += info.tokensDelta;
        mutated = true;
      }
      if (info.turnsDelta > 0) {
        worker.turnsCompleted += info.turnsDelta;
        mutated = true;
      }

      let nextState = worker.state;
      if (session.status === 'stopped') {
        nextState = worker.state === 'done' ? 'done' : 'stopped';
      } else if (worker.state !== 'done') {
        if (info.status === 'failed') {
          nextState = 'error';
        } else if (info.status === 'aborted') {
          nextState = 'stopped';
        } else if (this.sessionHost.isAgentRunning(info.agentId)) {
          nextState = 'working';
        } else {
          nextState = 'waiting';
        }
      }

      if (nextState !== worker.state) {
        worker.state = nextState;
        mutated = true;
      }
    }

    if (mutated) {
      session.updatedAt = this.nowFn();
      this.emitSwarmUpdated(session);
    }

    if (session.status === 'active') {
      this.maybeScheduleWatchdog(session);
    }
  }

  /**
   * Cleans up timers when a coordinator or worker agent is deleted.
   */
  cleanupAgent(agentId: string): void {
    const session = this.sessionByAgentId.get(agentId);
    if (!session) {
      return;
    }
    session.waiters.delete(agentId);
    if (session.coordinatorAgentId === agentId) {
      this.clearWatchdog(session);
      session.stopGeneration += 1;
      session.status = 'stopped';
      session.stoppedWhileCoordinatorRunning = false;
      session.updatedAt = this.nowFn();
      this.persistSession(session);
    }
  }

  /**
   * Returns the bound native `swarm_*` SandboxedTools for an agent.
   * - Coordinator (when `isSwarmMode` or owning an active swarm): all 6 tools.
   * - Spawned worker: the 4 worker-safe tools (`swarm_post_board`, `swarm_read_board`, `swarm_wait_board`, `swarm_status`).
   * - Non-swarm solo agent: empty array `[]`.
   */
  buildSwarmToolsForAgent(
    projectId: string,
    agentId: string,
    options?: { isSwarmMode?: boolean; initialGoal?: string }
  ): SandboxedTool[] {
    const existing = this.sessionByAgentId.get(agentId);
    const isWorker =
      existing !== undefined &&
      existing.projectId === projectId &&
      existing.coordinatorAgentId !== agentId;
    const isActiveCoordinator =
      existing !== undefined &&
      existing.projectId === projectId &&
      existing.coordinatorAgentId === agentId &&
      existing.status === 'active';

    if (!isWorker && !isActiveCoordinator && !options?.isSwarmMode) {
      return [];
    }

    const verifyScope = (ctx: ToolExecutionContext): ToolExecutionResult | undefined => {
      if (ctx.projectId !== projectId) {
        return {
          ok: false,
          output: `CrossProjectIsolationError: Execution context project "${ctx.projectId}" does not match bound swarm scope "${projectId}".`
        };
      }
      if (ctx.agentId !== agentId) {
        return {
          ok: false,
          output: `ValidationError: Execution context agent "${ctx.agentId}" does not match bound swarm scope "${agentId}".`
        };
      }
      return undefined;
    };

    const swarmPostBoardTool: SandboxedTool = {
      definition: {
        name: 'swarm_post_board',
        description:
          'Post a message to the shared Swarm board (#seq). Mention @<worker>, @coordinator, or @all to immediately wake sleeping teammates.',
        inputSchema: {
          type: 'object',
          properties: {
            content: {
              type: 'string',
              description: 'Message body to post on the Swarm board.'
            },
            mentions: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional explicit list of roster names (e.g. ["coordinator", "researcher", "all"]) to wake.'
            }
          },
          required: ['content'],
          additionalProperties: false
        },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      execute: async (args, ctx) => {
        const scopeErr = verifyScope(ctx);
        if (scopeErr) return scopeErr;
        try {
          const content = readRequiredString(args, 'content');
          const mentions = readOptionalStringArray(args, 'mentions');
          const session = await this.requireOrInitSessionForPost(projectId, agentId, options?.initialGoal);
          if (session.status === 'stopped') {
            return {
              ok: false,
              output: `Swarm "${session.swarmId}" has been stopped and cannot accept new board posts.`
            };
          }
          const result = await this.postBoard(session, agentId, content, mentions);
          return {
            ok: true,
            output: JSON.stringify(result, null, 2)
          };
        } catch (err) {
          return formatToolError(err);
        }
      }
    };

    const swarmReadBoardTool: SandboxedTool = {
      definition: {
        name: 'swarm_read_board',
        description:
          'Read messages from the shared Swarm board in chronological order (#seq). Pass sinceSeq to fetch only newer entries.',
        inputSchema: {
          type: 'object',
          properties: {
            sinceSeq: {
              type: 'integer',
              minimum: 0,
              description: 'Return entries strictly after this sequence number (default: 0).'
            },
            limit: {
              type: 'integer',
              minimum: 1,
              maximum: 100,
              description: 'Maximum number of entries to return (default: 30).'
            }
          },
          additionalProperties: false
        },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      execute: async (args, ctx) => {
        const scopeErr = verifyScope(ctx);
        if (scopeErr) return scopeErr;
        try {
          const sinceSeq = Math.max(0, readOptionalInt(args, 'sinceSeq') ?? 0);
          const limit = Math.min(100, Math.max(1, readOptionalInt(args, 'limit') ?? 30));
          const session = this.sessionByAgentId.get(agentId);
          if (!session || session.projectId !== projectId) {
            return {
              ok: true,
              output: JSON.stringify({ active: false, latestSeq: 0, entries: [] }, null, 2)
            };
          }
          const filtered = session.boardMessages.filter((entry) => entry.seq > sinceSeq);
          const entries = filtered.slice(0, limit);
          const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
          return {
            ok: true,
            output: JSON.stringify(
              {
                swarmId: session.swarmId,
                latestSeq,
                count: entries.length,
                entries
              },
              null,
              2
            )
          };
        } catch (err) {
          return formatToolError(err);
        }
      }
    };

    const swarmWaitBoardTool: SandboxedTool = {
      definition: {
        name: 'swarm_wait_board',
        description:
          'Park and sleep at zero token cost until a matching Swarm board message arrives after sinceSeq. If unseen matching messages already exist, returns them immediately; otherwise registers a reactive wakeup and you should end your turn.',
        inputSchema: {
          type: 'object',
          properties: {
            sinceSeq: {
              type: 'integer',
              minimum: 0,
              description: 'Highest board sequence number you have already read.'
            },
            mentionsOnly: {
              type: 'boolean',
              description: 'When true (default), wake only on @<your-name> or @all; when false, wake on any peer post.'
            }
          },
          required: ['sinceSeq'],
          additionalProperties: false
        },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      execute: async (args, ctx) => {
        const scopeErr = verifyScope(ctx);
        if (scopeErr) return scopeErr;
        try {
          const sinceSeq = readOptionalInt(args, 'sinceSeq');
          if (sinceSeq === undefined || sinceSeq < 0) {
            throw new TypeError('Argument "sinceSeq" must be a non-negative integer.');
          }
          const mentionsOnly =
            typeof args['mentionsOnly'] === 'boolean' ? args['mentionsOnly'] : true;
          const session = this.sessionByAgentId.get(agentId);
          if (!session || session.projectId !== projectId) {
            return {
              ok: false,
              output: 'No active Swarm session found for this agent. Spawn workers first before waiting.'
            };
          }
          if (session.status !== 'active') {
            return {
              ok: true,
              output: JSON.stringify(
                {
                  sleeping: false,
                  swarmStatus: session.status,
                  message: `Swarm "${session.swarmId}" is already ${session.status}.`
                },
                null,
                2
              )
            };
          }

          const alias = this.resolveMemberAlias(session, agentId);
          const unseen = session.boardMessages.filter((entry) => {
            if (entry.seq <= sinceSeq) return false;
            if (entry.authorAgentId === agentId) return false;
            if (!mentionsOnly) return true;
            return this.entryMentionsAlias(entry, alias);
          });

          const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
          if (unseen.length > 0) {
            return {
              ok: true,
              output: JSON.stringify(
                {
                  wokeImmediately: true,
                  latestSeq,
                  entries: unseen
                },
                null,
                2
              )
            };
          }

          session.waiters.set(agentId, {
            agentId,
            alias,
            sinceSeq,
            mentionsOnly,
            registeredAt: this.nowFn()
          });

          const worker = session.workersByAgentId.get(agentId);
          if (worker) {
            worker.lastBoardSeq = Math.max(worker.lastBoardSeq ?? 0, sinceSeq);
            if (worker.state !== 'done' && worker.state !== 'waiting') {
              worker.state = 'waiting';
              session.updatedAt = this.nowFn();
              this.emitSwarmUpdated(session);
            } else {
              this.persistSession(session);
            }
          }

          this.maybeScheduleWatchdog(session);

          return {
            ok: true,
            output: JSON.stringify(
              {
                sleeping: true,
                swarmId: session.swarmId,
                sinceSeq,
                mentionsOnly,
                latestSeq,
                instruction:
                  'Wait registered (0 tokens consumed while asleep). End your current turn now without calling more tools; you will be automatically woken when a matching board post arrives.'
              },
              null,
              2
            )
          };
        } catch (err) {
          return formatToolError(err);
        }
      }
    };

    const swarmStatusTool: SandboxedTool = {
      definition: {
        name: 'swarm_status',
        description:
          'Inspect the live Swarm roster, worker states, model assignments, token usage, and recent board sequence.',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false
        },
        defaultPermission: 'auto_allow',
        readOnly: true
      },
      execute: async (_args, ctx) => {
        const scopeErr = verifyScope(ctx);
        if (scopeErr) return scopeErr;
        const session = this.sessionByAgentId.get(agentId);
        if (!session || session.projectId !== projectId) {
          return {
            ok: true,
            output: JSON.stringify(
              {
                active: false,
                maxWorkers: this.resolveMaxWorkers(),
                message: 'No Swarm session initialized yet. Call swarm_spawn_worker to start.'
              },
              null,
              2
            )
          };
        }
        return {
          ok: true,
          output: JSON.stringify(cloneSnapshot(session), null, 2)
        };
      }
    };

    if (isWorker) {
      return [swarmPostBoardTool, swarmReadBoardTool, swarmWaitBoardTool, swarmStatusTool];
    }

    const swarmSpawnWorkerTool: SandboxedTool = {
      definition: {
        name: 'swarm_spawn_worker',
        description:
          'Spawn a specialized Swarm worker agent with its own role, brief, optional cross-provider modelId, and optional Git worktree isolation. Posts the assignment on the board and starts the worker in parallel.',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Unique lowercase worker roster alias (e.g. "researcher", "coder-api", "verifier").'
            },
            roleDirective: {
              type: 'string',
              description: 'Concise role description and file/domain ownership boundary.'
            },
            brief: {
              type: 'string',
              description: 'Self-contained assignment and definition of done posted publicly on the board as @<name>.'
            },
            modelId: {
              type: 'string',
              description: 'Optional explicit modelId (may use a different provider/model than the coordinator).'
            },
            engineType: {
              type: 'string',
              description:
                'Optional worker runtime engine (e.g. "native", "acp:claude-code", "acp:codex", "acp:gemini", "acp:dsh", "acp:opencode", or "acp:custom:<id>") enabling cross-vendor Swarm teams.'
            },
            workspaceMode: {
              type: 'string',
              enum: ['inherit', 'worktree'],
              description: 'Workspace isolation mode: "inherit" (default) or "worktree" (isolated Git worktree for parallel edits).'
            },
            title: {
              type: 'string',
              description: 'Optional short human-readable title for the Swarm session.'
            },
            goal: {
              type: 'string',
              description: 'Optional shared goal for the Swarm session.'
            }
          },
          required: ['name', 'roleDirective', 'brief'],
          additionalProperties: false
        },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      execute: async (args, ctx) => {
        const scopeErr = verifyScope(ctx);
        if (scopeErr) return scopeErr;
        try {
          const name = normalizeWorkerName(readRequiredString(args, 'name'));
          const roleDirective = readRequiredString(args, 'roleDirective');
          const brief = readRequiredString(args, 'brief');
          const requestedModelId = readOptionalString(args, 'modelId')?.trim();
          const rawEngineType = readOptionalString(args, 'engineType')?.trim();
          if (rawEngineType !== undefined && rawEngineType.length > 0 && !isValidAgentEngineType(rawEngineType)) {
            throw new TypeError(
              `Argument "engineType" must be a valid AgentEngineType (native, acp:claude-code, acp:codex, acp:gemini, acp:dsh, acp:opencode, acp:custom:<id>), got "${rawEngineType}".`
            );
          }
          const requestedEngineType =
            rawEngineType && rawEngineType.length > 0
              ? (rawEngineType as AgentEngineType)
              : undefined;
          const rawWorkspaceMode = readOptionalString(args, 'workspaceMode');
          if (
            rawWorkspaceMode !== undefined &&
            rawWorkspaceMode !== 'inherit' &&
            rawWorkspaceMode !== 'worktree'
          ) {
            throw new TypeError('Argument "workspaceMode" must be "inherit" or "worktree".');
          }
          const workspaceMode: SwarmWorkspaceMode = rawWorkspaceMode ?? 'inherit';
          const title = readOptionalString(args, 'title')?.trim();
          const goal = readOptionalString(args, 'goal')?.trim();

          const spawned = await this.spawnWorker({
            projectId,
            coordinatorAgentId: agentId,
            name,
            roleDirective,
            brief,
            ...(requestedModelId && requestedModelId.length > 0 ? { modelId: requestedModelId } : {}),
            ...(requestedEngineType !== undefined ? { engineType: requestedEngineType } : {}),
            workspaceMode,
            ...(title && title.length > 0 ? { title } : {}),
            ...(goal && goal.length > 0 ? { goal } : {}),
            fallbackGoal: options?.initialGoal,
            ...(ctx.signal ? { signal: ctx.signal } : {})
          });

          return {
            ok: true,
            output: JSON.stringify(spawned, null, 2)
          };
        } catch (err) {
          return formatToolError(err);
        }
      }
    };

    const swarmRetireWorkerTool: SandboxedTool = {
      definition: {
        name: 'swarm_retire_worker',
        description:
          'Retire a finished Swarm worker (aborts any active run, clears waits, marks state="done"). Coordinator only.',
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Worker roster alias (or agentId) to retire.'
            },
            summary: {
              type: 'string',
              description: 'Optional closure summary posted to the Swarm board.'
            }
          },
          required: ['name'],
          additionalProperties: false
        },
        defaultPermission: 'auto_allow',
        readOnly: false
      },
      execute: async (args, ctx) => {
        const scopeErr = verifyScope(ctx);
        if (scopeErr) return scopeErr;
        try {
          const targetName = readRequiredString(args, 'name');
          const summary = readOptionalString(args, 'summary')?.trim();
          const result = await this.retireWorker(projectId, agentId, targetName, summary);
          return {
            ok: true,
            output: JSON.stringify(result, null, 2)
          };
        } catch (err) {
          return formatToolError(err);
        }
      }
    };

    return [
      swarmSpawnWorkerTool,
      swarmPostBoardTool,
      swarmReadBoardTool,
      swarmWaitBoardTool,
      swarmStatusTool,
      swarmRetireWorkerTool
    ];
  }

  // ---------------------------------------------------------------------------
  // Internal Swarm Operations
  // ---------------------------------------------------------------------------

  private async ensureActiveSessionForCoordinator(params: {
    projectId: string;
    coordinatorAgentId: string;
    title?: string;
    goal?: string;
  }): Promise<SwarmSessionInternal> {
    const existing = this.sessionByCoordinatorId.get(params.coordinatorAgentId);
    if (existing && existing.projectId === params.projectId) {
      if (existing.status === 'stopped' && existing.stoppedWhileCoordinatorRunning) {
        throw new OrchestratorValidationError(
          `Swarm "${existing.swarmId}" was stopped; late worker admission is closed.`
        );
      }
      if (existing.status === 'active') {
        let metadataChanged = false;
        if (params.title && params.title !== existing.title) {
          existing.title = params.title;
          metadataChanged = true;
        }
        if (params.goal && params.goal !== existing.goal) {
          existing.goal = params.goal;
          metadataChanged = true;
        }
        if (metadataChanged) {
          existing.updatedAt = this.nowFn();
          this.persistSession(existing);
        }
        return existing;
      }
    }

    const coordinator = this.orchestrator.store.getAgent(params.coordinatorAgentId);
    if (!coordinator) {
      throw new OrchestratorNotFoundError(`Coordinator agent not found: ${params.coordinatorAgentId}`);
    }
    if (coordinator.projectId !== params.projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: coordinator "${params.coordinatorAgentId}" belongs to project "${coordinator.projectId}", not "${params.projectId}".`
      );
    }

    const now = this.nowFn();
    const swarmId = `swarm_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const title = params.title?.trim() || `${coordinator.displayName} Swarm`;
    const goal = params.goal?.trim() || `Coordinate parallel workers for ${title}`;

    const group = await this.orchestrator.formOrUpdateCollabGroup({
      projectId: params.projectId,
      name: `${title} (${swarmId.slice(-6)})`,
      sharedGoal: goal,
      leadAgentId: coordinator.agentId,
      status: 'active',
      members: [
        {
          agentId: coordinator.agentId,
          memberAlias: 'coordinator',
          roleDirective: 'Swarm Coordinator responsible for task decomposition, review, and synthesis.'
        }
      ]
    });

    const session: SwarmSessionInternal = {
      swarmId,
      groupId: group.groupId,
      projectId: params.projectId,
      coordinatorAgentId: coordinator.agentId,
      title,
      goal,
      status: 'active',
      stopGeneration: 0,
      stoppedWhileCoordinatorRunning: false,
      maxWorkers: this.resolveMaxWorkers(),
      workersByName: new Map(),
      workersByAgentId: new Map(),
      boardMessages: [],
      waiters: new Map(),
      watchdogLastNudgedSeq: -1,
      createdAt: now,
      updatedAt: now
    };

    this.sessionsBySwarmId.set(swarmId, session);
    this.sessionByCoordinatorId.set(coordinator.agentId, session);
    this.sessionByAgentId.set(coordinator.agentId, session);
    this.persistSession(session);
    return session;
  }

  private async requireOrInitSessionForPost(
    projectId: string,
    agentId: string,
    initialGoal?: string
  ): Promise<SwarmSessionInternal> {
    const existing = this.sessionByAgentId.get(agentId);
    if (existing && existing.projectId === projectId) {
      return existing;
    }
    return this.ensureActiveSessionForCoordinator({
      projectId,
      coordinatorAgentId: agentId,
      ...(initialGoal ? { goal: initialGoal } : {})
    });
  }

  private async syncCollabGroupMembers(session: SwarmSessionInternal): Promise<void> {
    const members: Array<
      Pick<CollabGroupMember, 'agentId' | 'memberAlias' | 'roleDirective' | 'focusScope'>
    > = [
      {
        agentId: session.coordinatorAgentId,
        memberAlias: 'coordinator',
        roleDirective: 'Swarm Coordinator responsible for task decomposition, review, and synthesis.'
      }
    ];
    for (const worker of session.workersByName.values()) {
      members.push({
        agentId: worker.agentId,
        memberAlias: worker.name,
        roleDirective: worker.roleDirective
      });
    }

    await this.orchestrator.formOrUpdateCollabGroup({
      groupId: session.groupId,
      projectId: session.projectId,
      name: `${session.title} (${session.swarmId.slice(-6)})`,
      sharedGoal: session.goal,
      leadAgentId: session.coordinatorAgentId,
      status: session.status === 'active' ? 'active' : 'archived',
      members
    });
  }

  private async spawnWorker(params: {
    projectId: string;
    coordinatorAgentId: string;
    name: string;
    roleDirective: string;
    brief: string;
    modelId?: string;
    engineType?: AgentEngineType;
    workspaceMode: SwarmWorkspaceMode;
    title?: string;
    goal?: string;
    fallbackGoal?: string;
    signal?: AbortSignal;
  }): Promise<{
    swarmId: string;
    worker: SwarmWorkerStatus;
    boardSeq: number;
  }> {
    if (this.closed || params.signal?.aborted) {
      throw new OrchestratorValidationError('Swarm worker spawn cancelled.');
    }
    const coordinator = this.orchestrator.store.getAgent(params.coordinatorAgentId);
    if (!coordinator) {
      throw new OrchestratorNotFoundError(`Coordinator agent not found: ${params.coordinatorAgentId}`);
    }
    const project = this.orchestrator.store.getProject(params.projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
    }

    const session = await this.ensureActiveSessionForCoordinator({
      projectId: params.projectId,
      coordinatorAgentId: params.coordinatorAgentId,
      ...(params.title ? { title: params.title } : {}),
      ...(params.goal ?? params.fallbackGoal ? { goal: params.goal ?? params.fallbackGoal } : {})
    });
    const expectedStopGen = session.stopGeneration;
    const isStoppedOrAborted = (): boolean =>
      this.closed ||
      Boolean(params.signal?.aborted) ||
      session.status !== 'active' ||
      session.stopGeneration !== expectedStopGen;

    if (isStoppedOrAborted()) {
      throw new OrchestratorValidationError(
        `Swarm "${session.swarmId}" has been stopped; worker "@${params.name}" admission cancelled.`
      );
    }

    if (session.workersByName.has(params.name)) {
      throw new OrchestratorValidationError(
        `Swarm worker "@${params.name}" already exists in swarm "${session.swarmId}". Pick a distinct worker name.`
      );
    }

    const liveMaxWorkers = this.resolveMaxWorkers();
    session.maxWorkers = liveMaxWorkers;
    const activeWorkerCount = Array.from(session.workersByName.values()).filter(
      (w) => w.state !== 'done' && w.state !== 'stopped'
    ).length;
    if (activeWorkerCount >= liveMaxWorkers) {
      throw new OrchestratorValidationError(
        `Swarm worker limit reached (${liveMaxWorkers} active workers max). Retire a finished worker before spawning another.`
      );
    }

    const trimmedRequestedModel = params.modelId?.trim();
    const resolvedEngineType: AgentEngineType =
      params.engineType ??
      (trimmedRequestedModel && isExternalEngineType(trimmedRequestedModel)
        ? trimmedRequestedModel
        : !trimmedRequestedModel
          ? coordinator.engineType
          : 'native');
    if (!isValidAgentEngineType(resolvedEngineType)) {
      throw new OrchestratorValidationError(
        `Unsupported Swarm worker engineType: "${String(resolvedEngineType)}".`
      );
    }
    const resolvedModelId =
      trimmedRequestedModel ||
      (resolvedEngineType !== 'native' && coordinator.engineType !== resolvedEngineType
        ? resolvedEngineType
        : coordinator.modelId);
    let effectiveWorkspaceMode: SwarmWorkspaceMode = 'inherit';
    let worktreePath: string | undefined;
    let worktreeBranch: string | undefined;

    const cleanupProvisionedWorktree = async (): Promise<void> => {
      if (!worktreePath || !this.worktreeManager) {
        return;
      }
      await this.worktreeManager
        .removeWorktree({
          workspaceRoot: project.workspaceRoot,
          worktreePath,
          ...(worktreeBranch ? { branchName: worktreeBranch } : {}),
          force: true,
          deleteBranch: true
        })
        .catch(() => {});
    };

    // P1-12: Never silently fall back from requested isolated worktree mode to shared execution!
    if (params.workspaceMode === 'worktree') {
      if (params.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
        throw new OrchestratorValidationError(
          'Cannot spawn isolated worktree worker in standalone chat (no Git repository). Pass workspaceMode="inherit" explicitly if shared execution is intended.'
        );
      }
      if (!this.worktreeManager) {
        throw new OrchestratorValidationError(
          'Cannot spawn isolated worktree worker: GitWorktreeManager is not configured. Pass workspaceMode="inherit" explicitly if shared execution is intended.'
        );
      }
      try {
        const wt = await this.worktreeManager.createWorktree({
          projectId: params.projectId,
          workspaceRoot: project.workspaceRoot,
          alias: `${session.swarmId.slice(-6)}-${params.name}`
        });
        effectiveWorkspaceMode = 'worktree';
        worktreePath = wt.worktreePath;
        worktreeBranch = wt.branchName;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new OrchestratorValidationError(
          `Failed to provision isolated Git worktree for Swarm worker "@${params.name}": ${detail}. Resolve the repository issue or explicitly specify workspaceMode="inherit".`
        );
      }

      if (isStoppedOrAborted()) {
        await cleanupProvisionedWorktree();
        throw new OrchestratorValidationError(
          `Swarm "${session.swarmId}" stopped during worktree provisioning for "@${params.name}"; partial worktree cleaned up.`
        );
      }
    }

    let workerAgent: AgentInstanceSummary;
    try {
      workerAgent = await this.orchestrator.createAgent({
        projectId: params.projectId,
        displayName: `Swarm · @${params.name}`,
        engineType: resolvedEngineType,
        modelId: resolvedModelId,
        isolationMode: effectiveWorkspaceMode === 'worktree' ? 'git_worktree' : 'shared_tree',
        ...(worktreePath !== undefined ? { worktreePath } : {}),
        ...(worktreeBranch !== undefined ? { worktreeBranch } : {}),
        ...(coordinator.permissionMode !== undefined
          ? { permissionMode: coordinator.permissionMode }
          : {})
      });
    } catch (err) {
      await cleanupProvisionedWorktree();
      throw err;
    }

    if (isStoppedOrAborted() || session.workersByName.has(params.name)) {
      this.orchestrator.store.deleteAgent(workerAgent.agentId);
      await cleanupProvisionedWorktree();
      throw new OrchestratorValidationError(
        `Swarm "${session.swarmId}" stopped before worker "@${params.name}" admission completed; partial worker cleaned up.`
      );
    }

    const worker: SwarmWorkerInternal = {
      agentId: workerAgent.agentId,
      name: params.name,
      roleDirective: params.roleDirective,
      modelId: resolvedModelId,
      state: 'working',
      workspaceMode: effectiveWorkspaceMode,
      tokensUsed: 0,
      turnsCompleted: 0
    };

    session.workersByName.set(worker.name, worker);
    session.workersByAgentId.set(worker.agentId, worker);
    this.sessionByAgentId.set(worker.agentId, session);

    await this.syncCollabGroupMembers(session);

    if (isStoppedOrAborted()) {
      session.workersByName.delete(worker.name);
      session.workersByAgentId.delete(worker.agentId);
      this.sessionByAgentId.delete(worker.agentId);
      this.orchestrator.store.deleteAgent(worker.agentId);
      await cleanupProvisionedWorktree();
      await this.syncCollabGroupMembers(session).catch(() => {});
      throw new OrchestratorValidationError(
        `Swarm "${session.swarmId}" stopped before worker "@${params.name}" dispatch; cleaned up unfinished provisioning.`
      );
    }

    const briefContent = params.brief.startsWith(`@${worker.name}`)
      ? params.brief
      : `@${worker.name} ${params.brief}`;
    const entry = this.appendBoardEntry(session, {
      authorName: 'coordinator',
      authorAgentId: session.coordinatorAgentId,
      content: briefContent,
      mentions: [worker.name]
    });
    worker.lastBoardSeq = entry.seq;

    this.clearWatchdog(session);
    session.watchdogLastNudgedSeq = -1;
    session.updatedAt = this.nowFn();
    this.emitSwarmUpdated(session);

    const assignmentPrompt = [
      `[Swarm Assignment | swarm=${session.swarmId} | role=@${worker.name} | board=#${entry.seq}]`,
      `Role & Ownership: ${worker.roleDirective}`,
      `Assignment:`,
      params.brief,
      '',
      `When finished (or if blocked), call swarm_post_board tagging @coordinator (prefix completed deliverables with "[done]").`
    ].join('\n');

    if (!isStoppedOrAborted()) {
      void this.sessionHost
        .deliverSwarmMessage(session.projectId, worker.agentId, assignmentPrompt)
        .then(async () => {
          if (session.stopGeneration !== expectedStopGen || session.status !== 'active') {
            this.sessionHost.clearAgentInbox(worker.agentId);
            await this.sessionHost
              .abortAgent({ projectId: session.projectId, agentId: worker.agentId })
              .catch(() => {});
          }
        })
        .catch(() => {
          if (session.status === 'active') {
            worker.state = 'error';
            session.updatedAt = this.nowFn();
            this.emitSwarmUpdated(session);
          }
        });
    }

    return {
      swarmId: session.swarmId,
      worker: {
        agentId: worker.agentId,
        name: worker.name,
        roleDirective: worker.roleDirective,
        modelId: worker.modelId,
        state: worker.state,
        workspaceMode: worker.workspaceMode,
        tokensUsed: worker.tokensUsed,
        turnsCompleted: worker.turnsCompleted,
        lastBoardSeq: worker.lastBoardSeq
      },
      boardSeq: entry.seq
    };
  }

  private async postBoard(
    session: SwarmSessionInternal,
    authorAgentId: string,
    content: string,
    explicitMentions?: readonly string[]
  ): Promise<{
    swarmId: string;
    entry: SwarmBoardEntry;
    wokenMembers: string[];
  }> {
    const authorName = this.resolveMemberAlias(session, authorAgentId);
    const resolvedMentions = this.resolveMentionAliases(session, content, explicitMentions);

    const entry = this.appendBoardEntry(session, {
      authorName,
      authorAgentId,
      content,
      mentions: resolvedMentions
    });

    const authorWorker = session.workersByAgentId.get(authorAgentId);
    if (authorWorker) {
      authorWorker.lastBoardSeq = entry.seq;
    }

    this.clearWatchdog(session);
    session.watchdogLastNudgedSeq = -1;
    session.updatedAt = this.nowFn();

    const wokenMembers: string[] = [];
    const wakeupTargets: Array<{ agentId: string; alias: string; sinceSeq: number }> = [];

    const candidates: Array<{ agentId: string; alias: string; eligible: boolean }> = [
      {
        agentId: session.coordinatorAgentId,
        alias: 'coordinator',
        eligible: session.coordinatorAgentId !== authorAgentId
      }
    ];
    for (const worker of session.workersByName.values()) {
      candidates.push({
        agentId: worker.agentId,
        alias: worker.name,
        eligible:
          worker.agentId !== authorAgentId &&
          worker.state !== 'done' &&
          worker.state !== 'stopped'
      });
    }

    for (const candidate of candidates) {
      if (!candidate.eligible) {
        continue;
      }
      const mentioned = this.entryMentionsAlias(entry, candidate.alias);
      const waiter = session.waiters.get(candidate.agentId);
      const waiterMatched =
        waiter !== undefined &&
        entry.seq > waiter.sinceSeq &&
        (!waiter.mentionsOnly || mentioned);

      if (mentioned || waiterMatched) {
        const sinceSeq = waiter?.sinceSeq ?? entry.seq - 1;
        session.waiters.delete(candidate.agentId);
        const worker = session.workersByAgentId.get(candidate.agentId);
        if (worker && worker.state !== 'done') {
          worker.state = 'working';
        }
        wokenMembers.push(candidate.alias);
        wakeupTargets.push({
          agentId: candidate.agentId,
          alias: candidate.alias,
          sinceSeq
        });
      }
    }

    const expectedStopGen = session.stopGeneration;
    this.emitSwarmUpdated(session);

    for (const target of wakeupTargets) {
      if (this.closed || session.status !== 'active' || session.stopGeneration !== expectedStopGen) {
        break;
      }
      const relevantEntries = session.boardMessages.filter((msg) => msg.seq > target.sinceSeq);
      const entriesToDeliver = relevantEntries.length > 0 ? relevantEntries : [entry];
      const wakeupPrompt = [
        `[Swarm Board Update | swarm=${session.swarmId} | latestSeq=#${entry.seq}]`,
        formatBoardEntriesForWakeup(entriesToDeliver)
      ].join('\n\n');

      await this.sessionHost
        .deliverSwarmMessage(session.projectId, target.agentId, wakeupPrompt)
        .catch(() => {});
    }

    return {
      swarmId: session.swarmId,
      entry,
      wokenMembers
    };
  }

  private async retireWorker(
    projectId: string,
    coordinatorAgentId: string,
    rawNameOrId: string,
    summary?: string
  ): Promise<{
    ok: boolean;
    swarmId: string;
    worker: SwarmWorkerStatus;
    swarmStatus: SwarmSessionSnapshot['status'];
  }> {
    const session = this.sessionByCoordinatorId.get(coordinatorAgentId);
    if (!session || session.projectId !== projectId) {
      throw new OrchestratorNotFoundError(
        `No Swarm session owned by coordinator "${coordinatorAgentId}".`
      );
    }

    const cleaned = rawNameOrId.trim().replace(/^@+/, '');
    const worker =
      session.workersByName.get(cleaned.toLowerCase()) ?? session.workersByAgentId.get(cleaned);
    if (!worker) {
      throw new OrchestratorNotFoundError(
        `Swarm worker "${rawNameOrId}" not found in swarm "${session.swarmId}".`
      );
    }

    session.waiters.delete(worker.agentId);
    this.sessionHost.clearAgentInbox(worker.agentId);
    worker.state = 'done';

    await this.sessionHost
      .abortAgent({ projectId: session.projectId, agentId: worker.agentId })
      .catch(() => {});

    if (summary && summary.length > 0) {
      this.appendBoardEntry(session, {
        authorName: 'coordinator',
        authorAgentId: coordinatorAgentId,
        content: `Retired @${worker.name}: ${summary}`,
        mentions: []
      });
    }

    const remainingActive = Array.from(session.workersByName.values()).filter(
      (w) => w.state !== 'done'
    );
    if (remainingActive.length === 0 && session.workersByName.size > 0 && session.status === 'active') {
      session.status = 'completed';
      this.clearWatchdog(session);
      await this.syncCollabGroupMembers(session).catch(() => {});
    }

    session.updatedAt = this.nowFn();
    this.emitSwarmUpdated(session);

    return {
      ok: true,
      swarmId: session.swarmId,
      worker: {
        agentId: worker.agentId,
        name: worker.name,
        roleDirective: worker.roleDirective,
        modelId: worker.modelId,
        state: worker.state,
        workspaceMode: worker.workspaceMode,
        tokensUsed: worker.tokensUsed,
        turnsCompleted: worker.turnsCompleted,
        ...(worker.lastBoardSeq !== undefined ? { lastBoardSeq: worker.lastBoardSeq } : {})
      },
      swarmStatus: session.status
    };
  }

  private appendBoardEntry(
    session: SwarmSessionInternal,
    params: {
      authorName: string;
      authorAgentId: string;
      content: string;
      mentions: string[];
    }
  ): SwarmBoardEntry {
    const now = this.nowFn();
    const seq = session.boardMessages.length + 1;
    const entry: SwarmBoardEntry = {
      seq,
      authorName: params.authorName,
      authorAgentId: params.authorAgentId,
      content: params.content,
      mentions: [...params.mentions],
      timestamp: now
    };
    session.boardMessages.push(entry);

    // Mirror into SQLite board_messages for persistence without firing duplicate orchestrator wakeups.
    try {
      const mentionAgentIds: string[] = [];
      for (const alias of params.mentions) {
        if (alias === 'coordinator') {
          mentionAgentIds.push(session.coordinatorAgentId);
        } else if (alias === 'all') {
          mentionAgentIds.push(session.coordinatorAgentId);
          for (const w of session.workersByName.values()) {
            mentionAgentIds.push(w.agentId);
          }
        } else {
          const w = session.workersByName.get(alias);
          if (w) {
            mentionAgentIds.push(w.agentId);
          }
        }
      }
      const knownAuthor =
        params.authorAgentId === session.coordinatorAgentId ||
        session.workersByAgentId.has(params.authorAgentId)
          ? params.authorAgentId
          : undefined;
      this.orchestrator.store.insertBoardMessage({
        groupId: session.groupId,
        ...(knownAuthor !== undefined ? { authorAgentId: knownAuthor } : {}),
        mentions: [...new Set(mentionAgentIds)],
        content: `[${params.authorName}] ${params.content}`,
        createdAt: now
      });
    } catch {
      // Best-effort SQLite mirroring (never fails in-memory swarm coordination).
    }

    return entry;
  }

  private resolveMemberAlias(session: SwarmSessionInternal, agentId: string): string {
    if (agentId === session.coordinatorAgentId) {
      return 'coordinator';
    }
    return session.workersByAgentId.get(agentId)?.name ?? agentId;
  }

  private resolveMentionAliases(
    session: SwarmSessionInternal,
    content: string,
    explicitMentions?: readonly string[]
  ): string[] {
    const rawTokens = [
      ...(explicitMentions ?? []).map((m) => m.trim().replace(/^@+/, '').toLowerCase()),
      ...extractInlineMentions(content)
    ];
    const resolved: string[] = [];
    const seen = new Set<string>();

    for (const token of rawTokens) {
      if (!token) continue;
      let alias: string | undefined;
      if (token === 'all' || token === 'coordinator') {
        alias = token;
      } else if (token === session.coordinatorAgentId.toLowerCase()) {
        alias = 'coordinator';
      } else if (session.workersByName.has(token)) {
        alias = token;
      } else {
        for (const worker of session.workersByName.values()) {
          if (worker.agentId.toLowerCase() === token) {
            alias = worker.name;
            break;
          }
        }
      }
      if (alias && !seen.has(alias)) {
        seen.add(alias);
        resolved.push(alias);
      }
    }

    return resolved;
  }

  private entryMentionsAlias(entry: SwarmBoardEntry, alias: string): boolean {
    return entry.mentions.includes('all') || entry.mentions.includes(alias);
  }

  private collectAllMemberAgentIds(session: SwarmSessionInternal): string[] {
    return [
      session.coordinatorAgentId,
      ...Array.from(session.workersByName.values(), (w) => w.agentId)
    ];
  }

  private persistSession(
    session: SwarmSessionInternal,
    snapshot: SwarmSessionSnapshot = cloneSnapshot(session)
  ): void {
    try {
      this.orchestrator.store.upsertSwarmSession(snapshot);
    } catch {
      // Best-effort SQLite persistence if project/agent was concurrently deleted.
    }
  }

  private rehydratePersistedSessions(): void {
    let persisted: SwarmSessionSnapshot[];
    try {
      persisted = this.orchestrator.store.listSwarmSessions();
    } catch {
      return;
    }

    for (const snap of persisted) {
      if (!this.orchestrator.store.getProject(snap.projectId)) {
        continue;
      }
      if (!this.orchestrator.store.getAgent(snap.coordinatorAgentId)) {
        continue;
      }

      const wasActive = snap.status === 'active';
      const status: SwarmSessionInternal['status'] = snap.status;
      const workersByName = new Map<string, SwarmWorkerInternal>();
      const workersByAgentId = new Map<string, SwarmWorkerInternal>();
      let workerStateChanged = false;

      for (const w of snap.workers) {
        let reconciledState: SwarmWorkerState = w.state;
        if (wasActive && w.state === 'working') {
          this.interruptedWorkerAgentsOnBoot.add(w.agentId);
          reconciledState = 'waiting';
        }
        if (reconciledState !== w.state) {
          workerStateChanged = true;
        }
        const workerInternal: SwarmWorkerInternal = {
          agentId: w.agentId,
          name: w.name,
          roleDirective: w.roleDirective,
          modelId: w.modelId,
          state: reconciledState,
          workspaceMode: w.workspaceMode,
          tokensUsed: w.tokensUsed,
          turnsCompleted: w.turnsCompleted,
          ...(w.lastBoardSeq !== undefined ? { lastBoardSeq: w.lastBoardSeq } : {})
        };
        workersByName.set(workerInternal.name, workerInternal);
        workersByAgentId.set(workerInternal.agentId, workerInternal);
      }

      const boardMessages: SwarmBoardEntry[] = snap.boardMessages.map((entry) => ({
        seq: entry.seq,
        authorName: entry.authorName,
        authorAgentId: entry.authorAgentId,
        content: entry.content,
        mentions: [...entry.mentions],
        timestamp: entry.timestamp
      }));

      const session: SwarmSessionInternal = {
        swarmId: snap.swarmId,
        groupId: snap.groupId,
        projectId: snap.projectId,
        coordinatorAgentId: snap.coordinatorAgentId,
        title: snap.title,
        goal: snap.goal,
        status,
        stopGeneration: 0,
        stoppedWhileCoordinatorRunning: false,
        maxWorkers: snap.maxWorkers,
        workersByName,
        workersByAgentId,
        boardMessages,
        waiters: new Map(),
        watchdogLastNudgedSeq: boardMessages[boardMessages.length - 1]?.seq ?? -1,
        createdAt: snap.createdAt,
        updatedAt: snap.updatedAt
      };

      this.sessionsBySwarmId.set(session.swarmId, session);
      this.sessionByCoordinatorId.set(session.coordinatorAgentId, session);
      this.sessionByAgentId.set(session.coordinatorAgentId, session);
      for (const worker of workersByAgentId.values()) {
        this.sessionByAgentId.set(worker.agentId, session);
      }

      if (workerStateChanged) {
        this.persistSession(session);
      }
      if (status === 'active') {
        this.maybeScheduleWatchdog(session);
      }
    }
  }

  /**
   * v0.6.0: Automatically resumes interrupted active Swarm sessions after an app update or
   * daemon restart, waking workers that were mid-task or have unread board mentions and waking
   * the coordinator when workers are awaiting review/retirement.
   */
  async autoResumeInterruptedSwarms(
    options?: SwarmAutoResumeOptions
  ): Promise<SwarmAutoResumeResult> {
    const resumedSwarmIds: string[] = [];
    const resumedAgentIds: string[] = [];
    const maxAgeMs = options?.maxAgeMs ?? 30 * 60 * 1000;

    for (const session of this.sessionsBySwarmId.values()) {
      if (this.closed) {
        break;
      }
      if (session.status !== 'active') {
        continue;
      }
      if (this.nowFn() - session.updatedAt > maxAgeMs) {
        continue;
      }

      let resumedAnyInSession = false;
      const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
      const activeWorkers = Array.from(session.workersByName.values()).filter(
        (w) => w.state !== 'done' && w.state !== 'stopped'
      );

      for (const worker of activeWorkers) {
        if (this.sessionHost.isAgentRunning(worker.agentId)) {
          resumedAnyInSession = true;
          continue;
        }
        const workerAgent = this.orchestrator.store.getAgent(worker.agentId);
        if (!workerAgent || (options?.canRunModel && !options.canRunModel(workerAgent))) {
          continue;
        }
        const wasInterrupted = this.interruptedWorkerAgentsOnBoot.has(worker.agentId);
        const hasUnreadMention = session.boardMessages.some(
          (entry) =>
            entry.seq > (worker.lastBoardSeq ?? 0) &&
            entry.authorAgentId !== worker.agentId &&
            this.entryMentionsAlias(entry, worker.name)
        );
        if (!wasInterrupted && worker.turnsCompleted > 0 && !hasUnreadMention) {
          continue;
        }

        worker.state = 'working';
        session.updatedAt = this.nowFn();
        this.emitSwarmUpdated(session);

        const recentEntries = session.boardMessages.slice(-5);
        const resumePrompt = [
          `[Swarm Auto-Resume After App Restart | swarm=${session.swarmId} | role=@${worker.name} | latestSeq=#${latestSeq}]`,
          'Fugue restarted while this Swarm was active. Inspect current workspace/board state and continue your owned assignment without repeating already-completed work.',
          ...(recentEntries.length > 0
            ? ['Recent Swarm board messages:', formatBoardEntriesForWakeup(recentEntries)]
            : [])
        ].join('\n\n');

        await this.sessionHost
          .deliverSwarmMessage(session.projectId, worker.agentId, resumePrompt)
          .then((res) => {
            if (res.launched || res.queued) {
              resumedAnyInSession = true;
              resumedAgentIds.push(worker.agentId);
            }
          })
          .catch(() => {});
      }

      const anyWorkerRunning = activeWorkers.some((w) => this.sessionHost.isAgentRunning(w.agentId));
      if (!anyWorkerRunning && !this.sessionHost.isAgentRunning(session.coordinatorAgentId)) {
        const coordAgent = this.orchestrator.store.getAgent(session.coordinatorAgentId);
        if (coordAgent && (!options?.canRunModel || options.canRunModel(coordAgent))) {
          const recentEntries = session.boardMessages.slice(-6);
          const coordPrompt = [
            `[Swarm Auto-Resume After App Restart | swarm=${session.swarmId} | role=@coordinator | latestSeq=#${latestSeq}]`,
            'Fugue restarted while this Swarm session was active. Review worker status and recent board messages, dispatch follow-ups or retire finished workers with swarm_retire_worker, and complete the synthesis.',
            ...(recentEntries.length > 0
              ? ['Recent Swarm board messages:', formatBoardEntriesForWakeup(recentEntries)]
              : [])
          ].join('\n\n');

          await this.sessionHost
            .deliverSwarmMessage(session.projectId, session.coordinatorAgentId, coordPrompt)
            .then((res) => {
              if (res.launched || res.queued) {
                resumedAnyInSession = true;
                resumedAgentIds.push(session.coordinatorAgentId);
              }
            })
            .catch(() => {});
        }
      }

      if (resumedAnyInSession) {
        resumedSwarmIds.push(session.swarmId);
      }
      this.maybeScheduleWatchdog(session);
    }

    this.interruptedWorkerAgentsOnBoot.clear();
    return { resumedSwarmIds, resumedAgentIds };
  }

  private emitSwarmUpdated(session: SwarmSessionInternal): SwarmSessionSnapshot {
    const snapshot = cloneSnapshot(session);
    this.persistSession(session, snapshot);
    try {
      this.orchestrator.recordEvent({
        projectId: session.projectId,
        agentId: session.coordinatorAgentId,
        groupId: session.groupId,
        runId: session.swarmId,
        timestamp: this.nowFn(),
        payload: {
          type: 'swarm.updated',
          swarm: snapshot
        }
      });
    } catch {
      // Best-effort event broadcast if project/agent was concurrently deleted.
    }
    return snapshot;
  }

  private clearWatchdog(session: SwarmSessionInternal): void {
    if (session.watchdogTimer) {
      clearTimeout(session.watchdogTimer);
      session.watchdogTimer = undefined;
    }
  }

  private maybeScheduleWatchdog(session: SwarmSessionInternal): void {
    if (this.closed || this.stallTimeoutMs <= 0 || session.status !== 'active') {
      this.clearWatchdog(session);
      return;
    }

    const activeWorkers = Array.from(session.workersByName.values()).filter(
      (w) => w.state !== 'done' && w.state !== 'stopped'
    );
    if (activeWorkers.length === 0) {
      this.clearWatchdog(session);
      return;
    }

    const memberIds = this.collectAllMemberAgentIds(session);
    const anyRunning = memberIds.some((id) => this.sessionHost.isAgentRunning(id));
    if (anyRunning) {
      this.clearWatchdog(session);
      return;
    }

    const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
    if (session.watchdogLastNudgedSeq === latestSeq) {
      return;
    }

    this.clearWatchdog(session);
    session.watchdogTimer = setTimeout(() => {
      session.watchdogTimer = undefined;
      void this.fireWatchdogCheck(session);
    }, this.stallTimeoutMs);
    session.watchdogTimer.unref?.();
  }

  private async fireWatchdogCheck(session: SwarmSessionInternal): Promise<void> {
    if (this.closed || session.status !== 'active') {
      return;
    }
    const activeWorkers = Array.from(session.workersByName.values()).filter(
      (w) => w.state !== 'done' && w.state !== 'stopped'
    );
    if (activeWorkers.length === 0) {
      return;
    }

    const memberIds = this.collectAllMemberAgentIds(session);
    if (memberIds.some((id) => this.sessionHost.isAgentRunning(id))) {
      return;
    }
    if (this.sessionHost.hasPendingHumanInteraction?.(memberIds)) {
      this.maybeScheduleWatchdog(session);
      return;
    }

    const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
    if (session.watchdogLastNudgedSeq === latestSeq) {
      return;
    }

    const summaryLines = activeWorkers.map(
      (w) => `- @${w.name} (${w.modelId}): state=${w.state}, turns=${w.turnsCompleted}`
    );
    const entry = this.appendBoardEntry(session, {
      authorName: 'watchdog',
      authorAgentId: 'system:swarm_watchdog',
      content: [
        `@coordinator [Swarm Watchdog] All swarm members are idle while ${activeWorkers.length} worker(s) remain active:`,
        ...summaryLines,
        'Review worker progress, post follow-up instructions, or retire finished workers with swarm_retire_worker.'
      ].join('\n'),
      mentions: ['coordinator']
    });

    session.watchdogLastNudgedSeq = entry.seq;
    session.waiters.delete(session.coordinatorAgentId);
    session.updatedAt = this.nowFn();
    this.emitSwarmUpdated(session);

    const expectedStopGen = session.stopGeneration;
    if (this.closed || session.status !== 'active') {
      return;
    }
    const wakeupPrompt = [
      `[Swarm Watchdog Wakeup | swarm=${session.swarmId} | board=#${entry.seq}]`,
      entry.content
    ].join('\n\n');

    if (session.stopGeneration === expectedStopGen && session.status === 'active') {
      await this.sessionHost
        .deliverSwarmMessage(session.projectId, session.coordinatorAgentId, wakeupPrompt)
        .catch(() => {});
    }
  }
}
