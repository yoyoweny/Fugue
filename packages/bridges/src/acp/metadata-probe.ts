import type { AcpSessionNewResult } from '@fugue/protocol';
import type { ProcessGroupKiller, SpawnLike } from '../codex/index.js';
import type { AcpBridgeDiscoveredMetadata } from '../types.js';
import {
  isUnsupportedAcpLauncherError,
  spawnAndInitializeAcpTransport
} from './jsonrpc-transport.js';
import type { AcpLauncherCommand } from './presets-registry.js';
import { extractAcpSessionMetadata } from './session-controls.js';

export const DEFAULT_ACP_METADATA_PROBE_TIMEOUT_MS = 5_000;

export interface ProbeAcpSessionMetadataOptions {
  launchers: readonly AcpLauncherCommand[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs?: number;
  spawnImpl: SpawnLike;
  killProcessGroupImpl: ProcessGroupKiller;
}

/**
 * Performs a short, bounded, read-only ACP handshake (`initialize` -> `session/new`)
 * solely to discover advertised models, default model ID, and config options (`thought_level`,
 * `mode`, etc.), then immediately terminates the subprocess with zero residual processes.
 * Failures fail soft and return `undefined` without degrading agent readiness.
 */
export async function probeAcpSessionMetadata(
  options: ProbeAcpSessionMetadataOptions
): Promise<AcpBridgeDiscoveredMetadata | undefined> {
  const totalBudgetMs = Math.max(500, options.timeoutMs ?? DEFAULT_ACP_METADATA_PROBE_TIMEOUT_MS);
  const deadline = Date.now() + totalBudgetMs;
  const workspaceRoot = options.cwd?.trim() || process.cwd();

  for (const launcher of options.launchers) {
    const remainingInitMs = deadline - Date.now();
    if (remainingInitMs < 250) {
      return undefined;
    }

    const attempt = await spawnAndInitializeAcpTransport({
      launcher,
      workspaceRoot,
      env: options.env,
      initializeTimeoutMs: remainingInitMs,
      spawnImpl: options.spawnImpl,
      killProcessGroupImpl: options.killProcessGroupImpl
    });

    if (!attempt.ok) {
      if (isUnsupportedAcpLauncherError(attempt.error)) {
        continue;
      }
      return undefined;
    }

    const { session } = attempt;
    try {
      const remainingSessionMs = Math.max(250, deadline - Date.now());
      const newRes = await session.sendRequest<AcpSessionNewResult>(
        'session/new',
        { cwd: workspaceRoot, mcpServers: [] },
        remainingSessionMs
      );
      const extracted = extractAcpSessionMetadata(newRes);
      const hasAny =
        (extracted.availableModels !== undefined && extracted.availableModels.length > 0) ||
        (extracted.configOptions !== undefined && extracted.configOptions.length > 0) ||
        (extracted.currentModelId !== undefined && extracted.currentModelId.length > 0);
      if (!hasAny) {
        return undefined;
      }
      return {
        ...(extracted.availableModels && extracted.availableModels.length > 0
          ? { models: extracted.availableModels }
          : {}),
        ...(extracted.configOptions && extracted.configOptions.length > 0
          ? { configOptions: extracted.configOptions }
          : {}),
        ...(extracted.currentModelId ? { defaultModel: extracted.currentModelId } : {}),
        ...(session.initializeResult.agentCapabilities !== undefined
          ? { capabilities: session.initializeResult.agentCapabilities }
          : {})
      };
    } catch {
      return undefined;
    } finally {
      session.terminateGracefully(true);
      await Promise.race([
        session.waitExit.catch(() => undefined),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 500);
          (t as { unref?: () => void }).unref?.();
        })
      ]);
    }
  }

  return undefined;
}
