import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export type WsMessageHandler = (data: string | Buffer, isBinary: boolean) => void;
export type WsCloseHandler = (code: number, reason: string) => void;
export type WsPongHandler = (payload: Buffer) => void;
export type WsErrorHandler = (err: Error) => void;

export function computeWebSocketAcceptKey(secWebSocketKey: string): string {
  return createHash('sha1')
    .update(secWebSocketKey.trim() + WS_GUID, 'utf8')
    .digest('base64');
}

export function encodeWebSocketFrame(
  opcode: number,
  payload: Buffer,
  options: { fin?: boolean; mask?: boolean; maskKey?: Buffer } = {}
): Buffer {
  const fin = options.fin ?? true;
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
  header[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);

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

export class NativeWebSocket {
  private readonly socket: Duplex;
  private readonly maxPayloadBytes: number;
  private readonly requireClientMask: boolean;
  private buffer: Buffer = Buffer.alloc(0);
  private fragmentOpcode: number | null = null;
  private fragmentChunks: Buffer[] = [];
  private fragmentTotalBytes = 0;
  private closeSent = false;
  private closed = false;

  private readonly messageHandlers = new Set<WsMessageHandler>();
  private readonly closeHandlers = new Set<WsCloseHandler>();
  private readonly pongHandlers = new Set<WsPongHandler>();
  private readonly errorHandlers = new Set<WsErrorHandler>();

  constructor(
    socket: Duplex,
    options: {
      maxPayloadBytes?: number;
      requireClientMask?: boolean;
      initialHead?: Buffer;
    } = {}
  ) {
    this.socket = socket;
    this.maxPayloadBytes = options.maxPayloadBytes ?? 8 * 1024 * 1024;
    this.requireClientMask = options.requireClientMask ?? true;

    if (options.initialHead && options.initialHead.length > 0) {
      this.buffer = Buffer.from(options.initialHead);
    }

    this.socket.on('data', (chunk: Buffer) => {
      if (this.closed) {
        return;
      }
      this.buffer =
        this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
      this.drainFrames();
    });
    // Pause after attaching 'data' listener (since .on('data') resumes flowing mode)
    // until microtask so caller attaches message/close handlers before initial bytes drain.
    this.socket.pause();
    this.socket.on('error', (err: Error) => {
      for (const handler of this.errorHandlers) {
        handler(err);
      }
      this.finalizeClose(1006, 'Socket error');
    });
    this.socket.on('close', () => {
      this.finalizeClose(1006, 'Connection closed');
    });

    queueMicrotask(() => {
      if (!this.closed) {
        this.drainFrames();
        if (!this.closed) {
          this.socket.resume();
        }
      }
    });
  }

  get isOpen(): boolean {
    return !this.closed && !this.closeSent && !this.socket.destroyed;
  }

  onMessage(handler: WsMessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  onClose(handler: WsCloseHandler): () => void {
    this.closeHandlers.add(handler);
    return () => {
      this.closeHandlers.delete(handler);
    };
  }

  onPong(handler: WsPongHandler): () => void {
    this.pongHandlers.add(handler);
    return () => {
      this.pongHandlers.delete(handler);
    };
  }

  onError(handler: WsErrorHandler): () => void {
    this.errorHandlers.add(handler);
    return () => {
      this.errorHandlers.delete(handler);
    };
  }

  sendText(text: string): boolean {
    if (!this.isOpen) {
      return false;
    }
    const frame = encodeWebSocketFrame(0x1, Buffer.from(text, 'utf8'), {
      mask: !this.requireClientMask
    });
    return this.writeRaw(frame);
  }

  sendJson(value: unknown): boolean {
    return this.sendText(JSON.stringify(value));
  }

  sendPing(payload: Buffer = Buffer.alloc(0)): boolean {
    if (!this.isOpen) {
      return false;
    }
    const clipped = payload.length > 125 ? payload.subarray(0, 125) : payload;
    const frame = encodeWebSocketFrame(0x9, clipped, {
      mask: !this.requireClientMask
    });
    return this.writeRaw(frame);
  }

  sendPong(payload: Buffer = Buffer.alloc(0)): boolean {
    if (this.closed || this.socket.destroyed) {
      return false;
    }
    const clipped = payload.length > 125 ? payload.subarray(0, 125) : payload;
    const frame = encodeWebSocketFrame(0xA, clipped, {
      mask: !this.requireClientMask
    });
    return this.writeRaw(frame);
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) {
      return;
    }
    if (!this.closeSent && !this.socket.destroyed) {
      this.closeSent = true;
      const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 123);
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      const frame = encodeWebSocketFrame(0x8, payload, {
        mask: !this.requireClientMask
      });
      this.writeRaw(frame);
      this.socket.end();
    }
    this.finalizeClose(code, reason);
  }

  private writeRaw(frame: Buffer): boolean {
    if (this.socket.destroyed) {
      return false;
    }
    try {
      this.socket.write(frame);
      return true;
    } catch {
      return false;
    }
  }

  private finalizeClose(code: number, reason: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.fragmentChunks = [];
    this.buffer = Buffer.alloc(0);
    for (const handler of this.closeHandlers) {
      handler(code, reason);
    }
  }

  private failProtocol(code: number, reason: string): void {
    this.close(code, reason);
    if (!this.socket.destroyed) {
      this.socket.destroy();
    }
  }

  private drainFrames(): void {
    while (!this.closed && this.buffer.length >= 2) {
      const byte0 = this.buffer[0] ?? 0;
      const byte1 = this.buffer[1] ?? 0;
      const fin = (byte0 & 0x80) !== 0;
      const rsv = byte0 & 0x70;
      const opcode = byte0 & 0x0f;
      const masked = (byte1 & 0x80) !== 0;
      const lenByte = byte1 & 0x7f;

      if (rsv !== 0) {
        this.failProtocol(1002, 'Non-zero RSV bits are not supported');
        return;
      }
      if (this.requireClientMask && !masked) {
        this.failProtocol(1002, 'Client WebSocket frames must be masked');
        return;
      }

      let offset = 2;
      let payloadLen = lenByte;
      if (lenByte === 126) {
        if (this.buffer.length < 4) {
          return;
        }
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (lenByte === 127) {
        if (this.buffer.length < 10) {
          return;
        }
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this.failProtocol(1009, 'WebSocket frame exceeds max payload limit');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > this.maxPayloadBytes) {
        this.failProtocol(1009, 'WebSocket frame exceeds max payload limit');
        return;
      }

      const isControlFrame = opcode >= 0x8;
      if (isControlFrame && (!fin || payloadLen > 125)) {
        this.failProtocol(1002, 'Invalid WebSocket control frame');
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalFrameLen = offset + maskLen + payloadLen;
      if (this.buffer.length < totalFrameLen) {
        return;
      }

      let payload: Buffer;
      if (masked) {
        const maskKey = this.buffer.subarray(offset, offset + 4);
        const rawPayload = this.buffer.subarray(offset + 4, totalFrameLen);
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = (rawPayload[i] ?? 0) ^ (maskKey[i & 3] ?? 0);
        }
      } else {
        payload = Buffer.from(this.buffer.subarray(offset, totalFrameLen));
      }

      this.buffer = this.buffer.subarray(totalFrameLen);

      if (isControlFrame) {
        if (opcode === 0x8) {
          const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
          const reason =
            payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
          if (!this.closeSent && !this.socket.destroyed) {
            this.closeSent = true;
            this.writeRaw(
              encodeWebSocketFrame(
                0x8,
                payload.length >= 2 ? payload.subarray(0, 2) : Buffer.alloc(0),
                { mask: !this.requireClientMask }
              )
            );
            this.socket.end();
          }
          this.finalizeClose(code, reason);
          return;
        }
        if (opcode === 0x9) {
          this.sendPong(payload);
          continue;
        }
        if (opcode === 0xA) {
          for (const handler of this.pongHandlers) {
            handler(payload);
          }
          continue;
        }
        this.failProtocol(1002, 'Unknown control opcode');
        return;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (this.fragmentOpcode !== null) {
          this.failProtocol(1002, 'Unexpected non-continuation data frame');
          return;
        }
        if (fin) {
          this.emitDataMessage(opcode, payload);
        } else {
          this.fragmentOpcode = opcode;
          this.fragmentChunks = [payload];
          this.fragmentTotalBytes = payload.length;
        }
        continue;
      }

      if (opcode === 0x0) {
        if (this.fragmentOpcode === null) {
          this.failProtocol(1002, 'Unexpected continuation frame');
          return;
        }
        this.fragmentTotalBytes += payload.length;
        if (this.fragmentTotalBytes > this.maxPayloadBytes) {
          this.failProtocol(1009, 'Fragmented message exceeds max payload limit');
          return;
        }
        this.fragmentChunks.push(payload);
        if (fin) {
          const mergedOpcode = this.fragmentOpcode;
          const fullPayload = Buffer.concat(this.fragmentChunks);
          this.fragmentOpcode = null;
          this.fragmentChunks = [];
          this.fragmentTotalBytes = 0;
          this.emitDataMessage(mergedOpcode, fullPayload);
        }
        continue;
      }

      this.failProtocol(1002, `Unsupported opcode ${opcode}`);
      return;
    }
  }

  private emitDataMessage(opcode: number, payload: Buffer): void {
    const isBinary = opcode === 0x2;
    const data = isBinary ? payload : payload.toString('utf8');
    for (const handler of this.messageHandlers) {
      handler(data, isBinary);
    }
  }
}

export function rejectUpgrade(
  socket: Duplex,
  statusCode: number,
  reason: string
): void {
  if (!socket.destroyed) {
    socket.write(
      `HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
    );
    socket.destroy();
  }
}

export function upgradeToWebSocket(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options: { maxPayloadBytes?: number } = {}
): NativeWebSocket | null {
  const upgradeHeader = req.headers.upgrade?.toLowerCase();
  const wsKey = req.headers['sec-websocket-key'];
  const wsVersion = req.headers['sec-websocket-version'];

  if (
    upgradeHeader !== 'websocket' ||
    typeof wsKey !== 'string' ||
    wsKey.trim().length === 0 ||
    wsVersion !== '13'
  ) {
    rejectUpgrade(socket, 400, 'Bad Request');
    return null;
  }

  const acceptKey = computeWebSocketAcceptKey(wsKey);
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '\r\n'
    ].join('\r\n')
  );

  return new NativeWebSocket(socket, {
    ...(options.maxPayloadBytes !== undefined
      ? { maxPayloadBytes: options.maxPayloadBytes }
      : {}),
    requireClientMask: true,
    initialHead: head
  });
}
