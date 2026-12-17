import { appendBoardEntry } from './board-service.js';
import {
  collectAllMemberAgentIds,
  entryMentionsAlias,
  formatBoardEntriesForWakeup
} from './helpers.js';
import type {
  SwarmAutoResumeOptions,
  SwarmAutoResumeResult,
  SwarmServiceContext,
  SwarmSessionInternal
} from './types.js';

export function clearWatchdog(session: SwarmSessionInternal): void {
  if (session.watchdogTimer) {
    clearTimeout(session.watchdogTimer);
    session.watchdogTimer = undefined;
  }
}

export function shutdownAllSwarmSessions(ctx: SwarmServiceContext): void {
  for (const session of ctx.sessionsBySwarmId.values()) {
    clearWatchdog(session);
    session.waiters.clear();
  }
}

export function maybeScheduleWatchdog(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal
): void {
  if (ctx.isClosed() || ctx.stallTimeoutMs <= 0 || session.status !== 'active') {
    clearWatchdog(session);
    return;
  }

  const activeWorkers = Array.from(session.workersByName.values()).filter(
    (w) => w.state !== 'done' && w.state !== 'stopped'
  );
  if (activeWorkers.length === 0) {
    clearWatchdog(session);
    return;
  }

  const memberIds = collectAllMemberAgentIds(session);
  const anyRunning = memberIds.some((id) => ctx.sessionHost.isAgentRunning(id));
  if (anyRunning) {
    clearWatchdog(session);
    return;
  }

  const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
  if (session.watchdogLastNudgedSeq === latestSeq) {
    return;
  }

  clearWatchdog(session);
  session.watchdogTimer = setTimeout(() => {
    session.watchdogTimer = undefined;
    void fireWatchdogCheck(ctx, session);
  }, ctx.stallTimeoutMs);
  session.watchdogTimer.unref?.();
}

export async function fireWatchdogCheck(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal
): Promise<void> {
  if (ctx.isClosed() || session.status !== 'active') {
    return;
  }
  const activeWorkers = Array.from(session.workersByName.values()).filter(
    (w) => w.state !== 'done' && w.state !== 'stopped'
  );
  if (activeWorkers.length === 0) {
    return;
  }

  const memberIds = collectAllMemberAgentIds(session);
  if (memberIds.some((id) => ctx.sessionHost.isAgentRunning(id))) {
    return;
  }
  if (ctx.sessionHost.hasPendingHumanInteraction?.(memberIds)) {
    maybeScheduleWatchdog(ctx, session);
    return;
  }

  const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
  if (session.watchdogLastNudgedSeq === latestSeq) {
    return;
  }

  const summaryLines = activeWorkers.map(
    (w) => `- @${w.name} (${w.modelId}): state=${w.state}, turns=${w.turnsCompleted}`
  );
  const entry = appendBoardEntry(ctx, session, {
    authorName: 'watchdog',
    authorAgentId: 'system:swarm_watchdog',
    content: [
      `@coordinator [Swarm Watchdog] All swarm members are idle while ${activeWorkers.length} worker(s) remain active:`,
      ...summaryLines,
      'Review worker progress, post follow-up instructions, or retire finished workers with swarm_retire_worker.'
    ].join('\n'),
    mentions: ['coordinator']
  });

  session.watchdogLastNudgedSeq = entry.seq;
  session.waiters.delete(session.coordinatorAgentId);
  session.updatedAt = ctx.nowFn();
  ctx.emitSwarmUpdated(session);

  const expectedStopGen = session.stopGeneration;
  if (ctx.isClosed() || session.status !== 'active') {
    return;
  }
  const wakeupPrompt = [
    `[Swarm Watchdog Wakeup | swarm=${session.swarmId} | board=#${entry.seq}]`,
    entry.content
  ].join('\n\n');

  if (session.stopGeneration === expectedStopGen && session.status === 'active') {
    await ctx.sessionHost
      .deliverSwarmMessage(session.projectId, session.coordinatorAgentId, wakeupPrompt)
      .catch(() => {});
  }
}

/**
 * Automatically resumes interrupted active Swarm sessions after an app update or
 * daemon restart, waking workers that were mid-task or have unread board mentions and waking
 * the coordinator when workers are awaiting review/retirement.
 */
export async function autoResumeInterruptedSwarms(
  ctx: SwarmServiceContext,
  options?: SwarmAutoResumeOptions
): Promise<SwarmAutoResumeResult> {
  const resumedSwarmIds: string[] = [];
  const resumedAgentIds: string[] = [];
  const maxAgeMs = options?.maxAgeMs ?? 30 * 60 * 1000;

  for (const session of ctx.sessionsBySwarmId.values()) {
    if (ctx.isClosed()) {
      break;
    }
    if (session.status !== 'active') {
      continue;
    }
    if (ctx.nowFn() - session.updatedAt > maxAgeMs) {
      continue;
    }

    let resumedAnyInSession = false;
    const latestSeq = session.boardMessages[session.boardMessages.length - 1]?.seq ?? 0;
    const activeWorkers = Array.from(session.workersByName.values()).filter(
      (w) => w.state !== 'done' && w.state !== 'stopped'
    );

    for (const worker of activeWorkers) {
      if (ctx.sessionHost.isAgentRunning(worker.agentId)) {
        resumedAnyInSession = true;
        continue;
      }
      const workerAgent = ctx.orchestrator.store.getAgent(worker.agentId);
      if (!workerAgent || (options?.canRunModel && !options.canRunModel(workerAgent))) {
        continue;
      }
      const wasInterrupted = ctx.interruptedWorkerAgentsOnBoot.has(worker.agentId);
      const hasUnreadMention = session.boardMessages.some(
        (entry) =>
          entry.seq > (worker.lastBoardSeq ?? 0) &&
          entry.authorAgentId !== worker.agentId &&
          entryMentionsAlias(entry, worker.name)
      );
      if (!wasInterrupted && worker.turnsCompleted > 0 && !hasUnreadMention) {
        continue;
      }

      worker.state = 'working';
      session.updatedAt = ctx.nowFn();
      ctx.emitSwarmUpdated(session);

      const recentEntries = session.boardMessages.slice(-5);
      const resumePrompt = [
        `[Swarm Auto-Resume After App Restart | swarm=${session.swarmId} | role=@${worker.name} | latestSeq=#${latestSeq}]`,
        'Fugue restarted while this Swarm was active. Inspect current workspace/board state and continue your owned assignment without repeating already-completed work.',
        ...(recentEntries.length > 0
          ? ['Recent Swarm board messages:', formatBoardEntriesForWakeup(recentEntries)]
          : [])
      ].join('\n\n');

      await ctx.sessionHost
        .deliverSwarmMessage(session.projectId, worker.agentId, resumePrompt)
        .then((res) => {
          if (res.launched || res.queued) {
            resumedAnyInSession = true;
            resumedAgentIds.push(worker.agentId);
          }
        })
        .catch(() => {});
    }

    const anyWorkerRunning = activeWorkers.some((w) => ctx.sessionHost.isAgentRunning(w.agentId));
    if (!anyWorkerRunning && !ctx.sessionHost.isAgentRunning(session.coordinatorAgentId)) {
      const coordAgent = ctx.orchestrator.store.getAgent(session.coordinatorAgentId);
      if (coordAgent && (!options?.canRunModel || options.canRunModel(coordAgent))) {
        const recentEntries = session.boardMessages.slice(-6);
        const coordPrompt = [
          `[Swarm Auto-Resume After App Restart | swarm=${session.swarmId} | role=@coordinator | latestSeq=#${latestSeq}]`,
          'Fugue restarted while this Swarm session was active. Review worker status and recent board messages, dispatch follow-ups or retire finished workers with swarm_retire_worker, and complete the synthesis.',
          ...(recentEntries.length > 0
            ? ['Recent Swarm board messages:', formatBoardEntriesForWakeup(recentEntries)]
            : [])
        ].join('\n\n');

        await ctx.sessionHost
          .deliverSwarmMessage(session.projectId, session.coordinatorAgentId, coordPrompt)
          .then((res) => {
            if (res.launched || res.queued) {
              resumedAnyInSession = true;
              resumedAgentIds.push(session.coordinatorAgentId);
            }
          })
          .catch(() => {});
      }
    }

    if (resumedAnyInSession) {
      resumedSwarmIds.push(session.swarmId);
    }
    maybeScheduleWatchdog(ctx, session);
  }

  ctx.interruptedWorkerAgentsOnBoot.clear();
  return { resumedSwarmIds, resumedAgentIds };
}
