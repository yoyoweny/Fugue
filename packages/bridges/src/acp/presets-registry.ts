import type {
  AcpPresetId,
  AgentEngineType,
  AnchoredStateCard,
  BridgeRuntimeCapabilities,
  CanonicalMessage,
  CrossEngineContextHandoff
} from '@fugue/protocol';
import { truncatePreview } from '../bridge-utils.js';

export const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_HANDOFF_MAX_RECENT_TURNS = 8;
const DEFAULT_HANDOFF_MAX_CHARS = 6_000;

export const ACP_BRIDGE_CAPABILITIES: Readonly<BridgeRuntimeCapabilities> = {
  supportsInteractiveApproval: true,
  supportsSessionHistory: false,
  supportsMidRunModelSwitch: false,
  supportsTokenUsage: true
};

export interface AcpLauncherCommand {
  command: string;
  /** Optional prefix arguments prepended before both runtime `args` and `--version` probes (e.g. `[jsEntry]`). */
  commandPrefixArgs?: readonly string[];
  args: readonly string[];
  /** Opt-in flag preserving `ELECTRON_RUN_AS_NODE=1` when `command` is the Electron/Node host binary. */
  preserveElectronRunAsNode?: boolean;
}

export interface AcpPresetSpec {
  presetId: AcpPresetId;
  engineType: Exclude<AgentEngineType, 'native'>;
  id: AcpPresetId;
  displayName: string;
  description: string;
  command: string;
  args: readonly string[];
  /** Secondary launchers tried automatically when the primary binary is missing or rejects the ACP flag. */
  fallbackLaunchers?: readonly AcpLauncherCommand[];
  /** For `acp:codex`: seamlessly delegate to `CodexBridge` (`exec --json`) if the installed binary predates `--acp`. */
  fallbackToCodexExec?: boolean;
  defaultModel?: string;
  /** Actionable CLI install instruction surfaced when binary discovery reports `missing_binary`. */
  installHint?: string;
  /** Actionable CLI authentication command surfaced when diagnostics report `auth_required`. */
  authHint?: string;
}

/**
 * Built-in zero-cold-probe ACP preset definitions for major first-party subscription CLIs.
 * None of these spawn subprocesses until the user explicitly enables or probes an agent.
 */
export const ACP_PRESETS: Readonly<Record<AcpPresetId, AcpPresetSpec>> = {
  'claude-code': {
    presetId: 'claude-code',
    engineType: 'acp:claude-code',
    id: 'claude-code',
    displayName: 'Claude Code',
    description:
      'Anthropic Claude Code local agent (uses your existing Claude subscription).',
    command: 'claude',
    args: ['--acp'],
    fallbackLaunchers: [{ command: 'npx', args: ['-y', '@zed-industries/claude-code-acp'] }],
    installHint: 'npm i -g @anthropic-ai/claude-code',
    authHint: 'claude login'
  },
  codex: {
    presetId: 'codex',
    engineType: 'acp:codex',
    id: 'codex',
    displayName: 'Codex',
    description: 'OpenAI Codex local agent (with automatic compatibility for older Codex builds).',
    command: 'codex',
    args: ['--acp'],
    fallbackToCodexExec: true,
    installHint: 'npm i -g @openai/codex',
    authHint: 'codex login'
  },
  gemini: {
    presetId: 'gemini',
    engineType: 'acp:gemini',
    id: 'gemini',
    displayName: 'Gemini',
    description:
      'Google Gemini local agent (uses your Google account / Gemini subscription).',
    command: 'gemini',
    args: ['--experimental-acp'],
    fallbackLaunchers: [{ command: 'gemini', args: ['--acp'] }],
    installHint: 'npm i -g @google/gemini-cli',
    authHint: 'gemini auth'
  },
  dsh: {
    presetId: 'dsh',
    engineType: 'acp:dsh',
    id: 'dsh',
    displayName: 'DSH',
    description: 'DSH local agent (`dsh --profile acp`).',
    command: 'dsh',
    args: ['--profile', 'acp'],
    installHint: 'Install DSH CLI (dsh) and ensure "dsh" is on PATH',
    authHint: 'dsh login'
  },
  opencode: {
    presetId: 'opencode',
    engineType: 'acp:opencode',
    id: 'opencode',
    displayName: 'OpenCode',
    description: 'OpenCode local agent (`opencode acp`).',
    command: 'opencode',
    args: ['acp'],
    installHint: 'npm i -g opencode-ai',
    authHint: 'opencode auth login'
  }
};

export function listAcpPresetSpecs(): AcpPresetSpec[] {
  return [
    ACP_PRESETS['claude-code'],
    ACP_PRESETS.codex,
    ACP_PRESETS.gemini,
    ACP_PRESETS.dsh,
    ACP_PRESETS.opencode
  ];
}

export function getAcpPresetSpec(engineOrPresetId: string): AcpPresetSpec | undefined {
  const normalized = engineOrPresetId.startsWith('acp:')
    ? engineOrPresetId.slice('acp:'.length)
    : engineOrPresetId;
  if (Object.hasOwn(ACP_PRESETS, normalized)) {
    return ACP_PRESETS[normalized as AcpPresetId];
  }
  return undefined;
}

export interface BuildCrossEngineHandoffOptions {
  fromEngine?: AgentEngineType;
  stateCard?: AnchoredStateCard;
  maxRecentTurns?: number;
  maxChars?: number;
}

function summarizeMessageForHandoff(msg: CanonicalMessage): string {
  const parts: string[] = [];
  for (const block of msg.blocks) {
    if (block.type === 'text' && block.text.trim().length > 0) {
      parts.push(truncatePreview(block.text.trim(), 700));
    } else if (block.type === 'tool_call') {
      parts.push(`[tool_call ${block.toolName}]`);
    } else if (block.type === 'tool_result') {
      const status = block.isError ? 'error' : 'ok';
      parts.push(
        `[tool_result ${block.toolName} (${status}): ${truncatePreview(block.content.trim(), 180)}]`
      );
    } else if (block.type === 'image') {
      parts.push(`[image: ${block.fileName ?? block.mimeType}]`);
    }
  }
  return parts.join('\n');
}

/**
 * Synthesizes a concise, high-signal cross-engine context handoff Markdown block from
 * canonical conversation history and an optional `AnchoredStateCard` so switching between
 * Claude Code, Codex, Gemini CLI, DSH, OpenCode, and Native API models preserves full continuity.
 */
export function buildCrossEngineHandoffPrompt(
  messages: readonly CanonicalMessage[],
  targetEngine: AgentEngineType,
  options: BuildCrossEngineHandoffOptions = {}
): CrossEngineContextHandoff {
  const maxRecentTurns = Math.max(1, options.maxRecentTurns ?? DEFAULT_HANDOFF_MAX_RECENT_TURNS);
  const maxChars = Math.max(400, options.maxChars ?? DEFAULT_HANDOFF_MAX_CHARS);
  const relevant = messages.filter(
    (msg) => (msg.role === 'user' || msg.role === 'assistant') && msg.blocks.length > 0
  );
  const recent = relevant.slice(-maxRecentTurns);

  if (recent.length === 0 && options.stateCard === undefined) {
    return {
      ...(options.fromEngine !== undefined ? { fromEngine: options.fromEngine } : {}),
      toEngine: targetEngine,
      handoffMode: 'full_projection',
      summaryMarkdown: '',
      recentTurnCount: 0
    };
  }

  const sections: string[] = [
    `[Fugue Cross-Engine Context Handoff: ${options.fromEngine ?? 'previous'} -> ${targetEngine}]`,
    'Continue seamlessly from the prior conversation context below without repeating completed work.'
  ];

  const card = options.stateCard;
  if (card !== undefined) {
    const cardLines: string[] = ['### Session State Summary'];
    if (card.slot1_goalAndHardConstraintsRef.length > 0) {
      cardLines.push(
        `- Goal & Constraints: ${card.slot1_goalAndHardConstraintsRef.slice(0, 4).join('; ')}`
      );
    }
    if (card.slot2_architecturalConsensus.length > 0) {
      cardLines.push(`- Decisions: ${card.slot2_architecturalConsensus.slice(0, 4).join('; ')}`);
    }
    if (card.slot3_modifiedFilesLedger.length > 0) {
      const files = card.slot3_modifiedFilesLedger
        .slice(0, 8)
        .map((f) => `${f.path} (${truncatePreview(f.changeSummary, 80)})`)
        .join(', ');
      cardLines.push(`- Modified Files: ${files}`);
    }
    if (card.slot6_currentActiveFocus.trim().length > 0) {
      cardLines.push(`- Active Focus: ${card.slot6_currentActiveFocus.trim()}`);
    }
    if (card.slot7_pendingNextSteps.length > 0) {
      cardLines.push(`- Next Steps: ${card.slot7_pendingNextSteps.slice(0, 4).join('; ')}`);
    }
    if (cardLines.length > 1) {
      sections.push(cardLines.join('\n'));
    }
  }

  if (recent.length > 0) {
    const turnLines: string[] = ['### Recent Conversation Turns'];
    for (const msg of recent) {
      const body = summarizeMessageForHandoff(msg);
      if (body.length > 0) {
        const label = msg.role === 'user' ? 'User' : 'Assistant';
        turnLines.push(`**${label}**: ${body}`);
      }
    }
    if (turnLines.length > 1) {
      sections.push(turnLines.join('\n\n'));
    }
  }

  let markdown = sections.join('\n\n');
  if (markdown.length > maxChars) {
    markdown = `${markdown.slice(0, maxChars - 24)}\n... [handoff truncated]`;
  }

  const firstTurn = recent[0]?.turnIndex;
  const lastTurn = recent[recent.length - 1]?.turnIndex;
  return {
    ...(options.fromEngine !== undefined ? { fromEngine: options.fromEngine } : {}),
    toEngine: targetEngine,
    handoffMode: 'full_projection',
    summaryMarkdown: markdown,
    recentTurnCount: recent.length,
    ...(firstTurn !== undefined ? { fromTurn: firstTurn } : {}),
    ...(lastTurn !== undefined ? { toTurn: lastTurn } : {}),
    estimatedTokens: Math.ceil(markdown.length / 4),
    ...(card !== undefined ? { stateCardRevision: card.compactionGeneration } : {})
  };
}

export function applyCrossEngineHandoffToPrompt(
  prompt: string,
  handoff?: CrossEngineContextHandoff
): string {
  const summary = handoff?.summaryMarkdown?.trim() ?? '';
  if (summary.length === 0) {
    return prompt;
  }
  return `${summary}\n\n---\n\n### Current User Instruction\n${prompt}`;
}
