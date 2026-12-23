import { scrubPersonalPathsInText } from '@fugue/client-core';
import type {
  AgentInstanceSummary,
  CanonicalMessage,
  ContentBlock,
  EventEnvelope,
  PeerHandoffMetadata,
  ToolExecutionResult
} from '@fugue/protocol';
import {
  MAX_PEER_HANDOFF_SUMMARY_CHARS,
  MAX_PEER_PREVIEW_CHARS,
  MAX_PEER_TOTAL_CHARS,
  MAX_PEER_TURN_CHARS
} from './types.js';

export interface ReadablePeerTurn {
  role: 'user' | 'assistant';
  turnIndex: number;
  text: string;
  createdAt: number;
}

export interface CollectReadablePeerTurnsResult {
  totalMessages: number;
  messages: ReadablePeerTurn[];
  skippedToolOnlyTurns: number;
}

export function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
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

export function readOptionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'boolean') {
    throw new TypeError(`Argument "${key}" must be a boolean.`);
  }
  return val;
}

export function truncateText(raw: string, maxChars: number): string {
  const trimmed = raw.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  let end = Math.max(0, maxChars - 1);
  if (end > 0) {
    const code = trimmed.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return `${trimmed.slice(0, end)}…`;
}

export function summarizeMessageText(
  msg: CanonicalMessage,
  options?: { includeToolCallFallback?: boolean }
): string {
  const textParts: string[] = [];
  const imageLabels: string[] = [];
  const toolNames: string[] = [];
  for (const block of msg.blocks as readonly ContentBlock[]) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      textParts.push(block.text.trim());
    } else if (block.type === 'image') {
      imageLabels.push(`[Image: ${block.fileName ?? block.mimeType}]`);
    } else if (block.type === 'tool_call') {
      toolNames.push(block.toolName);
    }
  }
  if (textParts.length > 0) {
    return textParts.join('\n');
  }
  if (imageLabels.length > 0) {
    return imageLabels.join(', ');
  }
  if (options?.includeToolCallFallback === true && toolNames.length > 0) {
    return `[Called tools: ${toolNames.join(', ')}]`;
  }
  return '';
}

/**
 * Extracts readable user/assistant dialogue turns from a peer session while excluding
 * intermediate tool-call-only assistant steps (so long tool chains never evict the user
 * prompt or final report). Falls back to tool-call summaries only if zero text/image turns
 * exist in the entire session. Enforces per-turn and total character budgets from newest
 * turn backward so the latest final report stays full-length.
 */
export function collectReadablePeerTurns(params: {
  messages: readonly CanonicalMessage[];
  limit: number;
  workspaceRoot?: string;
  maxCharsPerTurn?: number;
  totalBudgetChars?: number;
}): CollectReadablePeerTurnsResult {
  const { messages, workspaceRoot } = params;
  const safeLimit = Math.max(1, params.limit);
  const perTurnCap = Math.max(200, params.maxCharsPerTurn ?? MAX_PEER_TURN_CHARS);
  const totalBudget = Math.max(perTurnCap, params.totalBudgetChars ?? MAX_PEER_TOTAL_CHARS);

  const textTurns: ReadablePeerTurn[] = [];
  const toolOnlyTurns: ReadablePeerTurn[] = [];
  let skippedToolOnlyTurns = 0;

  for (const msg of messages) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    const text = summarizeMessageText(msg);
    if (text.length > 0) {
      const clean = workspaceRoot ? scrubPersonalPathsInText(text, workspaceRoot) : text;
      textTurns.push({
        role: msg.role,
        turnIndex: msg.turnIndex,
        text: clean,
        createdAt: msg.createdAt
      });
      continue;
    }
    const toolFallback = summarizeMessageText(msg, { includeToolCallFallback: true });
    if (toolFallback.length > 0) {
      skippedToolOnlyTurns += 1;
      const clean = workspaceRoot ? scrubPersonalPathsInText(toolFallback, workspaceRoot) : toolFallback;
      toolOnlyTurns.push({
        role: msg.role,
        turnIndex: msg.turnIndex,
        text: clean,
        createdAt: msg.createdAt
      });
    }
  }

  const usingToolFallback = textTurns.length === 0 && toolOnlyTurns.length > 0;
  const sourceTurns = usingToolFallback ? toolOnlyTurns : textTurns;
  const recentRaw = sourceTurns.slice(-safeLimit);
  if (recentRaw.length === 0) {
    return {
      totalMessages: 0,
      messages: [],
      skippedToolOnlyTurns: usingToolFallback ? 0 : skippedToolOnlyTurns
    };
  }

  const perTurnCapped = recentRaw.map((turn) => ({
    ...turn,
    text: truncateText(turn.text, perTurnCap)
  }));

  const totalChars = perTurnCapped.reduce((acc, turn) => acc + turn.text.length, 0);
  if (totalChars <= totalBudget) {
    return {
      totalMessages: sourceTurns.length,
      messages: perTurnCapped,
      skippedToolOnlyTurns: usingToolFallback ? 0 : skippedToolOnlyTurns
    };
  }

  const olderCount = perTurnCapped.length - 1;
  const minOlderFloor =
    olderCount <= 0 ? 0 : Math.min(400, Math.floor((totalBudget * 0.35) / olderCount));
  const allocations = perTurnCapped.map((turn, idx) =>
    idx < olderCount ? Math.min(turn.text.length, minOlderFloor) : 0
  );
  let remaining = Math.max(0, totalBudget - allocations.reduce((acc, n) => acc + n, 0));

  for (let i = perTurnCapped.length - 1; i >= 0 && remaining > 0; i -= 1) {
    const turn = perTurnCapped[i]!;
    const current = allocations[i]!;
    const needed = turn.text.length - current;
    if (needed > 0) {
      const grant = Math.min(needed, remaining);
      allocations[i] = current + grant;
      remaining -= grant;
    }
  }

  return {
    totalMessages: sourceTurns.length,
    messages: perTurnCapped.map((turn, idx) => ({
      ...turn,
      text: truncateText(turn.text, allocations[idx]!)
    })),
    skippedToolOnlyTurns: usingToolFallback ? 0 : skippedToolOnlyTurns
  };
}

/**
 * Extracts a concise single-line preview from the latest real dialogue turn in a peer
 * session, skipping intermediate tool-call-only assistant messages unless no text/image
 * turns exist anywhere in the conversation.
 */
export function extractLatestPeerPreview(params: {
  messages: readonly CanonicalMessage[];
  workspaceRoot?: string;
  maxChars?: number;
}): string {
  const { messages, workspaceRoot, maxChars = MAX_PEER_PREVIEW_CHARS } = params;
  const formatSummary = (summary: string): string => {
    const collapsed = summary.replace(/\s+/g, ' ');
    const scrubbed = workspaceRoot ? scrubPersonalPathsInText(collapsed, workspaceRoot) : collapsed;
    return truncateText(scrubbed, maxChars);
  };

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const candidate = messages[i];
    if (!candidate || (candidate.role !== 'user' && candidate.role !== 'assistant')) {
      continue;
    }
    const summary = summarizeMessageText(candidate);
    if (summary.length > 0) {
      return formatSummary(summary);
    }
  }

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const candidate = messages[i];
    if (!candidate || (candidate.role !== 'user' && candidate.role !== 'assistant')) {
      continue;
    }
    const fallback = summarizeMessageText(candidate, { includeToolCallFallback: true });
    if (fallback.length > 0) {
      return formatSummary(fallback);
    }
  }

  return '';
}

export function formatPeerToolError(err: unknown): ToolExecutionResult {
  if (err instanceof Error) {
    return { ok: false, output: `${err.name}: ${err.message}` };
  }
  return { ok: false, output: `Error: ${String(err)}` };
}

export function extractNativePeerHandoffFromEvent(
  payload: EventEnvelope['payload'],
  getAgent: (agentId: string) => AgentInstanceSummary | undefined
): PeerHandoffMetadata | undefined {
  const isPeerTool = (name: string): boolean =>
    name === 'send_peer_message' || name === 'read_peer_context';

  if (payload.type === 'tool.started' && isPeerTool(payload.toolName)) {
    const targetId =
      typeof payload.args['targetAgentId'] === 'string' ? payload.args['targetAgentId'].trim() : '';
    const target = targetId ? getAgent(targetId) : undefined;
    if (!target) return undefined;
    const rawMsg = typeof payload.args['message'] === 'string' ? payload.args['message'].trim() : '';
    return {
      direction: 'outgoing',
      peerAgentId: target.agentId,
      peerDisplayName: target.displayName,
      peerEngineType: target.engineType,
      status: 'pending',
      ...(rawMsg.length > 0 ? { summary: truncateText(rawMsg, 240) } : {})
    };
  }
  if (payload.type === 'tool.finished' && isPeerTool(payload.toolName)) {
    try {
      const parsed = JSON.parse(payload.outputPreview) as {
        targetAgentId?: string;
        targetName?: string;
        displayName?: string;
        delivered?: boolean;
        async?: boolean;
        status?: string;
        reply?: string;
        note?: string;
        runId?: string;
        totalMessages?: number;
      };
      const target = parsed.targetAgentId ? getAgent(parsed.targetAgentId) : undefined;
      if (!target) return undefined;
      if (payload.toolName === 'read_peer_context') {
        return {
          direction: 'outgoing',
          peerAgentId: target.agentId,
          peerDisplayName: parsed.displayName ?? target.displayName,
          peerEngineType: target.engineType,
          status: payload.ok ? 'replied' : 'failed',
          ...(typeof parsed.totalMessages === 'number'
            ? { summary: `Read ${parsed.totalMessages} turn(s)` }
            : {})
        };
      }
      const failed =
        !payload.ok ||
        parsed.delivered === false ||
        parsed.status === 'failed' ||
        parsed.status === 'aborted' ||
        parsed.status === 'timeout';
      const pending = !failed && (parsed.async === true || parsed.status === 'still_running');
      const summary = (parsed.reply ?? parsed.note)?.trim()?.slice(0, MAX_PEER_HANDOFF_SUMMARY_CHARS);
      return {
        direction: 'outgoing',
        peerAgentId: target.agentId,
        peerDisplayName: parsed.targetName ?? target.displayName,
        peerEngineType: target.engineType,
        status: failed ? 'failed' : pending ? 'pending' : 'replied',
        ...(summary ? { summary } : {}),
        ...(parsed.runId ? { targetRunId: parsed.runId } : {})
      };
    } catch {
      return undefined;
    }
  }
  return undefined;
}
