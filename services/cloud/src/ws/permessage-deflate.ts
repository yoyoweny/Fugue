import { constants, deflateRawSync, inflateRawSync } from 'node:zlib';

export const WS_DEFLATE_THRESHOLD_BYTES = 1024;
const RFC7692_SYNC_TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);

export class WsInflateLimitError extends Error {
  constructor(message = 'Compressed WebSocket message exceeds max payload limit') {
    super(message);
    this.name = 'WsInflateLimitError';
  }
}

export class WsInflateCorruptError extends Error {
  constructor(message = 'Invalid compressed WebSocket payload') {
    super(message);
    this.name = 'WsInflateCorruptError';
  }
}

/**
 * Negotiates RFC 7692 `permessage-deflate` from `Sec-WebSocket-Extensions` if offered.
 */
export function negotiatePermessageDeflate(
  header: string | string[] | undefined
): { enabled: boolean; responseHeader?: string } {
  if (!header) {
    return { enabled: false };
  }
  const raw = Array.isArray(header) ? header.join(',') : header;
  for (const offer of raw.split(',')) {
    const primary = offer.split(';')[0]?.trim().toLowerCase();
    if (primary === 'permessage-deflate') {
      return {
        enabled: true,
        responseHeader:
          'permessage-deflate; server_no_context_takeover; client_no_context_takeover'
      };
    }
  }
  return { enabled: false };
}

/**
 * Compresses an outgoing WebSocket payload per RFC 7692 (raw deflate + stripped sync tail).
 */
export function deflateWsPayload(payload: Buffer): Buffer | null {
  if (payload.length === 0) {
    return null;
  }
  const deflated = deflateRawSync(payload, { finishFlush: constants.Z_SYNC_FLUSH });
  if (
    deflated.length >= 4 &&
    deflated[deflated.length - 4] === 0x00 &&
    deflated[deflated.length - 3] === 0x00 &&
    deflated[deflated.length - 2] === 0xff &&
    deflated[deflated.length - 1] === 0xff
  ) {
    return deflated.subarray(0, deflated.length - 4);
  }
  return deflated;
}

/**
 * Decompresses an incoming RFC 7692 WebSocket message while strictly capping output bytes.
 */
export function inflateWsPayload(payload: Buffer, maxPayloadBytes: number): Buffer {
  try {
    const withTail = Buffer.concat([payload, RFC7692_SYNC_TAIL]);
    return inflateRawSync(withTail, {
      finishFlush: constants.Z_SYNC_FLUSH,
      maxOutputLength: maxPayloadBytes
    });
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    const msg = err instanceof Error ? err.message : String(err);
    if (code === 'ERR_BUFFER_TOO_LARGE' || /exceed|maxOutputLength|buffer.*limit/i.test(msg)) {
      throw new WsInflateLimitError();
    }
    throw new WsInflateCorruptError(`Invalid compressed WebSocket payload: ${msg}`);
  }
}
