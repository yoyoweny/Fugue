import type { SqliteKnowledgeStore } from '@fugue/knowledge';
import type { ModelRegistry } from '@fugue/providers';
import type { CloudConnector } from '../cloud-connector.js';
import type { LocalDaemonGateway } from '../gateway.js';
import type { StallWatchdog } from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { AgentSessionHost } from '../session-host.js';
import type { InterruptedAgentClaim, OrchestratorStore } from '../store.js';
import type { SwarmEngine } from '../swarm-engine.js';
import type { DaemonMcpRuntime } from './mcp-controller.js';
import type { StartLocalDaemonOverrides } from './types.js';

export function scheduleDaemonAutoResume(params: {
  overrides: StartLocalDaemonOverrides;
  interruptedAgentClaims: readonly InterruptedAgentClaim[];
  store: OrchestratorStore;
  providerVault: LocalProviderVault;
  modelRegistry: ModelRegistry;
  sessionHost: AgentSessionHost;
  swarmEngine: SwarmEngine;
  mcpRuntime: DaemonMcpRuntime;
}): ReturnType<typeof setTimeout> | undefined {
  const canRunModelOnAutoResume = (agent: { engineType: string; modelId: string }): boolean => {
    if (params.overrides.provider) {
      return true;
    }
    if (agent.engineType !== 'native') {
      return true;
    }
    const vaultState = params.providerVault.getVaultState();
    if (vaultState === 'locked' || vaultState === 'corrupt') {
      return false;
    }
    const profile = params.modelRegistry.get(agent.modelId);
    if (!profile) {
      return false;
    }
    return Boolean(params.providerVault.resolveAuthForModel(profile));
  };

  const hasActivePersistedSwarm = params.store
    .listSwarmSessions()
    .some((s) => s.status === 'active');

  if (
    !(params.overrides.autoResumeOnStartup ?? true) ||
    (params.interruptedAgentClaims.length === 0 && !hasActivePersistedSwarm)
  ) {
    return undefined;
  }

  const delayMs = Math.max(0, params.overrides.autoResumeDelayMs ?? 800);
  const timer = setTimeout(() => {
    if (params.mcpRuntime.isShuttingDown()) {
      return;
    }
    void (async () => {
      if (params.interruptedAgentClaims.length > 0) {
        await params.sessionHost
          .autoResumeInterruptedAgents([...params.interruptedAgentClaims], {
            canRunModel: canRunModelOnAutoResume
          })
          .catch(() => undefined);
      }
      if (!params.mcpRuntime.isShuttingDown()) {
        await params.swarmEngine
          .autoResumeInterruptedSwarms({
            canRunModel: canRunModelOnAutoResume
          })
          .catch(() => undefined);
      }
    })();
  }, delayMs);
  timer.unref?.();
  return timer;
}

export function createDaemonShutdownController(params: {
  installSignalHandlers?: boolean;
  getAutoResumeTimer: () => ReturnType<typeof setTimeout> | undefined;
  clearAutoResumeTimer: () => void;
  ipcBrowserDispose?: () => void;
  cloudConnector: CloudConnector;
  mcpRuntime: DaemonMcpRuntime;
  swarmEngine: SwarmEngine;
  watchdog: StallWatchdog;
  gateway: LocalDaemonGateway;
  sessionHost: AgentSessionHost;
  knowledgeStore: SqliteKnowledgeStore;
  store: OrchestratorStore;
}): () => Promise<void> {
  let shutdownPromise: Promise<void> | undefined;
  let detachSignals: (() => void) | undefined;

  const shutdown = (): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      detachSignals?.();
      const timer = params.getAutoResumeTimer();
      if (timer !== undefined) {
        clearTimeout(timer);
        params.clearAutoResumeTimer();
      }
      params.ipcBrowserDispose?.();
      params.cloudConnector.close();
      params.mcpRuntime.beginShutdown();
      params.swarmEngine.close();
      params.watchdog.stop();
      await params.gateway.stop();
      await params.mcpRuntime.closeAll();
      params.sessionHost.close();
      await params.sessionHost.disposeBridgePool();
      params.knowledgeStore.close();
      params.store.close();
    })();
    return shutdownPromise;
  };

  if (params.installSignalHandlers) {
    const onSignal = (): void => {
      void shutdown().finally(() => {
        process.exit(0);
      });
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    detachSignals = () => {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    };
  }

  return shutdown;
}
