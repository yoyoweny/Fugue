import type {
  AgentEngineType,
  AnchoredStateCard,
  CanonicalMessage,
  CrossEngineContextHandoff
} from '@fugue/protocol';
import { scrubPersonalPathsInText } from './path-normalizer.js';
import { formatStateCardMarkdown, normalizeAnchoredStateCard } from './state-card-serializer.js';

const DEFAULT_EFFECTIVE_CONTEXT_TOKENS = 128_000;
const MIN_HANDOFF_TOKENS = 1_200;
const MAX_HANDOFF_TOKENS = 16_000;
const HANDOFF_CONTEXT_RATIO = 0.08;
const STATE_CARD_BUDGET_RATIO = 0.3;
const MIN_STATE_CARD_TOKENS = 400;
const MAX_STATE_CARD_TOKENS = 4_096;

export interface HandoffTokenBudget {
  effectiveContextTokens: number;
  totalTokens: number;
  stateCardTokens: number;
  recentTurnsTokens: number;
  totalChars: number;
  stateCardChars: number;
  recentTurnsChars: number;
  maxRecentTurns: number;
}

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

/**
 * Bilingual conservative token estimator (ASCII ~4 chars/token, CJK/non-ASCII ~1.4 chars/token).
 */
export function estimateHandoffTokens(text: string): number {
  if (!text) {
    return 0;
  }
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    units += text.charCodeAt(i) <= 0x7f ? 0.25 : 0.7;
  }
  return Math.max(1, Math.ceil(units));
}

/**
 * Computes a dynamic cross-engine handoff budget scaled to the target engine's
 * effective context window so small windows stay compact while large windows
 * retain richer recent continuity.
 */
export function computeHandoffTokenBudget(effectiveContextTokens?: number): HandoffTokenBudget {
  const effective =
    typeof effectiveContextTokens === 'number' &&
    Number.isFinite(effectiveContextTokens) &&
    effectiveContextTokens > 0
      ? Math.floor(effectiveContextTokens)
      : DEFAULT_EFFECTIVE_CONTEXT_TOKENS;

  const scaledTotal = Math.round(effective * HANDOFF_CONTEXT_RATIO);
  const totalTokens = Math.min(MAX_HANDOFF_TOKENS, Math.max(MIN_HANDOFF_TOKENS, scaledTotal));
  const stateCardTokens = Math.min(
    MAX_STATE_CARD_TOKENS,
    Math.max(MIN_STATE_CARD_TOKENS, Math.round(totalTokens * STATE_CARD_BUDGET_RATIO))
  );
  const recentTurnsTokens = Math.max(400, totalTokens - stateCardTokens);
  const maxRecentTurns =
    effective <= 32_768 ? 4 : effective <= 65_536 ? 8 : effective <= 131_072 ? 12 : 16;

  return {
    effectiveContextTokens: effective,
    totalTokens,
    stateCardTokens,
    recentTurnsTokens,
    totalChars: totalTokens * 4,
    stateCardChars: stateCardTokens * 4,
    recentTurnsChars: recentTurnsTokens * 4,
    maxRecentTurns
  };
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

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(24, maxChars - 3)).trimEnd()}...`;
}

function summarizeMessageForProjection(
  msg: CanonicalMessage,
  perMessageCharCap: number,
  workspaceRoot?: string
): string {
  const parts: string[] = [];
  for (const block of msg.blocks) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      parts.push(
        truncateText(scrubPersonalPathsInText(block.text.trim(), workspaceRoot), perMessageCharCap)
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
        ? `(${truncateText(scrubPersonalPathsInText(targetArg, workspaceRoot), 80)})`
        : '';
      parts.push(`[tool_call ${block.toolName}${targetHint}]`);
    } else if (block.type === 'tool_result') {
      const status = block.isError ? 'error' : 'ok';
      const cleaned = scrubPersonalPathsInText(block.content.trim(), workspaceRoot);
      parts.push(`[tool_result ${block.toolName} (${status}): ${truncateText(cleaned, 220)}]`);
    } else if (block.type === 'image') {
      parts.push(`[image: ${block.fileName ?? block.mimeType}]`);
    }
  }
  return parts.join('\n').trim();
}

interface TurnRenderGroup {
  turnIndex: number;
  rendered: string;
}

function groupMessagesByTurn(
  messages: readonly CanonicalMessage[],
  perMessageCharCap: number,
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
    const body = summarizeMessageForProjection(msg, perMessageCharCap, workspaceRoot);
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
      groups.push({ turnIndex, rendered: lines.join('\n') });
    }
  }
  return groups;
}

function fitRecentTurnGroups(
  groups: readonly TurnRenderGroup[],
  maxTurns: number,
  maxChars: number
): TurnRenderGroup[] {
  if (groups.length === 0) {
    return [];
  }
  const bounded = groups.slice(-Math.max(1, maxTurns));
  const selected: TurnRenderGroup[] = [];
  let usedChars = 0;

  for (let i = bounded.length - 1; i >= 0; i -= 1) {
    const group = bounded[i]!;
    const cost = group.rendered.length + 2;
    if (selected.length > 0 && usedChars + cost > maxChars) {
      break;
    }
    if (selected.length === 0 && group.rendered.length > maxChars) {
      selected.push({
        turnIndex: group.turnIndex,
        rendered: truncateText(group.rendered, Math.max(120, maxChars))
      });
      break;
    }
    selected.push(group);
    usedChars += cost;
  }

  selected.reverse();
  return selected;
}

/**
 * Builds a `full_projection` cross-engine handoff (normalized Tier-0/1 StateCard +
 * budget-fitted recent turns) for cold starts or stateless transports.
 */
export function buildFullProjectionHandoff(
  params: FullProjectionHandoffParams
): CrossEngineContextHandoff {
  const budget = computeHandoffTokenBudget(params.effectiveContextTokens);
  const maxTurns = Math.max(1, params.maxRecentTurns ?? budget.maxRecentTurns);
  const normalizedCard =
    params.stateCard !== undefined
      ? normalizeAnchoredStateCard(params.stateCard, { workspaceRoot: params.workspaceRoot })
      : undefined;

  const perMessageCap = Math.min(1_200, Math.max(320, Math.floor(budget.recentTurnsChars / maxTurns)));
  const allGroups = groupMessagesByTurn(params.messages, perMessageCap, params.workspaceRoot);
  const fittedGroups = fitRecentTurnGroups(allGroups, maxTurns, budget.recentTurnsChars);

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
    const cardMd = formatStateCardMarkdown(normalizedCard, { maxChars: budget.stateCardChars });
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
  if (markdown.length > budget.totalChars) {
    markdown = `${markdown.slice(0, Math.max(200, budget.totalChars - 24)).trimEnd()}\n... [handoff truncated]`;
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
  const lastSyncedTurn = Math.max(0, Math.floor(params.lastSyncedTurn));
  const deltaMessages = params.messages.filter((msg) => msg.turnIndex > lastSyncedTurn);
  const budget = computeHandoffTokenBudget(params.effectiveContextTokens);
  const perMessageCap = Math.min(1_200, Math.max(320, Math.floor(budget.recentTurnsChars / 4)));
  const deltaGroups = groupMessagesByTurn(deltaMessages, perMessageCap, params.workspaceRoot);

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

  const fitted = fitRecentTurnGroups(deltaGroups, budget.maxRecentTurns, budget.recentTurnsChars);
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
  if (normalizedCard && normalizedCard.slot3_modifiedFilesLedger.length > 0) {
    const recentFiles = normalizedCard.slot3_modifiedFilesLedger
      .slice(-6)
      .map((f) => f.path)
      .join(', ');
    sections.push(`Modified files ledger: ${recentFiles}`);
  }
  sections.push(fitted.map((g) => g.rendered).join('\n\n'));

  let markdown = sections.join('\n\n');
  if (markdown.length > budget.totalChars) {
    markdown = `${markdown.slice(0, Math.max(200, budget.totalChars - 24)).trimEnd()}\n... [delta truncated]`;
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
