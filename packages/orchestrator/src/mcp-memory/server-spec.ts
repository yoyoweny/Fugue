import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AcpAgentCapabilities, AcpMcpServerSpec } from '@fugue/protocol';
import { MCP_MEMORY_BRIDGE_FLAG } from './stdio-bridge.js';
import { MCP_MEMORY_SERVER_NAME } from './tool-handlers.js';

export { MCP_MEMORY_BRIDGE_FLAG };

const DAEMON_ENTRY_BASENAMES = new Set([
  'mcp-memory-bridge.mjs',
  'bridge-cli.js',
  'daemon.mjs',
  'daemon-main.js',
  'daemon-main.mjs'
]);

/**
 * Resolves the runnable JS/MJS script path backing `--mcp-memory-bridge` stdio fallback.
 * Prefers the lightweight standalone `mcp-memory-bridge.mjs` / `bridge-cli.js` (zero `node:sqlite`)
 * and falls back to lazy-loading `daemon-main.js` / `daemon.mjs`.
 * Never returns a raw `.ts` source file (unrunnable by bare `ELECTRON_RUN_AS_NODE=1` / `node`).
 */
export function resolveDefaultMcpBridgeScriptPath(explicitPath?: string): string | undefined {
  const candidates: string[] = [];

  const pushIfValid = (raw: string | undefined): void => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    const resolved = path.resolve(trimmed);
    if (!candidates.includes(resolved)) {
      candidates.push(resolved);
    }
  };

  pushIfValid(explicitPath);
  pushIfValid(process.env['FUGUE_DAEMON_SCRIPT']);
  pushIfValid(process.env['FUGUE_DAEMON_SCRIPT_PATH']);

  const argv1 = process.argv[1]?.trim();
  if (argv1 && DAEMON_ENTRY_BASENAMES.has(path.basename(argv1))) {
    const resolvedArgv = path.resolve(argv1);
    // Prefer zero-SQLite sibling `mcp-memory-bridge.mjs` next to bundled `daemon.mjs` when present.
    pushIfValid(path.join(path.dirname(resolvedArgv), 'mcp-memory-bridge.mjs'));
    pushIfValid(resolvedArgv);
  }

  try {
    const thisFile = fileURLToPath(import.meta.url);
    const thisDir = path.dirname(thisFile);
    if (DAEMON_ENTRY_BASENAMES.has(path.basename(thisFile))) {
      pushIfValid(path.join(thisDir, 'mcp-memory-bridge.mjs'));
      pushIfValid(thisFile);
    }
    // Lightweight standalone compiled/bundled bridge entrypoints (zero `node:sqlite`)
    pushIfValid(path.resolve(thisDir, './bridge-cli.js'));
    pushIfValid(path.resolve(thisDir, '../../dist/mcp-memory/bridge-cli.js'));
    pushIfValid(path.resolve(thisDir, '../../../../apps/desktop/resources/mcp-memory-bridge.mjs'));
    pushIfValid(path.resolve(thisDir, '../../../apps/desktop/resources/mcp-memory-bridge.mjs'));
    // Lazy-loading daemon-main fallback
    pushIfValid(path.resolve(thisDir, '../daemon-main.js'));
    pushIfValid(path.resolve(thisDir, '../../dist/daemon-main.js'));
    pushIfValid(path.resolve(thisDir, '../../../../apps/desktop/resources/daemon.mjs'));
    pushIfValid(path.resolve(thisDir, '../../../apps/desktop/resources/daemon.mjs'));
  } catch {
    // Ignore import.meta.url resolution issues in exotic loaders.
  }

  for (const candidate of candidates) {
    if ((candidate.endsWith('.mjs') || candidate.endsWith('.js')) && existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export interface BuildMemoryMcpServerSpecParams {
  readonly endpointUrl: string;
  readonly token: string;
  readonly capabilities?: AcpAgentCapabilities;
  readonly daemonScriptPath?: string;
  readonly nodeExecPath?: string;
}

/**
 * Builds the `fugue-session-memory` ACP MCP server specification per RFC §3.3:
 * 1. **HTTP Priority**: When `agentCapabilities.mcpCapabilities?.http === true`, mounts the
 *    loopback Streamable HTTP endpoint directly with `Authorization: Bearer <token>` (0 child procs).
 * 2. **Safe Electron-Aware Stdio Fallback**: Otherwise spawns `<process.execPath> <bridgeScript> --mcp-memory-bridge`
 *    with `ELECTRON_RUN_AS_NODE=1`, `NODE_NO_WARNINGS=1`, `FUGUE_MCP_MEMORY_URL`, and
 *    `FUGUE_MCP_MEMORY_TOKEN` in `env` (NEVER placing tokens in `argv`).
 */
export function buildMemoryMcpServerSpec(
  params: BuildMemoryMcpServerSpecParams
): AcpMcpServerSpec | undefined {
  const endpointUrl = params.endpointUrl.trim();
  const token = params.token.trim();
  if (!endpointUrl || !token) {
    return undefined;
  }

  if (params.capabilities?.mcpCapabilities?.http === true) {
    return {
      type: 'http',
      name: MCP_MEMORY_SERVER_NAME,
      url: endpointUrl,
      headers: [{ name: 'Authorization', value: `Bearer ${token}` }]
    };
  }

  const scriptPath = resolveDefaultMcpBridgeScriptPath(params.daemonScriptPath);
  if (!scriptPath) {
    return undefined;
  }

  return {
    type: 'stdio',
    name: MCP_MEMORY_SERVER_NAME,
    command: params.nodeExecPath?.trim() || process.execPath,
    args: [scriptPath, MCP_MEMORY_BRIDGE_FLAG],
    env: [
      { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
      { name: 'NODE_NO_WARNINGS', value: '1' },
      { name: 'FUGUE_MCP_MEMORY_URL', value: endpointUrl },
      { name: 'FUGUE_MCP_MEMORY_TOKEN', value: token }
    ]
  };
}
