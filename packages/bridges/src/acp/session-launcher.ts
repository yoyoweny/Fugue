import { createHash } from 'node:crypto';
import type { EventEnvelope } from '@fugue/protocol';
import type { ProcessGroupKiller, SpawnLike } from '../codex/index.js';
import type {
  BridgeDispatchParams,
  ExternalBridgeEngineType,
  ExternalRuntimeBridge
} from '../types.js';
import {
  isUnsupportedAcpLauncherError,
  spawnAndInitializeAcpTransport,
  type AcpTransportSession
} from './jsonrpc-transport.js';
import { applyCrossEngineHandoffToPrompt, type AcpLauncherCommand } from './presets-registry.js';
import type { AcpProcessPool, PooledAcpProcessEntry } from './process-pool.js';

export type AcquirePooledAcpOutcome =
  | { kind: 'ready'; entry: PooledAcpProcessEntry; isWarmReuse: boolean }
  | { kind: 'aborted' }
  | { kind: 'codex_exec_fallback' }
  | { kind: 'failed'; error: string };

function computeExtraEnvDigest(extraEnv: Readonly<Record<string, string>> | undefined): string {
  if (!extraEnv) return '';
  const pairs = Object.entries(extraEnv).sort(([a], [b]) => (a === b ? 0 : a > b ? 1 : -1));
  if (pairs.length === 0) return '';
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex').slice(0, 16);
}

export async function acquireOrSpawnPooledAcpEntry(options: {
  engineType: ExternalBridgeEngineType;
  launchers: readonly AcpLauncherCommand[];
  params: BridgeDispatchParams;
  env: NodeJS.ProcessEnv;
  extraEnv?: Readonly<Record<string, string>>;
  initializeTimeoutMs: number;
  fallbackToCodexExec: boolean;
  processPool: AcpProcessPool;
  spawnImpl: SpawnLike;
  killProcessGroupImpl: ProcessGroupKiller;
}): Promise<AcquirePooledAcpOutcome> {
  const {
    engineType,
    launchers,
    params,
    env,
    extraEnv,
    initializeTimeoutMs,
    fallbackToCodexExec,
    processPool,
    spawnImpl,
    killProcessGroupImpl
  } = options;

  if (processPool.isDisposed()) {
    return { kind: 'aborted' };
  }

  const plannedMode =
    params.acpSession?.preferredHandoffMode ??
    params.contextHandoff?.handoffMode ??
    'full_projection';
  const poolLauncherKey = JSON.stringify({
    launchers: launchers.map((launcher) => ({
      cmd: launcher.command,
      prefix: launcher.commandPrefixArgs ?? [],
      args: launcher.args
    })),
    envHash: computeExtraEnvDigest(extraEnv)
  });

  if (plannedMode === 'full_projection') {
    await processPool.evict(params.agentId, engineType);
  } else {
    const warm = processPool.acquireWarm({
      agentId: params.agentId,
      engineType,
      cwd: params.workspaceRoot,
      launcherKey: poolLauncherKey
    });
    if (warm) {
      return { kind: 'ready', entry: warm, isWarmReuse: true };
    }
  }

  if (processPool.isDisposed() || params.signal?.aborted) {
    return { kind: 'aborted' };
  }
  const spawnEpoch = processPool.captureSpawnEpoch(params.agentId, engineType);

  let initializedSession: AcpTransportSession | undefined;
  let lastInitError = '';
  let shouldTryCodexExecFallback = false;

  for (const launcher of launchers) {
    if (
      params.signal?.aborted ||
      processPool.isDisposed() ||
      processPool.isSpawnEpochStale(params.agentId, engineType, spawnEpoch)
    ) {
      return { kind: 'aborted' };
    }
    const attempt = await spawnAndInitializeAcpTransport({
      launcher,
      workspaceRoot: params.workspaceRoot,
      env,
      initializeTimeoutMs,
      spawnImpl,
      killProcessGroupImpl,
      ...(params.signal !== undefined ? { signal: params.signal } : {})
    });
    if (attempt.ok) {
      initializedSession = attempt.session;
      break;
    }

    lastInitError = attempt.error;
    if (
      params.signal?.aborted ||
      processPool.isDisposed() ||
      processPool.isSpawnEpochStale(params.agentId, engineType, spawnEpoch)
    ) {
      return { kind: 'aborted' };
    }
    if (fallbackToCodexExec && isUnsupportedAcpLauncherError(attempt.error)) {
      shouldTryCodexExecFallback = true;
    }
    if (!isUnsupportedAcpLauncherError(attempt.error)) {
      break;
    }
  }

  if (initializedSession !== undefined) {
    const entry = processPool.registerActive({
      agentId: params.agentId,
      engineType,
      cwd: params.workspaceRoot,
      launcherKey: poolLauncherKey,
      transport: initializedSession,
      expectedEpoch: spawnEpoch
    });
    if (!entry) {
      await initializedSession.waitExit.catch(() => undefined);
      return { kind: 'aborted' };
    }
    return { kind: 'ready', entry, isWarmReuse: false };
  }

  if (
    params.signal?.aborted ||
    processPool.isDisposed() ||
    processPool.isSpawnEpochStale(params.agentId, engineType, spawnEpoch)
  ) {
    return { kind: 'aborted' };
  }
  if (shouldTryCodexExecFallback && fallbackToCodexExec) {
    return { kind: 'codex_exec_fallback' };
  }
  return { kind: 'failed', error: lastInitError };
}

export async function* streamCodexExecFallback(
  codexFallback: ExternalRuntimeBridge,
  params: BridgeDispatchParams
): AsyncIterable<EventEnvelope> {
  // P1-5: codex exec fallback has NO MCP memory mounted — always build/strip with memoryMcpMounted=false.
  let fullHandoff = params.acpSession?.buildFullProjectionFallback
    ? await params.acpSession.buildFullProjectionFallback(false)
    : params.contextHandoff?.handoffMode === 'full_projection'
      ? {
          ...params.contextHandoff,
          summaryMarkdown: params.contextHandoff.summaryMarkdown.replace(
            /\n\nFull session history, archived tool outputs[^\n]+/g,
            ''
          ),
          memoryMcpMounted: false
        }
      : undefined;
  if (fullHandoff && fullHandoff.memoryMcpMounted !== false) {
    fullHandoff = { ...fullHandoff, memoryMcpMounted: false };
  }
  params.acpSession?.onSessionStateChanged?.({
    transportKind: 'codex_exec_fallback',
    acpSessionId: null,
    cwd: params.workspaceRoot,
    effectiveHandoffMode: 'full_projection',
    ...(fullHandoff !== undefined ? { effectiveHandoff: fullHandoff } : {}),
    memoryMcpMounted: false,
    warm: false
  });
  const promptWithPlan =
    params.executionMode === 'plan' && params.acpSession?.planModeFallbackPrefix
      ? `${params.acpSession.planModeFallbackPrefix}\n\n${params.prompt}`
      : params.prompt;
  const handoffPrompt = applyCrossEngineHandoffToPrompt(promptWithPlan, fullHandoff);
  const { contextHandoff: _ignoredHandoff, acpSession: _ignoredAcp, ...restParams } = params;
  for await (const env of codexFallback.dispatchPrompt({
    ...restParams,
    prompt: handoffPrompt
  })) {
    yield env;
  }
}
