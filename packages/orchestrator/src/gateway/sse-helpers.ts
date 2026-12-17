import type { EventEnvelope } from '@fugue/protocol';
import { isRecord } from '../rpc/rpc-utils.js';

export function parseNonNegativeInt(raw: string | null | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export function parseGlobalProjectCursors(
  rawHeader: string | string[] | undefined,
  rawQuery: string | null
): { provided: false } | { provided: true; cursors: Map<string, number> } | { error: string } {
  const candidate = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) ?? rawQuery ?? undefined;
  if (candidate === undefined) {
    return { provided: false };
  }
  const trimmed = candidate.trim();
  if (trimmed.length === 0) {
    return { provided: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { error: 'Invalid X-Fugue-Project-Cursors JSON payload.' };
  }
  if (!isRecord(parsed)) {
    return { error: 'X-Fugue-Project-Cursors must be a JSON object mapping projectId to seq.' };
  }
  const cursors = new Map<string, number>();
  for (const [projId, rawSeq] of Object.entries(parsed)) {
    const cleanId = projId.trim();
    if (!cleanId) {
      continue;
    }
    if (typeof rawSeq !== 'number' || !Number.isSafeInteger(rawSeq) || rawSeq < 0) {
      return {
        error: `Cursor for project "${cleanId}" must be a non-negative safe integer.`
      };
    }
    cursors.set(cleanId, rawSeq);
  }
  return { provided: true, cursors };
}

export function mergeProjectBacklogQueues(queues: EventEnvelope[][]): EventEnvelope[] {
  const nonEmpty = queues
    .filter((q) => q.length > 0)
    .map((events) => ({ events, index: 0 }));
  if (nonEmpty.length === 0) {
    return [];
  }
  if (nonEmpty.length === 1) {
    return nonEmpty[0]!.events;
  }

  const merged: EventEnvelope[] = [];
  while (true) {
    let bestIdx = -1;
    let bestEnv: EventEnvelope | undefined;
    for (let i = 0; i < nonEmpty.length; i += 1) {
      const slot = nonEmpty[i]!;
      if (slot.index >= slot.events.length) {
        continue;
      }
      const candidate = slot.events[slot.index]!;
      if (
        !bestEnv ||
        candidate.timestamp < bestEnv.timestamp ||
        (candidate.timestamp === bestEnv.timestamp &&
          (candidate.projectId < bestEnv.projectId ||
            (candidate.projectId === bestEnv.projectId && candidate.seq < bestEnv.seq)))
      ) {
        bestEnv = candidate;
        bestIdx = i;
      }
    }
    if (bestIdx === -1 || !bestEnv) {
      break;
    }
    merged.push(bestEnv);
    nonEmpty[bestIdx]!.index += 1;
  }
  return merged;
}

export function formatSseFrame(envelope: EventEnvelope): string {
  return `id: ${envelope.seq}\nevent: ${envelope.payload.type}\ndata: ${JSON.stringify(envelope)}\n\n`;
}
