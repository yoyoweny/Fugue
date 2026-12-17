import type {
  AttachmentPart,
  ChatFileAttachment,
  ChatImageAttachment,
  MessagePart,
  MessageSourceEngine,
  PersistedChatItem,
  ToolGroupItem,
  UiMessage
} from '@fugue/protocol';
import { parseUnifiedDiffToParts } from '../diff/unified-diff-parser.js';
import { normalizeMessageToolParts } from './tool-grouping.js';
import type { ToolGroupingOptions } from './types.js';

export function buildUserAttachmentParts(
  attachments?: readonly ChatImageAttachment[],
  fileAttachments?: readonly ChatFileAttachment[]
): AttachmentPart[] {
  const parts: AttachmentPart[] = [];
  for (let idx = 0; idx < (attachments?.length ?? 0); idx += 1) {
    const img = attachments?.[idx];
    if (!img) continue;
    parts.push({
      id: `att-img-${img.id ?? idx}`,
      kind: 'attachment',
      attachmentKind: 'image',
      name: img.fileName ?? 'image',
      mimeType: img.mimeType,
      previewUri: `data:${img.mimeType};base64,${img.dataBase64}`
    });
  }
  for (const file of fileAttachments ?? []) {
    parts.push({
      id: `att-file-${file.id}`,
      kind: 'attachment',
      attachmentKind: 'file',
      name: file.fileName,
      ...(file.mimeType !== undefined ? { mimeType: file.mimeType } : {}),
      ...(file.sizeBytes !== undefined ? { sizeBytes: file.sizeBytes } : {})
    });
  }
  return parts;
}

/**
 * Projects persisted `PersistedChatItem[]` session history into canonical `UiMessage[]`.
 */
export function projectPersistedHistory(
  items: readonly PersistedChatItem[],
  options?: { sourceEngine?: MessageSourceEngine; toolGrouping?: ToolGroupingOptions }
): UiMessage[] {
  const sourceEngine = options?.sourceEngine ?? 'native';
  return items.map((item) => {
    const parts: MessagePart[] = buildUserAttachmentParts(item.attachments, item.fileAttachments);
    if (item.thinking) {
      parts.push({
        id: `${item.id}:reasoning`,
        kind: 'reasoning',
        text: item.thinking,
        collapsedByDefault: true,
        streaming: false
      });
    }
    if (item.toolSteps && item.toolSteps.length > 0) {
      const toolItems: ToolGroupItem[] = item.toolSteps.map((step) => ({
        callId: step.callId,
        toolName: step.toolName,
        status: step.status,
        ...(step.filePath ? { filePath: step.filePath } : {}),
        ...(step.outputPreview ? { outputPreview: step.outputPreview } : {}),
        ...(step.diffPreview ? { diffPreview: step.diffPreview } : {}),
        ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {})
      }));
      parts.push(
        ...normalizeMessageToolParts(
          [{ id: `${item.id}:tools`, kind: 'tool_group', summary: '', collapsedByDefault: false, status: 'completed', items: toolItems }],
          options?.toolGrouping
        )
      );
      for (const step of item.toolSteps) {
        if (step.diffPreview) {
          parts.push(
            ...parseUnifiedDiffToParts(step.diffPreview, step.filePath ?? '', `${item.id}:diff:${step.callId}`)
          );
        }
      }
    }
    if (item.text) {
      parts.push({ id: `${item.id}:text`, kind: 'text', text: item.text });
    }
    if (item.errorDetail) {
      parts.push({
        id: `${item.id}:error`,
        kind: 'error_recoverable',
        code: 'TURN_ERROR',
        message: item.errorDetail,
        recoveryAction: 'retry_turn',
        retryable: true
      });
    }
    return {
      id: item.id,
      role: item.role,
      createdAt: item.createdAt,
      updatedAt: item.createdAt,
      sourceEngine,
      ...(item.modelId ? { modelId: item.modelId } : {}),
      status: item.kind === 'error' ? 'error' : item.kind === 'aborted' ? 'aborted' : 'completed',
      parts
    };
  });
}
