import type { LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';

export interface RequestDeadlineGuard {
  readonly signal: AbortSignal;
  readonly didTimeout: () => boolean;
  readonly timeoutMs: number;
  dispose: () => void;
}

export function createRequestDeadlineGuard(
  timeoutMs: number,
  parentSignal?: AbortSignal
): RequestDeadlineGuard {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = (): void => {
    controller.abort();
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  (timer as { unref?: () => void }).unref?.();

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    timeoutMs,
    dispose: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    }
  };
}

export function mapGuardAbortError(guard: RequestDeadlineGuard, fallbackErr?: unknown): Error {
  if (guard.didTimeout()) {
    return new Error(`Request timed out after ${guard.timeoutMs}ms.`);
  }
  if (guard.signal.aborted) {
    return new Error('Request aborted.');
  }
  return fallbackErr instanceof Error ? fallbackErr : new Error(String(fallbackErr));
}

/**
 * Performs an HTTP/HTTPS GET pinned directly to a pre-validated DNS IP address (`SEC-02`)
 * via Node `http.request` / `https.request` custom `lookup` callback, preserving the real
 * `Host` header and TLS SNI (`servername`) while completely eliminating DNS Rebinding TOCTOU.
 */
export function performPinnedHttpGet(
  url: URL,
  pinnedAddress: LookupAddress,
  headers: Record<string, string>,
  guard: RequestDeadlineGuard
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (guard.signal.aborted) {
      reject(mapGuardAbortError(guard));
      return;
    }

    const isHttps = url.protocol === 'https:';
    const rawHost = url.hostname.replace(/^\[|\]$/g, '');
    const customLookup = (
      _hostname: string,
      options: unknown,
      callback: (...args: unknown[]) => void
    ): void => {
      const wantAll =
        typeof options === 'object' &&
        options !== null &&
        'all' in options &&
        Boolean((options as { all?: unknown }).all);
      if (wantAll) {
        callback(null, [{ address: pinnedAddress.address, family: pinnedAddress.family }]);
      } else {
        callback(null, pinnedAddress.address, pinnedAddress.family);
      }
    };

    const reqOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname: rawHost,
      port: url.port ? Number.parseInt(url.port, 10) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      headers,
      lookup: customLookup as unknown as http.RequestOptions['lookup'],
      ...(isHttps ? { servername: rawHost } : {})
    };

    let settled = false;
    const req = (isHttps ? https : http).request(reqOptions, (res) => {
      if (settled) {
        res.destroy();
        return;
      }
      settled = true;

      const webHeaders = new Headers();
      for (const [key, val] of Object.entries(res.headers)) {
        if (val === undefined) {
          continue;
        }
        if (Array.isArray(val)) {
          for (const item of val) {
            webHeaders.append(key, item);
          }
        } else {
          webHeaders.set(key, val);
        }
      }

      const status = res.statusCode ?? 200;
      const bodyStream =
        status === 204 || status === 304
          ? null
          : new ReadableStream<Uint8Array>({
              start(controller) {
                const onStreamAbort = (): void => {
                  const err = mapGuardAbortError(guard);
                  res.destroy(err);
                  try {
                    controller.error(err);
                  } catch {
                    // Stream may already be closed or errored.
                  }
                };
                if (guard.signal.aborted) {
                  onStreamAbort();
                  return;
                }
                guard.signal.addEventListener('abort', onStreamAbort, { once: true });

                res.on('data', (chunk: Buffer | string) => {
                  const bytes =
                    typeof chunk === 'string'
                      ? Buffer.from(chunk, 'utf8')
                      : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
                  try {
                    controller.enqueue(bytes);
                  } catch {
                    res.destroy();
                  }
                });
                res.on('end', () => {
                  guard.signal.removeEventListener('abort', onStreamAbort);
                  try {
                    controller.close();
                  } catch {
                    // Ignore double close.
                  }
                });
                res.on('error', (err) => {
                  guard.signal.removeEventListener('abort', onStreamAbort);
                  try {
                    controller.error(err);
                  } catch {
                    // Ignore already-errored stream.
                  }
                });
              },
              cancel() {
                res.destroy();
                req.destroy();
              }
            });

      resolve(
        new Response(bodyStream, {
          status,
          statusText: res.statusMessage ?? '',
          headers: webHeaders
        })
      );
    });

    const onRequestAbort = (): void => {
      const err = mapGuardAbortError(guard);
      req.destroy(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    };
    guard.signal.addEventListener('abort', onRequestAbort, { once: true });

    req.on('error', (err) => {
      guard.signal.removeEventListener('abort', onRequestAbort);
      if (!settled) {
        settled = true;
        reject(mapGuardAbortError(guard, err));
      }
    });

    req.end();
  });
}

async function readChunkGuarded(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  guard: RequestDeadlineGuard
): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>> {
  if (guard.signal.aborted) {
    await reader.cancel().catch(() => undefined);
    throw mapGuardAbortError(guard);
  }

  const readPromise = reader.read();
  return new Promise((resolve, reject) => {
    let settled = false;

    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      void readPromise.catch(() => undefined);
      void reader.cancel().catch(() => undefined);
      reject(mapGuardAbortError(guard));
    };

    guard.signal.addEventListener('abort', onAbort, { once: true });

    readPromise.then(
      (result) => {
        if (settled) {
          return;
        }
        settled = true;
        guard.signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        guard.signal.removeEventListener('abort', onAbort);
        reject(mapGuardAbortError(guard, err));
      }
    );
  });
}

export async function readResponseTextBounded(
  response: Response,
  maxBytes: number,
  guard?: RequestDeadlineGuard
): Promise<{ text: string; bytesTruncated: boolean }> {
  const body = response.body;
  if (!body) {
    if (guard?.signal.aborted) {
      throw mapGuardAbortError(guard);
    }
    const raw = await response.text();
    const byteLen = Buffer.byteLength(raw, 'utf8');
    if (byteLen <= maxBytes) {
      return { text: raw, bytesTruncated: false };
    }
    return {
      text: Buffer.from(raw, 'utf8').subarray(0, maxBytes).toString('utf8'),
      bytesTruncated: true
    };
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let bytesTruncated = false;

  try {
    while (true) {
      const { value, done } = guard
        ? await readChunkGuarded(reader, guard)
        : await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      if (totalBytes + value.byteLength > maxBytes) {
        const remaining = maxBytes - totalBytes;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
        }
        bytesTruncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    text: new TextDecoder('utf-8', { fatal: false }).decode(combined),
    bytesTruncated
  };
}
