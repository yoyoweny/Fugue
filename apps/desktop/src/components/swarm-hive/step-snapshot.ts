import type {
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerState
} from '@fugue/protocol';
import {
  HEX_GAP,
  HEX_RADIUS_DENSE,
  HEX_RADIUS_STANDARD,
  SQRT3,
  getWorkerHexOffsets,
  shortenModelId
} from './layout-math';
import type { SwarmHiveEdge, SwarmHiveNode, SwarmHiveStepSnapshot } from './types';

function extractEntryMentions(entry: SwarmBoardEntry): string[] {
  const found = new Set<string>();
  for (const raw of entry.mentions ?? []) {
    const clean = raw.replace(/^@+/, '').trim().toLowerCase();
    if (clean) {
      found.add(clean);
    }
  }
  const regex = /@([a-zA-Z0-9_-]+)/g;
  let match: RegExpExecArray | null = regex.exec(entry.content);
  while (match !== null) {
    const name = match[1]?.trim().toLowerCase();
    if (name) {
      found.add(name);
    }
    match = regex.exec(entry.content);
  }
  return Array.from(found);
}

function resolveAuthorNodeId(entry: SwarmBoardEntry, session: SwarmSessionSnapshot): string {
  if (
    entry.authorAgentId === session.coordinatorAgentId ||
    entry.authorName.trim().toLowerCase() === 'coordinator'
  ) {
    return 'coordinator';
  }
  const byId = session.workers.find((w) => w.agentId === entry.authorAgentId);
  if (byId) {
    return byId.agentId;
  }
  const byName = session.workers.find(
    (w) => w.name.trim().toLowerCase() === entry.authorName.trim().toLowerCase()
  );
  return byName ? byName.agentId : 'coordinator';
}

function resolveMentionRecipientIds(
  mentions: readonly string[],
  senderId: string,
  session: SwarmSessionSnapshot
): string[] {
  const targets = new Set<string>();
  for (const mention of mentions) {
    if (mention === 'all') {
      for (const worker of session.workers) {
        if (worker.agentId !== senderId) {
          targets.add(worker.agentId);
        }
      }
      if (senderId !== 'coordinator') {
        targets.add('coordinator');
      }
      continue;
    }
    if (mention === 'coordinator') {
      if (senderId !== 'coordinator') {
        targets.add('coordinator');
      }
      continue;
    }
    const exact = session.workers.find((w) => w.name.trim().toLowerCase() === mention);
    if (exact && exact.agentId !== senderId) {
      targets.add(exact.agentId);
      continue;
    }
    // Prefix group match (e.g. @worker matches worker-1, worker-2)
    for (const w of session.workers) {
      if (w.agentId !== senderId && w.name.trim().toLowerCase().startsWith(`${mention}-`)) {
        targets.add(w.agentId);
      }
    }
  }

  // Unaddressed worker post reports back toward the coordinator hub
  if (targets.size === 0 && senderId !== 'coordinator') {
    targets.add('coordinator');
  }

  return Array.from(targets);
}

/**
 * Pure deterministic snapshot builder for the Swarm Hive SVG graph at any timeline step.
 */
export function buildSwarmHiveStepSnapshot(
  session: SwarmSessionSnapshot,
  requestedStepIndex: number
): SwarmHiveStepSnapshot {
  const totalSteps = session.boardMessages.length;
  const maxIdx = Math.max(0, totalSteps - 1);
  const stepIndex = Math.max(0, Math.min(maxIdx, Math.floor(requestedStepIndex)));
  const isLive = totalSteps === 0 || stepIndex === maxIdx;
  const activeEntry = totalSteps > 0 ? session.boardMessages[stepIndex] : undefined;

  const activeSenderId = activeEntry ? resolveAuthorNodeId(activeEntry, session) : undefined;
  const activeRecipientIds =
    activeEntry && activeSenderId
      ? resolveMentionRecipientIds(extractEntryMentions(activeEntry), activeSenderId, session)
      : [];

  // Derive point-in-time worker states (and promote finished `waiting` workers with `[done]` in Live mode)
  const workerStateById = new Map<string, SwarmWorkerState>();
  const doneAtStep = new Set<string>();
  const activeAtStep = new Set<string>();
  const scanEnd = totalSteps > 0 ? (isLive ? totalSteps - 1 : stepIndex) : -1;
  for (let i = 0; i <= scanEnd; i += 1) {
    const entry = session.boardMessages[i];
    if (!entry) {
      continue;
    }
    const authorId = resolveAuthorNodeId(entry, session);
    const mentions = extractEntryMentions(entry);
    const recipients = resolveMentionRecipientIds(mentions, authorId, session);
    if (authorId !== 'coordinator') {
      if (/\[done\]/i.test(entry.content)) {
        doneAtStep.add(authorId);
        activeAtStep.delete(authorId);
      } else {
        activeAtStep.add(authorId);
      }
    }
    for (const recipientId of recipients) {
      if (recipientId !== 'coordinator') {
        doneAtStep.delete(recipientId);
        activeAtStep.add(recipientId);
      }
    }
  }

  if (isLive) {
    for (const worker of session.workers) {
      const promotedState: SwarmWorkerState =
        worker.state === 'waiting' && doneAtStep.has(worker.agentId) ? 'done' : worker.state;
      workerStateById.set(worker.agentId, promotedState);
    }
  } else {
    for (const worker of session.workers) {
      if (doneAtStep.has(worker.agentId)) {
        workerStateById.set(worker.agentId, 'done');
      } else if (
        worker.agentId === activeSenderId ||
        activeRecipientIds.includes(worker.agentId) ||
        activeAtStep.has(worker.agentId)
      ) {
        workerStateById.set(worker.agentId, 'working');
      } else {
        workerStateById.set(worker.agentId, 'waiting');
      }
    }
  }

  let doneWorkerCount = 0;
  for (const worker of session.workers) {
    if (workerStateById.get(worker.agentId) === 'done') {
      doneWorkerCount += 1;
    }
  }

  const hexRadius = session.workers.length > 6 ? HEX_RADIUS_DENSE : HEX_RADIUS_STANDARD;
  const offsets = getWorkerHexOffsets(session.workers.length, hexRadius, HEX_GAP);
  const nodes: SwarmHiveNode[] = [
    {
      id: 'coordinator',
      kind: 'coordinator',
      label: 'Coordinator',
      subLabel:
        session.workers.length > 0 ? `${doneWorkerCount}/${session.workers.length} done` : 'Lead',
      state: 'coordinator',
      x: 0,
      y: 0,
      radius: hexRadius
    }
  ];

  session.workers.forEach((worker, idx) => {
    const [x, y] = offsets[idx] ?? [0, -(SQRT3 * hexRadius + HEX_GAP)];
    nodes.push({
      id: worker.agentId,
      kind: 'worker',
      label: worker.name,
      subLabel: shortenModelId(worker.modelId),
      state: workerStateById.get(worker.agentId) ?? worker.state,
      x,
      y,
      radius: hexRadius,
      worker
    });
  });

  const edges: SwarmHiveEdge[] = [];
  const edgeKeys = new Set<string>();

  if (activeSenderId) {
    for (const toId of activeRecipientIds) {
      if (toId === activeSenderId) {
        continue;
      }
      const key = `sent:${activeSenderId}->${toId}`;
      if (!edgeKeys.has(key)) {
        edgeKeys.add(key);
        edges.push({
          id: key,
          fromId: activeSenderId,
          toId,
          kind: 'sent'
        });
      }
    }
  }

  // Identify pending waiting-on links: a waiting worker whose last post mentioned an active peer
  if (totalSteps > 0) {
    const lastEntryByAuthor = new Map<string, SwarmBoardEntry>();
    for (let i = 0; i <= stepIndex; i += 1) {
      const entry = session.boardMessages[i];
      if (entry) {
        lastEntryByAuthor.set(resolveAuthorNodeId(entry, session), entry);
      }
    }
    for (const worker of session.workers) {
      if (workerStateById.get(worker.agentId) !== 'waiting') {
        continue;
      }
      const lastPost = lastEntryByAuthor.get(worker.agentId);
      if (!lastPost || /\[done\]/i.test(lastPost.content)) {
        continue;
      }
      const recipients = resolveMentionRecipientIds(
        extractEntryMentions(lastPost),
        worker.agentId,
        session
      );
      for (const toId of recipients) {
        if (toId === worker.agentId) {
          continue;
        }
        const alreadySent = edgeKeys.has(`sent:${worker.agentId}->${toId}`);
        const waitKey = `waiting:${worker.agentId}->${toId}`;
        if (!alreadySent && !edgeKeys.has(waitKey)) {
          edgeKeys.add(waitKey);
          edges.push({
            id: waitKey,
            fromId: worker.agentId,
            toId,
            kind: 'waiting'
          });
        }
      }
    }
  }

  return {
    stepIndex,
    totalSteps,
    isLive,
    ...(activeEntry ? { activeEntry } : {}),
    nodes,
    edges,
    doneWorkerCount,
    ...(activeSenderId ? { activeSenderId } : {}),
    activeRecipientIds
  };
}
