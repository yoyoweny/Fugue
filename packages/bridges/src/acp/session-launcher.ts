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

export async function acquireOrSpawnPooledAcpEntry(options: {
  engineType: ExternalBridgeEngineType;
  launchers: readonly AcpLauncherCommand[];
  params: BridgeDispatchParams;
  env: NodeJS.ProcessEnv;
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
    initializeTimeoutMs,
    fallbackToCodexExec,
    processPool,
    spawnImpl,
    killProcessGroupImpl
  } = options;

  const plannedMode =
    params.acpSession?.preferredHandoffMode ??
    params.contextHandoff?.handoffMode ??
    'full_projection';
  const poolLauncherKey = JSON.stringify(
    launchers.map((launcher) => ({ cmd: launcher.command, args: launcher.args }))
  );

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

  let initializedSession: AcpTransportSession | undefined;
  let lastInitError = '';
  let shouldTryCodexExecFallback = false;

  for (const launcher of launchers) {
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
    if (params.signal?.aborted) {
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
      transport: initializedSession
    });
    return { kind: 'ready', entry, isWarmReuse: false };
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
  const fullHandoff =
    params.contextHandoff?.handoffMode === 'full_projection'
      ? params.contextHandoff
      : await params.acpSession?.buildFullProjectionFallback?.();
  params.acpSession?.onSessionStateChanged?.({
    transportKind: 'codex_exec_fallback',
    acpSessionId: null,
    cwd: params.workspaceRoot,
    effectiveHandoffMode: 'full_projection',
    ...(fullHandoff !== undefined ? { effectiveHandoff: fullHandoff } : {}),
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
