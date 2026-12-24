import * as fsSync from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';

const STALE_BOOTSTRAP_LOCK_MS = 5 * 60 * 1_000;
const BOOTSTRAP_LOCK_WAIT_MS = 120_000;

/**
 * Fetches `url` and reads its response body under a single shared timeout and `AbortSignal`
 * so stalled or cancelled body downloads abort immediately instead of holding locks.
 */
export async function fetchAndReadWithTimeout<T>(
  fetchFn: typeof fetch,
  url: string,
  timeoutMs: number,
  readBody: (res: Response, signal: AbortSignal) => Promise<T>,
  outerSignal?: AbortSignal
): Promise<T> {
  if (outerSignal?.aborted) throw new Error('Operation cancelled by user.');
  const controller = new AbortController();
  let rejectAbort!: (err: Error) => void;
  const abortPromise = new Promise<never>((_res, rej) => {
    rejectAbort = rej;
  });
  abortPromise.catch(() => undefined);
  let activeRes: Response | undefined;
  const triggerAbort = (reason: unknown, fallbackMsg: string): void => {
    const err = reason instanceof Error ? reason : new Error(fallbackMsg);
    controller.abort(err);
    try {
      void activeRes?.body?.cancel?.(err)?.catch?.(() => undefined);
    } catch {
      /* ignore stream cancel failures on locked/mocked streams */
    }
    rejectAbort(err);
  };
  const onOuterAbort = () => triggerAbort(outerSignal?.reason, 'Operation cancelled by user.');
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(
    () => triggerAbort(undefined, `Request timed out after ${timeoutMs}ms`),
    timeoutMs
  );
  (timer as { unref?: () => void }).unref?.();
  try {
    const res = await Promise.race([
      fetchFn(url, { method: 'GET', signal: controller.signal }),
      abortPromise
    ]);
    activeRes = res;
    return await Promise.race([readBody(res, controller.signal), abortPromise]);
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * Reads a response body into a Buffer while enforcing a hard streaming byte ceiling so
 * oversized or misreported chunked responses cancel immediately instead of exhausting memory.
 */
export async function readResponseBufferWithLimit(
  res: Response,
  maxBytes: number,
  signal?: AbortSignal
): Promise<Buffer> {
  const contentLen = Number(res.headers?.get?.('content-length') ?? '');
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    try {
      await res.body?.cancel?.();
    } catch {
      /* ignore stream cancel failures */
    }
    throw new Error(`Portable npm tarball exceeds maximum allowed size (${maxBytes} bytes).`);
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const onAbort = (): void => {
      void reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        if (signal?.aborted) throw new Error('Operation cancelled by user.');
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(`Portable npm tarball exceeds maximum allowed size (${maxBytes} bytes).`);
        }
        chunks.push(value);
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }
    return Buffer.concat(chunks, total);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) {
    throw new Error(`Portable npm tarball exceeds maximum allowed size (${maxBytes} bytes).`);
  }
  return buf;
}

export async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('Operation cancelled by user.');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Operation cancelled by user.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function acquireDirectoryLock(
  lockDir: string,
  readySentinelPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  const deadline = Date.now() + BOOTSTRAP_LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('Operation cancelled by user.');
    if (fsSync.existsSync(readySentinelPath)) return false;
    try {
      await mkdir(lockDir);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      try {
        const st = await stat(lockDir);
        if (Date.now() - st.mtimeMs > STALE_BOOTSTRAP_LOCK_MS) {
          await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
          continue;
        }
      } catch {
        continue;
      }
      await sleepAbortable(80, signal);
    }
  }
  throw new Error('Timed out waiting for portable npm runtime bootstrap lock.');
}
