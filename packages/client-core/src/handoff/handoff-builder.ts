import type {
  AgentEngineType,
  AnchoredStateCard,
  CanonicalMessage,
  CrossEngineContextHandoff
} from '@fugue/protocol';
import {
  computeHandoffTokenBudget,
  estimateHandoffTokens,
  truncateToTokenBudget,
  type HandoffTokenBudget
} from './budget-helpers.js';
import { scrubPersonalPathsInText, truncateCharsSafe } from './path-normalizer.js';
import { formatStateCardMarkdown, normalizeAnchoredStateCard } from './state-card-serializer.js';

export {
  computeHandoffTokenBudget,
  estimateHandoffTokens,
  truncateToTokenBudget,
  type HandoffTokenBudget
};

export interface FullProjectionHandoffParams {
  messages: readonly CanonicalMessage[];
  targetEngine: AgentEngineType;
  fromEngine?: AgentEngineType;
  stateCard?: AnchoredStateCard;
  workspaceRoot?: string;
  effectiveContextTokens?: number;
  memoryMcpMounted?: boolean;
  maxRecentTurns?: number;
}

export interface DeltaCatchupHandoffParams {
  messages: readonly CanonicalMessage[];
  targetEngine: AgentEngineType;
  lastSyncedTurn: number;
  fromEngine?: AgentEngineType;
  stateCard?: AnchoredStateCard;
  workspaceRoot?: string;
  effectiveContextTokens?: number;
  memoryMcpMounted?: boolean;
}

function isInternalSystemPromptMessage(msg: CanonicalMessage): boolean {
  if (msg.role !== 'user') {
    return false;
  }
  for (const block of msg.blocks) {
    if (
      block.type === 'text' &&
      (block.text.startsWith('[Session compacted into Tier-2') ||
        block.text.startsWith('[System auto-resume after app restart]'))
    ) {
      return true;
    }
  }
  return false;
}

function summarizeMessageForProjection(
  msg: CanonicalMessage,
  perMessageTokenCap: number,
  workspaceRoot?: string
): string {
  const parts: string[] = [];
  for (const block of msg.blocks) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      parts.push(
        truncateToTokenBudget(
          scrubPersonalPathsInText(block.text.trim(), workspaceRoot),
          perMessageTokenCap
        )
      );
    } else if (block.type === 'tool_call') {
      const targetArg =
        typeof block.args['path'] === 'string'
          ? block.args['path']
          : typeof block.args['filePath'] === 'string'
            ? block.args['filePath']
            : typeof block.args['command'] === 'string'
              ? block.args['command']
              : undefined;
      const targetHint = targetArg
        ? `(${truncateCharsSafe(scrubPersonalPathsInText(targetArg, workspaceRoot), 80)})`
        : '';
      parts.push(`[tool_call ${block.toolName}${targetHint}]`);
    } else if (block.type === 'tool_result') {
      const status = block.isError ? 'error' : 'ok';
      const cleaned = scrubPersonalPathsInText(block.content.trim(), workspaceRoot);
      parts.push(`[tool_result ${block.toolName} (${status}): ${truncateToTokenBudget(cleaned, 60)}]`);
    } else if (block.type === 'image') {
      parts.push(`[image: ${block.fileName ?? block.mimeType}]`);
    }
  }
  return parts.join('\n').trim();
}

interface TurnRenderGroup {
  turnIndex: number;
  rendered: string;
  tokens: number;
}

function groupMessagesByTurn(
  messages: readonly CanonicalMessage[],
  perMessageTokenCap: number,
  workspaceRoot?: string
): TurnRenderGroup[] {
  const groups: TurnRenderGroup[] = [];
  const byTurn = new Map<number, string[]>();
  const turnOrder: number[] = [];

  for (const msg of messages) {
    if (msg.blocks.length === 0 || isInternalSystemPromptMessage(msg)) {
      continue;
    }
    if (msg.role !== 'user' && msg.role !== 'assistant' && msg.role !== 'tool') {
      continue;
    }
    const body = summarizeMessageForProjection(msg, perMessageTokenCap, workspaceRoot);
    if (!body) {
      continue;
    }
    const engineTag =
      msg.role === 'assistant' && msg.originEngineType ? `, ${msg.originEngineType}` : '';
    const roleLabel =
      msg.role === 'user' ? 'User' : msg.role === 'assistant' ? 'Assistant' : 'Tool';
    const line = `**${roleLabel} (turn ${msg.turnIndex}${engineTag})**: ${body}`;

    let bucket = byTurn.get(msg.turnIndex);
    if (!bucket) {
      bucket = [];
      byTurn.set(msg.turnIndex, bucket);
      turnOrder.push(msg.turnIndex);
    }
    bucket.push(line);
  }

  for (const turnIndex of turnOrder) {
    const lines = byTurn.get(turnIndex);
    if (lines && lines.length > 0) {
      const rendered = lines.join('\n');
      groups.push({ turnIndex, rendered, tokens: estimateHandoffTokens(rendered) });
    }
  }
  return groups;
}

function fitRecentTurnGroups(
  groups: readonly TurnRenderGroup[],
  maxTurns: number,
  maxTokens: number
): TurnRenderGroup[] {
  if (groups.length === 0) {
    return [];
  }
  const bounded = groups.slice(-Math.max(1, maxTurns));
  const selected: TurnRenderGroup[] = [];
  let usedTokens = 0;

  for (let i = bounded.length - 1; i >= 0; i -= 1) {
    const group = bounded[i]!;
    const cost = group.tokens + 2;
    if (selected.length > 0 && usedTokens + cost > maxTokens) {
      break;
    }
    if (selected.length === 0 && group.tokens > maxTokens) {
      const trimmed = truncateToTokenBudget(group.rendered, Math.max(48, maxTokens));
      selected.push({
        turnIndex: group.turnIndex,
        rendered: trimmed,
        tokens: estimateHandoffTokens(trimmed)
      });
      break;
    }
    selected.push(group);
    usedTokens += cost;
  }

  selected.reverse();
  return selected;
}

/**
 * Builds a `full_projection` cross-engine handoff (normalized Tier-0/1 StateCard +
 * token-budget-fitted recent turns) for cold starts or stateless transports.
 */
export function buildFullProjectionHandoff(
  params: FullProjectionHandoffParams
): CrossEngineContextHandoff {
  const budget = computeHandoffTokenBudget(params.effectiveContextTokens);
  const rawMaxTurns =
    typeof params.maxRecentTurns === 'number' && Number.isFinite(params.maxRecentTurns)
      ? params.maxRecentTurns
      : budget.maxRecentTurns;
  const maxTurns = Math.max(1, Math.floor(rawMaxTurns));
  const normalizedCard =
    params.stateCard !== undefined
      ? normalizeAnchoredStateCard(params.stateCard, { workspaceRoot: params.workspaceRoot })
      : undefined;

  const perMessageTokenCap = Math.min(
    360,
    Math.max(80, Math.floor(budget.recentTurnsTokens / maxTurns))
  );
  const allGroups = groupMessagesByTurn(params.messages, perMessageTokenCap, params.workspaceRoot);
  const fittedGroups = fitRecentTurnGroups(allGroups, maxTurns, budget.recentTurnsTokens);

  if (fittedGroups.length === 0 && normalizedCard === undefined) {
    return {
      ...(params.fromEngine !== undefined ? { fromEngine: params.fromEngine } : {}),
      toEngine: params.targetEngine,
      handoffMode: 'full_projection',
      summaryMarkdown: '',
      recentTurnCount: 0,
      estimatedTokens: 0,
      ...(params.memoryMcpMounted !== undefined ? { memoryMcpMounted: params.memoryMcpMounted } : {})
    };
  }

  const sections: string[] = [
    `[Fugue Cross-Engine Context Handoff | mode=full_projection | ${params.fromEngine ?? 'previous'} -> ${params.targetEngine}]`,
    'Continue seamlessly from the shared session context below without repeating completed work.'
  ];
  if (params.memoryMcpMounted) {
    sections.push(
      'Full session history, archived tool outputs, and plan snapshots are queryable on demand via the `fugue-session-memory` MCP tools.'
    );
  }
  if (normalizedCard !== undefined) {
    const rawCardMd = formatStateCardMarkdown(normalizedCard, { maxChars: budget.stateCardChars });
    const cardMd = truncateToTokenBudget(rawCardMd, budget.stateCardTokens, '\n... [truncated]');
    if (cardMd.length > 0) {
      sections.push(cardMd);
    }
  }
  if (fittedGroups.length > 0) {
    sections.push(
      ['### Recent Conversation Turns', ...fittedGroups.map((g) => g.rendered)].join('\n\n')
    );
  }

  let markdown = sections.join('\n\n');
  if (estimateHandoffTokens(markdown) > budget.totalTokens) {
    markdown = truncateToTokenBudget(markdown, budget.totalTokens, '\n... [handoff truncated]');
  }

  const fromTurn = fittedGroups[0]?.turnIndex;
  const toTurn = fittedGroups[fittedGroups.length - 1]?.turnIndex;

  return {
    ...(params.fromEngine !== undefined ? { fromEngine: params.fromEngine } : {}),
    toEngine: params.targetEngine,
    handoffMode: 'full_projection',
    summaryMarkdown: markdown,
    recentTurnCount: fittedGroups.length,
    ...(fromTurn !== undefined ? { fromTurn } : {}),
    ...(toTurn !== undefined ? { toTurn } : {}),
    estimatedTokens: estimateHandoffTokens(markdown),
    ...(params.memoryMcpMounted !== undefined ? { memoryMcpMounted: params.memoryMcpMounted } : {}),
    ...(normalizedCard !== undefined
      ? { stateCardRevision: normalizedCard.compactionGeneration }
      : {})
  };
}

/**
 * Builds an incremental `delta_catchup` handoff containing ONLY turns strictly in
 * `(lastSyncedTurn, latestTurn]` for resuming a warm/loaded ACP session.
 * Returns `reuse_warm` with empty markdown when the target engine is already up to date.
 */
export function buildDeltaCatchupHandoff(
  params: DeltaCatchupHandoffParams
): CrossEngineContextHandoff {
  const lastSyncedTurn =
    typeof params.lastSyncedTurn === 'number' && Number.isFinite(params.lastSyncedTurn)
      ? Math.max(0, Math.floor(params.lastSyncedTurn))
      : 0;
  const deltaMessages = params.messages.filter((msg) => msg.turnIndex > lastSyncedTurn);
  const budget = computeHandoffTokenBudget(params.effectiveContextTokens);
  const perMessageTokenCap = Math.min(360, Math.max(80, Math.floor(budget.recentTurnsTokens / 4)));
  const deltaGroups = groupMessagesByTurn(deltaMessages, perMessageTokenCap, params.workspaceRoot);

  if (deltaGroups.length === 0) {
    return {
      ...(params.fromEngine !== undefined ? { fromEngine: params.fromEngine } : {}),
      toEngine: params.targetEngine,
      handoffMode: 'reuse_warm',
      summaryMarkdown: '',
      recentTurnCount: 0,
      fromTurn: lastSyncedTurn,
      toTurn: lastSyncedTurn,
      estimatedTokens: 0,
      ...(params.memoryMcpMounted !== undefined ? { memoryMcpMounted: params.memoryMcpMounted } : {}),
      ...(params.stateCard !== undefined
        ? { stateCardRevision: params.stateCard.compactionGeneration }
        : {})
    };
  }

  const fitted = fitRecentTurnGroups(deltaGroups, budget.maxRecentTurns, budget.recentTurnsTokens);
  const fromTurn = fitted[0]!.turnIndex;
  const toTurn = fitted[fitted.length - 1]!.turnIndex;
  const normalizedCard =
    params.stateCard !== undefined
      ? normalizeAnchoredStateCard(params.stateCard, { workspaceRoot: params.workspaceRoot })
      : undefined;

  const sections: string[] = [
    `[Fugue Cross-Engine Delta Catch-Up | mode=delta_catchup | turns ${fromTurn}..${toTurn} | ${params.fromEngine ?? 'other'} -> ${params.targetEngine}]`,
    `While this engine was paused after turn ${lastSyncedTurn}, the following turn(s) occurred in the shared conversation:`
  ];
  if (params.memoryMcpMounted) {
    sections.push(
      'Full session history, archived tool outputs, and plan snapshots are queryable on demand via the `fugue-session-memory` MCP tools.'
    );
  }
  if (normalizedCard && normalizedCard.slot3_modifiedFilesLedger.length > 0) {
    const recentFiles = normalizedCard.slot3_modifiedFilesLedger
      .slice(-6)
      .map((f) => f.path)
      .join(', ');
    sections.push(`Modified files ledger: ${recentFiles}`);
  }
  sections.push(fitted.map((g) => g.rendered).join('\n\n'));

  let markdown = sections.join('\n\n');
  if (estimateHandoffTokens(markdown) > budget.totalTokens) {
    markdown = truncateToTokenBudget(markdown, budget.totalTokens, '\n... [delta truncated]');
  }

  return {
    ...(params.fromEngine !== undefined ? { fromEngine: params.fromEngine } : {}),
    toEngine: params.targetEngine,
    handoffMode: 'delta_catchup',
    summaryMarkdown: markdown,
    recentTurnCount: fitted.length,
    fromTurn,
    toTurn,
    estimatedTokens: estimateHandoffTokens(markdown),
    ...(params.memoryMcpMounted !== undefined ? { memoryMcpMounted: params.memoryMcpMounted } : {}),
    ...(normalizedCard !== undefined
      ? { stateCardRevision: normalizedCard.compactionGeneration }
      : {})
  };
}

/**
 * Prepends a non-empty `CrossEngineContextHandoff` to the active user prompt.
 */
export function formatCrossEngineHandoffPrompt(
  prompt: string,
  handoff?: CrossEngineContextHandoff
): string {
  const summary = handoff?.summaryMarkdown?.trim() ?? '';
  if (!summary || handoff?.handoffMode === 'reuse_warm') {
    return prompt;
  }
  return `${summary}\n\n---\n\n### Current User Instruction\n${prompt}`;
}
