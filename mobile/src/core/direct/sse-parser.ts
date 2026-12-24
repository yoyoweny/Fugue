import type { MobileFetchResponseLike } from '../relay/types';

export interface ParsedSseEvent {
  event?: string;
  data: string;
}

export interface ProgressiveXhrLike {
  readyState: number;
  status: number;
  responseText: string;
  onreadystatechange: ((ev?: unknown) => void) | null;
  onprogress: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  ontimeout?: ((ev?: unknown) => void) | null;
  open: (method: string, url: string, async?: boolean) => void;
  setRequestHeader: (name: string, value: string) => void;
  send: (body?: string | null) => void;
  abort: () => void;
}

export interface ProgressiveXhrSseOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  xhrFactory?: () => ProgressiveXhrLike;
  onOpen?: () => void;
  onEvent: (event: ParsedSseEvent) => void;
  onError?: (error: Error) => void;
  onClose?: () => void;
}

/**
 * Stateful incremental SSE line/event parser shared by ReadableStream and XHR transports.
 */
export function createSseFrameParser(): {
  consume: (chunkText: string, finalFlush: boolean) => ParsedSseEvent[];
} {
  let buffer = '';
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const flushFrame = (): ParsedSseEvent | null => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return null;
    }
    const frame: ParsedSseEvent = {
      ...(eventName ? { event: eventName } : {}),
      data: dataLines.join('\n')
    };
    eventName = undefined;
    dataLines = [];
    return frame;
  };

  return {
    consume(chunkText: string, finalFlush: boolean): ParsedSseEvent[] {
      buffer += chunkText;
      const emitted: ParsedSseEvent[] = [];
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
        const rawLine = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

        if (line === '') {
          const frame = flushFrame();
          if (frame) emitted.push(frame);
          continue;
        }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          eventName = line.slice('event:'.length).trim();
        } else if (line.startsWith('data:')) {
          const val = line.slice('data:'.length);
          dataLines.push(val.startsWith(' ') ? val.slice(1) : val);
        }
      }

      if (finalFlush) {
        if (buffer.length > 0) {
          const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
          buffer = '';
          if (line.startsWith('data:')) {
            const val = line.slice('data:'.length);
            dataLines.push(val.startsWith(' ') ? val.slice(1) : val);
          }
        }
        const tail = flushFrame();
        if (tail) emitted.push(tail);
      }
      return emitted;
    }
  };
}

/**
 * Progressive SSE stream client over XMLHttpRequest (`readyState === 3` + `onprogress`).
 * React Native's built-in `fetch` lacks `response.body.getReader()`, so long-lived SSE streams
 * must use incremental `responseText` slicing to deliver events before EOF.
 */
export function openProgressiveXhrSse(
  url: string,
  options: ProgressiveXhrSseOptions
): { close: () => void } {
  let closed = false;
  let opened = false;
  let settled = false;
  let consumedOffset = 0;
  const parser = createSseFrameParser();

  const factory =
    options.xhrFactory ??
    (typeof XMLHttpRequest !== 'undefined'
      ? () => new XMLHttpRequest() as unknown as ProgressiveXhrLike
      : null);

  let xhr: ProgressiveXhrLike | null = null;

  const cleanupSignal = (): void => {
    options.signal?.removeEventListener('abort', onAbortSignal);
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    cleanupSignal();
    if (xhr) {
      xhr.onreadystatechange = null;
      xhr.onprogress = null;
      xhr.onerror = null;
      if (xhr.ontimeout) xhr.ontimeout = null;
      try {
        xhr.abort();
      } catch {
        // Ignore abort cleanup errors.
      }
    }
  };

  const onAbortSignal = (): void => {
    close();
  };

  if (options.signal?.aborted) {
    closed = true;
    return { close };
  }
  options.signal?.addEventListener('abort', onAbortSignal, { once: true });

  const failOnce = (err: Error): void => {
    if (closed || settled) return;
    settled = true;
    cleanupSignal();
    options.onError?.(err);
  };

  if (!factory) {
    failOnce(new Error('XMLHttpRequest is unavailable'));
    return { close };
  }

  const drainIncremental = (finalFlush: boolean): void => {
    if (closed || !xhr || xhr.readyState < 3) return;
    if (xhr.status < 200 || xhr.status >= 300) return;
    if (!opened) {
      opened = true;
      options.onOpen?.();
    }
    const text = typeof xhr.responseText === 'string' ? xhr.responseText : '';
    const delta = text.length > consumedOffset ? text.slice(consumedOffset) : '';
    if (text.length > consumedOffset) {
      consumedOffset = text.length;
    }
    if (!delta && !finalFlush) return;
    for (const ev of parser.consume(delta, finalFlush)) {
      if (closed) break;
      options.onEvent(ev);
    }
  };

  try {
    xhr = factory();
    xhr.open(options.method ?? 'GET', url, true);
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      xhr.setRequestHeader(key, value);
    }
    xhr.onprogress = () => {
      drainIncremental(false);
    };
    xhr.onreadystatechange = () => {
      if (closed || !xhr) return;
      if (xhr.readyState === 3) {
        drainIncremental(false);
      } else if (xhr.readyState === 4) {
        if (options.signal?.aborted) {
          close();
          return;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          drainIncremental(true);
          if (!closed && !settled) {
            settled = true;
            cleanupSignal();
            options.onClose?.();
          }
        } else {
          failOnce(new Error(`SSE HTTP ${xhr.status || 0}`));
        }
      }
    };
    xhr.onerror = () => failOnce(new Error('SSE XHR network error'));
    xhr.ontimeout = () => failOnce(new Error('SSE XHR timeout'));
    xhr.send(options.body ?? null);
  } catch (err) {
    failOnce(err instanceof Error ? err : new Error(String(err)));
  }

  return { close };
}

/**
 * Universal SSE frame iterator supporting both Web `ReadableStream` (`response.body.getReader()`)
 * and full-body fallback for React Native bridge implementations where `response.body` is null.
 */
export async function* readUniversalSseEvents(
  response: MobileFetchResponseLike,
  signal?: AbortSignal
): AsyncGenerator<ParsedSseEvent, void, undefined> {
  const parser = createSseFrameParser();

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        if (signal?.aborted) {
          throw new Error('Aborted');
        }
        const { done, value } = await reader.read();
        if (done) {
          for (const ev of parser.consume(decoder.decode(), true)) {
            yield ev;
          }
          break;
        }
        for (const ev of parser.consume(decoder.decode(value, { stream: true }), false)) {
          yield ev;
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore reader release errors on cancelled streams.
      }
    }
    return;
  }

  const fullText = await response.text();
  if (signal?.aborted) {
    throw new Error('Aborted');
  }
  for (const ev of parser.consume(fullText, true)) {
    yield ev;
  }
}
