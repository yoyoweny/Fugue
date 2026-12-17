import type { SwarmBoardEntry } from '@fugue/protocol';
import {
  entryMentionsAlias,
  formatBoardEntriesForWakeup,
  resolveMemberAlias,
  resolveMentionAliases
} from './helpers.js';
import type { SwarmServiceContext, SwarmSessionInternal } from './types.js';

export function appendBoardEntry(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal,
  params: {
    authorName: string;
    authorAgentId: string;
    content: string;
    mentions: string[];
  }
): SwarmBoardEntry {
  const now = ctx.nowFn();
  const seq = session.boardMessages.length + 1;
  const entry: SwarmBoardEntry = {
    seq,
    authorName: params.authorName,
    authorAgentId: params.authorAgentId,
    content: params.content,
    mentions: [...params.mentions],
    timestamp: now
  };
  session.boardMessages.push(entry);

  // Mirror into SQLite board_messages for persistence without firing duplicate orchestrator wakeups.
  try {
    const mentionAgentIds: string[] = [];
    for (const alias of params.mentions) {
      if (alias === 'coordinator') {
        mentionAgentIds.push(session.coordinatorAgentId);
      } else if (alias === 'all') {
        mentionAgentIds.push(session.coordinatorAgentId);
        for (const w of session.workersByName.values()) {
          mentionAgentIds.push(w.agentId);
        }
      } else {
        const w = session.workersByName.get(alias);
        if (w) {
          mentionAgentIds.push(w.agentId);
        }
      }
    }
    const knownAuthor =
      params.authorAgentId === session.coordinatorAgentId ||
      session.workersByAgentId.has(params.authorAgentId)
        ? params.authorAgentId
        : undefined;
    ctx.orchestrator.store.insertBoardMessage({
      groupId: session.groupId,
      ...(knownAuthor !== undefined ? { authorAgentId: knownAuthor } : {}),
      mentions: [...new Set(mentionAgentIds)],
      content: `[${params.authorName}] ${params.content}`,
      createdAt: now
    });
  } catch {
    // Best-effort SQLite mirroring (never fails in-memory swarm coordination).
  }

  return entry;
}

export async function postBoardMessage(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal,
  authorAgentId: string,
  content: string,
  explicitMentions?: readonly string[]
): Promise<{
  swarmId: string;
  entry: SwarmBoardEntry;
  wokenMembers: string[];
}> {
  const authorName = resolveMemberAlias(session, authorAgentId);
  const resolvedMentions = resolveMentionAliases(session, content, explicitMentions);

  const entry = appendBoardEntry(ctx, session, {
    authorName,
    authorAgentId,
    content,
    mentions: resolvedMentions
  });

  const authorWorker = session.workersByAgentId.get(authorAgentId);
  if (authorWorker) {
    authorWorker.lastBoardSeq = entry.seq;
  }

  ctx.clearWatchdog(session);
  session.watchdogLastNudgedSeq = -1;
  session.updatedAt = ctx.nowFn();

  const wokenMembers: string[] = [];
  const wakeupTargets: Array<{ agentId: string; alias: string; sinceSeq: number }> = [];

  const candidates: Array<{ agentId: string; alias: string; eligible: boolean }> = [
    {
      agentId: session.coordinatorAgentId,
      alias: 'coordinator',
      eligible: session.coordinatorAgentId !== authorAgentId
    }
  ];
  for (const worker of session.workersByName.values()) {
    candidates.push({
      agentId: worker.agentId,
      alias: worker.name,
      eligible:
        worker.agentId !== authorAgentId &&
        worker.state !== 'done' &&
        worker.state !== 'stopped'
    });
  }

  for (const candidate of candidates) {
    if (!candidate.eligible) {
      continue;
    }
    const mentioned = entryMentionsAlias(entry, candidate.alias);
    const waiter = session.waiters.get(candidate.agentId);
    const waiterMatched =
      waiter !== undefined &&
      entry.seq > waiter.sinceSeq &&
      (!waiter.mentionsOnly || mentioned);

    if (mentioned || waiterMatched) {
      const sinceSeq = waiter?.sinceSeq ?? entry.seq - 1;
      session.waiters.delete(candidate.agentId);
      const worker = session.workersByAgentId.get(candidate.agentId);
      if (worker && worker.state !== 'done') {
        worker.state = 'working';
      }
      wokenMembers.push(candidate.alias);
      wakeupTargets.push({
        agentId: candidate.agentId,
        alias: candidate.alias,
        sinceSeq
      });
    }
  }

  const expectedStopGen = session.stopGeneration;
  ctx.emitSwarmUpdated(session);

  for (const target of wakeupTargets) {
    if (ctx.isClosed() || session.status !== 'active' || session.stopGeneration !== expectedStopGen) {
      break;
    }
    const relevantEntries = session.boardMessages.filter((msg) => msg.seq > target.sinceSeq);
    const entriesToDeliver = relevantEntries.length > 0 ? relevantEntries : [entry];
    const wakeupPrompt = [
      `[Swarm Board Update | swarm=${session.swarmId} | latestSeq=#${entry.seq}]`,
      formatBoardEntriesForWakeup(entriesToDeliver)
    ].join('\n\n');

    await ctx.sessionHost
      .deliverSwarmMessage(session.projectId, target.agentId, wakeupPrompt)
      .catch(() => {});
  }

  return {
    swarmId: session.swarmId,
    entry,
    wokenMembers
  };
}

export function readBoardEntries(
  session: SwarmSessionInternal,
  sinceSeq: number,
  limit: number
): {
  swarmId: string;
  latestSeq: number;
  count: number;
  entries: SwarmBoardEntry[];
} {
  const filtered = session.boardMessages.filter((entry) => entry.seq > sinceSeq);
  const entries = filtered.slice(0, limit);
  const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
  return {
    swarmId: session.swarmId,
    latestSeq,
    count: entries.length,
    entries
  };
}

export function registerBoardWaiter(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal,
  agentId: string,
  sinceSeq: number,
  mentionsOnly: boolean
): Record<string, unknown> {
  if (session.status !== 'active') {
    return {
      sleeping: false,
      swarmStatus: session.status,
      message: `Swarm "${session.swarmId}" is already ${session.status}.`
    };
  }

  const alias = resolveMemberAlias(session, agentId);
  const unseen = session.boardMessages.filter((entry) => {
    if (entry.seq <= sinceSeq) return false;
    if (entry.authorAgentId === agentId) return false;
    if (!mentionsOnly) return true;
    return entryMentionsAlias(entry, alias);
  });

  const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
  if (unseen.length > 0) {
    return {
      wokeImmediately: true,
      latestSeq,
      entries: unseen
    };
  }

  session.waiters.set(agentId, {
    agentId,
    alias,
    sinceSeq,
    mentionsOnly,
    registeredAt: ctx.nowFn()
  });

  const worker = session.workersByAgentId.get(agentId);
  if (worker) {
    worker.lastBoardSeq = Math.max(worker.lastBoardSeq ?? 0, sinceSeq);
    if (worker.state !== 'done' && worker.state !== 'waiting') {
      worker.state = 'waiting';
      session.updatedAt = ctx.nowFn();
      ctx.emitSwarmUpdated(session);
    } else {
      ctx.persistSession(session);
    }
  }

  ctx.maybeScheduleWatchdog(session);

  return {
    sleeping: true,
    swarmId: session.swarmId,
    sinceSeq,
    mentionsOnly,
    latestSeq,
    instruction:
      'Wait registered (0 tokens consumed while asleep). End your current turn now without calling more tools; you will be automatically woken when a matching board post arrives.'
  };
}
