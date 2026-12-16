import type { Dirent } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { EventEnvelope, TraceRecorder } from '@fugue/protocol';
import { redactSensitiveData } from './redact.js';

export const DEFAULT_TRACE_FLUSH_INTERVAL_MS = 50;
export const DEFAULT_TRACE_BATCH_MAX_LINES = 64;
export const DEFAULT_TRACE_BATCH_MAX_BYTES = 64 * 1024;
export const DEFAULT_TRACE_MAX_PENDING_LINES = 4_096;
export const DEFAULT_TRACE_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
export const DEFAULT_TRACE_MAX_FILES = 200;

export interface TraceRunLocator {
  projectId: string;
  agentId: string;
  runId: string;
}

export interface JsonlTraceRecorderOptions {
  baseDir: string;
  projectId?: string;
  agentId?: string;
  runId?: string;
  /** Batching flush interval (ms) for high-frequency `message.delta` frames (default: 50). */
  flushIntervalMs?: number;
  /** Flush delta buffer automatically once this many lines are buffered (default: 64). */
  batchMaxLines?: number;
  /** Flush delta buffer automatically once this many UTF-8 bytes are buffered (default: 65536). */
  batchMaxBytes?: number;
  /** Hard cap on buffered lines per file to keep memory bounded under disk stalls (default: 4096). */
  maxPendingLines?: number;
  /** Maximum total bytes across all `.jsonl` trace files under `baseDir` before pruning oldest (default: 100 MiB). */
  maxTotalBytes?: number;
  /** Maximum number of `.jsonl` trace files under `baseDir` before pruning oldest (default: 200). */
  maxFiles?: number;
}

interface PendingFileBuffer {
  lines: string[];
  bytes: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface TraceFileEntry {
  fullPath: string;
  size: number;
  mtimeMs: number;
  isProtected: boolean;
}

function assertSafePathSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    throw new Error(`Invalid trace path segment for ${label}: ${JSON.stringify(value)}`);
  }
  return trimmed;
}

function extractLocatorFromRecord(record: Record<string, unknown>): TraceRunLocator | undefined {
  const projectId = record.projectId;
  const agentId = record.agentId;
  const runId = record.runId;
  if (
    typeof projectId === 'string' &&
    projectId.trim().length > 0 &&
    typeof agentId === 'string' &&
    agentId.trim().length > 0 &&
    typeof runId === 'string' &&
    runId.trim().length > 0
  ) {
    return { projectId, agentId, runId };
  }
  return undefined;
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

async function collectJsonlFiles(
  rootDir: string,
  protectedPaths: ReadonlySet<string>
): Promise<TraceFileEntry[]> {
  const results: TraceFileEntry[] = [];

  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const st = await stat(fullPath);
          results.push({
            fullPath,
            size: st.size,
            mtimeMs: st.mtimeMs,
            isProtected: protectedPaths.has(path.resolve(fullPath))
          });
        } catch {
          // Ignore concurrently removed files.
        }
      }
    }
  };

  await walk(rootDir);
  return results;
}

/**
 * Append-only JSONL trace recorder storing redacted records at:
 * `<baseDir>/<projectId>/<agentId>/<runId>.jsonl`
 *
 * Uses a bounded asynchronous batch queue off the hot `message.delta` LLM streaming path (`P2-23`),
 * caches `mkdir` per directory, flushes deterministically before durable events or shutdown via
 * `flush()`, and enforces bounded disk/file rotation quotas across `baseDir`.
 */
export class JsonlTraceRecorder implements TraceRecorder {
  private readonly baseDir: string;
  private readonly defaultLocator?: TraceRunLocator;
  private readonly flushIntervalMs: number;
  private readonly batchMaxLines: number;
  private readonly batchMaxBytes: number;
  private readonly maxPendingLines: number;
  private readonly maxTotalBytes: number;
  private readonly maxFiles: number;

  private readonly ensuredDirs = new Set<string>();
  private readonly knownFiles = new Set<string>();
  private readonly pendingBuffers = new Map<string, PendingFileBuffer>();
  private readonly writeQueues = new Map<string, Promise<void>>();
  private activePrunePromise: Promise<{ removedCount: number; remainingFiles: number; remainingBytes: number }> | undefined;

  constructor(baseDirOrOptions: string | JsonlTraceRecorderOptions) {
    const options: JsonlTraceRecorderOptions =
      typeof baseDirOrOptions === 'string' ? { baseDir: baseDirOrOptions } : baseDirOrOptions;

    if (!options.baseDir || options.baseDir.trim().length === 0) {
      throw new Error('JsonlTraceRecorder requires a non-empty baseDir');
    }

    this.baseDir = path.resolve(options.baseDir);
    this.flushIntervalMs = Math.max(0, options.flushIntervalMs ?? DEFAULT_TRACE_FLUSH_INTERVAL_MS);
    this.batchMaxLines = Math.max(1, Math.floor(options.batchMaxLines ?? DEFAULT_TRACE_BATCH_MAX_LINES));
    this.batchMaxBytes = Math.max(256, Math.floor(options.batchMaxBytes ?? DEFAULT_TRACE_BATCH_MAX_BYTES));
    this.maxPendingLines = Math.max(
      this.batchMaxLines,
      Math.floor(options.maxPendingLines ?? DEFAULT_TRACE_MAX_PENDING_LINES)
    );
    this.maxTotalBytes = Math.max(
      1_024,
      Math.floor(options.maxTotalBytes ?? DEFAULT_TRACE_MAX_TOTAL_BYTES)
    );
    this.maxFiles = Math.max(1, Math.floor(options.maxFiles ?? DEFAULT_TRACE_MAX_FILES));

    if (
      options.projectId !== undefined ||
      options.agentId !== undefined ||
      options.runId !== undefined
    ) {
      if (!options.projectId || !options.agentId || !options.runId) {
        throw new Error(
          'JsonlTraceRecorder requires projectId, agentId, and runId together when scoping a default run'
        );
      }
      this.defaultLocator = {
        projectId: assertSafePathSegment(options.projectId, 'projectId'),
        agentId: assertSafePathSegment(options.agentId, 'agentId'),
        runId: assertSafePathSegment(options.runId, 'runId')
      };
    }
  }

  getTraceFilePath(locator?: TraceRunLocator): string {
    const resolved = locator ?? this.defaultLocator;
    if (!resolved) {
      throw new Error(
        'Trace run locator (projectId, agentId, runId) must be configured or supplied'
      );
    }
    const projectId = assertSafePathSegment(resolved.projectId, 'projectId');
    const agentId = assertSafePathSegment(resolved.agentId, 'agentId');
    const runId = assertSafePathSegment(resolved.runId, 'runId');
    return path.join(this.baseDir, projectId, agentId, `${runId}.jsonl`);
  }

  async appendEvent(envelope: EventEnvelope): Promise<void> {
    const filePath = this.getTraceFilePath({
      projectId: envelope.projectId,
      agentId: envelope.agentId,
      runId: envelope.runId
    });
    const sanitized = redactSensitiveData(envelope);
    const serializedLine = `${JSON.stringify(sanitized)}\n`;

    // Batch high-frequency `message.delta` tokens asynchronously off the hot LLM stream path (`P2-23`).
    if (envelope.payload.type === 'message.delta') {
      this.bufferLine(filePath, serializedLine);
      return;
    }

    // Durable / lifecycle events flush any preceding buffered delta frames in-order and await disk commit.
    this.bufferLine(filePath, serializedLine, /* scheduleTimer */ false);
    await this.flushFile(filePath);
  }

  async appendRawRecord(record: Record<string, unknown>, locator?: TraceRunLocator): Promise<void> {
    const resolved = locator ?? extractLocatorFromRecord(record) ?? this.defaultLocator;
    const filePath = this.getTraceFilePath(resolved);
    const sanitized = redactSensitiveData(record);
    this.bufferLine(filePath, `${JSON.stringify(sanitized)}\n`, /* scheduleTimer */ false);
    await this.flushFile(filePath);
  }

  /**
   * Flushes all buffered trace batches across every active file and awaits any in-flight
   * disk writes and quota pruning sweeps. Safe to call during graceful shutdown.
   */
  async flush(): Promise<void> {
    const targetFiles = new Set<string>([
      ...this.pendingBuffers.keys(),
      ...this.writeQueues.keys()
    ]);
    await Promise.all(Array.from(targetFiles, (filePath) => this.flushFile(filePath)));
    if (this.activePrunePromise) {
      await this.activePrunePromise.catch(() => undefined);
    }
  }

  /**
   * Enforces `maxFiles` and `maxTotalBytes` disk rotation across `<baseDir>`, pruning
   * oldest `.jsonl` trace files first while protecting currently active files.
   */
  async pruneExpiredTraces(
    protectedFiles: readonly string[] = []
  ): Promise<{ removedCount: number; remainingFiles: number; remainingBytes: number }> {
    const protectedSet = new Set<string>(
      [...protectedFiles, ...this.pendingBuffers.keys(), ...this.writeQueues.keys()].map((p) =>
        path.resolve(p)
      )
    );
    const files = await collectJsonlFiles(this.baseDir, protectedSet);
    let totalBytes = files.reduce((sum, entry) => sum + entry.size, 0);

    if (files.length <= this.maxFiles && totalBytes <= this.maxTotalBytes) {
      return { removedCount: 0, remainingFiles: files.length, remainingBytes: totalBytes };
    }

    files.sort((a, b) => {
      if (a.isProtected !== b.isProtected) {
        return a.isProtected ? 1 : -1;
      }
      return a.mtimeMs - b.mtimeMs;
    });

    let removedCount = 0;
    let remainingFiles = files.length;

    for (const file of files) {
      if (remainingFiles <= this.maxFiles && totalBytes <= this.maxTotalBytes) {
        break;
      }
      if (file.isProtected && remainingFiles <= protectedSet.size) {
        break;
      }
      try {
        await unlink(file.fullPath);
        this.knownFiles.delete(file.fullPath);
        removedCount += 1;
        remainingFiles -= 1;
        totalBytes = Math.max(0, totalBytes - file.size);
      } catch {
        // Ignore concurrent unlink races.
      }
    }

    return { removedCount, remainingFiles, remainingBytes: totalBytes };
  }

  async readAll<T = Record<string, unknown>>(locator?: TraceRunLocator): Promise<T[]> {
    const filePath = this.getTraceFilePath(locator);
    await this.flushFile(filePath);

    let content: string;
    try {
      content = await readFile(filePath, 'utf8');
    } catch (err) {
      if (isEnoentError(err)) {
        return [];
      }
      throw err;
    }

    const records: T[] = [];
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0) {
        continue;
      }
      records.push(JSON.parse(line) as T);
    }
    return records;
  }

  private bufferLine(filePath: string, serializedLine: string, scheduleTimer = true): void {
    let buf = this.pendingBuffers.get(filePath);
    if (!buf) {
      buf = { lines: [], bytes: 0 };
      this.pendingBuffers.set(filePath, buf);
    }

    const lineBytes = Buffer.byteLength(serializedLine, 'utf8');
    if (buf.lines.length >= this.maxPendingLines) {
      // Bound in-memory queue strictly: drop oldest buffered delta line if saturated.
      const dropped = buf.lines.shift();
      if (dropped !== undefined) {
        buf.bytes = Math.max(0, buf.bytes - Buffer.byteLength(dropped, 'utf8'));
      }
    }

    buf.lines.push(serializedLine);
    buf.bytes += lineBytes;

    if (!scheduleTimer) {
      if (buf.timer !== undefined) {
        clearTimeout(buf.timer);
        buf.timer = undefined;
      }
      return;
    }

    if (buf.lines.length >= this.batchMaxLines || buf.bytes >= this.batchMaxBytes) {
      if (buf.timer !== undefined) {
        clearTimeout(buf.timer);
        buf.timer = undefined;
      }
      void this.flushFile(filePath).catch(() => undefined);
      return;
    }

    if (buf.timer === undefined) {
      buf.timer = setTimeout(() => {
        const active = this.pendingBuffers.get(filePath);
        if (active) {
          active.timer = undefined;
        }
        void this.flushFile(filePath).catch(() => undefined);
      }, this.flushIntervalMs);
      (buf.timer as { unref?: () => void }).unref?.();
    }
  }

  private flushFile(filePath: string): Promise<void> {
    const buf = this.pendingBuffers.get(filePath);
    let payload = '';
    if (buf) {
      if (buf.timer !== undefined) {
        clearTimeout(buf.timer);
        buf.timer = undefined;
      }
      if (buf.lines.length > 0) {
        payload = buf.lines.join('');
        buf.lines = [];
        buf.bytes = 0;
      }
      this.pendingBuffers.delete(filePath);
    }

    if (payload.length === 0) {
      return this.writeQueues.get(filePath) ?? Promise.resolve();
    }

    return this.enqueueDiskWrite(filePath, payload);
  }

  private enqueueDiskWrite(filePath: string, batchPayload: string): Promise<void> {
    const isNewFile = !this.knownFiles.has(filePath);
    const previous = this.writeQueues.get(filePath) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const dir = path.dirname(filePath);
        if (!this.ensuredDirs.has(dir)) {
          await mkdir(dir, { recursive: true });
          this.ensuredDirs.add(dir);
        }
        try {
          await appendFile(filePath, batchPayload, 'utf8');
        } catch (err) {
          if (isEnoentError(err)) {
            this.ensuredDirs.delete(dir);
            await mkdir(dir, { recursive: true });
            this.ensuredDirs.add(dir);
            await appendFile(filePath, batchPayload, 'utf8');
          } else {
            throw err;
          }
        }
        this.knownFiles.add(filePath);
        if (isNewFile) {
          this.schedulePrune(filePath);
        }
      });

    this.writeQueues.set(filePath, next);
    const cleanup = (): void => {
      if (this.writeQueues.get(filePath) === next) {
        this.writeQueues.delete(filePath);
      }
    };
    next.then(cleanup, cleanup);

    return next;
  }

  private schedulePrune(protectedFilePath: string): void {
    if (this.activePrunePromise) {
      return;
    }
    const run = this.pruneExpiredTraces([protectedFilePath]).finally(() => {
      if (this.activePrunePromise === run) {
        this.activePrunePromise = undefined;
      }
    });
    this.activePrunePromise = run;
  }
}
