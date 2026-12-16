import {
  computeTriggerThreshold,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ContentBlock,
  type ImageContentBlock,
  type ModelProfile,
  type SystemPromptSegment,
  type ToolCallContentBlock,
  type ToolDefinition,
  type ToolResultContentBlock
} from '@fugue/protocol';
import {
  buildInlineTruncatedToolFallback,
  buildStructuredToolClueStub,
  DEFAULT_ARTIFACT_MAX_BYTES,
  DEFAULT_ARTIFACT_MAX_FILES,
  isArchivedToolStub
} from './context/artifact-store.js';
import type { DynamicTokenEstimator } from './token-estimator.js';

export const COMPACT_RESUME_PREFIX = '[Session compacted into Tier-2 Anchored State Card';
export const DEFAULT_TIER1_HOT_TURNS = 6;
export const DEFAULT_TIER1_ARCHIVE_CHAR_THRESHOLD = 3_000;
export const EMERGENCY_ARCHIVE_CHAR_THRESHOLD = 300;
const EMERGENCY_INLINE_TRUNCATE_MAX_CHARS = 600;
export const TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE =
  'TOOL_INTERRUPTED_BY_APP_RESTART: The application restarted or stopped before this tool call finished. Check current workspace state if needed and continue.';

export interface RepairOrphanToolCallsResult {
  messages: CanonicalMessage[];
  repairedCount: number;
  repairedCallIds: string[];
}

export interface AssembledSystemContext {
  segments: SystemPromptSegment[];
  flatPrompt: string;
  breakpoints: number[];
}

export interface ArchiveColdOutputsResult {
  archivedCallIds: string[];
  reclaimedChars: number;
  warnings: string[];
}

export interface EmergencyArchiveOutputsResult {
  archivedCount: number;
  reclaimedChars: number;
  warnings: string[];
}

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
    ...(msg.originModelId !== undefined ? { originModelId: msg.originModelId } : {})
  }));
}

/**
 * Pure, non-destructive repair pass ensuring every `assistant` message containing
 * `tool_call` blocks is immediately followed by `role: 'tool'` `tool_result` blocks
 * covering every `callId`.
 *
 * Handles mid-history orphans (e.g., hard app restart mid-tool-call followed by a
 * later `user` turn), tail orphans, and partial parallel tool execution without
 * mutating the input array or dropping any existing messages.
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

export function cloneSegmentsSnapshot(segments: readonly SystemPromptSegment[]): SystemPromptSegment[] {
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

/**
 * Builds canonical user message blocks from prompt text, optional multimodal image attachments,
 * and optional extracted text/code/document file attachments.
 */
export function buildUserContentBlocks(
  userPrompt: string,
  attachments?: readonly ChatImageAttachment[],
  fileAttachments?: readonly ChatFileAttachment[]
): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  const hasImages = attachments !== undefined && attachments.length > 0;
  const hasFiles = fileAttachments !== undefined && fileAttachments.length > 0;
  if (userPrompt.length > 0 || (!hasImages && !hasFiles)) {
    blocks.push({ type: 'text', text: userPrompt });
  }
  if (fileAttachments) {
    for (const file of fileAttachments) {
      const attrs: string[] = [`name="${file.fileName}"`, `format="${file.format}"`];
      if (file.mimeType !== undefined && file.mimeType.length > 0) {
        attrs.push(`mimeType="${file.mimeType}"`);
      }
      if (file.truncated) {
        attrs.push('truncated="true"');
      }
      blocks.push({
        type: 'text',
        text: `<attached_file ${attrs.join(' ')}>\n${file.textContent}\n</attached_file>`
      });
    }
  }
  if (attachments) {
    for (const attachment of attachments) {
      const imageBlock: ImageContentBlock = {
        type: 'image',
        mimeType: attachment.mimeType,
        dataBase64: attachment.dataBase64,
        ...(attachment.fileName !== undefined ? { fileName: attachment.fileName } : {}),
        ...(attachment.width !== undefined ? { width: attachment.width } : {}),
        ...(attachment.height !== undefined ? { height: attachment.height } : {})
      };
      blocks.push(imageBlock);
    }
  }
  return blocks;
}

function describeImageLabel(block: ImageContentBlock): string {
  const dims =
    block.width !== undefined && block.height !== undefined
      ? ` ${block.width}x${block.height}`
      : '';
  return block.fileName ? `${block.fileName} (${block.mimeType}${dims})` : `${block.mimeType}${dims}`;
}

/**
 * Projects canonical messages for a target model without mutating the canonical ledger:
 * - On vision-capable models, preserves all `image` blocks losslessly unless the projected
 *   conversation exceeds `computeTriggerThreshold(model)`, in which case older turns' images
 *   (strictly before the most recent message containing an image) are replaced with concise text stubs.
 * - On non-vision models (`model.capabilities.vision === false`), replaces `image` blocks with
 *   explicit text placeholders so downstream adapters never send unsupported binary payloads.
 */
export function projectMultimodalMessagesForModel(params: {
  messages: readonly CanonicalMessage[];
  model: ModelProfile;
  tokenEstimator: DynamicTokenEstimator;
  systemPrompt?: string;
  tools?: readonly ToolDefinition[];
}): { messages: CanonicalMessage[]; stubbedImageCount: number } {
  const projected = cloneMessagesSnapshot(params.messages);
  let stubbedImageCount = 0;

  if (!params.model.capabilities.vision) {
    for (const msg of projected) {
      for (let i = 0; i < msg.blocks.length; i += 1) {
        const block = msg.blocks[i];
        if (block?.type === 'image') {
          msg.blocks[i] = {
            type: 'text',
            text: `[Image attachment omitted: ${describeImageLabel(block)} — model "${params.model.id}" does not support vision]`
          };
          stubbedImageCount += 1;
        }
      }
    }
    return { messages: projected, stubbedImageCount };
  }

  // Vision-capable model: keep all images losslessly when under sweet-spot trigger threshold.
  const triggerThreshold = computeTriggerThreshold(params.model);
  const estimated = params.tokenEstimator.estimateMessages(
    projected,
    params.systemPrompt,
    params.tools
  );
  if (estimated <= triggerThreshold) {
    return { messages: projected, stubbedImageCount: 0 };
  }

  // Over tight context threshold: gracefully stub older turns' images while keeping the latest image turn intact.
  let latestImageMessageIndex = -1;
  for (let i = projected.length - 1; i >= 0; i -= 1) {
    const msg = projected[i];
    if (msg && msg.blocks.some((b) => b.type === 'image')) {
      latestImageMessageIndex = i;
      break;
    }
  }

  if (latestImageMessageIndex <= 0) {
    return { messages: projected, stubbedImageCount: 0 };
  }

  for (let i = 0; i < latestImageMessageIndex; i += 1) {
    const msg = projected[i];
    if (!msg) {
      continue;
    }
    for (let j = 0; j < msg.blocks.length; j += 1) {
      const block = msg.blocks[j];
      if (block?.type === 'image') {
        msg.blocks[j] = {
          type: 'text',
          text: `[Older image attachment omitted to fit context window: ${describeImageLabel(block)}]`
        };
        stubbedImageCount += 1;
      }
    }
    const updatedEstimate = params.tokenEstimator.estimateMessages(
      projected,
      params.systemPrompt,
      params.tools
    );
    if (updatedEstimate <= triggerThreshold) {
      break;
    }
  }

  return { messages: projected, stubbedImageCount };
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

/**
 * Tier-1 zero-LLM-cost sliding-window archival into verified content-addressed Clue Stubs.
 * Never replaces canonical tool output with an unreadable stub when disk write, budget,
 * or readback verification fails (`P1-19`).
 */
export function archiveColdToolOutputs(
  messages: CanonicalMessage[],
  currentTurn: number,
  hotTurns: number,
  charThreshold: number,
  artifactDir: string,
  maxBytes: number = DEFAULT_ARTIFACT_MAX_BYTES,
  maxFiles: number = DEFAULT_ARTIFACT_MAX_FILES
): ArchiveColdOutputsResult {
  const archivedCallIds: string[] = [];
  const warnings: string[] = [];
  let reclaimedChars = 0;
  const toolArgsByCallId = buildToolCallArgsLookup(messages);

  for (const msg of messages) {
    if (msg.role !== 'tool' || msg.turnIndex > currentTurn - hotTurns) {
      continue;
    }

    for (let i = 0; i < msg.blocks.length; i += 1) {
      const block = msg.blocks[i];
      if (
        block === undefined ||
        block.type !== 'tool_result' ||
        block.content.length <= charThreshold ||
        isArchivedToolStub(block.content)
      ) {
        continue;
      }

      const clue = buildStructuredToolClueStub({
        block,
        artifactDir,
        toolArgs: toolArgsByCallId.get(block.callId),
        maxBytes,
        maxFiles
      });
      if (!clue.persisted) {
        if (clue.warning) {
          warnings.push(clue.warning);
        }
        // Keep canonical inline content intact so an unreadable artifact stub never enters context.
        continue;
      }
      if (clue.stub.length >= block.content.length) {
        continue;
      }

      reclaimedChars += block.content.length - clue.stub.length;
      archivedCallIds.push(block.callId);
      msg.blocks[i] = {
        ...block,
        content: clue.stub,
        archivedArtifactPath: clue.artifactPath
      };
    }
  }

  return { archivedCallIds, reclaimedChars, warnings };
}

/**
 * Emergency Tier-1 archival executed strictly on `projectedMessages` during Tier-3 overflow healing.
 * When verified disk archival fails, degrades safely to inline truncation with an explicit warning
 * rather than writing an unreadable `[Tool Clue | artifact=...]` pointer.
 */
export function emergencyArchiveToolOutputs(
  messages: CanonicalMessage[],
  artifactDir: string,
  maxBytes: number = DEFAULT_ARTIFACT_MAX_BYTES,
  maxFiles: number = DEFAULT_ARTIFACT_MAX_FILES
): EmergencyArchiveOutputsResult {
  let archivedCount = 0;
  let reclaimedChars = 0;
  const warnings: string[] = [];
  const toolArgsByCallId = buildToolCallArgsLookup(messages);

  for (const msg of messages) {
    if (msg.role !== 'tool') {
      continue;
    }
    for (let i = 0; i < msg.blocks.length; i += 1) {
      const block = msg.blocks[i];
      if (
        block === undefined ||
        block.type !== 'tool_result' ||
        block.content.length <= EMERGENCY_ARCHIVE_CHAR_THRESHOLD ||
        isArchivedToolStub(block.content)
      ) {
        continue;
      }
      const clue = buildStructuredToolClueStub({
        block,
        artifactDir,
        toolArgs: toolArgsByCallId.get(block.callId),
        maxBytes,
        maxFiles
      });
      if (clue.persisted) {
        if (clue.stub.length < block.content.length) {
          reclaimedChars += block.content.length - clue.stub.length;
          archivedCount += 1;
          msg.blocks[i] = {
            ...block,
            content: clue.stub,
            archivedArtifactPath: clue.artifactPath
          };
        }
      } else {
        const reason = clue.warning ?? 'artifact persistence unavailable';
        warnings.push(reason);
        const inlineFallback = buildInlineTruncatedToolFallback(
          block,
          Math.min(EMERGENCY_INLINE_TRUNCATE_MAX_CHARS, Math.max(EMERGENCY_ARCHIVE_CHAR_THRESHOLD, 256)),
          reason
        );
        if (inlineFallback.length < block.content.length) {
          reclaimedChars += block.content.length - inlineFallback.length;
          archivedCount += 1;
          msg.blocks[i] = {
            ...block,
            content: inlineFallback
          };
        }
      }
    }
  }

  return { archivedCount, reclaimedChars, warnings };
}

export function evictOldestMessageGroup(
  messages: CanonicalMessage[],
  archivedCount: number,
  attempt: number
): string | undefined {
  if (messages.length <= 2) {
    return undefined;
  }

  const oldestRemovable = messages[1];
  let dropCount = 1;
  if (oldestRemovable?.role === 'assistant') {
    while (messages[1 + dropCount]?.role === 'tool') {
      dropCount += 1;
    }
  }
  messages.splice(1, dropCount);
  return `Emergency Tier-3 context trim evicted ${dropCount} oldest message(s)${
    archivedCount > 0 ? ` and archived ${archivedCount} tool output(s)` : ''
  } (attempt ${attempt + 1}).`;
}
