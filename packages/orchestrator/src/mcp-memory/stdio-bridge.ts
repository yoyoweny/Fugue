import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

export const MCP_MEMORY_BRIDGE_FLAG = '--mcp-memory-bridge';

const MAX_STDIO_LINE_BYTES = 1024 * 1024;
const MAX_PENDING_FRAMES = 64;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_PEER_CALL_TIMEOUT_MS = 630_000;
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export interface McpMemoryStdioBridgeOptions {
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly stderr?: Writable;
  readonly env?: Record<string, string | undefined>;
  readonly fetchImpl?: typeof fetch;
  readonly requestTimeoutMs?: number;
  readonly installSignalHandlers?: boolean;
}

function validateLoopbackMemoryUrl(rawUrl: string | undefined): string {
  const trimmed = rawUrl?.trim() ?? '';
  if (!trimmed) {
    throw new Error('FUGUE_MCP_MEMORY_URL environment variable is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('FUGUE_MCP_MEMORY_URL is not a valid URL.');
  }
  if (parsed.protocol !== 'http:') {
    throw new Error('FUGUE_MCP_MEMORY_URL must use http:// loopback transport.');
  }
  if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    throw new Error('FUGUE_MCP_MEMORY_URL must target loopback (127.0.0.1/localhost/[::1]).');
  }
  if (parsed.pathname !== '/mcp/memory') {
    throw new Error('FUGUE_MCP_MEMORY_URL pathname must be /mcp/memory.');
  }
  return parsed.toString();
}

function extractJsonRpcId(parsed: unknown): string | number | null | undefined {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const rec = parsed as Record<string, unknown>;
  if (!('id' in rec) || rec['id'] === undefined) {
    return undefined;
  }
  const id = rec['id'];
  if (id === null || typeof id === 'string' || typeof id === 'number') {
    return id;
  }
  return undefined;
}

function isPeerSendToolCallFrame(parsed: unknown): boolean {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
  const rec = parsed as Record<string, unknown>;
  if (rec['method'] !== 'tools/call') return false;
  const params = rec['params'];
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return false;
  return (params as Record<string, unknown>)['name'] === 'fugue_send_peer_message';
}

/**
 * Lightweight MCP stdio-to-loopback-HTTP JSON-RPC 2.0 relay invoked via
 * `--mcp-memory-bridge` (or standalone `mcp-memory-bridge.mjs`).
 *
 * Security & Framing Guarantees:
 * - Captures and immediately scrubs `FUGUE_MCP_MEMORY_TOKEN` from `process.env`.
 * - Strictly refuses non-loopback `FUGUE_MCP_MEMORY_URL` targets.
 * - Keeps `stdout` 100% pure newline-delimited JSON-RPC 2.0 frames (zero logs/warnings).
 * - Enforces bounded pending-frame backpressure, handles `stdout` `EPIPE` & `stdin` `close`.
 */
export async function runMcpMemoryStdioBridge(
  options: McpMemoryStdioBridgeOptions = {}
): Promise<void> {
  const envSource = options.env ?? process.env;
  const endpointUrl = validateLoopbackMemoryUrl(envSource['FUGUE_MCP_MEMORY_URL']);
  const memoryToken = envSource['FUGUE_MCP_MEMORY_TOKEN']?.trim() ?? '';
  if (!memoryToken) {
    throw new Error('FUGUE_MCP_MEMORY_TOKEN environment variable is required.');
  }

  if (envSource === process.env) {
    delete process.env.FUGUE_MCP_MEMORY_TOKEN;
  }

  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const explicitTimeoutMs =
    typeof options.requestTimeoutMs === 'number' &&
    Number.isFinite(options.requestTimeoutMs) &&
    options.requestTimeoutMs > 0
      ? Math.floor(options.requestTimeoutMs)
      : undefined;
  const timeoutMs = explicitTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  const shutdownController = new AbortController();
  let stopped = false;

  const writeFrame = (payload: unknown): void => {
    if (stopped) return;
    try {
      stdout.write(`${JSON.stringify(payload)}\n`);
    } catch {
      stopped = true;
      shutdownController.abort();
    }
  };

  const forwardLine = async (rawLine: string): Promise<void> => {
    const trimmed = rawLine.trim();
    if (!trimmed || stopped) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeFrame({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON on MCP stdio.' }
      });
      return;
    }

    const reqId = extractJsonRpcId(parsed);
    const reqController = new AbortController();
    const onShutdown = (): void => reqController.abort(shutdownController.signal.reason);
    if (shutdownController.signal.aborted) {
      return;
    }
    shutdownController.signal.addEventListener('abort', onShutdown, { once: true });
    const effectiveTimeoutMs =
      explicitTimeoutMs ?? (isPeerSendToolCallFrame(parsed) ? DEFAULT_PEER_CALL_TIMEOUT_MS : timeoutMs);
    const timer = setTimeout(() => {
      reqController.abort(
        new Error(`MCP memory HTTP request timed out after ${effectiveTimeoutMs}ms`)
      );
    }, effectiveTimeoutMs);
    timer.unref?.();

    try {
      const response = await fetchImpl(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${memoryToken}`
        },
        body: trimmed,
        signal: reqController.signal
      });

      // P2-2: Only suppress stdout on HTTP 202/204 so JSON-RPC -32600 errors for id-less invalid
      // envelopes still reach stdout cleanly.
      if (response.status === 202 || response.status === 204) {
        return;
      }

      const bodyText = await response.text();
      if (!response.ok) {
        let errMsg = `HTTP ${response.status}`;
        try {
          const errJson = JSON.parse(bodyText) as { message?: string; error?: string };
          if (typeof errJson.message === 'string' && errJson.message.length > 0) {
            errMsg = `${errMsg}: ${errJson.message}`;
          } else if (typeof errJson.error === 'string' && errJson.error.length > 0) {
            errMsg = `${errMsg}: ${errJson.error}`;
          }
        } catch {
          // Keep generic status text.
        }
        if (reqId !== undefined) {
          writeFrame({
            jsonrpc: '2.0',
            id: reqId,
            error: { code: -32001, message: errMsg }
          });
        } else {
          stderr.write(`[fugue-mcp-memory-bridge] notification rejected: ${errMsg}\n`);
        }
        return;
      }

      const cleanBody = bodyText.trim();
      if (!cleanBody) return;
      try {
        const respObj = JSON.parse(cleanBody);
        writeFrame(respObj);
      } catch {
        if (reqId !== undefined) {
          writeFrame({
            jsonrpc: '2.0',
            id: reqId,
            error: { code: -32603, message: 'Daemon returned malformed JSON-RPC response.' }
          });
        } else {
          stderr.write('[fugue-mcp-memory-bridge] malformed JSON response for id-less frame.\n');
        }
      }
    } catch (err) {
      if (stopped || shutdownController.signal.aborted) return;
      const detail = err instanceof Error ? err.message : String(err);
      if (reqId !== undefined) {
        writeFrame({
          jsonrpc: '2.0',
          id: reqId,
          error: { code: -32001, message: `MCP memory relay error: ${detail}` }
        });
      } else {
        stderr.write(`[fugue-mcp-memory-bridge] notification relay failed: ${detail}\n`);
      }
    } finally {
      clearTimeout(timer);
      shutdownController.signal.removeEventListener('abort', onShutdown);
    }
  };

  let chain: Promise<void> = Promise.resolve();
  let pendingCount = 0;
  let pausedForBackpressure = false;

  const enqueueLine = (line: string): void => {
    pendingCount += 1;
    if (pendingCount >= MAX_PENDING_FRAMES && !pausedForBackpressure) {
      pausedForBackpressure = true;
      stdin.pause();
    }
    chain = chain
      .then(() => forwardLine(line))
      .catch((err: unknown) => {
        const detail = err instanceof Error ? err.message : String(err);
        stderr.write(`[fugue-mcp-memory-bridge] unexpected frame error: ${detail}\n`);
      })
      .finally(() => {
        pendingCount = Math.max(0, pendingCount - 1);
        if (pausedForBackpressure && pendingCount < Math.floor(MAX_PENDING_FRAMES / 2) && !stopped) {
          pausedForBackpressure = false;
          stdin.resume();
        }
      });
  };

  await new Promise<void>((resolve) => {
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let droppingOversizedLine = false;
    let finished = false;
    let endReceived = false;

    const finish = (): void => {
      if (finished) return;
      finished = true;
      stdout.removeListener('error', onStdoutError);
      detachSignals?.();
      resolve();
    };

    const onStdoutError = (err: NodeJS.ErrnoException): void => {
      stopped = true;
      shutdownController.abort(err);
      stdin.pause();
      if (err.code !== 'EPIPE') {
        stderr.write(`[fugue-mcp-memory-bridge] stdout error: ${err.message}\n`);
      }
      finish();
    };
    stdout.on('error', onStdoutError);

    let detachSignals: (() => void) | undefined;
    if (options.installSignalHandlers) {
      const onSignal = (): void => {
        stopped = true;
        shutdownController.abort(new Error('MCP memory stdio bridge terminated'));
        stdin.pause();
        finish();
      };
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      detachSignals = () => {
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
      };
    }

    stdin.on('data', (chunk: Buffer | string) => {
      if (stopped) return;
      const piece = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      if (droppingOversizedLine) {
        const nlPos = piece.indexOf('\n');
        if (nlPos === -1) return;
        droppingOversizedLine = false;
        buffer = piece.slice(nlPos + 1);
      } else {
        buffer += piece;
      }
      let nlIdx = buffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        if (Buffer.byteLength(line, 'utf8') > MAX_STDIO_LINE_BYTES) {
          writeFrame({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'MCP stdio frame exceeded 1 MiB limit.' }
          });
        } else {
          enqueueLine(line);
        }
        nlIdx = buffer.indexOf('\n');
      }
      if (Buffer.byteLength(buffer, 'utf8') > MAX_STDIO_LINE_BYTES) {
        buffer = '';
        droppingOversizedLine = true;
        writeFrame({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'MCP stdio frame exceeded 1 MiB limit.' }
        });
      }
    });

    stdin.on('end', () => {
      endReceived = true;
      const tail = droppingOversizedLine ? '' : `${buffer}${decoder.end()}`.trim();
      buffer = '';
      droppingOversizedLine = false;
      if (tail.length > 0 && !stopped) {
        enqueueLine(tail);
      }
      void chain.finally(finish);
    });

    stdin.on('close', () => {
      if (!endReceived) {
        void chain.finally(finish);
      }
    });

    stdin.on('error', () => {
      stopped = true;
      shutdownController.abort();
      finish();
    });

    stdin.resume();
  });
}
