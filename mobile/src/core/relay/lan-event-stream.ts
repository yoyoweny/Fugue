import type { EventEnvelope } from '@fugue/protocol';
import { openProgressiveXhrSse, readUniversalSseEvents, type ParsedSseEvent } from '../direct/sse-parser';
import type { LanEndpointTarget, MobileFetchLike } from './types';
import { computeReconnectDelayMs } from './url-pairing';

const MAX_SCOPE_ALL_BACKOFF_ATTEMPTS = 10;
const SSE_BACKOFF_BASE_MS = 1_500;
const SSE_BACKOFF_MAX_MS = 30_000;
const PROJECT_POLL_INTERVAL_MS = 1_200;

export interface SubscribeLanProjectEventsOptions {
  endpoint: LanEndpointTarget;
  baseUrl: string;
  params: {
    projectId: string;
    scope?: 'all';
    lastSeenSeq?: number;
    clientId?: string;
    onGiveUp?: () => void;
  };
  hasCustomFetch: boolean;
  fetchImpl: MobileFetchLike;
  callRpc: <T>(
    endpoint: LanEndpointTarget,
    method: string,
    params?: unknown,
    signal?: AbortSignal
  ) => Promise<T>;
  onEvent: (envelope: EventEnvelope) => void;
}

export function createLanProjectEventSubscription(
  options: SubscribeLanProjectEventsOptions
): { close: () => void } {
  const { endpoint, baseUrl, params, hasCustomFetch, fetchImpl, callRpc, onEvent } = options;
  const controller = new AbortController();
  let closed = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let xhrHandle: { close: () => void } | null = null;
  let cursorSeq = Math.max(0, params.lastSeenSeq ?? 0);
  let reconnectAttempt = 0;

  const scheduleTimer = (delayMs: number, fn: () => void): void => {
    if (closed || pollTimer !== null) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (!closed) fn();
    }, delayMs);
  };

  const handleSseFrame = (frame: ParsedSseEvent): void => {
    if (!frame.data || frame.data === '[DONE]') return;
    try {
      const parsed = JSON.parse(frame.data) as
        | EventEnvelope
        | { type?: string; progress?: unknown };
      if (parsed && typeof parsed === 'object' && 'seq' in parsed && typeof parsed.seq === 'number') {
        reconnectAttempt = 0;
        if (parsed.seq > cursorSeq) cursorSeq = parsed.seq;
        onEvent(parsed as EventEnvelope);
      } else if (
        parsed &&
        typeof parsed === 'object' &&
        'type' in parsed &&
        parsed.type === 'acp.lifecycle.progress' &&
        'progress' in parsed &&
        parsed.progress
      ) {
        reconnectAttempt = 0;
        onEvent({
          projectId: params.projectId,
          agentId: '__acp__',
          runId: '',
          seq: cursorSeq,
          timestamp: Date.now(),
          payload: parsed as unknown as EventEnvelope['payload']
        });
      }
    } catch {
      // Skip keepalive or non-envelope frames.
    }
  };

  const scheduleScopeAllReconnect = (): void => {
    if (closed || controller.signal.aborted || pollTimer !== null) return;
    if (reconnectAttempt >= MAX_SCOPE_ALL_BACKOFF_ATTEMPTS) {
      closed = true;
      params.onGiveUp?.();
      return;
    }
    const delayMs = computeReconnectDelayMs(reconnectAttempt, SSE_BACKOFF_BASE_MS, SSE_BACKOFF_MAX_MS);
    reconnectAttempt += 1;
    scheduleTimer(delayMs, () => void runSse());
  };

  const startRpcFallback = (): void => {
    if (closed || controller.signal.aborted || pollTimer !== null) return;
    if (params.scope === 'all') {
      scheduleScopeAllReconnect();
      return;
    }
    const pollOnce = async (): Promise<void> => {
      if (closed || controller.signal.aborted) return;
      try {
        const res = await callRpc<{ events?: EventEnvelope[]; latestSeq?: number }>(
          endpoint,
          'session.subscribe',
          { projectId: params.projectId, afterSeq: cursorSeq },
          controller.signal
        );
        reconnectAttempt = 0;
        for (const ev of res?.events ?? []) {
          if (ev.seq > cursorSeq) {
            cursorSeq = ev.seq;
            onEvent(ev);
          }
        }
        if (typeof res?.latestSeq === 'number' && res.latestSeq > cursorSeq) {
          cursorSeq = res.latestSeq;
        }
        scheduleTimer(PROJECT_POLL_INTERVAL_MS, () => void pollOnce());
      } catch {
        if (closed || controller.signal.aborted) return;
        const delayMs = computeReconnectDelayMs(reconnectAttempt, SSE_BACKOFF_BASE_MS, SSE_BACKOFF_MAX_MS);
        reconnectAttempt += 1;
        scheduleTimer(delayMs, () => void runSse());
      }
    };
    void pollOnce();
  };

  const runSse = async (): Promise<void> => {
    if (closed || controller.signal.aborted) return;
    const query = new URLSearchParams();
    if (params.scope === 'all') query.set('scope', 'all');
    else query.set('projectId', params.projectId);
    query.set('lastSeenSeq', String(cursorSeq));
    if (params.clientId) query.set('clientId', params.clientId);
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (endpoint.token.trim()) {
      headers.Authorization = `Bearer ${endpoint.token.trim()}`;
    }
    const eventsUrl = `${baseUrl}/events?${query.toString()}`;

    if (!hasCustomFetch && typeof XMLHttpRequest !== 'undefined') {
      xhrHandle = openProgressiveXhrSse(eventsUrl, {
        headers,
        signal: controller.signal,
        onOpen: () => {
          if (!closed) reconnectAttempt = 0;
        },
        onEvent: (frame) => {
          if (!closed) handleSseFrame(frame);
        },
        onError: () => {
          if (!closed && !controller.signal.aborted) startRpcFallback();
        },
        onClose: () => {
          if (!closed && !controller.signal.aborted) startRpcFallback();
        }
      });
      return;
    }

    try {
      const res = await fetchImpl(eventsUrl, {
        method: 'GET',
        headers,
        signal: controller.signal
      });
      if (!res.ok || !res.body || typeof res.body.getReader !== 'function') {
        startRpcFallback();
        return;
      }
      reconnectAttempt = 0;
      for await (const frame of readUniversalSseEvents(res, controller.signal)) {
        if (closed) break;
        handleSseFrame(frame);
      }
      if (!closed && !controller.signal.aborted) {
        startRpcFallback();
      }
    } catch {
      if (!closed && !controller.signal.aborted) {
        startRpcFallback();
      }
    }
  };

  void runSse();

  return {
    close: () => {
      closed = true;
      xhrHandle?.close();
      xhrHandle = null;
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      controller.abort();
    }
  };
}
