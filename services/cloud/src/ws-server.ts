import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  buildWsUpgradeResponse,
  computeWebSocketAcceptKey,
  encodeWebSocketFrame,
  rejectUpgrade,
  tryDecodeWebSocketFrame
} from './ws/frame-codec.js';
import {
  deflateWsPayload,
  inflateWsPayload,
  negotiatePermessageDeflate,
  WS_DEFLATE_THRESHOLD_BYTES,
  WsInflateLimitError
} from './ws/permessage-deflate.js';

export { computeWebSocketAcceptKey, encodeWebSocketFrame, rejectUpgrade };

export type WsMessageHandler = (data: string | Buffer, isBinary: boolean) => void;
export type WsCloseHandler = (code: number, reason: string) => void;
export type WsPongHandler = (payload: Buffer) => void;
export type WsErrorHandler = (err: Error) => void;

export class NativeWebSocket {
  private readonly socket: Duplex;
  private readonly maxPayloadBytes: number;
  private readonly requireClientMask: boolean;
  private readonly permessageDeflate: boolean;
  private readonly compressionThresholdBytes: number;
  private buffer: Buffer = Buffer.alloc(0);
  private fragmentOpcode: number | null = null;
  private fragmentCompressed = false;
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
      permessageDeflate?: boolean;
      compressionThresholdBytes?: number;
    } = {}
  ) {
    this.socket = socket;
    this.maxPayloadBytes = options.maxPayloadBytes ?? 8 * 1024 * 1024;
    this.requireClientMask = options.requireClientMask ?? true;
    this.permessageDeflate = options.permessageDeflate ?? false;
    this.compressionThresholdBytes =
      options.compressionThresholdBytes ?? WS_DEFLATE_THRESHOLD_BYTES;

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

  get isCompressed(): boolean {
    return this.permessageDeflate;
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
    const raw = Buffer.from(text, 'utf8');
    let payload: Buffer = raw;
    let rsv1 = false;
    if (this.permessageDeflate && raw.length > this.compressionThresholdBytes) {
      const deflated = deflateWsPayload(raw);
      if (deflated && deflated.length < raw.length) {
        payload = deflated;
        rsv1 = true;
      }
    }
    const frame = encodeWebSocketFrame(0x1, payload, {
      rsv1,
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
    const frame = encodeWebSocketFrame(0xa, clipped, {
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

  private handleControlFrame(opcode: number, payload: Buffer): boolean {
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
      return false;
    }
    if (opcode === 0x9) {
      this.sendPong(payload);
      return true;
    }
    if (opcode === 0xa) {
      for (const handler of this.pongHandlers) {
        handler(payload);
      }
      return true;
    }
    this.failProtocol(1002, 'Unknown control opcode');
    return false;
  }

  private drainFrames(): void {
    while (!this.closed && this.buffer.length >= 2) {
      const decoded = tryDecodeWebSocketFrame(this.buffer, {
        maxPayloadBytes: this.maxPayloadBytes,
        requireClientMask: this.requireClientMask,
        allowRsv1: this.permessageDeflate
      });
      if (decoded.status === 'incomplete') {
        return;
      }
      if (decoded.status === 'error') {
        this.failProtocol(decoded.closeCode, decoded.reason);
        return;
      }

      const { fin, rsv1, opcode, payload, consumedBytes } = decoded.frame;
      this.buffer = this.buffer.subarray(consumedBytes);

      if (opcode >= 0x8) {
        if (!this.handleControlFrame(opcode, payload)) {
          return;
        }
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (this.fragmentOpcode !== null) {
          this.failProtocol(1002, 'Unexpected non-continuation data frame');
          return;
        }
        if (fin) {
          if (!this.deliverMaybeCompressedMessage(opcode, payload, rsv1)) {
            return;
          }
        } else {
          this.fragmentOpcode = opcode;
          this.fragmentCompressed = rsv1;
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
          const compressed = this.fragmentCompressed;
          const fullPayload = Buffer.concat(this.fragmentChunks);
          this.fragmentOpcode = null;
          this.fragmentCompressed = false;
          this.fragmentChunks = [];
          this.fragmentTotalBytes = 0;
          if (!this.deliverMaybeCompressedMessage(mergedOpcode, fullPayload, compressed)) {
            return;
          }
        }
        continue;
      }

      this.failProtocol(1002, `Unsupported opcode ${opcode}`);
      return;
    }
  }

  private deliverMaybeCompressedMessage(
    opcode: number,
    payload: Buffer,
    compressed: boolean
  ): boolean {
    let resolvedPayload = payload;
    if (compressed) {
      try {
        resolvedPayload = inflateWsPayload(payload, this.maxPayloadBytes);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Compressed WebSocket payload failed';
        this.failProtocol(err instanceof WsInflateLimitError ? 1009 : 1002, msg);
        return false;
      }
    }
    this.emitDataMessage(opcode, resolvedPayload);
    return true;
  }

  private emitDataMessage(opcode: number, payload: Buffer): void {
    const isBinary = opcode === 0x2;
    const data = isBinary ? payload : payload.toString('utf8');
    for (const handler of this.messageHandlers) {
      handler(data, isBinary);
    }
  }
}

export function upgradeToWebSocket(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options: { maxPayloadBytes?: number; enablePermessageDeflate?: boolean; compressionThresholdBytes?: number } = {}
): NativeWebSocket | null {
  const upgradeHeader = req.headers.upgrade?.toLowerCase();
  const wsKey = req.headers['sec-websocket-key'];
  const wsVersion = req.headers['sec-websocket-version'];
  if (upgradeHeader !== 'websocket' || typeof wsKey !== 'string' || !wsKey.trim() || wsVersion !== '13') {
    rejectUpgrade(socket, 400, 'Bad Request');
    return null;
  }

  const deflate =
    options.enablePermessageDeflate === false
      ? { enabled: false }
      : negotiatePermessageDeflate(req.headers['sec-websocket-extensions']);
  socket.write(buildWsUpgradeResponse(computeWebSocketAcceptKey(wsKey), deflate.responseHeader));

  return new NativeWebSocket(socket, {
    ...(options.maxPayloadBytes !== undefined ? { maxPayloadBytes: options.maxPayloadBytes } : {}),
    permessageDeflate: deflate.enabled,
    ...(options.compressionThresholdBytes !== undefined
      ? { compressionThresholdBytes: options.compressionThresholdBytes }
      : {}),
    requireClientMask: true,
    initialHead: head
  });
}
