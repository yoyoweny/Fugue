import type { EventEnvelope } from '@fugue/protocol';

export type StreamDeltaChannel = 'text' | 'thinking';

export interface StreamDeltaFrame {
  projectId: string;
  agentId: string;
  runId?: string;
  turn: number;
  channel: StreamDeltaChannel;
  delta: string;
  seq?: number;
  timestamp?: number;
}

export interface StreamDeltaBatchFlush {
  projectId: string;
  agentId: string;
  runId?: string;
  turn: number;
  channel: StreamDeltaChannel;
  delta: string;
  frameCount: number;
  lastSeq?: number;
  timestamp?: number;
}

export interface FrameScheduler {
  schedule(callback: () => void): number;
  cancel(handle: number): void;
}

export interface StreamDeltaBatcherOptions {
  /** Callback invoked once per flush window with coalesced deltas in deterministic order. */
  onFlush: (batches: StreamDeltaBatchFlush[]) => void;
  /** Optional injectable scheduler for deterministic Node unit testing. */
  scheduler?: FrameScheduler;
  /** Maximum distinct keys retained in the ring buffer before oldest bucket is flushed immediately (default: 256). */
  maxPendingBuckets?: number;
  /** Minimum coalescing window in ms for foreground streaming deltas (when custom scheduler is omitted). */
  flushIntervalMs?: number;
  /** Longer coalescing window in ms when ONLY background agents are streaming (reduces React churn across 5-8 concurrent runs). */
  backgroundFlushIntervalMs?: number;
  /** Optional predicate identifying whether an agent is currently foreground/visible in the UI. */
  isForegroundAgent?: (agentId: string) => boolean;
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

function makeBucketKey(
  frame: Pick<StreamDeltaFrame, 'projectId' | 'agentId' | 'runId' | 'turn' | 'channel'>
): string {
  return `${frame.projectId}\u0000${frame.agentId}\u0000${frame.runId ?? ''}\u0000${frame.turn}\u0000${frame.channel}`;
}

/**
 * 60fps ring-buffered stream delta batcher that coalesces `message.delta` frames by
 * `(projectId, agentId, runId, turn, channel)` and flushes once per `requestAnimationFrame` (~16ms).
 * Prevents React render jank when 8+ concurrent agents stream tokens simultaneously without
 * merging replies across separate runs.
 */
export class StreamDeltaBatcher {
  private readonly onFlush: (batches: StreamDeltaBatchFlush[]) => void;
  private readonly scheduler: FrameScheduler;
  private readonly useCustomScheduler: boolean;
  private readonly flushIntervalMs: number | undefined;
  private readonly backgroundFlushIntervalMs: number | undefined;
  private readonly isForegroundAgent: ((agentId: string) => boolean) | undefined;
  private readonly maxPendingBuckets: number;
  private readonly pending = new Map<string, StreamDeltaBatchFlush>();
  private scheduledHandle: number | undefined;
  private scheduledTimer: ReturnType<typeof setTimeout> | undefined;
  private scheduledAsBackground = false;
  private disposed = false;

  constructor(options: StreamDeltaBatcherOptions) {
    this.onFlush = options.onFlush;
    this.useCustomScheduler = options.scheduler !== undefined;
    this.scheduler = options.scheduler ?? createDefaultFrameScheduler();
    this.flushIntervalMs =
      options.flushIntervalMs !== undefined ? Math.max(8, Math.round(options.flushIntervalMs)) : undefined;
    this.backgroundFlushIntervalMs =
      options.backgroundFlushIntervalMs !== undefined
        ? Math.max(this.flushIntervalMs ?? 16, Math.round(options.backgroundFlushIntervalMs))
        : undefined;
    this.isForegroundAgent = options.isForegroundAgent;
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
      if (existing.timestamp === undefined && frame.timestamp !== undefined) {
        existing.timestamp = frame.timestamp;
      }
    } else {
      // Bounded buffer backpressure: flush the oldest pending bucket immediately instead of dropping tokens.
      if (this.pending.size >= this.maxPendingBuckets) {
        const oldestEntry = this.pending.entries().next().value;
        if (oldestEntry !== undefined) {
          const [oldestKey, oldestBatch] = oldestEntry;
          this.pending.delete(oldestKey);
          this.onFlush([oldestBatch]);
          if (this.disposed) {
            return;
          }
        }
      }

      this.pending.set(key, {
        projectId: frame.projectId,
        agentId: frame.agentId,
        ...(frame.runId !== undefined ? { runId: frame.runId } : {}),
        turn: frame.turn,
        channel: frame.channel,
        delta: frame.delta,
        frameCount: 1,
        ...(frame.seq !== undefined ? { lastSeq: frame.seq } : {}),
        ...(frame.timestamp !== undefined ? { timestamp: frame.timestamp } : {})
      });
    }

    this.ensureScheduled(frame.agentId);
  }

  pushEnvelope(envelope: EventEnvelope): boolean {
    if (envelope.payload.type !== 'message.delta') {
      return false;
    }
    this.push({
      projectId: envelope.projectId,
      agentId: envelope.agentId,
      runId: envelope.runId,
      turn: envelope.payload.turn,
      channel: envelope.payload.channel,
      delta: envelope.payload.delta,
      seq: envelope.seq,
      timestamp: envelope.timestamp
    });
    return true;
  }

  flushNow(): StreamDeltaBatchFlush[] {
    this.cancelScheduled();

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

  reset(): void {
    this.disposed = false;
    this.cancelScheduled();
    this.pending.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelScheduled();
    this.pending.clear();
  }

  private cancelScheduled(): void {
    if (this.scheduledHandle !== undefined) {
      this.scheduler.cancel(this.scheduledHandle);
      this.scheduledHandle = undefined;
    }
    if (this.scheduledTimer !== undefined) {
      clearTimeout(this.scheduledTimer);
      this.scheduledTimer = undefined;
    }
    this.scheduledAsBackground = false;
  }

  private executeFlush(): void {
    this.scheduledHandle = undefined;
    this.scheduledTimer = undefined;
    this.scheduledAsBackground = false;
    if (this.disposed || this.pending.size === 0) {
      return;
    }
    const batches = Array.from(this.pending.values());
    this.pending.clear();
    this.onFlush(batches);
  }

  private ensureScheduled(agentId?: string): void {
    if (this.disposed) {
      return;
    }

    if (
      !this.useCustomScheduler &&
      (this.flushIntervalMs !== undefined || this.backgroundFlushIntervalMs !== undefined)
    ) {
      const isForeground =
        agentId !== undefined && this.isForegroundAgent ? this.isForegroundAgent(agentId) : true;

      if (this.scheduledTimer !== undefined) {
        // If only a slower background flush was queued and a foreground delta arrives, upgrade immediately.
        if (this.scheduledAsBackground && isForeground) {
          clearTimeout(this.scheduledTimer);
          this.scheduledTimer = undefined;
          this.scheduledAsBackground = false;
        } else {
          return;
        }
      }

      const delayMs = isForeground
        ? (this.flushIntervalMs ?? 32)
        : (this.backgroundFlushIntervalMs ?? this.flushIntervalMs ?? 96);
      this.scheduledAsBackground = !isForeground;
      const timer = setTimeout(() => {
        this.scheduledTimer = undefined;
        if (
          isForeground &&
          typeof globalThis.requestAnimationFrame === 'function' &&
          typeof globalThis.cancelAnimationFrame === 'function'
        ) {
          if (this.scheduledHandle === undefined) {
            this.scheduledHandle = this.scheduler.schedule(() => {
              this.executeFlush();
            });
          }
          return;
        }
        this.executeFlush();
      }, delayMs);
      (timer as { unref?: () => void }).unref?.();
      this.scheduledTimer = timer;
      return;
    }

    if (this.scheduledHandle !== undefined) {
      return;
    }
    this.scheduledHandle = this.scheduler.schedule(() => {
      this.executeFlush();
    });
  }
}
