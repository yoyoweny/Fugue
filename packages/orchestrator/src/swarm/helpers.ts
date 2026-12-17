import type {
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerStatus,
  ToolExecutionResult
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { SwarmSessionInternal } from './types.js';

const INLINE_MENTION_REGEX = /(?:^|[\s(（【,，;；:：])@([A-Za-z0-9_.-]+)/g;
const WORKER_NAME_REGEX = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const RESERVED_WORKER_NAMES = new Set(['all', 'coordinator', 'system', 'watchdog', 'user']);

export function normalizeWorkerName(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  if (!WORKER_NAME_REGEX.test(cleaned) || RESERVED_WORKER_NAMES.has(cleaned)) {
    throw new OrchestratorValidationError(
      `Invalid swarm worker name "${raw}". Use 1-24 lowercase letters, digits, "-" or "_", starting with a letter/digit (cannot be "all", "coordinator", "system", "watchdog", or "user").`
    );
  }
  return cleaned;
}

export function readOptionalString(
  args: Record<string, unknown>,
  key: string
): string | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new TypeError(`Argument "${key}" must be a string.`);
  }
  return val;
}

export function readRequiredString(args: Record<string, unknown>, key: string): string {
  const val = readOptionalString(args, key);
  if (!val || val.trim().length === 0) {
    throw new TypeError(`Argument "${key}" must be a non-empty string.`);
  }
  return val.trim();
}

export function readOptionalStringArray(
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

export function readOptionalInt(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'number' || !Number.isInteger(val)) {
    throw new TypeError(`Argument "${key}" must be an integer.`);
  }
  return val;
}

export function extractInlineMentions(content: string): string[] {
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

export function formatToolError(err: unknown): ToolExecutionResult {
  if (err instanceof Error) {
    return { ok: false, output: `${err.name}: ${err.message}` };
  }
  return { ok: false, output: `Error: ${String(err)}` };
}

export function cloneSnapshot(session: SwarmSessionInternal): SwarmSessionSnapshot {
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

export function formatBoardEntriesForWakeup(entries: readonly SwarmBoardEntry[]): string {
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

export function resolveMemberAlias(session: SwarmSessionInternal, agentId: string): string {
  if (agentId === session.coordinatorAgentId) {
    return 'coordinator';
  }
  return session.workersByAgentId.get(agentId)?.name ?? agentId;
}

export function resolveMentionAliases(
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

export function entryMentionsAlias(entry: SwarmBoardEntry, alias: string): boolean {
  return entry.mentions.includes('all') || entry.mentions.includes(alias);
}

export function collectAllMemberAgentIds(session: SwarmSessionInternal): string[] {
  return [
    session.coordinatorAgentId,
    ...Array.from(session.workersByName.values(), (w) => w.agentId)
  ];
}

export function buildSwarmSystemPromptAddendum(params: {
  session: SwarmSessionInternal | undefined;
  projectId: string;
  agentId: string;
  swarmMode: boolean;
  maxWorkers: number;
}): string | undefined {
  const { session, projectId, agentId, swarmMode, maxWorkers } = params;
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

  return [
    `## Native Swarm Coordinator`,
    `You are @coordinator with tools: swarm_spawn_worker, swarm_post_board, swarm_read_board, swarm_wait_board, swarm_status, swarm_retire_worker.`,
    `On-demand spawning: spawn only the exact specialists genuinely needed (1, 2, 3… up to ${maxWorkers} concurrent — never spawn extra workers just to fill capacity).`,
    `Cold-start clean briefs: each worker starts fresh with zero parent chat history. Give each worker a tight self-contained brief, clear done criteria, disjoint file/domain ownership (use workspaceMode="worktree" for parallel code edits), and an appropriate modelId when cross-model strengths help.`,
    `Concise board discipline: keep board posts short and cite earlier posts by #seq (never paste large files or raw logs). After dispatching workers, call swarm_wait_board({ sinceSeq }) and end your turn to sleep at zero token cost until @coordinator is woken; retire finished workers and deliver the verified synthesis.`
  ].join('\n');
}
