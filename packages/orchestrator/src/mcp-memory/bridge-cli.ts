import { runMcpMemoryStdioBridge } from './stdio-bridge.js';

/**
 * Standalone ultra-lightweight entrypoint for Electron & Node `--mcp-memory-bridge` stdio fallback.
 * Imports ONLY the pure stdio-to-loopback-HTTP relay (ZERO `node:sqlite`, ZERO Gateway, ZERO stdout noise).
 */
void runMcpMemoryStdioBridge({ installSignalHandlers: true }).catch((err: unknown) => {
  const detail = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[fugue-mcp-memory-bridge] fatal error: ${detail}\n`);
  process.exit(1);
});
