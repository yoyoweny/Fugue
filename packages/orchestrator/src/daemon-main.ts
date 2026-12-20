import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  DaemonAcpBridgeFactory,
  DaemonBridgeFactory,
  DaemonEnv,
  ResolvedEmbeddingRuntime,
  RunningLocalDaemon,
  StartLocalDaemonOverrides
} from './daemon/index.js';
import { MCP_MEMORY_BRIDGE_FLAG, runMcpMemoryStdioBridge } from './mcp-memory/stdio-bridge.js';

export type {
  DaemonAcpBridgeFactory,
  DaemonBridgeFactory,
  DaemonEnv,
  ResolvedEmbeddingRuntime,
  RunningLocalDaemon,
  StartLocalDaemonOverrides
};
export { MCP_MEMORY_BRIDGE_FLAG, runMcpMemoryStdioBridge } from './mcp-memory/stdio-bridge.js';

/**
 * Lazily imports `./daemon/index.js` so `--mcp-memory-bridge` fast-path never loads
 * `node:sqlite`, SQLite stores, or Gateway modules into memory.
 */
export async function startLocalDaemonFromEnv(
  env: DaemonEnv = process.env,
  overrides: StartLocalDaemonOverrides = {}
): Promise<RunningLocalDaemon> {
  const mod = await import('./daemon/index.js');
  return mod.startLocalDaemonFromEnv(env, overrides);
}

function isExecutedDirectly(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  try {
    return pathToFileURL(realpathSync(entryArg)).href === import.meta.url;
  } catch {
    return pathToFileURL(path.resolve(entryArg)).href === import.meta.url;
  }
}

if (isExecutedDirectly()) {
  // Phase U3 fast-path: pure stdio JSON-RPC relay with ZERO SQLite/Gateway imports.
  if (process.argv.includes(MCP_MEMORY_BRIDGE_FLAG)) {
    void runMcpMemoryStdioBridge({ installSignalHandlers: true }).catch((err: unknown) => {
      const detail = err instanceof Error ? err.stack ?? err.message : String(err);
      process.stderr.write(`[fugue-mcp-memory-bridge] fatal error: ${detail}\n`);
      process.exit(1);
    });
  } else {
    void startLocalDaemonFromEnv(process.env, {
      emitBeaconToStdout: true,
      installSignalHandlers: true,
      watchdogIntervalMs: 30_000
    }).catch((err: unknown) => {
      const detail = err instanceof Error ? err.stack ?? err.message : String(err);
      process.stderr.write(`[fugue-daemon] fatal startup error: ${detail}\n`);
      process.exit(1);
    });
  }
}
