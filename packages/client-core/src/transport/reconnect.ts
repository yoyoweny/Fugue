export interface ReconnectPolicyOptions {
  /** Initial backoff delay in milliseconds (default: 800). */
  baseDelayMs?: number;
  /** Maximum capped delay in milliseconds (default: 30_000). */
  maxDelayMs?: number;
  /** Exponential growth multiplier per attempt (default: 2). */
  multiplier?: number;
  /** Symmetric jitter ratio in [0, 1] applied around the exponential delay (default: 0.25). */
  jitterRatio?: number;
  /** Optional maximum attempt limit before giving up (default: Infinity). */
  maxAttempts?: number;
  /** Optional RNG injection for deterministic testing (default: Math.random). */
  random?: () => number;
}

const DEFAULT_BASE_DELAY_MS = 800;
const DEFAULT_MAX_DELAY_MS = 30_000;
const DEFAULT_MULTIPLIER = 2;
const DEFAULT_JITTER_RATIO = 0.25;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Computes an exponential backoff delay with symmetric jitter for 1-based reconnect attempts.
 */
export function computeReconnectDelayMs(
  attempt: number,
  options?: ReconnectPolicyOptions
): number {
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS);
  const multiplier = Math.max(1, options?.multiplier ?? DEFAULT_MULTIPLIER);
  const jitterRatio = clamp(options?.jitterRatio ?? DEFAULT_JITTER_RATIO, 0, 1);
  const rand = options?.random ?? Math.random;

  const normalizedAttempt = Math.max(1, Math.floor(attempt));
  const raw = Math.min(maxDelayMs, baseDelayMs * Math.pow(multiplier, normalizedAttempt - 1));
  if (jitterRatio === 0 || raw === 0) {
    return Math.round(raw);
  }

  const sample = clamp(rand(), 0, 1);
  const offset = (sample * 2 - 1) * raw * jitterRatio;
  return Math.round(clamp(raw + offset, 0, maxDelayMs));
}

/**
 * Stateful exponential backoff controller supporting attempt tracking and timer scheduling.
 */
export class ReconnectBackoffController {
  private readonly options: ReconnectPolicyOptions;
  private readonly maxAttempts: number;
  private attemptCount = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: ReconnectPolicyOptions = {}) {
    this.options = options;
    this.maxAttempts = options.maxAttempts ?? Number.POSITIVE_INFINITY;
  }

  get attempts(): number {
    return this.attemptCount;
  }

  get exhausted(): boolean {
    return this.attemptCount >= this.maxAttempts;
  }

  peekNextDelayMs(): number | null {
    if (this.exhausted) {
      return null;
    }
    return computeReconnectDelayMs(this.attemptCount + 1, this.options);
  }

  nextDelayMs(): number | null {
    if (this.exhausted) {
      return null;
    }
    this.attemptCount += 1;
    return computeReconnectDelayMs(this.attemptCount, this.options);
  }

  schedule(callback: () => void): number | null {
    this.cancel();
    const delayMs = this.nextDelayMs();
    if (delayMs === null) {
      return null;
    }
    const handle = setTimeout(() => {
      this.timer = undefined;
      callback();
    }, delayMs);
    (handle as { unref?: () => void }).unref?.();
    this.timer = handle;
    return delayMs;
  }

  cancel(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  reset(): void {
    this.cancel();
    this.attemptCount = 0;
  }
}
