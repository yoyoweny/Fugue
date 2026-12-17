import { looksLikeHtmlBody, ProviderHttpError } from './http-errors.js';

export interface SseEvent {
  event?: string;
  data: string;
}

export const DEFAULT_SSE_IDLE_TIMEOUT_MS = 120_000;

export interface ReadSseEventsOptions {
  /** Optional abort signal that immediately cancels the stream reader and terminates iteration. */
  signal?: AbortSignal;
  /** Maximum idle gap (ms) waiting for the next chunk before failing (default: 120_000; <= 0 disables). */
  idleTimeoutMs?: number;
  /** When true, rejects HTTP 200 HTML error pages masquerading as SSE streams (`P1-14`). */
  rejectHtmlBody?: boolean;
  /** Human-readable provider label used in HTML gateway error messages. */
  providerLabel?: string;
}

function createAbortError(message = 'Provider stream aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

type StreamChunkReadResult = Awaited<
  ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>
>;

async function readChunkWithGuards(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal | undefined,
  idleTimeoutMs: number
): Promise<StreamChunkReadResult> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const useTimeout = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0;
  if (!signal && !useTimeout) {
    return reader.read();
  }

  const readPromise = reader.read();

  return new Promise<StreamChunkReadResult>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal?.removeEventListener('abort', onAbort);
    };

    const failAndCancel = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      void readPromise.catch(() => undefined);
      void reader.cancel().catch(() => undefined);
      reject(err);
    };

    const onAbort = (): void => {
      failAndCancel(createAbortError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (useTimeout) {
      timer = setTimeout(() => {
        failAndCancel(
          new Error(`Provider SSE stream stalled with no data for ${idleTimeoutMs}ms.`)
        );
      }, idleTimeoutMs);
      (timer as { unref?: () => void }).unref?.();
    }

    readPromise.then(
      (result) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve(result);
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(err);
      }
    );
  });
}

/**
 * Streaming WHATWG-compliant SSE parser safe across arbitrary UTF-8 and line chunk splits,
 * guarded by AbortSignal cancellation and per-chunk idle timeout.
 */
export async function* readSseEvents(
  body: ReadableStream<Uint8Array>,
  options: ReadSseEventsOptions = {}
): AsyncIterable<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const signal = options.signal;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_SSE_IDLE_TIMEOUT_MS;
  const rejectHtmlBody = options.rejectHtmlBody === true;
  const providerLabel = options.providerLabel ?? 'Provider';

  let lineBuffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];
  let streamEnded = false;
  let inspectedHeaderPrefix = false;
  let leadingRawSample = '';

  try {
    while (true) {
      const { done, value } = await readChunkWithGuards(reader, signal, idleTimeoutMs);
      if (value !== undefined) {
        const decodedChunk = decoder.decode(value, { stream: true });
        if (rejectHtmlBody && !inspectedHeaderPrefix) {
          leadingRawSample += decodedChunk;
          if (looksLikeHtmlBody(leadingRawSample)) {
            throw new ProviderHttpError(
              `${providerLabel} upstream gateway returned HTML instead of an SSE stream.`,
              502,
              leadingRawSample.slice(0, 500)
            );
          }
          if (leadingRawSample.trimStart().length >= 32) {
            inspectedHeaderPrefix = true;
          }
        }
        lineBuffer += decodedChunk;
      }
      if (done) {
        streamEnded = true;
        const tailDecoded = decoder.decode();
        if (rejectHtmlBody && !inspectedHeaderPrefix) {
          leadingRawSample += tailDecoded;
          if (looksLikeHtmlBody(leadingRawSample)) {
            throw new ProviderHttpError(
              `${providerLabel} upstream gateway returned HTML instead of an SSE stream.`,
              502,
              leadingRawSample.slice(0, 500)
            );
          }
          inspectedHeaderPrefix = true;
        }
        lineBuffer += tailDecoded;
      }

      let newlineIdx = lineBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const rawLine = lineBuffer.slice(0, newlineIdx);
        lineBuffer = lineBuffer.slice(newlineIdx + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

        if (line.length === 0) {
          if (dataLines.length > 0) {
            const eventPayload: SseEvent = {
              data: dataLines.join('\n'),
              ...(currentEvent !== undefined ? { event: currentEvent } : {})
            };
            dataLines = [];
            currentEvent = undefined;
            yield eventPayload;
          } else {
            currentEvent = undefined;
          }
        } else if (line.startsWith('data:')) {
          const afterColon = line.slice(5);
          dataLines.push(afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon);
        } else if (line.startsWith('event:')) {
          const afterColon = line.slice(6);
          currentEvent = (afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon).trim();
        }

        newlineIdx = lineBuffer.indexOf('\n');
      }

      if (done) {
        const trailingLine = lineBuffer.endsWith('\r') ? lineBuffer.slice(0, -1) : lineBuffer;
        lineBuffer = '';

        if (trailingLine.startsWith('data:')) {
          const afterColon = trailingLine.slice(5);
          dataLines.push(afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon);
        } else if (trailingLine.startsWith('event:')) {
          const afterColon = trailingLine.slice(6);
          currentEvent = (afterColon.startsWith(' ') ? afterColon.slice(1) : afterColon).trim();
        }

        if (dataLines.length > 0) {
          const eventPayload: SseEvent = {
            data: dataLines.join('\n'),
            ...(currentEvent !== undefined ? { event: currentEvent } : {})
          };
          dataLines = [];
          currentEvent = undefined;
          yield eventPayload;
        }
        break;
      }
    }
  } finally {
    if (!streamEnded) {
      await reader.cancel().catch(() => undefined);
    }
    try {
      reader.releaseLock();
    } catch {
      // Reader may already be released after cancel.
    }
  }
}
