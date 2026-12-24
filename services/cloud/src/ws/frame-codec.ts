import { createHash } from 'node:crypto';
import type { Duplex } from 'node:stream';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export interface InspectedWebSocketFrameHeader {
  fin: boolean;
  rsv1: boolean;
  opcode: number;
  masked: boolean;
  payloadOffset: number;
  payloadLen: number;
  totalFrameLen: number;
}

export type InspectFrameHeaderResult =
  | { status: 'incomplete' }
  | { status: 'error'; closeCode: number; reason: string }
  | { status: 'header'; header: InspectedWebSocketFrameHeader };

export interface DecodedWebSocketFrame {
  fin: boolean;
  rsv1: boolean;
  opcode: number;
  payload: Buffer;
  consumedBytes: number;
}

export type DecodeFrameResult =
  | { status: 'incomplete' }
  | { status: 'error'; closeCode: number; reason: string }
  | { status: 'frame'; frame: DecodedWebSocketFrame };

export function computeWebSocketAcceptKey(secWebSocketKey: string): string {
  return createHash('sha1')
    .update(secWebSocketKey.trim() + WS_GUID, 'utf8')
    .digest('base64');
}

export function encodeWebSocketFrame(
  opcode: number,
  payload: Buffer,
  options: { fin?: boolean; rsv1?: boolean; mask?: boolean; maskKey?: Buffer } = {}
): Buffer {
  const fin = options.fin ?? true;
  const rsv1 = options.rsv1 ?? false;
  const mask = options.mask ?? false;
  const len = payload.length;

  let extHeaderLen = 0;
  if (len >= 126 && len <= 0xffff) {
    extHeaderLen = 2;
  } else if (len > 0xffff) {
    extHeaderLen = 8;
  }

  const maskLen = mask ? 4 : 0;
  const header = Buffer.allocUnsafe(2 + extHeaderLen + maskLen);
  header[0] = (fin ? 0x80 : 0x00) | (rsv1 ? 0x40 : 0x00) | (opcode & 0x0f);

  const maskBit = mask ? 0x80 : 0x00;
  if (len < 126) {
    header[1] = maskBit | len;
  } else if (len <= 0xffff) {
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  if (!mask) {
    return Buffer.concat([header, payload]);
  }

  const key = options.maskKey ?? Buffer.from([0x12, 0x34, 0x56, 0x78]);
  key.copy(header, 2 + extHeaderLen, 0, 4);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = (payload[i] ?? 0) ^ (key[i & 3] ?? 0);
  }
  return Buffer.concat([header, masked]);
}

export function tryInspectWebSocketFrameHeader(
  buffer: Buffer,
  options: { maxPayloadBytes: number; requireClientMask: boolean; allowRsv1?: boolean }
): InspectFrameHeaderResult {
  if (buffer.length < 2) {
    return { status: 'incomplete' };
  }

  const byte0 = buffer[0] ?? 0;
  const byte1 = buffer[1] ?? 0;
  const fin = (byte0 & 0x80) !== 0;
  const rsv1 = (byte0 & 0x40) !== 0;
  const rsv23 = byte0 & 0x30;
  const opcode = byte0 & 0x0f;
  const masked = (byte1 & 0x80) !== 0;
  const lenByte = byte1 & 0x7f;

  if (rsv23 !== 0) {
    return {
      status: 'error',
      closeCode: 1002,
      reason: 'Non-zero RSV2/RSV3 bits are not supported'
    };
  }
  if (rsv1 && (!options.allowRsv1 || opcode >= 0x8 || opcode === 0x0)) {
    return {
      status: 'error',
      closeCode: 1002,
      reason: 'Unsupported RSV1 bit on WebSocket frame'
    };
  }
  if (options.requireClientMask && !masked) {
    return {
      status: 'error',
      closeCode: 1002,
      reason: 'Client WebSocket frames must be masked'
    };
  }

  let offset = 2;
  let payloadLen = lenByte;
  if (lenByte === 126) {
    if (buffer.length < 4) {
      return { status: 'incomplete' };
    }
    payloadLen = buffer.readUInt16BE(2);
    offset = 4;
  } else if (lenByte === 127) {
    if (buffer.length < 10) {
      return { status: 'incomplete' };
    }
    const bigLen = buffer.readBigUInt64BE(2);
    if (bigLen > BigInt(options.maxPayloadBytes)) {
      return {
        status: 'error',
        closeCode: 1009,
        reason: 'WebSocket frame exceeds max payload limit'
      };
    }
    payloadLen = Number(bigLen);
    offset = 10;
  }

  if (payloadLen > options.maxPayloadBytes) {
    return {
      status: 'error',
      closeCode: 1009,
      reason: 'WebSocket frame exceeds max payload limit'
    };
  }

  const isControlFrame = opcode >= 0x8;
  if (isControlFrame && (!fin || payloadLen > 125)) {
    return {
      status: 'error',
      closeCode: 1002,
      reason: 'Invalid WebSocket control frame'
    };
  }

  const maskLen = masked ? 4 : 0;
  const payloadOffset = offset + maskLen;
  return {
    status: 'header',
    header: {
      fin,
      rsv1,
      opcode,
      masked,
      payloadOffset,
      payloadLen,
      totalFrameLen: payloadOffset + payloadLen
    }
  };
}

export function decodeWebSocketFramePayload(
  frameBuf: Buffer,
  header: InspectedWebSocketFrameHeader
): DecodedWebSocketFrame {
  const { fin, rsv1, opcode, masked, payloadOffset, payloadLen, totalFrameLen } = header;
  let payload: Buffer;
  if (masked) {
    const maskKey = frameBuf.subarray(payloadOffset - 4, payloadOffset);
    const rawPayload = frameBuf.subarray(payloadOffset, totalFrameLen);
    payload = Buffer.allocUnsafe(payloadLen);
    for (let i = 0; i < payloadLen; i += 1) {
      payload[i] = (rawPayload[i] ?? 0) ^ (maskKey[i & 3] ?? 0);
    }
  } else {
    payload = Buffer.from(frameBuf.subarray(payloadOffset, totalFrameLen));
  }

  return {
    fin,
    rsv1,
    opcode,
    payload,
    consumedBytes: totalFrameLen
  };
}

export function tryDecodeWebSocketFrame(
  buffer: Buffer,
  options: { maxPayloadBytes: number; requireClientMask: boolean; allowRsv1?: boolean }
): DecodeFrameResult {
  const inspected = tryInspectWebSocketFrameHeader(buffer, options);
  if (inspected.status !== 'header') {
    return inspected;
  }
  if (buffer.length < inspected.header.totalFrameLen) {
    return { status: 'incomplete' };
  }
  return {
    status: 'frame',
    frame: decodeWebSocketFramePayload(buffer, inspected.header)
  };
}

export function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  if (!socket.destroyed) {
    socket.write(`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }
}

export function buildWsUpgradeResponse(acceptKey: string, extensionHeader?: string | undefined): string {
  return [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey}`,
    ...(extensionHeader ? [`Sec-WebSocket-Extensions: ${extensionHeader}`] : []),
    '\r\n'
  ].join('\r\n');
}
