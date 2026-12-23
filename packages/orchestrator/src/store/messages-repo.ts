import type { StatementSync } from 'node:sqlite';
import { repairOrphanToolCalls, type RepairOrphanToolCallsResult } from '@fugue/core';
import type { CanonicalMessage } from '@fugue/protocol';
import { asString, type DbConnection } from './db-connection.js';
import { inferRunIdFromMessageId, toStoredSessionMessage } from './row-mappers.js';
import type {
  AgentSessionMessageCache,
  CachedSessionMessageRow,
  InterruptedHistoryHealSummary,
  SqlRow,
  StoredSessionMessage
} from './types.js';

export {
  ATTACHED_FILE_BLOCK_REGEX,
  AUTO_RESUME_PROMPT_PREFIX,
  INTERRUPTED_TOOL_RESULT_CONTENT,
  formatAttachedFileContentBlock,
  healInterruptedToolCalls,
  isInternalSystemUserPromptText,
  splitUserBlocksAndFileAttachments
} from './message-helpers.js';

import {
  hydrateAgentSessionMessageCache,
  isRowContentIdentical,
  isSameRefAndMeta,
  runUpsertSessionRow,
  UPSERT_SESSION_MESSAGE_SQL
} from './message-helpers.js';

export class MessagesRepo {
  private readonly persistedMessagesByAgent = new Map<string, AgentSessionMessageCache>();
  private lastSessionWriteCount = 0;

  constructor(private readonly conn: DbConnection) {
    this.conn.onRollback(() => {
      this.persistedMessagesByAgent.clear();
    });
  }

  getLastSessionWriteCount(): number {
    return this.lastSessionWriteCount;
  }

  setLastSessionWriteCount(count: number): void {
    this.lastSessionWriteCount = count;
  }

  clearAgentCache(agentId: string): void {
    this.persistedMessagesByAgent.delete(agentId);
  }

  private getUpsertStmt(): StatementSync {
    return this.conn.prepare(UPSERT_SESSION_MESSAGE_SQL);
  }

  private loadPersistedSessionRows(agentId: string): AgentSessionMessageCache {
    const existing = this.persistedMessagesByAgent.get(agentId);
    if (existing) {
      return existing;
    }
    const cache = hydrateAgentSessionMessageCache(this.conn, agentId);
    this.persistedMessagesByAgent.set(agentId, cache);
    return cache;
  }

  /**
   * Single-message O(1) incremental upsert at a specific `seqOrder` slot.
   * Returns `true` when SQLite was updated, `false` when the slot was already identical.
   */
  upsertAgentMessage(params: {
    projectId: string;
    agentId: string;
    seqOrder: number;
    message: CanonicalMessage;
    runId?: string;
    modelId?: string;
  }): boolean {
    const written = this.appendOrUpdateAgentMessages({
      projectId: params.projectId,
      agentId: params.agentId,
      startIndex: params.seqOrder,
      messages: [params.message],
      ...(params.runId !== undefined ? { runId: params.runId } : {}),
      ...(params.modelId !== undefined ? { modelId: params.modelId } : {})
    });
    return written > 0;
  }

  /**
   * O(K) / O(1) incremental tail write: serializes and UPSERTs ONLY the dirty slice
   * starting at `startIndex` (`0`-based `seq_order`), avoiding O(N) history traversal.
   */
  appendOrUpdateAgentMessages(params: {
    projectId: string;
    agentId: string;
    startIndex: number;
    messages: readonly CanonicalMessage[];
    runId?: string;
    modelId?: string;
  }): number {
    const startIndex = Math.max(0, Math.floor(params.startIndex));
    if (params.messages.length === 0) {
      this.lastSessionWriteCount = 0;
      return 0;
    }

    let writeCount = 0;
    this.conn.withTransaction(() => {
      const cache = this.loadPersistedSessionRows(params.agentId);
      const upsertStmt = this.getUpsertStmt();

      for (let offset = 0; offset < params.messages.length; offset += 1) {
        const msg = params.messages[offset];
        if (!msg) continue;
        const slot = startIndex + offset;
        const prevAtSlot = cache.bySeq.get(slot);
        const prevById = cache.byId.get(msg.id);

        const resolvedRunId =
          prevById?.runId ?? inferRunIdFromMessageId(msg.id) ?? params.runId ?? null;
        const resolvedModelId = msg.originModelId ?? prevById?.modelId ?? params.modelId ?? null;
        const resolvedOriginProvider = msg.originProvider ?? prevById?.originProvider ?? null;
        const resolvedOriginEngineType = msg.originEngineType ?? prevById?.originEngineType ?? null;
        const resolvedHandoffSummaryJson =
          msg.handoffSummary !== undefined
            ? JSON.stringify(msg.handoffSummary)
            : (prevById?.handoffSummaryJson ?? null);
        const resolvedPeerOriginJson =
          msg.peerOrigin !== undefined
            ? JSON.stringify(msg.peerOrigin)
            : (prevById?.peerOriginJson ?? null);
        const resolvedReferencedPeersJson =
          msg.referencedPeers && msg.referencedPeers.length > 0
            ? JSON.stringify(msg.referencedPeers)
            : (prevById?.referencedPeersJson ?? null);

        if (
          isSameRefAndMeta(
            prevAtSlot,
            msg,
            resolvedRunId,
            resolvedModelId,
            resolvedOriginProvider,
            resolvedOriginEngineType,
            resolvedHandoffSummaryJson,
            resolvedPeerOriginJson,
            resolvedReferencedPeersJson
          )
        ) {
          continue;
        }

        const nextRow: CachedSessionMessageRow = {
          messageId: msg.id,
          runId: resolvedRunId,
          modelId: resolvedModelId,
          originProvider: resolvedOriginProvider,
          originEngineType: resolvedOriginEngineType,
          handoffSummaryJson: resolvedHandoffSummaryJson,
          peerOriginJson: resolvedPeerOriginJson,
          referencedPeersJson: resolvedReferencedPeersJson,
          role: msg.role,
          turnIndex: msg.turnIndex,
          blocksJson: JSON.stringify(msg.blocks),
          createdAt: msg.createdAt,
          msgRef: msg
        };

        if (prevAtSlot !== undefined && isRowContentIdentical(prevAtSlot, nextRow)) {
          prevAtSlot.msgRef = msg;
          continue;
        }

        if (prevAtSlot && prevAtSlot.messageId !== nextRow.messageId) {
          cache.byId.delete(prevAtSlot.messageId);
        }
        cache.bySeq.set(slot, nextRow);
        cache.byId.set(nextRow.messageId, nextRow);

        runUpsertSessionRow(upsertStmt, params.projectId, params.agentId, slot, nextRow);
        writeCount += 1;
      }
    });

    this.lastSessionWriteCount = writeCount;
    return writeCount;
  }

  /**
   * Incremental tail truncation: deletes canonical rows with `seq_order >= keepCount`
   * (or `seq_order > afterSeqOrder`) without touching surviving prefix rows.
   */
  truncateAgentMessagesAfter(params: {
    agentId: string;
    keepCount?: number;
    afterSeqOrder?: number;
  }): number {
    const cutoff =
      params.keepCount !== undefined
        ? Math.max(0, Math.floor(params.keepCount))
        : params.afterSeqOrder !== undefined
          ? Math.max(0, Math.floor(params.afterSeqOrder) + 1)
          : 0;

    let removedCount = 0;
    this.conn.withTransaction(() => {
      const delRes = this.conn
        .prepare('DELETE FROM session_messages WHERE agent_id = ? AND seq_order >= ?')
        .run(params.agentId, cutoff);
      removedCount = Number(delRes.changes ?? 0);

      const cache = this.persistedMessagesByAgent.get(params.agentId);
      if (cache) {
        for (const [slot, row] of Array.from(cache.bySeq.entries())) {
          if (slot >= cutoff) {
            cache.bySeq.delete(slot);
            if (cache.byId.get(row.messageId) === row) {
              cache.byId.delete(row.messageId);
            }
          }
        }
      }
    });

    this.lastSessionWriteCount = removedCount;
    return removedCount;
  }

  /**
   * O(1) per-changed-row incremental reconciliation of an agent's session ledger.
   * Unchanged rows are skipped without SQLite writes; changed/appended slots use
   * `INSERT ... ON CONFLICT(agent_id, seq_order) DO UPDATE`; rewind shrinks prune
   * only removed tail slots (`seq_order >= messages.length`).
   */
  replaceAgentMessages(params: {
    projectId: string;
    agentId: string;
    messages: readonly CanonicalMessage[];
    runId?: string;
    modelId?: string;
  }): void {
    let writeCount = 0;
    this.conn.withTransaction(() => {
      const cache = this.loadPersistedSessionRows(params.agentId);
      const upsertStmt = this.getUpsertStmt();
      const nextBySeq = new Map<number, CachedSessionMessageRow>();
      const nextById = new Map<string, CachedSessionMessageRow>();

      for (let i = 0; i < params.messages.length; i += 1) {
        const msg = params.messages[i];
        if (!msg) continue;
        const prevAtSlot = cache.bySeq.get(i);
        const parentHealedId =
          msg.role === 'tool'
            ? msg.id.replace(/_(?:repaired_tool|healed_tool_result)(?:_\d+)?$/, '')
            : undefined;
        const prevMeta =
          cache.byId.get(msg.id) ??
          (parentHealedId && parentHealedId !== msg.id ? cache.byId.get(parentHealedId) : undefined);
        const resolvedRunId =
          prevMeta?.runId ?? inferRunIdFromMessageId(msg.id) ?? params.runId ?? null;
        const resolvedModelId = msg.originModelId ?? prevMeta?.modelId ?? params.modelId ?? null;
        const resolvedOriginProvider = msg.originProvider ?? prevMeta?.originProvider ?? null;
        const resolvedOriginEngineType = msg.originEngineType ?? prevMeta?.originEngineType ?? null;
        const resolvedHandoffSummaryJson =
          msg.handoffSummary !== undefined
            ? JSON.stringify(msg.handoffSummary)
            : (prevMeta?.handoffSummaryJson ?? null);
        const resolvedPeerOriginJson =
          msg.peerOrigin !== undefined
            ? JSON.stringify(msg.peerOrigin)
            : (prevMeta?.peerOriginJson ?? null);
        const resolvedReferencedPeersJson =
          msg.referencedPeers && msg.referencedPeers.length > 0
            ? JSON.stringify(msg.referencedPeers)
            : (prevMeta?.referencedPeersJson ?? null);

        if (
          prevAtSlot !== undefined &&
          isSameRefAndMeta(
            prevAtSlot,
            msg,
            resolvedRunId,
            resolvedModelId,
            resolvedOriginProvider,
            resolvedOriginEngineType,
            resolvedHandoffSummaryJson,
            resolvedPeerOriginJson,
            resolvedReferencedPeersJson
          )
        ) {
          nextBySeq.set(i, prevAtSlot);
          nextById.set(prevAtSlot.messageId, prevAtSlot);
          continue;
        }

        const nextRow: CachedSessionMessageRow = {
          messageId: msg.id,
          runId: resolvedRunId,
          modelId: resolvedModelId,
          originProvider: resolvedOriginProvider,
          originEngineType: resolvedOriginEngineType,
          handoffSummaryJson: resolvedHandoffSummaryJson,
          peerOriginJson: resolvedPeerOriginJson,
          referencedPeersJson: resolvedReferencedPeersJson,
          role: msg.role,
          turnIndex: msg.turnIndex,
          blocksJson:
            prevAtSlot !== undefined && prevAtSlot.msgRef === msg
              ? prevAtSlot.blocksJson
              : JSON.stringify(msg.blocks),
          createdAt: msg.createdAt,
          msgRef: msg
        };
        nextBySeq.set(i, nextRow);
        nextById.set(nextRow.messageId, nextRow);

        if (prevAtSlot !== undefined && isRowContentIdentical(prevAtSlot, nextRow)) {
          continue;
        }

        runUpsertSessionRow(upsertStmt, params.projectId, params.agentId, i, nextRow);
        writeCount += 1;
      }

      let hasTrailingSlots = cache.bySeq.size > params.messages.length;
      if (!hasTrailingSlots) {
        for (const slot of cache.bySeq.keys()) {
          if (slot >= params.messages.length) {
            hasTrailingSlots = true;
            break;
          }
        }
      }
      if (hasTrailingSlots) {
        const delRes = this.conn
          .prepare('DELETE FROM session_messages WHERE agent_id = ? AND seq_order >= ?')
          .run(params.agentId, params.messages.length);
        writeCount += Number(delRes.changes ?? 0);
      }

      this.persistedMessagesByAgent.set(params.agentId, { bySeq: nextBySeq, byId: nextById });
    });
    this.lastSessionWriteCount = writeCount;
  }

  listAgentMessagesWithMeta(agentId: string): StoredSessionMessage[] {
    const rows = this.conn
      .prepare(
        `SELECT agent_id, project_id, seq_order, message_id, run_id, model_id, origin_provider,
                origin_engine_type, handoff_summary_json, peer_origin_json, referenced_peers_json,
                role, turn_index, blocks_json, created_at
           FROM session_messages
          WHERE agent_id = ?
          ORDER BY seq_order ASC`
      )
      .all(agentId) as SqlRow[];
    return rows.map(toStoredSessionMessage);
  }

  listAgentMessages(agentId: string): CanonicalMessage[] {
    return this.listAgentMessagesWithMeta(agentId).map((entry) => entry.message);
  }

  healAgentMessages(projectId: string, agentId: string): RepairOrphanToolCallsResult {
    const existing = this.listAgentMessages(agentId);
    if (existing.length === 0) {
      return { messages: [], repairedCount: 0, repairedCallIds: [] };
    }
    const repaired = repairOrphanToolCalls(existing);
    if (repaired.repairedCount > 0) {
      this.replaceAgentMessages({ projectId, agentId, messages: repaired.messages });
    }
    return repaired;
  }

  healAllInterruptedAgentHistories(): InterruptedHistoryHealSummary {
    const candidates = this.conn
      .prepare(
        `SELECT DISTINCT agent_id, project_id
           FROM session_messages
          WHERE role = 'assistant'
            AND blocks_json LIKE '%"tool_call"%'`
      )
      .all() as SqlRow[];

    let healedAgents = 0;
    let repairedToolCalls = 0;
    for (const row of candidates) {
      const res = this.healAgentMessages(
        asString(row.project_id, 'project_id'),
        asString(row.agent_id, 'agent_id')
      );
      if (res.repairedCount > 0) {
        healedAgents += 1;
        repairedToolCalls += res.repairedCount;
      }
    }
    return { healedAgents, repairedToolCalls };
  }
}
