import type { RepairOrphanToolCallsResult } from '@fugue/core';
import type {
  AgentEventPayload,
  CanonicalMessage,
  EventEnvelope,
  PersistedPendingApproval,
  SessionGetHistoryRpcResult,
  SessionSearchMessagesRpcParams,
  SessionSearchMessagesRpcResult,
  UserChoiceRequest
} from '@fugue/protocol';
import {
  migrateAndPruneLegacyEventDeltas,
  type LegacyDeltaMigrationSummary
} from '../legacy-migration.js';
import { buildAgentHistory, type LiveAcpHandleOverlay } from './history-builder.js';
import { queryAgentMessages, searchSessionMessages } from './message-search.js';
import { OrchestratorStoreBase } from './store-base.js';
import type {
  InterruptedHistoryHealSummary,
  OrchestratorStoreOptions,
  StoredSessionMessage
} from './types.js';

/**
 * Embedded SQLite WAL persistence facade for Layer 2 multi-project isolation,
 * collaboration groups, blackboard task DAGs, directed board messaging,
 * ordered project event logs, canonical session messages, and Swarm topology.
 */
export class OrchestratorStore extends OrchestratorStoreBase {
  private readonly startupMigrationSummary: LegacyDeltaMigrationSummary;
  private readonly startupHealSummary: InterruptedHistoryHealSummary;

  constructor(dbPathOrOptions: string | OrchestratorStoreOptions = ':memory:') {
    const dbPath = typeof dbPathOrOptions === 'string' ? dbPathOrOptions : dbPathOrOptions.dbPath;
    super(dbPath);

    // P0-05: Transactionally reconstruct & verify legacy event_log-only runs BEFORE pruning deltas.
    this.startupMigrationSummary = migrateAndPruneLegacyEventDeltas(
      this.conn.db,
      (fn) => this.withTransaction(fn),
      1_000
    );
    // v0.5.2: Self-heal any interrupted/orphan `tool_call` histories left behind on restart.
    this.startupHealSummary = this.healAllInterruptedAgentHistories();
    this.messagesRepo.setLastSessionWriteCount(0);
    if (
      this.startupMigrationSummary.prunedDeltaRows > 0 ||
      this.startupHealSummary.repairedToolCalls > 0
    ) {
      this.checkpointWal();
    }
  }

  get legacyMigrationSummary(): LegacyDeltaMigrationSummary {
    return this.startupMigrationSummary;
  }

  get interruptedHistoryHealSummary(): InterruptedHistoryHealSummary {
    return this.startupHealSummary;
  }

  get lastMessageWriteCount(): number {
    return this.messagesRepo.getLastSessionWriteCount();
  }

  get path(): string {
    return this.conn.dbPath;
  }

  getJournalMode(): string {
    return this.conn.getJournalMode();
  }

  listTableNames(): string[] {
    return this.conn.listTableNames();
  }

  withTransaction<T>(fn: () => T): T {
    return this.conn.withTransaction(fn);
  }

  checkpointWal(): void {
    this.conn.checkpointWal();
  }

  runIncrementalVacuum(pages = 500): void {
    this.conn.runIncrementalVacuum(pages);
  }

  getDatabaseStorageStats() {
    return this.conn.getDatabaseStorageStats();
  }

  close(): void {
    this.conn.close();
  }

  // Ordered Project Event Log & Unresolved Interactions
  appendEvent<T extends AgentEventPayload>(params: {
    projectId: string;
    agentId: string;
    groupId?: string;
    runId: string;
    payload: T;
    timestamp?: number;
  }): EventEnvelope<T> {
    return this.eventsRepo.appendEvent(params);
  }

  recordEphemeralDeltaEvent<T extends Extract<AgentEventPayload, { type: 'message.delta' }>>(params: {
    projectId: string;
    agentId: string;
    groupId?: string;
    runId: string;
    payload: T;
    timestamp?: number;
  }): EventEnvelope<T> {
    return this.eventsRepo.recordEphemeralDeltaEvent(params);
  }

  listEventsSince(projectId: string, lastSeenSeq: number, limit?: number): EventEnvelope[] {
    return this.eventsRepo.listEventsSince(projectId, lastSeenSeq, limit);
  }

  listAgentEvents(
    projectId: string,
    agentId: string,
    options?: { afterSeq?: number; excludeDeltas?: boolean; limit?: number }
  ): EventEnvelope[] {
    return this.eventsRepo.listAgentEvents(projectId, agentId, options);
  }

  getLatestEventSeq(projectId: string): number {
    return this.eventsRepo.getLatestEventSeq(projectId);
  }

  getLatestAgentEventSeqByRunPrefix(
    projectId: string,
    agentId: string,
    runIdPrefix: string
  ): number {
    return this.eventsRepo.getLatestAgentEventSeqByRunPrefix(projectId, agentId, runIdPrefix);
  }

  getProjectLastEventSeq(projectId: string): number {
    return this.eventsRepo.getProjectLastEventSeq(projectId);
  }

  pruneOldDeltaEvents(projectId: string, maxEventRows = 25_000): number {
    return this.eventsRepo.pruneOldDeltaEvents(projectId, maxEventRows);
  }

  listUnresolvedApprovalEvents(
    projectId: string,
    agentId: string
  ): Array<PersistedPendingApproval & { groupId?: string }> {
    return this.eventsRepo.listUnresolvedApprovalEvents(projectId, agentId);
  }

  findUnresolvedApprovalEvent(
    projectId: string,
    agentId: string,
    callId: string,
    runId?: string
  ): (PersistedPendingApproval & { groupId?: string }) | undefined {
    return this.eventsRepo.findUnresolvedApprovalEvent(projectId, agentId, callId, runId);
  }

  listUnresolvedChoiceEvents(
    projectId: string,
    agentId: string
  ): Array<UserChoiceRequest & { groupId?: string }> {
    return this.eventsRepo.listUnresolvedChoiceEvents(projectId, agentId);
  }

  findUnresolvedChoiceEvent(
    projectId: string,
    agentId: string,
    callId: string,
    runId?: string
  ): (UserChoiceRequest & { groupId?: string }) | undefined {
    return this.eventsRepo.findUnresolvedChoiceEvent(projectId, agentId, callId, runId);
  }

  // Persistent Session Messages, Search & Clean UI History Hydration
  getLastSessionWriteCount(): number {
    return this.messagesRepo.getLastSessionWriteCount();
  }

  upsertAgentMessage(params: {
    projectId: string;
    agentId: string;
    seqOrder: number;
    message: CanonicalMessage;
    runId?: string;
    modelId?: string;
  }): boolean {
    return this.messagesRepo.upsertAgentMessage(params);
  }

  appendOrUpdateAgentMessages(params: {
    projectId: string;
    agentId: string;
    startIndex: number;
    messages: readonly CanonicalMessage[];
    runId?: string;
    modelId?: string;
  }): number {
    return this.messagesRepo.appendOrUpdateAgentMessages(params);
  }

  truncateAgentMessagesAfter(params: {
    agentId: string;
    keepCount?: number;
    afterSeqOrder?: number;
  }): number {
    return this.messagesRepo.truncateAgentMessagesAfter(params);
  }

  replaceAgentMessages(params: {
    projectId: string;
    agentId: string;
    messages: readonly CanonicalMessage[];
    runId?: string;
    modelId?: string;
  }): void {
    this.messagesRepo.replaceAgentMessages(params);
  }

  listAgentMessagesWithMeta(agentId: string): StoredSessionMessage[] {
    return this.messagesRepo.listAgentMessagesWithMeta(agentId);
  }

  listAgentMessages(agentId: string): CanonicalMessage[] {
    return this.messagesRepo.listAgentMessages(agentId);
  }

  healAgentMessages(projectId: string, agentId: string): RepairOrphanToolCallsResult {
    return this.messagesRepo.healAgentMessages(projectId, agentId);
  }

  healAllInterruptedAgentHistories(): InterruptedHistoryHealSummary {
    return this.messagesRepo.healAllInterruptedAgentHistories();
  }

  queryAgentMessages(
    agentId: string,
    options?: { startTurn?: number; endTurn?: number; query?: string; limit?: number }
  ): CanonicalMessage[] {
    return queryAgentMessages(this.conn, agentId, options);
  }

  searchMessages(params: SessionSearchMessagesRpcParams): SessionSearchMessagesRpcResult {
    return searchSessionMessages(this.conn, params);
  }

  getAgentHistory(
    projectId: string,
    agentId: string,
    options?: {
      limit?: number;
      beforeMessageId?: string;
      livePendingApprovals?: readonly PersistedPendingApproval[];
      livePendingChoices?: readonly UserChoiceRequest[];
      liveAcpHandle?: LiveAcpHandleOverlay;
    }
  ): SessionGetHistoryRpcResult {
    return buildAgentHistory(
      {
        events: this.eventsRepo,
        messages: this.messagesRepo,
        checkpoints: this.checkpointsRepo,
        agents: this.agentsRepo,
        engineHandles: this.engineHandlesRepo
      },
      projectId,
      agentId,
      options
    );
  }
}
