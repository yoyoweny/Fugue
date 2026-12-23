import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  DIAGNOSTIC_EVENTS,
  emitRuntimeError,
  emitRuntimeEvent,
  setRuntimeObserverEnabled
} from '@fugue/client-core';
import { inferProviderAccountId, type EventEnvelope } from '@fugue/protocol';
import { ModelRegistry } from '@fugue/providers';
import { createCoreToolSet, createGeneralPurposeTools } from '@fugue/tools';
import { FileTier0AnchorStore, JsonlTraceRecorder } from '@fugue/trace';
import { ManagedAcpLifecycleService } from '../acp-manager/index.js';
import { WorkspaceCheckpointManager } from '../checkpoint-manager.js';
import type { CloudConnector } from '../cloud-connector.js';
import { LocalDaemonGateway, type StartedDaemonGateway } from '../gateway.js';
import { initBuildOverlay } from '../noop-overlay.js';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  LocalWorkspaceOrchestrator,
  StallWatchdog
} from '../orchestrator.js';
import { LocalProviderVault } from '../provider-vault.js';
import { AdaptiveResourceGovernor } from '../resource-governor.js';
import { RuntimeSettingsStore } from '../runtime-config.js';
import { AgentSessionHost } from '../session-host.js';
import { SkillsManager } from '../skills-manager.js';
import { OrchestratorStore } from '../store.js';
import { SwarmEngine } from '../swarm-engine.js';
import { GitWorktreeManager } from '../worktree-manager.js';
import { createDaemonAcpController } from './acp-controller.js';
import {
  createDaemonAcpProcessPool,
  createDefaultAcpBridgeFactory,
  createLegacyBridgeConfigurator,
  defaultBridgeFactory,
  restorePersistedBridges
} from './bridge-configurator.js';
import { createNodeIpcBrowserBridgeDriver } from './browser-ipc.js';
import { createDaemonCloudConnector } from './cloud-wiring.js';
import { createKnowledgeEmbeddingRuntime } from './embedding-resolver.js';
import {
  createDaemonShutdownController,
  scheduleDaemonAutoResume
} from './lifecycle.js';
import { createDaemonMcpRuntime } from './mcp-controller.js';
import {
  createDefaultProviderResolver,
  restorePersistedModelsIntoRegistry
} from './model-restorer.js';
import {
  DEFAULT_DAEMON_APP_VERSION,
  parseAllowedOrigins,
  parsePort,
  type DaemonEnv,
  type RunningLocalDaemon,
  type StartLocalDaemonOverrides
} from './types.js';

/**
 * Bootstraps the complete headless Fugue Sidecar daemon from environment
 * variables (`FUGUE_DAEMON_TOKEN`, `FUGUE_DAEMON_PORT`,
 * `FUGUE_ALLOWED_ORIGINS`, `FUGUE_DATA_DIR`), binding strictly to
 * `127.0.0.1` and emitting a single-line JSON `DaemonHandshakeBeacon` on ready.
 */
export async function startLocalDaemonFromEnv(
  env: DaemonEnv = process.env,
  overrides: StartLocalDaemonOverrides = {}
): Promise<RunningLocalDaemon> {
  // SEC-01: Immediately capture sensitive bootstrap secrets into local variables and scrub
  // them from global `process.env` before any tool, git, MCP, or bridge subprocess can spawn.
  const capturedVaultKey = env.FUGUE_VAULT_KEY?.trim() || undefined;
  const daemonToken = env.FUGUE_DAEMON_TOKEN?.trim() || undefined;
  const port = parsePort(env.FUGUE_DAEMON_PORT);
  const allowedOrigins = parseAllowedOrigins(env.FUGUE_ALLOWED_ORIGINS);
  const rawDataDir = env.FUGUE_DATA_DIR?.trim();
  const appVersion = env.FUGUE_APP_VERSION?.trim() || DEFAULT_DAEMON_APP_VERSION;

  if (env === process.env) {
    delete process.env.FUGUE_VAULT_KEY;
    delete process.env.FUGUE_DAEMON_TOKEN;
    delete process.env.ELECTRON_RUN_AS_NODE;
  }

  const sanitizedEnvSnapshot: Record<string, string | undefined> = { ...env };
  delete sanitizedEnvSnapshot.FUGUE_VAULT_KEY;
  delete sanitizedEnvSnapshot.FUGUE_DAEMON_TOKEN;
  delete sanitizedEnvSnapshot.ELECTRON_RUN_AS_NODE;
  const safeDaemonEnv: DaemonEnv = sanitizedEnvSnapshot;

  const dataDir = path.resolve(
    rawDataDir && rawDataDir.length > 0 ? rawDataDir : path.join(homedir(), '.fugue')
  );
  await mkdir(dataDir, { recursive: true });

  const providerVault = new LocalProviderVault({
    dataDir,
    env: safeDaemonEnv,
    ...(capturedVaultKey !== undefined ? { encryptionKeyHex: capturedVaultKey } : {})
  });
  const runtimeSettings = new RuntimeSettingsStore({ dataDir });
  const diagnosticsEnabled =
    runtimeSettings.getGeneralPreferences().anonymousDiagnosticsEnabled ?? true;
  initBuildOverlay({ appVersion, dataDir, enabled: diagnosticsEnabled });
  setRuntimeObserverEnabled(diagnosticsEnabled);
  const store = new OrchestratorStore(path.join(dataDir, 'orchestrator.sqlite'));
  const orchestrator = new LocalWorkspaceOrchestrator({
    store,
    ...(overrides.now !== undefined ? { now: overrides.now } : {})
  });
  const interruptedAgentClaims = orchestrator.claimInterruptedAgents();
  await runtimeSettings.healStaleModelContextLimits();

  const modelRegistry = new ModelRegistry();
  restorePersistedModelsIntoRegistry(runtimeSettings, modelRegistry);

  const kbRuntime = createKnowledgeEmbeddingRuntime({
    dataDir,
    env: safeDaemonEnv,
    runtimeSettings,
    providerVault,
    ...(overrides.embedder ? { overrideEmbedder: overrides.embedder } : {}),
    ...(overrides.embeddingFetchImpl ? { embeddingFetchImpl: overrides.embeddingFetchImpl } : {})
  });

  const anchors = new FileTier0AnchorStore({ baseDir: path.join(dataDir, 'anchors') });
  const trace = new JsonlTraceRecorder({ baseDir: path.join(dataDir, 'traces') });
  const defaultProviderResolver = createDefaultProviderResolver(providerVault);
  const bridgeFactory = overrides.bridgeFactory ?? defaultBridgeFactory;

  const mcpRuntime = createDaemonMcpRuntime(appVersion);
  const resourceGovernor = new AdaptiveResourceGovernor();
  let cloudConnectorRef: CloudConnector | undefined;
  let gatewayRef: LocalDaemonGateway | undefined;

  const acpLifecycleService = new ManagedAcpLifecycleService({
    dataDir,
    runtimeSettings,
    cloudBaseUrl: () =>
      overrides.cloudServerUrl ??
      safeDaemonEnv.FUGUE_CLOUD_SERVER_URL?.trim() ??
      safeDaemonEnv.FUGUE_CLOUD_URL?.trim() ??
      undefined,
    ...(overrides.acpManagerFetchImpl ? { fetchImpl: overrides.acpManagerFetchImpl } : {}),
    ...(overrides.acpManagerResolveRegistryUrl
      ? { resolveRegistryUrl: overrides.acpManagerResolveRegistryUrl }
      : {}),
    ...(overrides.acpManagerForceManagedRuntime !== undefined
      ? { forceManagedRuntime: overrides.acpManagerForceManagedRuntime }
      : {}),
    ...(overrides.acpManagerSpawnImpl ? { spawnImpl: overrides.acpManagerSpawnImpl } : {}),
    ...(overrides.acpManagerHomeDir ? { homeDir: overrides.acpManagerHomeDir } : {}),
    ...(overrides.acpManagerEnv ? { env: overrides.acpManagerEnv } : {}),
    ...(overrides.now ? { now: overrides.now } : {})
  });
  const acpProcessPool = createDaemonAcpProcessPool(resourceGovernor, overrides.now);
  const acpBridgeFactory =
    overrides.acpBridgeFactory ??
    createDefaultAcpBridgeFactory(acpProcessPool, (cfg) =>
      acpLifecycleService.resolveManagedLaunch(cfg)
    );
  const checkpointManager = new WorkspaceCheckpointManager({ dataDir });
  const skillsManager = new SkillsManager({
    dataDir,
    ...(overrides.skillsHomeDir !== undefined ? { homeDir: overrides.skillsHomeDir } : {}),
    resolveProjectWorkspaceRoot: (projectId) => store.getProject(projectId)?.workspaceRoot,
    onImportMcpServer: async (candidate) => {
      const exists = runtimeSettings
        .listMcpServers()
        .some((item) => item.name.trim().toLowerCase() === candidate.name.trim().toLowerCase());
      if (exists) {
        return { imported: false, detail: 'Extension (MCP) with same name already configured.' };
      }
      const saved = await runtimeSettings.upsertMcpServer(candidate);
      mcpRuntime.recordDisabledServerStatus(saved.id);
      return {
        imported: true,
        detail: 'Imported (disabled by default; enable in Extensions Settings).'
      };
    }
  });
  const ipcBrowser = overrides.browserDriver ? undefined : createNodeIpcBrowserBridgeDriver();
  const activeBrowserDriver = overrides.browserDriver ?? ipcBrowser?.driver;

  // Zero cold-start probing: ONLY register bridges that were explicitly overridden or previously opted-in (`enabled: true`).
  const sessionHost = new AgentSessionHost({
    orchestrator,
    knowledge: kbRuntime.knowledgeEngine,
    checkpointManager,
    skillsManager,
    ...(activeBrowserDriver !== undefined ? { browserDriver: activeBrowserDriver } : {}),
    anchors,
    trace,
    modelRegistry,
    resourceGovernor,
    acpProcessPool,
    kernelOptions: {
      artifactDir: path.join(dataDir, 'artifacts')
    },
    baseTools: () => createCoreToolSet(),
    generalTools: () => createGeneralPurposeTools(),
    getExtraTools: () => mcpRuntime.getTools(),
    getGeneralPreferences: () => runtimeSettings.getGeneralPreferences(),
    provider: overrides.provider ?? defaultProviderResolver,
    ...(overrides.bridges !== undefined ? { bridges: overrides.bridges } : {}),
    enableBridgeFallbackToNative: true,
    autoStartOnWakeup: overrides.autoStartOnWakeup ?? true,
    ...(overrides.now !== undefined ? { now: overrides.now } : {}),
    getPermissionPolicy: () => runtimeSettings.getPermissionPolicy(),
    onProviderAuthError: async ({ model, errorMessage }) => {
      const accountId = inferProviderAccountId({
        provider: model.provider,
        providerId: model.providerId,
        dialect: model.dialect,
        baseUrl: model.baseUrl,
        modelId: model.id
      });
      await providerVault.markAccountInvalid(model.provider, errorMessage, accountId);
    },
    onRunError: (err, ctx) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(
        `[fugue-daemon] run failed (project=${ctx.projectId} agent=${ctx.agentId} run=${ctx.runId}): ${msg}\n`
      );
    }
  });

  if (overrides.bridges === undefined) {
    restorePersistedBridges({
      runtimeSettings,
      sessionHost,
      bridgeFactory,
      acpBridgeFactory
    });
  }

  const notifyCapabilitiesChanged = (): void => {
    void cloudConnectorRef?.notifyCapabilitiesChanged();
  };

  const configureBridge = createLegacyBridgeConfigurator({
    runtimeSettings,
    sessionHost,
    bridgeFactory,
    onCapabilitiesChanged: notifyCapabilitiesChanged
  });

  const acpController = createDaemonAcpController({
    runtimeSettings,
    sessionHost,
    acpBridgeFactory,
    lifecycleService: acpLifecycleService,
    deleteEngineHandles: (engineType) => {
      store.deleteEngineHandlesByEngine(engineType);
    },
    onLifecycleProgress: (progress) => {
      const envelope: EventEnvelope = {
        seq: 0,
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: progress.agentId,
        runId: 'acp_lifecycle',
        timestamp: progress.updatedAt || Date.now(),
        payload: { type: 'acp.lifecycle.progress', progress }
      };
      gatewayRef?.broadcastGlobalEvent(envelope.payload, {
        agentId: envelope.agentId,
        runId: envelope.runId
      });
      cloudConnectorRef?.forwardLiveEvent(envelope);
    },
    preferDiagnoseHealth:
      overrides.acpDiagnoseHealthImpl !== undefined || overrides.acpBridgeFactory === undefined,
    ...(overrides.acpDiagnoseHealthImpl ? { diagnoseHealth: overrides.acpDiagnoseHealthImpl } : {}),
    ...(overrides.now ? { now: overrides.now } : {}),
    onCapabilitiesChanged: notifyCapabilitiesChanged
  });

  const watchdog = new StallWatchdog(orchestrator, {
    cooldownMs: 30_000,
    hasPendingApprovals: (groupId) => sessionHost.hasPendingApprovalsForGroup(groupId)
  });

  const generalWorkspaceRoot = path.join(dataDir, 'general-workspace');
  await orchestrator.ensureGeneralWorkspace(generalWorkspaceRoot);
  const worktreeManager = new GitWorktreeManager({
    worktreeBaseDir: path.join(dataDir, 'worktrees')
  });
  sessionHost.attachWorktreeManager(worktreeManager);
  const swarmEngine = new SwarmEngine({
    orchestrator,
    sessionHost,
    worktreeManager,
    getMaxWorkers: () => runtimeSettings.getGeneralPreferences().swarmMaxWorkers
  });
  sessionHost.attachSwarmEngine(swarmEngine);

  const cloudConnector = createDaemonCloudConnector({
    dataDir, appVersion, safeDaemonEnv, overrides, orchestrator, providerVault,
    runtimeSettings, skillsManager, modelRegistry, resourceGovernor, acpController, sessionHost,
    knowledge: kbRuntime.knowledgeEngine,
    kbEmbeddingController: kbRuntime.kbEmbeddingController,
    getGateway: () => gatewayRef
  });
  cloudConnectorRef = cloudConnector;

  const defaultLanPairingEnabled =
    overrides.allowLanPairing ?? safeDaemonEnv.FUGUE_DISABLE_LAN_PAIRING !== '1';
  const activeEmbedder = kbRuntime.getActiveEmbedder();

  const gateway = new LocalDaemonGateway(orchestrator, {
    appVersion,
    ...(daemonToken !== undefined ? { daemonToken } : {}),
    port,
    allowedOrigins,
    watchdog,
    sessionHost,
    swarmEngine,
    resourceGovernor,
    providerVault,
    runtimeSettings,
    configureBridge,
    acpController,
    cloudConnector,
    allowLanAccess: () => defaultLanPairingEnabled || cloudConnector.isHostRelayEnabled(),
    ...(overrides.lanHostOverride !== undefined
      ? { lanHostOverride: overrides.lanHostOverride }
      : {}),
    mcpController: mcpRuntime.controller,
    generalWorkspaceRoot,
    worktreeManager,
    ...(overrides.fetchProviderModelsImpl !== undefined
      ? { fetchProviderModelsImpl: overrides.fetchProviderModelsImpl }
      : {}),
    modelRegistry,
    knowledgeEngine: kbRuntime.knowledgeEngine,
    knowledgeStore: kbRuntime.knowledgeStore,
    knowledgeIngestion: kbRuntime.knowledgeIngestion,
    kbEmbeddingController: kbRuntime.kbEmbeddingController,
    skillsManager,
    defaultEmbeddingModel: activeEmbedder.modelId,
    defaultEmbeddingDim: activeEmbedder.dimensions,
    emitBeaconToStdout: overrides.emitBeaconToStdout ?? true,
    ...(overrides.beaconWriter !== undefined ? { beaconWriter: overrides.beaconWriter } : {}),
    ...(overrides.sseHeartbeatMs !== undefined ? { sseHeartbeatMs: overrides.sseHeartbeatMs } : {}),
    ...(overrides.mcpMemoryBridgeScriptPath !== undefined ? { mcpMemoryBridgeScriptPath: overrides.mcpMemoryBridgeScriptPath } : {})
  });

  gatewayRef = gateway;
  cloudConnector.setLocalRpcDispatcher((method, params) =>
    gateway.invokeRpcMethod(method, params)
  );
  cloudConnector.setLanPairingInfoProvider((deviceName) =>
    gateway.getLanPairingInfo(deviceName)
  );

  let started: StartedDaemonGateway;
  try {
    started = await gateway.start();
    emitRuntimeEvent(DIAGNOSTIC_EVENTS.APP_BOOT, {
      runtime: 'daemon',
      platform: process.platform,
      arch: process.arch
    });
  } catch (err) {
    emitRuntimeError(err, { stage: 'daemon_startup' });
    cloudConnector.close();
    ipcBrowser?.dispose();
    mcpRuntime.beginShutdown();
    await mcpRuntime.closeAll();
    swarmEngine.close();
    watchdog.stop();
    sessionHost.close();
    await sessionHost.disposeBridgePool();
    kbRuntime.knowledgeStore.close();
    store.close();
    throw err;
  }

  // Best-effort non-blocking MCP server connection on daemon startup (never blocks handshake or crashes daemon).
  mcpRuntime.startPersistedServers(runtimeSettings);

  if (overrides.watchdogIntervalMs !== undefined && overrides.watchdogIntervalMs > 0) {
    watchdog.start(overrides.watchdogIntervalMs);
  }

  let autoResumeTimer = scheduleDaemonAutoResume({
    overrides,
    interruptedAgentClaims,
    store,
    providerVault,
    modelRegistry,
    sessionHost,
    swarmEngine,
    mcpRuntime
  });

  const shutdown = createDaemonShutdownController({
    ...(overrides.installSignalHandlers !== undefined
      ? { installSignalHandlers: overrides.installSignalHandlers }
      : {}),
    getAutoResumeTimer: () => autoResumeTimer,
    clearAutoResumeTimer: () => {
      autoResumeTimer = undefined;
    },
    ...(ipcBrowser ? { ipcBrowserDispose: ipcBrowser.dispose } : {}),
    cloudConnector,
    mcpRuntime,
    swarmEngine,
    watchdog,
    gateway,
    sessionHost,
    knowledgeStore: kbRuntime.knowledgeStore,
    store
  });

  return {
    dataDir,
    store,
    orchestrator,
    modelRegistry,
    providerVault,
    runtimeSettings,
    knowledgeStore: kbRuntime.knowledgeStore,
    knowledgeEngine: kbRuntime.knowledgeEngine,
    knowledgeIngestion: kbRuntime.knowledgeIngestion,
    checkpointManager,
    skillsManager,
    anchors,
    trace,
    sessionHost,
    swarmEngine,
    resourceGovernor,
    watchdog,
    cloudConnector,
    gateway,
    started,
    shutdown
  };
}
