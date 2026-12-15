import { arch, cpus, freemem, platform, totalmem } from 'node:os';

export interface HardwareProbeSnapshot {
  cpuCores: number;
  totalMemBytes: number;
  freeMemBytes: number;
  platform: NodeJS.Platform;
  arch: string;
}

export type HardwareCapacityTier = 'constrained' | 'balanced' | 'high_capacity';

export interface HardwareResourceProfile {
  cpuCores: number;
  totalMemGb: number;
  freeMemGb: number;
  platform: NodeJS.Platform;
  arch: string;
  tier: HardwareCapacityTier;
  /** Adaptive guideline for simultaneous active agent runs. */
  maxConcurrentRuns: number;
  /** Semaphore bound on heavy shell/build tool executions to keep UI responsive. */
  maxConcurrentHeavyTools: number;
}

export interface ResourceGovernorStatus {
  profile: HardwareResourceProfile;
  activeRuns: number;
  activeHeavyTools: number;
  queuedHeavyTools: number;
}

export interface HeavySlotLease {
  readonly acquiredAt: number;
  release(): void;
}

export interface AdaptiveResourceGovernorOptions {
  /** Optional deterministic hardware probe override (defaults to node:os). */
  probeHardware?: () => HardwareProbeSnapshot;
  /** Optional explicit override for maxConcurrentRuns. */
  maxConcurrentRuns?: number;
  /** Optional explicit override for maxConcurrentHeavyTools. */
  maxConcurrentHeavyTools?: number;
  /** Optional clock provider. */
  now?: () => number;
}

const BYTES_PER_GIB = 1024 ** 3;

function defaultProbeHardware(): HardwareProbeSnapshot {
  const detectedCores = cpus().length;
  return {
    cpuCores: Math.max(1, detectedCores),
    totalMemBytes: totalmem(),
    freeMemBytes: freemem(),
    platform: platform(),
    arch: arch()
  };
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Computes an adaptive concurrency profile from live host CPU and memory metrics:
 * - <= 8 GiB RAM or <= 4 cores -> constrained (3 runs, 1 heavy tool)
 * - < 30 GiB RAM or <= 8 cores -> balanced (6 runs, 2 heavy tools)
 * - >= 30 GiB RAM and > 8 cores -> high_capacity (10–12 runs, 3–4 heavy tools)
 * Applies an automatic free-memory pressure clamp (maxConcurrentHeavyTools = 1 when < 1.5 GiB free).
 */
export function computeHardwareResourceProfile(
  snapshot: HardwareProbeSnapshot,
  overrides?: { maxConcurrentRuns?: number; maxConcurrentHeavyTools?: number }
): HardwareResourceProfile {
  const cpuCores = Math.max(1, Math.floor(Number.isFinite(snapshot.cpuCores) ? snapshot.cpuCores : 1));
  const safeTotalBytes = Number.isFinite(snapshot.totalMemBytes) && snapshot.totalMemBytes > 0
    ? snapshot.totalMemBytes
    : 8 * BYTES_PER_GIB;
  const safeFreeBytes = Number.isFinite(snapshot.freeMemBytes) && snapshot.freeMemBytes >= 0
    ? Math.min(snapshot.freeMemBytes, safeTotalBytes)
    : safeTotalBytes;

  const totalMemGb = roundToOneDecimal(safeTotalBytes / BYTES_PER_GIB);
  const freeMemGb = roundToOneDecimal(safeFreeBytes / BYTES_PER_GIB);

  let tier: HardwareCapacityTier;
  let maxConcurrentRuns: number;
  let maxConcurrentHeavyTools: number;

  if (totalMemGb <= 8.5 || cpuCores <= 4) {
    tier = 'constrained';
    maxConcurrentRuns = 3;
    maxConcurrentHeavyTools = 1;
  } else if (totalMemGb < 30 || cpuCores <= 8) {
    tier = 'balanced';
    maxConcurrentRuns = 6;
    maxConcurrentHeavyTools = 2;
  } else {
    tier = 'high_capacity';
    maxConcurrentRuns = Math.min(12, Math.max(10, Math.floor(cpuCores * 0.75)));
    maxConcurrentHeavyTools = Math.min(4, Math.max(3, Math.floor(cpuCores / 4)));
  }

  // Memory-pressure guard: throttle heavy shell/build tasks to 1 when host free memory is tight.
  if (safeFreeBytes > 0 && freeMemGb < 1.5) {
    maxConcurrentHeavyTools = 1;
  }

  if (
    overrides?.maxConcurrentRuns !== undefined &&
    Number.isFinite(overrides.maxConcurrentRuns) &&
    overrides.maxConcurrentRuns >= 1
  ) {
    maxConcurrentRuns = Math.floor(overrides.maxConcurrentRuns);
  }
  if (
    overrides?.maxConcurrentHeavyTools !== undefined &&
    Number.isFinite(overrides.maxConcurrentHeavyTools) &&
    overrides.maxConcurrentHeavyTools >= 1
  ) {
    maxConcurrentHeavyTools = Math.floor(overrides.maxConcurrentHeavyTools);
  }

  return {
    cpuCores,
    totalMemGb,
    freeMemGb,
    platform: snapshot.platform,
    arch: snapshot.arch,
    tier,
    maxConcurrentRuns,
    maxConcurrentHeavyTools
  };
}

interface HeavySlotWaiter {
  resolve: (lease: HeavySlotLease) => void;
  reject: (err: Error) => void;
  cleanupAbort?: () => void;
  settled: boolean;
}

/**
 * Hardware-adaptive concurrency governor that bounds heavy shell/build execution
 * via a fair FIFO abort-aware semaphore while keeping lightweight read, search,
 * web, and multi-agent chat operations completely non-blocking.
 */
export class AdaptiveResourceGovernor {
  private readonly probeHardware: () => HardwareProbeSnapshot;
  private readonly overrides: { maxConcurrentRuns?: number; maxConcurrentHeavyTools?: number };
  private readonly nowFn: () => number;

  private activeRuns = 0;
  private activeHeavyTools = 0;
  private readonly heavyQueue: HeavySlotWaiter[] = [];

  constructor(options: AdaptiveResourceGovernorOptions = {}) {
    this.probeHardware = options.probeHardware ?? defaultProbeHardware;
    this.overrides = {
      ...(options.maxConcurrentRuns !== undefined
        ? { maxConcurrentRuns: options.maxConcurrentRuns }
        : {}),
      ...(options.maxConcurrentHeavyTools !== undefined
        ? { maxConcurrentHeavyTools: options.maxConcurrentHeavyTools }
        : {})
    };
    this.nowFn = options.now ?? Date.now;
  }

  getProfile(): HardwareResourceProfile {
    return computeHardwareResourceProfile(this.probeHardware(), this.overrides);
  }

  getStatus(): ResourceGovernorStatus {
    return {
      profile: this.getProfile(),
      activeRuns: this.activeRuns,
      activeHeavyTools: this.activeHeavyTools,
      queuedHeavyTools: this.heavyQueue.length
    };
  }

  /**
   * Tracks an active agent run and returns an idempotent release function.
   */
  trackRunStart(): () => void {
    this.activeRuns += 1;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.activeRuns = Math.max(0, this.activeRuns - 1);
    };
  }

  /**
   * Acquires a semaphore slot for heavy shell/build tool execution.
   * Respects AbortSignal cleanly both before and while waiting in the FIFO queue.
   */
  async acquireHeavySlot(signal?: AbortSignal): Promise<HeavySlotLease> {
    if (signal?.aborted) {
      throw new Error('Heavy tool slot acquisition aborted.');
    }

    const limit = this.getProfile().maxConcurrentHeavyTools;
    if (this.activeHeavyTools < limit && this.heavyQueue.length === 0) {
      this.activeHeavyTools += 1;
      return this.createLease();
    }

    return new Promise<HeavySlotLease>((resolve, reject) => {
      const waiter: HeavySlotWaiter = {
        resolve,
        reject,
        settled: false
      };

      if (signal) {
        const onAbort = (): void => {
          if (waiter.settled) {
            return;
          }
          waiter.settled = true;
          const idx = this.heavyQueue.indexOf(waiter);
          if (idx >= 0) {
            this.heavyQueue.splice(idx, 1);
          }
          reject(new Error('Heavy tool slot acquisition aborted.'));
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        waiter.cleanupAbort = () => {
          signal.removeEventListener('abort', onAbort);
        };
      }

      this.heavyQueue.push(waiter);
      this.pumpHeavyQueue();
    });
  }

  async withHeavySlot<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const lease = await this.acquireHeavySlot(signal);
    try {
      return await fn();
    } finally {
      lease.release();
    }
  }

  private createLease(): HeavySlotLease {
    const acquiredAt = this.nowFn();
    let released = false;
    return {
      acquiredAt,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        this.activeHeavyTools = Math.max(0, this.activeHeavyTools - 1);
        this.pumpHeavyQueue();
      }
    };
  }

  private pumpHeavyQueue(): void {
    const limit = this.getProfile().maxConcurrentHeavyTools;
    while (this.activeHeavyTools < limit && this.heavyQueue.length > 0) {
      const next = this.heavyQueue.shift();
      if (!next || next.settled) {
        continue;
      }
      next.settled = true;
      next.cleanupAbort?.();
      this.activeHeavyTools += 1;
      next.resolve(this.createLease());
    }
  }
}
