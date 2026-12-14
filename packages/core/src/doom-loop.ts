import { createHash } from 'node:crypto';

export const DEFAULT_DOOM_LOOP_WINDOW = 8;
export const DEFAULT_DOOM_LOOP_REMINDER_THRESHOLD = 3;
export const DEFAULT_DOOM_LOOP_PAUSE_THRESHOLD = 4;

export type DoomLoopAction = 'ok' | 'inject_reminder' | 'pause';

export interface DoomLoopObservation {
  readonly toolName: string;
  readonly fingerprint: string;
  readonly isError: boolean;
}

export interface DoomLoopDetectorOptions {
  /** Sliding window size K of recent tool calls (default: 8). */
  windowSize?: number;
  /** Consecutive failing repeat count triggering corrective reminder (default: 3). */
  reminderThreshold?: number;
  /** Consecutive failing repeat count triggering graceful pause (default: 4). */
  pauseThreshold?: number;
}

function canonicalizeValue(value: unknown, ancestors: Set<object>): string {
  if (value === null) {
    return 'null';
  }

  const valueType = typeof value;
  if (valueType === 'string' || valueType === 'boolean') {
    return JSON.stringify(value);
  }
  if (valueType === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  }
  if (valueType === 'bigint') {
    return JSON.stringify(String(value));
  }
  if (valueType === 'undefined' || valueType === 'function' || valueType === 'symbol') {
    return 'null';
  }

  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }

  if (typeof value === 'object') {
    if (ancestors.has(value)) {
      return '"[Circular]"';
    }
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        const parts: string[] = [];
        for (const item of value) {
          parts.push(canonicalizeValue(item, ancestors));
        }
        return `[${parts.join(',')}]`;
      }

      const record = value as Record<string, unknown>;
      const sortedKeys = Object.keys(record).sort();
      const entries: string[] = [];
      for (const key of sortedKeys) {
        const propValue = record[key];
        if (
          propValue === undefined ||
          typeof propValue === 'function' ||
          typeof propValue === 'symbol'
        ) {
          continue;
        }
        entries.push(`${JSON.stringify(key)}:${canonicalizeValue(propValue, ancestors)}`);
      }
      return `{${entries.join(',')}}`;
    } finally {
      ancestors.delete(value);
    }
  }

  return JSON.stringify(String(value));
}

/**
 * Produces deterministic JSON serialization with recursively sorted object keys
 * so semantically equivalent tool arguments hash identically.
 */
export function canonicalizeJson(value: unknown): string {
  return canonicalizeValue(value, new Set<object>());
}

/**
 * Computes SHA-256 fingerprint over toolName and key-sorted canonical JSON args.
 */
export function computeToolFingerprint(
  toolName: string,
  args: Record<string, unknown>
): string {
  const canonicalArgs = canonicalizeJson(args);
  return createHash('sha256')
    .update(toolName)
    .update('\0')
    .update(canonicalArgs)
    .digest('hex');
}

/**
 * Sliding-window (K = 8) doom-loop detector.
 * Tracks SHA-256 fingerprints of canonicalized tool invocations and signals:
 * - 'inject_reminder' on the 3rd consecutive failing occurrence of a fingerprint in window
 * - 'pause' on the 4th (or further) consecutive failing occurrence in window
 * - 'ok' otherwise
 */
export class DoomLoopDetector {
  private readonly windowSize: number;
  private readonly reminderThreshold: number;
  private readonly pauseThreshold: number;
  private readonly window: DoomLoopObservation[] = [];

  constructor(options: DoomLoopDetectorOptions = {}) {
    this.windowSize = options.windowSize ?? DEFAULT_DOOM_LOOP_WINDOW;
    this.reminderThreshold = options.reminderThreshold ?? DEFAULT_DOOM_LOOP_REMINDER_THRESHOLD;
    this.pauseThreshold = options.pauseThreshold ?? DEFAULT_DOOM_LOOP_PAUSE_THRESHOLD;

    if (!Number.isInteger(this.windowSize) || this.windowSize < 1) {
      throw new RangeError(`windowSize must be a positive integer, got ${this.windowSize}`);
    }
    if (!Number.isInteger(this.reminderThreshold) || this.reminderThreshold < 1) {
      throw new RangeError(
        `reminderThreshold must be a positive integer, got ${this.reminderThreshold}`
      );
    }
    if (
      !Number.isInteger(this.pauseThreshold) ||
      this.pauseThreshold <= this.reminderThreshold
    ) {
      throw new RangeError(
        `pauseThreshold (${this.pauseThreshold}) must exceed reminderThreshold (${this.reminderThreshold})`
      );
    }
  }

  fingerprint(toolName: string, args: Record<string, unknown>): string {
    return computeToolFingerprint(toolName, args);
  }

  observe(
    toolName: string,
    args: Record<string, unknown>,
    isError: boolean
  ): DoomLoopAction {
    const fp = computeToolFingerprint(toolName, args);
    this.window.push({
      toolName,
      fingerprint: fp,
      isError
    });
    if (this.window.length > this.windowSize) {
      this.window.shift();
    }

    if (!isError) {
      return 'ok';
    }

    let failingRepeats = 0;
    for (let i = this.window.length - 1; i >= 0; i -= 1) {
      const entry = this.window[i];
      if (entry === undefined) {
        continue;
      }
      if (entry.fingerprint !== fp) {
        continue;
      }
      if (entry.isError) {
        failingRepeats += 1;
      } else {
        // A successful invocation of the same fingerprint breaks the consecutive failure chain.
        break;
      }
    }

    if (failingRepeats >= this.pauseThreshold) {
      return 'pause';
    }
    if (failingRepeats === this.reminderThreshold) {
      return 'inject_reminder';
    }
    return 'ok';
  }

  getWindowSnapshot(): ReadonlyArray<DoomLoopObservation> {
    return [...this.window];
  }

  reset(): void {
    this.window.length = 0;
  }
}
