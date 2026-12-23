import type { EventEnvelope } from '@fugue/protocol';
import type { EnvelopeSubscriber } from '../../index';

export interface ParsedSseEvent {
  id?: string;
  event?: string;
  data: string;
}

export interface SseCursorState {
  useGlobalScope: boolean;
  cursor: number;
  cursorByProject: Map<string, number>;
}

export interface SseRequestBuilderParams {
  baseUrl: string;
  daemonToken: string;
  defaultClientId: string;
  clientId?: string;
  projectId?: string;
  getProjectCursors?: () => Readonly<Record<string, number>>;
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      error instanceof DOMException &&
      error.name === 'AbortError')
  );
}

export function parseNonNegativeSeq(raw: string | undefined): number | undefined {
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

export function parseSseBlock(block: string): ParsedSseEvent | undefined {
  const lines = block.split('\n');
  let id: string | undefined;
  let event: string | undefined;
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0 || line.startsWith(':')) {
      continue;
    }

    const colonIndex = line.indexOf(':');
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }

    if (field === 'id') {
      id = value;
    } else if (field === 'event') {
      event = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0) {
    return undefined;
  }

  return {
    id,
    event,
    data: dataLines.join('\n')
  };
}

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function processSseChunk(
  buffer: string,
  flushRemainder: boolean,
  state: SseCursorState,
  onEnvelope: EnvelopeSubscriber
): string {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const remainder = flushRemainder ? '' : (parts.pop() ?? '');

  for (const rawBlock of parts) {
    const trimmed = rawBlock.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const parsedEvent = parseSseBlock(rawBlock);
    if (!parsedEvent) {
      continue;
    }

    const headerSeq = parseNonNegativeSeq(parsedEvent.id);
    let envelope: EventEnvelope;
    try {
      envelope = JSON.parse(parsedEvent.data) as EventEnvelope;
    } catch {
      if (!state.useGlobalScope && headerSeq !== undefined && headerSeq > state.cursor) {
        state.cursor = headerSeq;
      }
      continue;
    }

    const envelopeSeq =
      typeof envelope.seq === 'number' && Number.isSafeInteger(envelope.seq)
        ? envelope.seq
        : headerSeq;

    const isTransientLifecycleEvent =
      envelopeSeq === 0 && envelope.payload?.type === 'acp.lifecycle.progress';

    if (envelopeSeq !== undefined && !isTransientLifecycleEvent) {
      if (state.useGlobalScope) {
        const projKey = envelope.projectId;
        const prevProjSeq = state.cursorByProject.get(projKey) ?? 0;
        if (envelopeSeq <= prevProjSeq) {
          continue;
        }
        state.cursorByProject.set(projKey, envelopeSeq);
        if (envelopeSeq > state.cursor) {
          state.cursor = envelopeSeq;
        }
      } else {
        if (envelopeSeq <= state.cursor) {
          continue;
        }
        state.cursor = envelopeSeq;
        state.cursorByProject.set(
          envelope.projectId,
          Math.max(state.cursorByProject.get(envelope.projectId) ?? 0, envelopeSeq)
        );
      }
    }

    onEnvelope(envelope);
  }

  return remainder;
}

export function buildSseRequestSpec(
  params: SseRequestBuilderParams,
  state: SseCursorState
): { url: string; headers: Record<string, string> } {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.daemonToken}`,
    Accept: 'text/event-stream'
  };

  if (state.useGlobalScope) {
    const url = `${params.baseUrl}/events?scope=all&clientId=${encodeURIComponent(
      params.clientId ?? params.defaultClientId
    )}`;
    const externalCursors = params.getProjectCursors?.();
    if (externalCursors) {
      for (const [projId, seq] of Object.entries(externalCursors)) {
        if (
          projId.trim().length > 0 &&
          typeof seq === 'number' &&
          Number.isSafeInteger(seq) &&
          seq >= 0
        ) {
          const prev = state.cursorByProject.get(projId) ?? 0;
          if (seq > prev) {
            state.cursorByProject.set(projId, seq);
          }
        }
      }
    }
    const cursorPayload = Object.create(null) as Record<string, number>;
    for (const [projId, seq] of state.cursorByProject.entries()) {
      if (projId.trim().length > 0 && Number.isSafeInteger(seq) && seq >= 0) {
        Object.defineProperty(cursorPayload, projId, {
          value: seq,
          enumerable: true,
          configurable: true,
          writable: true
        });
      }
    }
    if (Object.keys(cursorPayload).length > 0) {
      headers['X-Fugue-Project-Cursors'] = JSON.stringify(cursorPayload);
    }
    return { url, headers };
  }

  const targetProjectId = params.projectId ?? '';
  const projectCursor = Math.max(state.cursor, state.cursorByProject.get(targetProjectId) ?? 0);
  state.cursor = projectCursor;
  const clientSuffix = params.clientId
    ? `&clientId=${encodeURIComponent(params.clientId)}`
    : '';
  const url = `${params.baseUrl}/events?projectId=${encodeURIComponent(
    targetProjectId
  )}&lastSeenSeq=${projectCursor}${clientSuffix}`;
  if (projectCursor > 0) {
    headers['Last-Event-ID'] = String(projectCursor);
  }
  return { url, headers };
}
