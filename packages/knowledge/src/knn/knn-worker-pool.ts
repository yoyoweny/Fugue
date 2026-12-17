import * as os from 'node:os';
import { Worker } from 'node:worker_threads';
import type {
  KnnWorkerMessage,
  KnnWorkerPayload,
  KnnWorkerScanHit,
  KnnWorkerScanRequest
} from './worker-protocol.js';
import { KNN_WORKER_SCRIPT, scanQuantizedSlicesInThread } from './worker-script.js';

interface PendingTask {
  id: number;
  payload: KnnWorkerPayload;
  signal?: AbortSignal;
  onAbort?: () => void;
  resolve: (hits: KnnWorkerScanHit[]) => void;
  reject: (err: Error) => void;
}

interface PooledWorkerSlot {
  worker: Worker;
  busyTaskId: number | null;
}

/**
 * Pooled `node:worker_threads` executor for large-scope Int8 KNN scans (`>= 2,048` vectors).
 * Workers read `SharedArrayBuffer`-backed quantized slices zero-copy and automatically `.unref()`
 * when idle so daemon/test shutdown never blocks.
 */
export class KnnWorkerPool {
  private readonly maxWorkers: number;
  private readonly workers: PooledWorkerSlot[] = [];
  private readonly queue: PendingTask[] = [];
  private readonly inflight = new Map<number, PendingTask>();
  private nextTaskId = 1;
  private completedTasks = 0;
  private closed = false;

  constructor(maxWorkers?: number) {
    const cpuParallelism =
      typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
    const defaultPoolSize = Math.max(1, Math.min(2, Math.max(1, cpuParallelism - 1)));
    this.maxWorkers = Math.max(1, Math.min(8, Math.floor(maxWorkers ?? defaultPoolSize)));
  }

  get stats(): { activeWorkers: number; queuedTasks: number; completedTasks: number } {
    return {
      activeWorkers: this.workers.length,
      queuedTasks: this.queue.length,
      completedTasks: this.completedTasks
    };
  }

  async scan(request: KnnWorkerScanRequest): Promise<KnnWorkerScanHit[]> {
    if (this.closed) {
      return scanQuantizedSlicesInThread(
        request.dim,
        request.queryVector,
        request.slices,
        request.topK
      );
    }
    if (request.signal?.aborted) {
      throw new Error('Knowledge search aborted.');
    }
    if (request.slices.length === 0 || request.topK <= 0 || request.dim <= 0) {
      return [];
    }

    const id = this.nextTaskId++;
    const queryCopy = new Float32Array(request.queryVector);

    return new Promise<KnnWorkerScanHit[]>((resolve, reject) => {
      const task: PendingTask = {
        id,
        payload: {
          id,
          dim: request.dim,
          topK: request.topK,
          queryVector: queryCopy,
          slices: request.slices
        },
        signal: request.signal,
        resolve,
        reject
      };

      if (request.signal) {
        const onAbort = (): void => {
          const qIdx = this.queue.indexOf(task);
          if (qIdx >= 0) {
            this.queue.splice(qIdx, 1);
            reject(new Error('Knowledge search aborted.'));
          }
        };
        task.onAbort = onAbort;
        request.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.queue.push(task);
      this.pump();
    });
  }

  private spawnSlot(): PooledWorkerSlot {
    const worker = new Worker(KNN_WORKER_SCRIPT, { eval: true });
    worker.unref();
    const slot: PooledWorkerSlot = {
      worker,
      busyTaskId: null
    };

    worker.on('message', (msg: KnnWorkerMessage) => {
      const taskId = slot.busyTaskId;
      slot.busyTaskId = null;
      const task = this.inflight.get(msg.id ?? taskId ?? -1);
      if (task) {
        this.inflight.delete(task.id);
        if (task.signal && task.onAbort) {
          task.signal.removeEventListener('abort', task.onAbort);
        }
        if (msg.ok && msg.rowids && msg.similarities) {
          this.completedTasks += 1;
          const hits: KnnWorkerScanHit[] = [];
          const len = Math.min(msg.rowids.length, msg.similarities.length);
          for (let i = 0; i < len; i += 1) {
            hits.push({
              chunkRowid: msg.rowids[i] ?? 0,
              similarity: msg.similarities[i] ?? 0
            });
          }
          task.resolve(hits);
        } else {
          task.reject(new Error(msg.error ?? 'KNN worker failed.'));
        }
      }
      this.pump();
      if (slot.busyTaskId === null) {
        worker.unref();
      }
    });

    worker.on('error', (err) => {
      const idx = this.workers.indexOf(slot);
      if (idx >= 0) {
        this.workers.splice(idx, 1);
      }
      if (slot.busyTaskId !== null) {
        const task = this.inflight.get(slot.busyTaskId);
        slot.busyTaskId = null;
        if (task) {
          this.inflight.delete(task.id);
          if (task.signal && task.onAbort) {
            task.signal.removeEventListener('abort', task.onAbort);
          }
          // Graceful fallback to in-thread quantized scan if worker thread encountered a runtime error
          try {
            const fallbackHits = scanQuantizedSlicesInThread(
              task.payload.dim,
              task.payload.queryVector,
              task.payload.slices,
              task.payload.topK
            );
            task.resolve(fallbackHits);
          } catch {
            task.reject(err instanceof Error ? err : new Error(String(err)));
          }
        }
      }
      this.pump();
    });

    this.workers.push(slot);
    return slot;
  }

  private pump(): void {
    if (this.closed) {
      return;
    }
    while (this.queue.length > 0) {
      let idleSlot = this.workers.find((s) => s.busyTaskId === null);
      if (!idleSlot && this.workers.length < this.maxWorkers) {
        idleSlot = this.spawnSlot();
      }
      if (!idleSlot) {
        return;
      }

      const task = this.queue.shift();
      if (!task) {
        return;
      }
      if (task.signal?.aborted) {
        if (task.onAbort) {
          task.signal.removeEventListener('abort', task.onAbort);
        }
        task.reject(new Error('Knowledge search aborted.'));
        continue;
      }

      idleSlot.busyTaskId = task.id;
      this.inflight.set(task.id, task);
      idleSlot.worker.ref();
      idleSlot.worker.postMessage(task.payload);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    while (this.queue.length > 0) {
      const task = this.queue.shift();
      if (task) {
        if (task.signal && task.onAbort) {
          task.signal.removeEventListener('abort', task.onAbort);
        }
        task.reject(new Error('KnnWorkerPool closed.'));
      }
    }
    const terminations = this.workers.splice(0).map((slot) => slot.worker.terminate());
    await Promise.allSettled(terminations);
  }
}
