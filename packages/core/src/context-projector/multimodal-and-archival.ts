import {
  computeTriggerThreshold,
  type CanonicalMessage,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ContentBlock,
  type ImageContentBlock,
  type ModelProfile,
  type ToolDefinition
} from '@fugue/protocol';
import {
  buildInlineTruncatedToolFallback,
  buildStructuredToolClueStub,
  DEFAULT_ARTIFACT_MAX_BYTES,
  DEFAULT_ARTIFACT_MAX_FILES,
  isArchivedToolStub
} from '../context/artifact-store.js';
import type { DynamicTokenEstimator } from '../token-estimator.js';
import { buildToolCallArgsLookup, cloneMessagesSnapshot } from './message-cloning.js';
import {
  EMERGENCY_ARCHIVE_CHAR_THRESHOLD,
  EMERGENCY_INLINE_TRUNCATE_MAX_CHARS,
  type ArchiveColdOutputsResult,
  type EmergencyArchiveOutputsResult
} from './types.js';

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
      const safeName = file.fileName.replace(/"/g, "'");
      const attrs: string[] = [`name="${safeName}"`, `format="${file.format}"`];
      if (file.id) {
        attrs.push(`id="${file.id.replace(/"/g, "'")}"`);
      }
      if (file.mimeType !== undefined && file.mimeType.length > 0) {
        attrs.push(`mimeType="${file.mimeType.replace(/"/g, "'")}"`);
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

  const triggerThreshold = computeTriggerThreshold(params.model);
  const estimated = params.tokenEstimator.estimateMessages(
    projected,
    params.systemPrompt,
    params.tools
  );
  if (estimated <= triggerThreshold) {
    return { messages: projected, stubbedImageCount: 0 };
  }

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
          Math.min(
            EMERGENCY_INLINE_TRUNCATE_MAX_CHARS,
            Math.max(EMERGENCY_ARCHIVE_CHAR_THRESHOLD, 256)
          ),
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
