import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { EventEnvelope, TraceRecorder } from '@consumagent/protocol';
import { redactSensitiveData } from './redact.js';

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

/**
 * Append-only JSONL trace recorder storing redacted records at:
 * `<baseDir>/<projectId>/<agentId>/<runId>.jsonl`
 */
export class JsonlTraceRecorder implements TraceRecorder {
  private readonly baseDir: string;
  private readonly defaultLocator?: TraceRunLocator;
  private readonly writeQueues = new Map<string, Promise<void>>();

  constructor(baseDirOrOptions: string | JsonlTraceRecorderOptions) {
    const options: JsonlTraceRecorderOptions =
      typeof baseDirOrOptions === 'string' ? { baseDir: baseDirOrOptions } : baseDirOrOptions;

    if (!options.baseDir || options.baseDir.trim().length === 0) {
      throw new Error('JsonlTraceRecorder requires a non-empty baseDir');
    }

    this.baseDir = path.resolve(options.baseDir);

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
    await this.enqueueAppend(filePath, `${JSON.stringify(sanitized)}\n`);
  }

  async appendRawRecord(record: Record<string, unknown>, locator?: TraceRunLocator): Promise<void> {
    const resolved = locator ?? extractLocatorFromRecord(record) ?? this.defaultLocator;
    const filePath = this.getTraceFilePath(resolved);
    const sanitized = redactSensitiveData(record);
    await this.enqueueAppend(filePath, `${JSON.stringify(sanitized)}\n`);
  }

  async readAll<T = Record<string, unknown>>(locator?: TraceRunLocator): Promise<T[]> {
    const filePath = this.getTraceFilePath(locator);
    const pending = this.writeQueues.get(filePath);
    if (pending) {
      await pending;
    }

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

  private enqueueAppend(filePath: string, serializedLine: string): Promise<void> {
    const previous = this.writeQueues.get(filePath) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        await mkdir(path.dirname(filePath), { recursive: true });
        await appendFile(filePath, serializedLine, 'utf8');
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
}
