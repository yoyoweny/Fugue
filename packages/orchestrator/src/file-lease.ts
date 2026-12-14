import type {
  FileLeaseAcquireParams,
  FileLeaseCoordinator,
  FileLeaseHandle
} from '@consumagent/protocol';

export class FileLeaseAbortedError extends Error {
  readonly projectId: string;
  readonly canonicalPath: string;

  constructor(projectId: string, canonicalPath: string, cause?: unknown) {
    const detail =
      cause instanceof Error
        ? `: ${cause.message}`
        : typeof cause === 'string' && cause.trim().length > 0
          ? `: ${cause}`
          : '';
    super(
      `File lease acquisition aborted for project "${projectId}" path "${canonicalPath}"${detail}`
    );
    this.name = 'AbortError';
    this.projectId = projectId;
    this.canonicalPath = canonicalPath;
  }
}

export interface ActiveFileLeaseInfo {
  readonly projectId: string;
  readonly agentId: string;
  readonly canonicalPath: string;
  readonly acquiredAt: number;
  readonly waiterCount: number;
}

export interface InMemoryFileLeaseCoordinatorOptions {
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
}

interface LeaseHolder {
  readonly token: symbol;
  readonly agentId: string;
  readonly acquiredAt: number;
}

interface QueuedWaiter {
  readonly agentId: string;
  readonly resolve: (handle: FileLeaseHandle) => void;
  readonly reject: (err: Error) => void;
  cleanupAbort?: () => void;
  settled: boolean;
}

interface LeaseSlot {
  readonly key: string;
  readonly projectId: string;
  readonly canonicalPath: string;
  holder?: LeaseHolder;
  readonly waiters: QueuedWaiter[];
}

function makeLeaseKey(projectId: string, canonicalPath: string): string {
  return `${projectId}\0${canonicalPath}`;
}

function assertNonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new RangeError(`FileLeaseCoordinator requires a non-empty ${label}.`);
  }
  return trimmed;
}

/**
 * Layer-2 shared-tree FIFO file write lease coordinator keyed by `(projectId, canonicalPath)`.
 *
 * Guarantees strict serial mutation ordering across concurrent agents sharing the same
 * project workspace tree, supports AbortSignal cancellation while queued, idempotent
 * `release()`, and active-lease introspection without cross-project interference.
 */
export class InMemoryFileLeaseCoordinator implements FileLeaseCoordinator {
  private readonly slots = new Map<string, LeaseSlot>();
  private readonly nowFn: () => number;

  constructor(options: InMemoryFileLeaseCoordinatorOptions = {}) {
    this.nowFn = options.now ?? (() => Date.now());
  }

  acquire(params: FileLeaseAcquireParams): Promise<FileLeaseHandle> {
    const projectId = assertNonEmpty(params.projectId, 'projectId');
    const agentId = assertNonEmpty(params.agentId, 'agentId');
    const canonicalPath = assertNonEmpty(params.canonicalPath, 'canonicalPath');

    if (params.signal?.aborted) {
      return Promise.reject(
        new FileLeaseAbortedError(projectId, canonicalPath, params.signal.reason)
      );
    }

    const key = makeLeaseKey(projectId, canonicalPath);
    let slot = this.slots.get(key);
    if (!slot) {
      slot = {
        key,
        projectId,
        canonicalPath,
        waiters: []
      };
      this.slots.set(key, slot);
    }

    // Fast path: slot is uncontended -> grant immediately.
    if (!slot.holder && slot.waiters.length === 0) {
      return Promise.resolve(this.grantSlot(slot, agentId));
    }

    // Contended path: enqueue in strict FIFO order and attach AbortSignal listener if provided.
    const targetSlot = slot;
    return new Promise<FileLeaseHandle>((resolve, reject) => {
      const waiter: QueuedWaiter = {
        agentId,
        resolve,
        reject,
        settled: false
      };

      const signal = params.signal;
      if (signal) {
        const onAbort = (): void => {
          if (waiter.settled) {
            return;
          }
          waiter.settled = true;
          waiter.cleanupAbort?.();
          const idx = targetSlot.waiters.indexOf(waiter);
          if (idx !== -1) {
            targetSlot.waiters.splice(idx, 1);
          }
          this.pruneIfEmpty(targetSlot);
          reject(new FileLeaseAbortedError(projectId, canonicalPath, signal.reason));
        };

        signal.addEventListener('abort', onAbort, { once: true });
        waiter.cleanupAbort = () => {
          signal.removeEventListener('abort', onAbort);
        };
      }

      targetSlot.waiters.push(waiter);
    });
  }

  async withLease<T>(params: FileLeaseAcquireParams, fn: () => Promise<T>): Promise<T> {
    const handle = await this.acquire(params);
    try {
      return await fn();
    } finally {
      handle.release();
    }
  }

  isLocked(projectId: string, canonicalPath: string): boolean {
    const slot = this.slots.get(makeLeaseKey(projectId, canonicalPath));
    return slot?.holder !== undefined;
  }

  getWaiterCount(projectId: string, canonicalPath: string): number {
    const slot = this.slots.get(makeLeaseKey(projectId, canonicalPath));
    return slot ? slot.waiters.length : 0;
  }

  getActiveLease(projectId: string, canonicalPath: string): ActiveFileLeaseInfo | undefined {
    const slot = this.slots.get(makeLeaseKey(projectId, canonicalPath));
    if (!slot || !slot.holder) {
      return undefined;
    }
    return {
      projectId: slot.projectId,
      agentId: slot.holder.agentId,
      canonicalPath: slot.canonicalPath,
      acquiredAt: slot.holder.acquiredAt,
      waiterCount: slot.waiters.length
    };
  }

  listActiveLeases(projectId?: string): ActiveFileLeaseInfo[] {
    const out: ActiveFileLeaseInfo[] = [];
    for (const slot of this.slots.values()) {
      if (!slot.holder) {
        continue;
      }
      if (projectId !== undefined && slot.projectId !== projectId) {
        continue;
      }
      out.push({
        projectId: slot.projectId,
        agentId: slot.holder.agentId,
        canonicalPath: slot.canonicalPath,
        acquiredAt: slot.holder.acquiredAt,
        waiterCount: slot.waiters.length
      });
    }
    return out;
  }

  private grantSlot(slot: LeaseSlot, agentId: string): FileLeaseHandle {
    const token = Symbol('file-lease-holder');
    const acquiredAt = this.nowFn();
    slot.holder = {
      token,
      agentId,
      acquiredAt
    };

    let released = false;
    return {
      projectId: slot.projectId,
      agentId,
      canonicalPath: slot.canonicalPath,
      acquiredAt,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        this.releaseSlot(slot, token);
      }
    };
  }

  private releaseSlot(slot: LeaseSlot, token: symbol): void {
    if (!slot.holder || slot.holder.token !== token) {
      return;
    }

    slot.holder = undefined;

    while (slot.waiters.length > 0) {
      const next = slot.waiters.shift();
      if (!next || next.settled) {
        continue;
      }
      next.settled = true;
      next.cleanupAbort?.();
      const nextHandle = this.grantSlot(slot, next.agentId);
      next.resolve(nextHandle);
      return;
    }

    this.pruneIfEmpty(slot);
  }

  private pruneIfEmpty(slot: LeaseSlot): void {
    if (!slot.holder && slot.waiters.length === 0) {
      if (this.slots.get(slot.key) === slot) {
        this.slots.delete(slot.key);
      }
    }
  }
}
