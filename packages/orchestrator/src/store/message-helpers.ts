import type { StatementSync } from 'node:sqlite';
import {
  repairOrphanToolCalls,
  TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
  type RepairOrphanToolCallsResult
} from '@fugue/core';
import type {
  CanonicalMessage,
  ChatFileAttachment,
  ContentBlock,
  ExtractedDocumentFormat,
  ProviderFamily
} from '@fugue/protocol';
import type { CachedSessionMessageRow } from './types.js';

export const UPSERT_SESSION_MESSAGE_SQL = `INSERT INTO session_messages (
  agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
  role, turn_index, blocks_json, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(agent_id, seq_order) DO UPDATE SET
  project_id = excluded.project_id,
  message_id = excluded.message_id,
  run_id = excluded.run_id,
  model_id = excluded.model_id,
  origin_provider = excluded.origin_provider,
  role = excluded.role,
  turn_index = excluded.turn_index,
  blocks_json = excluded.blocks_json,
  created_at = excluded.created_at`;

export function isRowContentIdentical(
  a: CachedSessionMessageRow,
  b: CachedSessionMessageRow
): boolean {
  return (
    a.messageId === b.messageId &&
    a.runId === b.runId &&
    a.modelId === b.modelId &&
    a.originProvider === b.originProvider &&
    a.role === b.role &&
    a.turnIndex === b.turnIndex &&
    a.blocksJson === b.blocksJson &&
    a.createdAt === b.createdAt
  );
}

export function isSameRefAndMeta(
  prev: CachedSessionMessageRow | undefined,
  msg: CanonicalMessage,
  runId: string | null,
  modelId: string | null,
  originProvider: ProviderFamily | null
): boolean {
  return (
    prev !== undefined &&
    prev.msgRef === msg &&
    prev.messageId === msg.id &&
    prev.runId === runId &&
    prev.modelId === modelId &&
    prev.originProvider === originProvider
  );
}

export function runUpsertSessionRow(
  stmt: StatementSync,
  projectId: string,
  agentId: string,
  slot: number,
  row: CachedSessionMessageRow
): void {
  stmt.run(
    agentId,
    projectId,
    slot,
    row.messageId,
    row.runId,
    row.modelId,
    row.originProvider,
    row.role,
    row.turnIndex,
    row.blocksJson,
    row.createdAt
  );
}

export const ATTACHED_FILE_BLOCK_REGEX = /^<attached_file\s+([^>]+)>\n([\s\S]*)\n<\/attached_file>$/;

export const AUTO_RESUME_PROMPT_PREFIX = '[System auto-resume after app restart]';

export const INTERRUPTED_TOOL_RESULT_CONTENT = TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE;

function readXmlAttr(attrBlock: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}="([^"]*)"`);
  return re.exec(attrBlock)?.[1];
}

export function formatAttachedFileContentBlock(att: ChatFileAttachment): string {
  const safeName = att.fileName.replace(/"/g, "'");
  const attrs: string[] = [`name="${safeName}"`, `format="${att.format}"`];
  if (att.id) {
    attrs.push(`id="${att.id.replace(/"/g, "'")}"`);
  }
  if (att.mimeType !== undefined && att.mimeType.length > 0) {
    attrs.push(`mimeType="${att.mimeType.replace(/"/g, "'")}"`);
  }
  if (att.truncated) {
    attrs.push('truncated="true"');
  }
  return `<attached_file ${attrs.join(' ')}>\n${att.textContent}\n</attached_file>`;
}

export function splitUserBlocksAndFileAttachments(blocks: readonly ContentBlock[]): {
  userText: string;
  parsedAttachments: ChatFileAttachment[];
} {
  const textParts: string[] = [];
  const parsedAttachments: ChatFileAttachment[] = [];
  for (const block of blocks) {
    if (block.type !== 'text') {
      continue;
    }
    const match = ATTACHED_FILE_BLOCK_REGEX.exec(block.text);
    if (match) {
      const attrBlock = match[1] ?? '';
      const fileName = readXmlAttr(attrBlock, 'name') || 'attachment.txt';
      const rawFmt = readXmlAttr(attrBlock, 'format') || 'text';
      const mimeType = readXmlAttr(attrBlock, 'mimeType');
      const truncated = readXmlAttr(attrBlock, 'truncated') === 'true';
      const format: ExtractedDocumentFormat =
        rawFmt === 'markdown' ||
        rawFmt === 'text' ||
        rawFmt === 'docx' ||
        rawFmt === 'pdf' ||
        rawFmt === 'html'
          ? rawFmt
          : 'text';
      const id = readXmlAttr(attrBlock, 'id') || `att_${parsedAttachments.length + 1}`;
      const textContent = match[2] ?? '';
      parsedAttachments.push({
        id,
        fileName,
        format,
        textContent,
        ...(mimeType !== undefined ? { mimeType } : {}),
        ...(truncated ? { truncated: true } : {})
      });
    } else {
      textParts.push(block.text);
    }
  }
  return {
    userText: textParts.join('\n'),
    parsedAttachments
  };
}

export function isInternalSystemUserPromptText(text: string): boolean {
  return (
    text.startsWith('[Session compacted into Tier-2') ||
    text.startsWith(AUTO_RESUME_PROMPT_PREFIX)
  );
}

/**
 * Pure, idempotent repair pass ensuring every `assistant` `tool_call` in a session ledger
 * is paired with an immediately following `role: 'tool'` `tool_result` block.
 */
export function healInterruptedToolCalls(
  messages: readonly CanonicalMessage[]
): RepairOrphanToolCallsResult {
  return repairOrphanToolCalls(messages);
}
