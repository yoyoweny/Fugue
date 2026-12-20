import type { KnowledgeCollection, KnowledgeDocumentMeta } from '@fugue/protocol';
import { mergeReasoningEffortsFromAgents } from '../helpers/preferences-storage';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID, GLOBAL_SSE_SCOPE } from './types';

export async function refreshLiveProject(
  ctx: WorkbenchStoreContext,
  projectId: string
): Promise<void> {
  const client = ctx.getClient();
  if (!client || ctx.isDisposed()) {
    return;
  }
  const isStale = () => ctx.isDisposed() || ctx.getClient() !== client;
  try {
    const [agents, collabGroups, globalKbCollections, projectKbCollections] = await Promise.all([
      client.listAgents(projectId),
      client.listCollabGroups(projectId),
      client.listKbCollections({ scope: 'global' }).catch(() => []),
      client.listKbCollections({ projectId }).catch(() => [])
    ]);
    if (isStale()) return;

    const incomingKbMap = new Map<string, KnowledgeCollection>();
    for (const col of [...globalKbCollections, ...projectKbCollections]) {
      incomingKbMap.set(col.collectionId, col);
    }
    const incomingKbCollections = Array.from(incomingKbMap.values());

    const [members, tasks, boardMessages, docs] = await Promise.all([
      Promise.all(collabGroups.map((g) => client.listCollabMembers(g.groupId).catch(() => []))),
      Promise.all(collabGroups.map((g) => client.listGroupTasks(g.groupId).catch(() => []))),
      Promise.all(
        collabGroups.map((g) =>
          client.listBoardMessages({ groupId: g.groupId, limit: 100 }).catch(() => [])
        )
      ),
      Promise.all(
        incomingKbCollections.map((c) =>
          client.listKbDocuments({ collectionId: c.collectionId }).catch(() => [])
        )
      )
    ]);
    if (isStale()) return;

    const incomingMembers = members.flat();
    const incomingTasks = tasks.flat();
    const incomingBoard = boardMessages.flat();
    const incomingDocs = docs.flat();

    ctx.setState((prev) => {
      const preservedOtherAgents = prev.agents.filter((a) => a.projectId !== projectId);
      const mergedAgents = [...preservedOtherAgents, ...agents];

      const previousProjectGroupIds = new Set(
        prev.collabGroups.filter((g) => g.projectId === projectId).map((g) => g.groupId)
      );
      const refreshedGroupIds = new Set([
        ...previousProjectGroupIds,
        ...collabGroups.map((g) => g.groupId)
      ]);

      const mergedCollabGroups = [
        ...prev.collabGroups.filter((g) => g.projectId !== projectId),
        ...collabGroups
      ];
      const mergedCollabMembers = [
        ...prev.collabMembers.filter((m) => !refreshedGroupIds.has(m.groupId)),
        ...incomingMembers
      ];
      const mergedTasks = [
        ...prev.tasks.filter((t) => !refreshedGroupIds.has(t.groupId)),
        ...incomingTasks
      ];
      const mergedBoardMap = new Map<string, (typeof prev.boardMessages)[number]>();
      for (const msg of prev.boardMessages) {
        if (!refreshedGroupIds.has(msg.groupId)) {
          mergedBoardMap.set(`${msg.groupId}:${msg.msgSeq}`, msg);
        }
      }
      for (const msg of incomingBoard) {
        mergedBoardMap.set(`${msg.groupId}:${msg.msgSeq}`, msg);
      }
      const mergedBoardMessages = Array.from(mergedBoardMap.values()).sort(
        (a, b) => a.msgSeq - b.msgSeq
      );

      const preservedOtherKbCols = prev.kbCollections.filter(
        (c) => c.scope === 'project' && c.projectId !== projectId
      );
      const mergedKbColsMap = new Map<string, KnowledgeCollection>();
      for (const col of [...preservedOtherKbCols, ...incomingKbCollections]) {
        mergedKbColsMap.set(col.collectionId, col);
      }
      const refreshedColIds = new Set(incomingKbCollections.map((c) => c.collectionId));
      const mergedKbDocsMap = new Map<string, KnowledgeDocumentMeta>();
      for (const doc of prev.kbDocuments) {
        if (!refreshedColIds.has(doc.collectionId)) {
          mergedKbDocsMap.set(doc.docId, doc);
        }
      }
      for (const doc of incomingDocs) {
        mergedKbDocsMap.set(doc.docId, doc);
      }

      return {
        ...prev,
        agents: mergedAgents,
        reasoningEffortByAgent: mergeReasoningEffortsFromAgents(
          prev.reasoningEffortByAgent,
          agents
        ),
        collabGroups: mergedCollabGroups,
        collabMembers: mergedCollabMembers,
        tasks: mergedTasks,
        boardMessages: mergedBoardMessages,
        kbCollections: Array.from(mergedKbColsMap.values()),
        kbDocuments: Array.from(mergedKbDocsMap.values()),
        activeAgentId:
          prev.activeProjectId === projectId && !prev.newChatDraft
            ? (agents.find((a) => a.agentId === prev.activeAgentId)?.agentId ??
              agents[0]?.agentId ??
              '')
            : prev.activeAgentId
      };
    });
  } catch (err) {
    if (isStale()) return;
    ctx.setState((prev) => ({
      ...prev,
      statusBanner: `Failed to sync project ${projectId}: ${err instanceof Error ? err.message : String(err)}`
    }));
  }
}

export async function reconcileAfterReconnect(ctx: WorkbenchStoreContext): Promise<void> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (ctx.isDisposed() || state.connectionMode !== 'live' || !client) {
    return;
  }
  const activeAgent = state.agents.find((a) => a.agentId === state.activeAgentId);
  if (!activeAgent) {
    return;
  }
  await ctx.hydrateAgentHistory(activeAgent.projectId, activeAgent.agentId).catch(() => undefined);
  if (ctx.isDisposed() || ctx.getClient() !== client) {
    return;
  }
  void ctx.refreshSwarmSession(activeAgent.agentId).catch(() => undefined);
  if (activeAgent.projectId !== GENERAL_PROJECT_ID) {
    void ctx.refreshWorkspaceDiff(activeAgent.agentId);
  }
}

export function connectProjectStream(ctx: WorkbenchStoreContext, projectId: string): void {
  const client = ctx.getClient();
  if (!client) {
    return;
  }
  // Single multiplexed global SSE connection: switching projects NEVER tears down or opens
  // extra connections, and every connect/reconnect forwards `X-Fugue-Project-Cursors`
  // for zero-gap offline event replay (`ARCH-01` / `P1-13`).
  if (ctx.getActiveSubscription() && ctx.getActiveStreamProjectId() === GLOBAL_SSE_SCOPE) {
    return;
  }
  ctx.getActiveSubscription()?.close();
  ctx.setActiveStreamProjectId(GLOBAL_SSE_SCOPE);

  const isStale = () => ctx.isDisposed() || ctx.getClient() !== client;
  const sub = client.subscribeAllEvents({
    fallbackProjectId: projectId || GENERAL_PROJECT_ID,
    lastSeenSeqByProject: ctx.getProjectCursors(),
    getProjectCursors: () => ctx.getProjectCursors(),
    maxReconnectAttempts: Number.POSITIVE_INFINITY,
    onEnvelope: (envelope) => {
      if (isStale()) return;
      ctx.ingestEnvelope(envelope);
    },
    onReconnect: () => {
      if (isStale()) return;
      void reconcileAfterReconnect(ctx);
    },
    onStatusChange: (streamStatus) => {
      if (isStale()) return;
      ctx.setState((prev) => ({ ...prev, streamStatus }));
    },
    onError: (err) => {
      if (isStale()) return;
      ctx.setState((prev) => ({
        ...prev,
        statusBanner: `Local engine event stream warning: ${err.message}`
      }));
    }
  });
  ctx.setActiveSubscription(sub);
}
