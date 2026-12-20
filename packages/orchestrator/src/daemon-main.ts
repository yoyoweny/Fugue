import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startLocalDaemonFromEnv } from './daemon/index.js';
import { MCP_MEMORY_BRIDGE_FLAG, runMcpMemoryStdioBridge } from './mcp-memory/stdio-bridge.js';

export {
  DEFAULT_DAEMON_APP_VERSION,
  createNodeIpcBrowserBridgeDriver,
  resolveConfiguredEmbeddingProvider,
  startLocalDaemonFromEnv,
  type DaemonAcpBridgeFactory,
  type DaemonBridgeFactory,
  type DaemonEnv,
  type ResolvedEmbeddingRuntime,
  type RunningLocalDaemon,
  type StartLocalDaemonOverrides
} from './daemon/index.js';
export { MCP_MEMORY_BRIDGE_FLAG, runMcpMemoryStdioBridge } from './mcp-memory/stdio-bridge.js';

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
  // Phase U3 fast-path: run pure stdio JSON-RPC relay BEFORE opening SQLite, Gateway, or writing to stdout.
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
