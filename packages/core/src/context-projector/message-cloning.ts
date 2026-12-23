import type {
  AnchoredStateCard,
  CanonicalMessage,
  ContentBlock,
  ModelProfile,
  ReferencedPeerSnapshot,
  SystemPromptSegment,
  ToolCallContentBlock,
  ToolResultContentBlock
} from '@fugue/protocol';
import {
  COMPACT_RESUME_PREFIX,
  TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
  type RepairOrphanToolCallsResult
} from './types.js';

export function buildGlobalStaticPrompt(
  basePrompt: string,
  model: Pick<ModelProfile, 'id' | 'displayName'>,
  customInstructions?: string
): string {
  const trimmed = basePrompt.trim();
  const displayName = model.displayName?.trim();
  const modelLabel =
    displayName && displayName.length > 0 && displayName !== model.id
      ? `${displayName} (${model.id})`
      : model.id;
  const runtimeLine = `Active Runtime Model: ${modelLabel}`;
  const corePrompt =
    trimmed.length === 0
      ? runtimeLine
      : trimmed.includes('Active Runtime Model:')
        ? trimmed
        : `${trimmed}\n${runtimeLine}`;
  const trimmedInstructions = customInstructions?.trim() ?? '';
  if (trimmedInstructions.length === 0) {
    return corePrompt;
  }
  return `${corePrompt}\n\n## User Instructions\n${trimmedInstructions}`;
}

export function dedupeConstraints(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function cloneContentBlock(block: ContentBlock): ContentBlock {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text };
    case 'thinking':
      return {
        type: 'thinking',
        thinking: block.thinking,
        ...(block.originProvider !== undefined ? { originProvider: block.originProvider } : {}),
        ...(block.originModelId !== undefined ? { originModelId: block.originModelId } : {}),
        ...(block.providerOpaqueMeta !== undefined
          ? { providerOpaqueMeta: { ...block.providerOpaqueMeta } }
          : {})
      };
    case 'image':
      return {
        type: 'image',
        mimeType: block.mimeType,
        dataBase64: block.dataBase64,
        ...(block.fileName !== undefined ? { fileName: block.fileName } : {}),
        ...(block.width !== undefined ? { width: block.width } : {}),
        ...(block.height !== undefined ? { height: block.height } : {})
      };
    case 'tool_call':
      return {
        type: 'tool_call',
        callId: block.callId,
        toolName: block.toolName,
        args: { ...block.args },
        ...(block.rawArgumentsJson !== undefined
          ? { rawArgumentsJson: block.rawArgumentsJson }
          : {})
      };
    case 'tool_result':
      return {
        type: 'tool_result',
        callId: block.callId,
        toolName: block.toolName,
        content: block.content,
        isError: block.isError,
        ...(block.archivedArtifactPath !== undefined
          ? { archivedArtifactPath: block.archivedArtifactPath }
          : {})
      };
  }
}

export function cloneMessagesSnapshot(messages: readonly CanonicalMessage[]): CanonicalMessage[] {
  return messages.map((msg) => ({
    id: msg.id,
    role: msg.role,
    turnIndex: msg.turnIndex,
    blocks: msg.blocks.map(cloneContentBlock),
    createdAt: msg.createdAt,
    ...(msg.originProvider !== undefined ? { originProvider: msg.originProvider } : {}),
    ...(msg.originModelId !== undefined ? { originModelId: msg.originModelId } : {}),
    ...(msg.originEngineType !== undefined ? { originEngineType: msg.originEngineType } : {}),
    ...(msg.handoffSummary !== undefined ? { handoffSummary: { ...msg.handoffSummary } } : {}),
    ...(msg.peerOrigin !== undefined ? { peerOrigin: { ...msg.peerOrigin } } : {}),
    ...(msg.referencedPeers !== undefined && msg.referencedPeers.length > 0
      ? { referencedPeers: msg.referencedPeers.map((peer) => ({ ...peer })) }
      : {})
  }));
}

function sanitizePeerXmlAttr(raw: string): string {
  return raw.replace(/["\r\n]+/g, ' ').trim();
}

/**
 * Formats a crisp, self-contained `<referenced_peer_agents>` XML directive placed directly
 * inside the user turn that attached those peers (0-token distance from the user prompt and
 * zero mutation to system `msg[0]` / KV cache).
 */
export function formatReferencedPeerAgentsXml(
  peers: readonly ReferencedPeerSnapshot[],
  allowPeerCollaboration = true
): string {
  const peerLines = peers.map((peer) => {
    const displayName = sanitizePeerXmlAttr(peer.displayName);
    const agentId = sanitizePeerXmlAttr(peer.agentId);
    const projectLabel = sanitizePeerXmlAttr(
      peer.projectName ??
        (peer.projectId === '__general__'
          ? 'Standalone Chats'
          : (peer.projectId ?? 'Current Project'))
    );
    const engineType = sanitizePeerXmlAttr(peer.engineType);
    return `- Display Name: "${displayName}" | targetAgentId: "${agentId}" | project: "${projectLabel}" | engine: "${engineType}"`;
  });
  const firstId = sanitizePeerXmlAttr(peers[0]?.agentId ?? '');
  const actionLine = !allowPeerCollaboration
    ? 'Peer agent collaboration is currently disabled in Settings (allowPeerAgentCollaboration=false); inform the user if they need peer access enabled.'
    : peers.length === 1
      ? `Call \`read_peer_context({ targetAgentId: "${firstId}" })\` directly to inspect their conversation, or \`send_peer_message({ targetAgentId: "${firstId}", message: "..." })\` to collaborate with them. Do NOT inspect other peer agents unless asked.`
      : 'Call `read_peer_context({ targetAgentId: "..." })` directly to inspect their conversation, or `send_peer_message({ targetAgentId: "...", message: "..." })` to collaborate with them. Do NOT inspect other peer agents unless asked.';

  return [
    '<referenced_peer_agents>',
    'The user explicitly attached the following peer conversation(s) to THIS message. When the user says "this chat / this agent / 这个聊天 / 这个agent", they mean THIS target (NOT earlier turns in this conversation):',
    ...peerLines,
    actionLine,
    '</referenced_peer_agents>'
  ].join('\n');
}

/**
 * Prepares canonical messages for outbound LLM provider streaming without mutating stored
 * canonical history: repairs orphan tool calls and projects any `referencedPeers` metadata
 * directly into the owning `role: 'user'` message so `msg[0]` (system prompt) stays byte-stable.
 */
export function projectMessagesForInference(
  messages: readonly CanonicalMessage[],
  options?: { allowPeerCollaboration?: boolean }
): CanonicalMessage[] {
  const repaired = repairOrphanToolCalls(messages).messages;
  const allowPeerCollab = options?.allowPeerCollaboration !== false;
  for (const msg of repaired) {
    if (msg.role !== 'user' || !msg.referencedPeers || msg.referencedPeers.length === 0) {
      continue;
    }
    const alreadyProjected = msg.blocks.some(
      (block) => block.type === 'text' && block.text.includes('<referenced_peer_agents>')
    );
    if (alreadyProjected) {
      continue;
    }
    const xmlBlock = formatReferencedPeerAgentsXml(msg.referencedPeers, allowPeerCollab);
    msg.blocks.unshift({ type: 'text', text: xmlBlock });
  }
  return repaired;
}

/**
 * Pure, non-destructive repair pass ensuring every `assistant` message containing
 * `tool_call` blocks is immediately followed by `role: 'tool'` `tool_result` blocks
 * covering every `callId`.
 */
export function repairOrphanToolCalls(
  messages: readonly CanonicalMessage[]
): RepairOrphanToolCallsResult {
  const cloned = cloneMessagesSnapshot(messages);
  const usedIds = new Set<string>(cloned.map((msg) => msg.id));
  const repaired: CanonicalMessage[] = [];
  const repairedCallIds: string[] = [];

  let i = 0;
  while (i < cloned.length) {
    const msg = cloned[i];
    if (!msg) {
      i += 1;
      continue;
    }

    repaired.push(msg);

    if (msg.role !== 'assistant') {
      i += 1;
      continue;
    }

    const toolCalls = msg.blocks.filter(
      (block): block is ToolCallContentBlock => block.type === 'tool_call'
    );
    if (toolCalls.length === 0) {
      i += 1;
      continue;
    }

    const coveredCallIds = new Set<string>();
    let j = i + 1;
    let lastToolMessage: CanonicalMessage | undefined;
    while (j < cloned.length && cloned[j]?.role === 'tool') {
      const toolMsg = cloned[j];
      if (!toolMsg) {
        j += 1;
        continue;
      }
      repaired.push(toolMsg);
      lastToolMessage = toolMsg;
      for (const block of toolMsg.blocks) {
        if (block.type === 'tool_result') {
          coveredCallIds.add(block.callId);
        }
      }
      j += 1;
    }

    const missingResults: ToolResultContentBlock[] = [];
    for (const tc of toolCalls) {
      if (coveredCallIds.has(tc.callId)) {
        continue;
      }
      coveredCallIds.add(tc.callId);
      repairedCallIds.push(tc.callId);
      missingResults.push({
        type: 'tool_result',
        callId: tc.callId,
        toolName: tc.toolName,
        content: TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
        isError: true
      });
    }

    if (missingResults.length > 0) {
      if (lastToolMessage !== undefined) {
        lastToolMessage.blocks.push(...missingResults);
      } else {
        let syntheticId = `${msg.id}_repaired_tool`;
        let suffix = 1;
        while (usedIds.has(syntheticId)) {
          suffix += 1;
          syntheticId = `${msg.id}_repaired_tool_${suffix}`;
        }
        usedIds.add(syntheticId);
        repaired.push({
          id: syntheticId,
          role: 'tool',
          turnIndex: msg.turnIndex,
          blocks: missingResults,
          createdAt: msg.createdAt + 1
        });
      }
    }

    i = j;
  }

  return {
    messages: repaired,
    repairedCount: repairedCallIds.length,
    repairedCallIds
  };
}

export function cloneSegmentsSnapshot(
  segments: readonly SystemPromptSegment[]
): SystemPromptSegment[] {
  return segments.map((segment) => ({
    id: segment.id,
    content: segment.content,
    cacheable: segment.cacheable
  }));
}

export function cloneAnchoredStateCard(card: AnchoredStateCard): AnchoredStateCard {
  return {
    compactionGeneration: card.compactionGeneration,
    slot1_goalAndHardConstraintsRef: [...card.slot1_goalAndHardConstraintsRef],
    slot2_architecturalConsensus: [...card.slot2_architecturalConsensus],
    slot3_modifiedFilesLedger: card.slot3_modifiedFilesLedger.map((entry) => ({
      path: entry.path,
      symbolsChanged: [...entry.symbolsChanged],
      changeSummary: entry.changeSummary
    })),
    slot4_ruledOutHypothesesAndFixes: card.slot4_ruledOutHypothesesAndFixes.map((entry) => ({
      issue: entry.issue,
      failedAttempt: entry.failedAttempt,
      rootCauseOrResolution: entry.rootCauseOrResolution
    })),
    slot5_keyUserDirectivesVerbatim: [...card.slot5_keyUserDirectivesVerbatim],
    slot6_currentActiveFocus: card.slot6_currentActiveFocus,
    slot7_pendingNextSteps: [...card.slot7_pendingNextSteps],
    ...(card.coveredThroughTurn !== undefined
      ? { coveredThroughTurn: card.coveredThroughTurn }
      : {}),
    ...(card.topicCue !== undefined ? { topicCue: card.topicCue } : {})
  };
}

export function buildToolCallArgsLookup(
  messages: readonly CanonicalMessage[]
): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const msg of messages) {
    if (msg.role !== 'assistant') {
      continue;
    }
    for (const block of msg.blocks) {
      if (block.type === 'tool_call') {
        map.set(block.callId, block.args);
      }
    }
  }
  return map;
}

export function isOnlySyntheticResumeMessage(deltaMessages: readonly CanonicalMessage[]): boolean {
  if (deltaMessages.length !== 1) {
    return false;
  }
  const only = deltaMessages[0];
  if (only === undefined || only.role !== 'user' || only.blocks.length !== 1) {
    return false;
  }
  const block = only.blocks[0];
  return block?.type === 'text' && block.text.startsWith(COMPACT_RESUME_PREFIX);
}

export function ensureLeadingUserAfterCompaction(
  retainedMessages: readonly CanonicalMessage[],
  runId: string,
  compactionGeneration: number,
  turnIndex: number
): CanonicalMessage[] {
  const cloned = cloneMessagesSnapshot(retainedMessages);
  if (cloned.length > 0 && cloned[0]?.role === 'user') {
    return cloned;
  }

  const bridgeMsg: CanonicalMessage = {
    id: `${runId}_compact_resume_gen_${compactionGeneration}`,
    role: 'user',
    turnIndex,
    blocks: [
      {
        type: 'text',
        text: `${COMPACT_RESUME_PREFIX} (Gen ${compactionGeneration}). Continue executing pending steps while honoring Tier-0 hard constraints.]`
      }
    ],
    createdAt: Date.now()
  };
  return [bridgeMsg, ...cloned];
}
