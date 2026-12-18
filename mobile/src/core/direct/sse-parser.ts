import type { MobileFetchResponseLike } from '../relay/types';

export interface ParsedSseEvent {
  event?: string;
  data: string;
}

/**
 * Universal SSE frame iterator supporting both Web `ReadableStream` (`response.body.getReader()`)
 * and full-body fallback for React Native bridge implementations where `response.body` is null.
 */
export async function* readUniversalSseEvents(
  response: MobileFetchResponseLike,
  signal?: AbortSignal
): AsyncGenerator<ParsedSseEvent, void, undefined> {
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

  const consumeLines = (chunkText: string, finalFlush: boolean): ParsedSseEvent[] => {
    buffer += chunkText;
    const emitted: ParsedSseEvent[] = [];
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
      const rawLine = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

      if (line === '') {
        const frame = flushFrame();
        if (frame) {
          emitted.push(frame);
        }
        continue;
      }
      if (line.startsWith(':')) {
        continue;
      }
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
      if (tail) {
        emitted.push(tail);
      }
    }
    return emitted;
  };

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
          const tailEvents = consumeLines(decoder.decode(), true);
          for (const ev of tailEvents) {
            yield ev;
          }
          break;
        }
        const events = consumeLines(decoder.decode(value, { stream: true }), false);
        for (const ev of events) {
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
  const events = consumeLines(fullText, true);
  for (const ev of events) {
    yield ev;
  }
}
