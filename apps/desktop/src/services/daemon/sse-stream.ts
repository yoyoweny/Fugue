import type { EnvelopeSubscriber } from '../../index';
import { buildDaemonHttpError } from './rpc-transport';
import {
  buildSseRequestSpec,
  isAbortError,
  processSseChunk,
  sleepAbortable,
  type SseCursorState
} from './sse-parser';
import type {
  EventStreamStatus,
  EventStreamSubscription,
  FetchFn
} from './types';

export interface SseStreamTransportConfig {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly daemonToken: string;
  readonly fetchImpl: FetchFn;
  readonly defaultReconnectDelayMs: number;
  readonly defaultMaxReconnectAttempts: number;
  readonly defaultSseStaleTimeoutMs: number;
}

export interface OpenSseSubscriptionOptions {
  scope: 'all' | 'project';
  projectId?: string;
  lastSeenSeq?: number;
  lastSeenSeqByProject?: Readonly<Record<string, number>>;
  getProjectCursors?: () => Readonly<Record<string, number>>;
  clientId?: string;
  onEnvelope: EnvelopeSubscriber;
  onError?: (error: Error) => void;
  onStatusChange?: (status: EventStreamStatus) => void;
  onReconnect?: () => void;
  autoReconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectAttempts?: number;
  staleTimeoutMs?: number;
}

export const MAX_SSE_RECONNECT_DELAY_MS = 30_000;

export function computeSseReconnectDelayMs(baseDelayMs: number, attempt: number): number {
  const safeBase = Number.isFinite(baseDelayMs) && baseDelayMs > 0 ? baseDelayMs : 1_000;
  const exp = Math.min(
    MAX_SSE_RECONNECT_DELAY_MS,
    safeBase * Math.pow(2, Math.min(6, Math.max(0, attempt - 1)))
  );
  const jitterCap = Math.min(400, Math.floor(exp * 0.2));
  const jitter = jitterCap > 0 ? Math.floor(Math.random() * jitterCap) : 0;
  return Math.min(MAX_SSE_RECONNECT_DELAY_MS, Math.round(exp + jitter));
}

export function openSseSubscription(
  transport: SseStreamTransportConfig,
  options: OpenSseSubscriptionOptions
): EventStreamSubscription {
  const state: SseCursorState = {
    useGlobalScope: options.scope === 'all',
    cursor: Math.max(0, Math.floor(options.lastSeenSeq ?? 0)),
    cursorByProject: new Map<string, number>()
  };

  if (options.lastSeenSeqByProject) {
    for (const [projId, seq] of Object.entries(options.lastSeenSeqByProject)) {
      if (typeof seq === 'number' && Number.isFinite(seq) && seq >= 0) {
        state.cursorByProject.set(projId, Math.floor(seq));
      }
    }
  }
  if (options.projectId && state.cursor > 0) {
    state.cursorByProject.set(
      options.projectId,
      Math.max(state.cursorByProject.get(options.projectId) ?? 0, state.cursor)
    );
  }

  let closed = false;
  const subscriptionCloseController = new AbortController();
  let activeController: AbortController | undefined;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let staleTimer: ReturnType<typeof setTimeout> | undefined;
  const autoReconnect = options.autoReconnect ?? true;
  const reconnectDelayMs = options.reconnectDelayMs ?? transport.defaultReconnectDelayMs;
  const maxReconnectAttempts = options.maxReconnectAttempts ?? transport.defaultMaxReconnectAttempts;
  const staleTimeoutMs = options.staleTimeoutMs ?? transport.defaultSseStaleTimeoutMs;

  const clearStaleTimer = (): void => {
    if (staleTimer !== undefined) {
      clearTimeout(staleTimer);
      staleTimer = undefined;
    }
  };

  const cancelActiveReader = (): void => {
    const readerToCancel = activeReader;
    activeReader = undefined;
    if (readerToCancel) {
      void readerToCancel.cancel().catch(() => undefined);
    }
  };

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    clearStaleTimer();
    // CRITICAL for macOS WKWebView (NSURLSession): explicitly cancel the active stream reader
    // BEFORE aborting fetch so WebKit immediately releases the HTTP/1.1 TCP socket slot.
    cancelActiveReader();
    subscriptionCloseController.abort();
    activeController?.abort();
    options.onStatusChange?.('closed');
  };

  const done = (async () => {
    let hasConnectedOnce = false;
    let errorAttempts = 0;
    let eofAttempts = 0;
    let lastReportedErrorKey: string | undefined;
    const healthySessionThresholdMs = 5_000;
    const emitErrorDeduped = (err: Error, force = false): void => {
      const status = (err as { status?: unknown }).status;
      const key = `${typeof status === 'number' ? status : ''}:${err.message}`;
      if (!force && key === lastReportedErrorKey) {
        return;
      }
      lastReportedErrorKey = key;
      options.onError?.(err);
    };

    while (!closed) {
      const controller = new AbortController();
      activeController = controller;
      let stalled = false;
      const isInitialConnect = !hasConnectedOnce && errorAttempts === 0 && eofAttempts === 0;
      options.onStatusChange?.(isInitialConnect ? 'connecting' : 'reconnecting');

      try {
        const { url, headers } = buildSseRequestSpec(
          {
            baseUrl: transport.baseUrl,
            daemonToken: transport.daemonToken,
            defaultClientId: transport.clientId,
            clientId: options.clientId,
            projectId: options.projectId,
            getProjectCursors: options.getProjectCursors
          },
          state
        );

        const response = await transport.fetchImpl(url, {
          method: 'GET',
          headers,
          signal: controller.signal
        });
        if (closed) {
          void response.body?.cancel?.().catch(() => undefined);
          return;
        }

        if (!response.ok) {
          // Graceful backward-compat fallback if an older daemon does not support `scope=all`.
          if (state.useGlobalScope && response.status === 400 && options.projectId) {
            state.useGlobalScope = false;
            continue;
          }

          const streamDesc = state.useGlobalScope
            ? 'global stream'
            : `project "${options.projectId ?? ''}"`;
          const httpErr = await buildDaemonHttpError(
            response,
            `Local engine event stream subscription failed for ${streamDesc}`
          );
          if (closed) {
            return;
          }
          options.onStatusChange?.('error');
          emitErrorDeduped(httpErr);
          // Non-retryable auth/client errors stop immediately.
          if (
            httpErr.status === 400 ||
            httpErr.status === 401 ||
            httpErr.status === 403 ||
            httpErr.status === 404
          ) {
            closed = true;
            return;
          }
          throw httpErr;
        }

        if (!response.body) {
          throw new Error('Local engine event stream response did not include a readable body stream.');
        }

        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        errorAttempts = 0;
        lastReportedErrorKey = undefined;
        const connectedAt = Date.now();
        options.onStatusChange?.('connected');
        if (isReconnect) {
          options.onReconnect?.();
        }

        const reader = response.body.getReader();
        activeReader = reader;
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let streamFinishedNormally = false;

        const armStaleWatchdog = (): void => {
          clearStaleTimer();
          if (!Number.isFinite(staleTimeoutMs) || staleTimeoutMs <= 0 || closed) {
            return;
          }
          staleTimer = setTimeout(() => {
            staleTimer = undefined;
            if (closed) {
              return;
            }
            stalled = true;
            cancelActiveReader();
            controller.abort();
          }, staleTimeoutMs);
          (staleTimer as { unref?: () => void }).unref?.();
        };

        try {
          while (!closed) {
            armStaleWatchdog();
            const { value, done: streamDone } = await reader.read();
            clearStaleTimer();
            if (closed) {
              break;
            }
            if (streamDone) {
              streamFinishedNormally = true;
              break;
            }
            if (value && value.byteLength > 0) {
              buffer += decoder.decode(value, { stream: true });
              buffer = processSseChunk(buffer, false, state, options.onEnvelope);
            }
          }
        } finally {
          clearStaleTimer();
          if (activeReader === reader) {
            activeReader = undefined;
          }
          if (!streamFinishedNormally) {
            await reader.cancel().catch(() => undefined);
          }
          try {
            reader.releaseLock();
          } catch {
            // Reader may already be released after cancel/abort.
          }
        }

        // Flush final decoder bytes and any complete trailing SSE frame.
        if (!closed) {
          buffer += decoder.decode();
          if (buffer.trim().length > 0) {
            processSseChunk(buffer, true, state, options.onEnvelope);
          }
        }

        if (closed || !autoReconnect) {
          if (!closed) {
            closed = true;
            options.onStatusChange?.('closed');
          }
          return;
        }

        if (stalled || Date.now() - connectedAt >= healthySessionThresholdMs) {
          eofAttempts = 0;
        }
        eofAttempts += 1;
        if (eofAttempts > maxReconnectAttempts) {
          closed = true;
          options.onStatusChange?.('error');
          const streamDesc = state.useGlobalScope
            ? 'global stream'
            : `project "${options.projectId ?? ''}"`;
          emitErrorDeduped(
            new Error(
              `Local engine event stream for ${streamDesc} closed unexpectedly after ${maxReconnectAttempts} reconnect attempt(s).`
            ),
            true
          );
          return;
        }

        await sleepAbortable(
          computeSseReconnectDelayMs(reconnectDelayMs, eofAttempts),
          subscriptionCloseController.signal
        );
      } catch (err) {
        if (closed) {
          return;
        }
        if (stalled && autoReconnect) {
          // Watchdog triggered on a silent stall: reconnect cleanly without counting as fatal abort.
          errorAttempts = 0;
          await sleepAbortable(Math.min(reconnectDelayMs, 500), subscriptionCloseController.signal);
          continue;
        }
        if (isAbortError(err)) {
          return;
        }
        const error = err instanceof Error ? err : new Error(String(err));
        emitErrorDeduped(error);

        if (!autoReconnect) {
          closed = true;
          options.onStatusChange?.('error');
          return;
        }

        errorAttempts += 1;
        if (errorAttempts > maxReconnectAttempts) {
          closed = true;
          options.onStatusChange?.('error');
          return;
        }

        await sleepAbortable(
          computeSseReconnectDelayMs(reconnectDelayMs, errorAttempts),
          subscriptionCloseController.signal
        );
      }
    }
  })();

  return {
    close,
    getLastSeenSeq: () => state.cursor,
    getProjectCursors: () => Object.fromEntries(state.cursorByProject.entries()),
    done
  };
}
