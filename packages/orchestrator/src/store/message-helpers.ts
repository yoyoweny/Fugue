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
  MessageOriginEngineType,
  MessageRole,
  ProviderFamily
} from '@fugue/protocol';
import { asNumber, asOptionalString, asString, type DbConnection } from './db-connection.js';
import { normalizeStoredOriginEngineType, VALID_PROVIDER_FAMILIES } from './row-mappers.js';
import type { AgentSessionMessageCache, CachedSessionMessageRow, SqlRow } from './types.js';

export const UPSERT_SESSION_MESSAGE_SQL = `INSERT INTO session_messages (
  agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
  origin_engine_type, handoff_summary_json, peer_origin_json, referenced_peers_json,
  role, turn_index, blocks_json, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(agent_id, seq_order) DO UPDATE SET
  project_id = excluded.project_id,
  message_id = excluded.message_id,
  run_id = excluded.run_id,
  model_id = excluded.model_id,
  origin_provider = excluded.origin_provider,
  origin_engine_type = excluded.origin_engine_type,
  handoff_summary_json = excluded.handoff_summary_json,
  peer_origin_json = excluded.peer_origin_json,
  referenced_peers_json = excluded.referenced_peers_json,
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
    a.originEngineType === b.originEngineType &&
    a.handoffSummaryJson === b.handoffSummaryJson &&
    a.peerOriginJson === b.peerOriginJson &&
    a.referencedPeersJson === b.referencedPeersJson &&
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
  originProvider: ProviderFamily | null,
  originEngineType: MessageOriginEngineType | null,
  handoffSummaryJson: string | null,
  peerOriginJson: string | null,
  referencedPeersJson: string | null
): boolean {
  return (
    prev !== undefined &&
    prev.msgRef === msg &&
    prev.messageId === msg.id &&
    prev.runId === runId &&
    prev.modelId === modelId &&
    prev.originProvider === originProvider &&
    prev.originEngineType === originEngineType &&
    prev.handoffSummaryJson === handoffSummaryJson &&
    prev.peerOriginJson === peerOriginJson &&
    prev.referencedPeersJson === referencedPeersJson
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
    row.originEngineType,
    row.handoffSummaryJson,
    row.peerOriginJson,
    row.referencedPeersJson,
    row.role,
    row.turnIndex,
    row.blocksJson,
    row.createdAt
  );
}

export function hydrateAgentSessionMessageCache(
  conn: DbConnection,
  agentId: string
): AgentSessionMessageCache {
  const rows = conn
    .prepare(
      `SELECT seq_order, message_id, run_id, model_id, origin_provider, origin_engine_type,
              handoff_summary_json, peer_origin_json, referenced_peers_json,
              role, turn_index, blocks_json, created_at
         FROM session_messages
        WHERE agent_id = ?
        ORDER BY seq_order ASC`
    )
    .all(agentId) as SqlRow[];
  const bySeq = new Map<number, CachedSessionMessageRow>();
  const byId = new Map<string, CachedSessionMessageRow>();
  for (const row of rows) {
    const seqOrder = asNumber(row.seq_order, 'seq_order');
    const rawOrigin = asOptionalString(row.origin_provider);
    const originProvider =
      rawOrigin !== undefined && VALID_PROVIDER_FAMILIES.has(rawOrigin as ProviderFamily)
        ? (rawOrigin as ProviderFamily)
        : null;
    const originEngineType =
      normalizeStoredOriginEngineType(asOptionalString(row.origin_engine_type)) ?? null;
    const entry: CachedSessionMessageRow = {
      messageId: asString(row.message_id, 'message_id'),
      runId: asOptionalString(row.run_id) ?? null,
      modelId: asOptionalString(row.model_id) ?? null,
      originProvider,
      originEngineType,
      handoffSummaryJson: asOptionalString(row.handoff_summary_json) ?? null,
      peerOriginJson: asOptionalString(row.peer_origin_json) ?? null,
      referencedPeersJson: asOptionalString(row.referenced_peers_json) ?? null,
      role: asString(row.role, 'role') as MessageRole,
      turnIndex: asNumber(row.turn_index, 'turn_index'),
      blocksJson: asString(row.blocks_json, 'blocks_json'),
      createdAt: asNumber(row.created_at, 'created_at')
    };
    bySeq.set(seqOrder, entry);
    byId.set(entry.messageId, entry);
  }
  return { bySeq, byId };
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
