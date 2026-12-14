import type { EventEnvelope } from '@consumagent/protocol';

export type StreamDeltaChannel = 'text' | 'thinking';

export interface StreamDeltaFrame {
  projectId: string;
  agentId: string;
  turn: number;
  channel: StreamDeltaChannel;
  delta: string;
  seq?: number;
  timestamp?: number;
}

export interface StreamDeltaBatchFlush {
  projectId: string;
  agentId: string;
  turn: number;
  channel: StreamDeltaChannel;
  delta: string;
  frameCount: number;
  lastSeq?: number;
}

export interface FrameScheduler {
  schedule(callback: () => void): number;
  cancel(handle: number): void;
}

export interface StreamDeltaBatcherOptions {
  /** Callback invoked once per animation frame with coalesced deltas in deterministic order. */
  onFlush: (batches: StreamDeltaBatchFlush[]) => void;
  /** Optional injectable scheduler for deterministic Node unit testing. */
  scheduler?: FrameScheduler;
  /** Maximum distinct keys retained in the ring buffer before oldest key is evicted (default: 256). */
  maxPendingBuckets?: number;
}

function createDefaultFrameScheduler(): FrameScheduler {
  if (
    typeof globalThis.requestAnimationFrame === 'function' &&
    typeof globalThis.cancelAnimationFrame === 'function'
  ) {
    return {
      schedule: (cb) => globalThis.requestAnimationFrame(cb),
      cancel: (handle) => globalThis.cancelAnimationFrame(handle)
    };
  }

  let nextId = 1;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();

  return {
    schedule: (cb) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        timers.delete(id);
        cb();
      }, 16);
      timers.set(id, timer);
      return id;
    },
    cancel: (handle) => {
      const timer = timers.get(handle);
      if (timer !== undefined) {
        timers.delete(handle);
        clearTimeout(timer);
      }
    }
  };
}

function makeBucketKey(frame: Pick<StreamDeltaFrame, 'projectId' | 'agentId' | 'turn' | 'channel'>): string {
  return `${frame.projectId}\u0000${frame.agentId}\u0000${frame.turn}\u0000${frame.channel}`;
}

/**
 * 60fps ring-buffered stream delta batcher that coalesces `message.delta` frames by
 * `(agentId, turn, channel)` and flushes once per `requestAnimationFrame` (~16ms).
 * Prevents React render jank when 8+ concurrent agents stream tokens simultaneously.
 */
export class StreamDeltaBatcher {
  private readonly onFlush: (batches: StreamDeltaBatchFlush[]) => void;
  private readonly scheduler: FrameScheduler;
  private readonly maxPendingBuckets: number;
  private readonly pending = new Map<string, StreamDeltaBatchFlush>();
  private scheduledHandle: number | undefined;
  private disposed = false;

  constructor(options: StreamDeltaBatcherOptions) {
    this.onFlush = options.onFlush;
    this.scheduler = options.scheduler ?? createDefaultFrameScheduler();
    this.maxPendingBuckets = Math.max(1, options.maxPendingBuckets ?? 256);
  }

  push(frame: StreamDeltaFrame): void {
    if (this.disposed || frame.delta.length === 0) {
      return;
    }

    const key = makeBucketKey(frame);
    const existing = this.pending.get(key);

    if (existing) {
      existing.delta += frame.delta;
      existing.frameCount += 1;
      if (frame.seq !== undefined) {
        existing.lastSeq =
          existing.lastSeq !== undefined ? Math.max(existing.lastSeq, frame.seq) : frame.seq;
      }
    } else {
      // Bounded ring eviction: drop oldest pending bucket if buffer ceiling is exceeded.
      if (this.pending.size >= this.maxPendingBuckets) {
        const oldestKey = this.pending.keys().next().value;
        if (oldestKey !== undefined) {
          this.pending.delete(oldestKey);
        }
      }

      this.pending.set(key, {
        projectId: frame.projectId,
        agentId: frame.agentId,
        turn: frame.turn,
        channel: frame.channel,
        delta: frame.delta,
        frameCount: 1,
        ...(frame.seq !== undefined ? { lastSeq: frame.seq } : {})
      });
    }

    this.ensureScheduled();
  }

  pushEnvelope(envelope: EventEnvelope): boolean {
    if (envelope.payload.type !== 'message.delta') {
      return false;
    }
    this.push({
      projectId: envelope.projectId,
      agentId: envelope.agentId,
      turn: envelope.payload.turn,
      channel: envelope.payload.channel,
      delta: envelope.payload.delta,
      seq: envelope.seq,
      timestamp: envelope.timestamp
    });
    return true;
  }

  flushNow(): StreamDeltaBatchFlush[] {
    if (this.scheduledHandle !== undefined) {
      this.scheduler.cancel(this.scheduledHandle);
      this.scheduledHandle = undefined;
    }

    if (this.pending.size === 0) {
      return [];
    }

    const batches = Array.from(this.pending.values());
    this.pending.clear();
    this.onFlush(batches);
    return batches;
  }

  pendingCount(): number {
    return this.pending.size;
  }

  dispose(): void {
    this.disposed = true;
    if (this.scheduledHandle !== undefined) {
      this.scheduler.cancel(this.scheduledHandle);
      this.scheduledHandle = undefined;
    }
    this.pending.clear();
  }

  private ensureScheduled(): void {
    if (this.scheduledHandle !== undefined || this.disposed) {
      return;
    }
    this.scheduledHandle = this.scheduler.schedule(() => {
      this.scheduledHandle = undefined;
      if (this.disposed || this.pending.size === 0) {
        return;
      }
      const batches = Array.from(this.pending.values());
      this.pending.clear();
      this.onFlush(batches);
    });
  }
}
