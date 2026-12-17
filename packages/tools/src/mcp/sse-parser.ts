import {
  extractMatchingResponseFromPayload,
  McpTransportError,
  type JsonRpcId,
  type JsonRpcResponseMessage
} from './transport-types.js';

function parseSseDataEventBlock(block: string): string | undefined {
  const dataLines: string[] = [];
  for (const rawLine of block.split('\n')) {
    if (rawLine.startsWith(':') || rawLine.length === 0) {
      continue;
    }
    if (rawLine.startsWith('data:')) {
      const rest = rawLine.slice(5);
      dataLines.push(rest.startsWith(' ') ? rest.slice(1) : rest);
    }
  }
  if (dataLines.length === 0) {
    return undefined;
  }
  const joined = dataLines.join('\n').trim();
  return joined.length > 0 ? joined : undefined;
}

export async function readSseMatchingResponse(
  response: Response,
  expectedId: JsonRpcId,
  signal?: AbortSignal
): Promise<JsonRpcResponseMessage> {
  if (response.body === null || typeof response.body.getReader !== 'function') {
    const fullText = await response.text();
    const normalized = fullText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    for (const block of normalized.split('\n\n')) {
      const data = parseSseDataEventBlock(block);
      if (data === undefined) {
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      const match = extractMatchingResponseFromPayload(parsed, expectedId);
      if (match !== undefined) {
        return match;
      }
    }
    throw new McpTransportError(
      'PROTOCOL_ERROR',
      `MCP SSE response ended without a JSON-RPC reply for id=${String(expectedId)}.`
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const inspectBlock = (block: string): JsonRpcResponseMessage | undefined => {
    const data = parseSseDataEventBlock(block);
    if (data === undefined) {
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return undefined;
    }
    return extractMatchingResponseFromPayload(parsed, expectedId);
  };

  try {
    while (true) {
      if (signal?.aborted) {
        throw new Error('SSE stream aborted');
      }
      const { value, done } = await reader.read();
      if (signal?.aborted) {
        throw new Error('SSE stream aborted');
      }
      if (value !== undefined) {
        buffer += decoder.decode(value, { stream: !done });
        buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        let sepIdx = buffer.indexOf('\n\n');
        while (sepIdx !== -1) {
          const block = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          const match = inspectBlock(block);
          if (match !== undefined) {
            await reader.cancel().catch(() => undefined);
            return match;
          }
          sepIdx = buffer.indexOf('\n\n');
        }
      }

      if (done) {
        buffer += decoder.decode();
        buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (buffer.trim().length > 0) {
          const match = inspectBlock(buffer);
          if (match !== undefined) {
            return match;
          }
        }
        break;
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }

  throw new McpTransportError(
    'PROTOCOL_ERROR',
    `MCP SSE stream closed without a JSON-RPC reply for id=${String(expectedId)}.`
  );
}
