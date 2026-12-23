import { randomBytes } from 'node:crypto';
import type { AgentEventPayload, CloudLanPairingInfo, EventEnvelope } from '@fugue/protocol';
import { fetchProviderModels } from '@fugue/providers';
import {
  handleMcpMemoryHttpRequest,
  MCP_MEMORY_HTTP_PATH
} from '../mcp-memory/protocol-handler.js';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorValidationError,
  StallWatchdog,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import { registerKnowledgeBaseRpcMethods } from '../rpc/kb-rpc.js';
import { registerProjectAndAgentRpcMethods } from '../rpc/project-rpc.js';
import { registerWorkspaceRpcMethods } from '../rpc/workspace-rpc.js';
import { GitWorktreeManager } from '../worktree-manager.js';
import { DEFAULT_ALLOWED_ORIGINS } from './auth-guard.js';
import { registerCollabAndSwarmRpcMethods } from './collab-swarm-rpc.js';
import { registerDiagnosticsRpcMethods } from './diagnostics-rpc.js';
import { GatewayHttpServer } from './http-server.js';
import { registerProviderAndBridgeRpcMethods } from './provider-bridge-rpc.js';
import { GatewayRpcRouter } from './router.js';
import { registerSessionRpcMethods } from './session-rpc.js';
import { GatewaySseHub } from './sse-hub.js';
import { registerSystemAndCloudRpcMethods } from './system-cloud-rpc.js';
import type {
  LocalDaemonGatewayOptions,
  RpcMethodHandler,
  StartedDaemonGateway
} from './types.js';

/**
 * Anti-CSWSH local loopback daemon gateway (`127.0.0.1:0`) exposing:
 * - `POST /rpc`: JSON-RPC 2.0 router over Layer 2 orchestration operations
 * - `GET /events?projectId=<id>&lastSeenSeq=<n>` & `GET /events?scope=all` (`X-Fugue-Project-Cursors`):
 *   scoped and global multiplexed SSE event streams with gap-free catch-up replay
 * - `GET /health`: authenticated daemon readiness probe
 */
export class LocalDaemonGateway {
  private readonly orchestrator: LocalWorkspaceOrchestrator;
  private readonly daemonToken: string;
  private readonly router: GatewayRpcRouter;
  private readonly sseHub: GatewaySseHub;
  private readonly httpServer: GatewayHttpServer;
  private unsubscribeOrchestratorEvents: (() => void) | undefined;
  private unsubscribePreferencesChanged: (() => void) | undefined;
  private lastShareMemoryInvalidationPromise: Promise<void> | undefined;

  constructor(orchestrator: LocalWorkspaceOrchestrator, options: LocalDaemonGatewayOptions = {}) {
    this.orchestrator = orchestrator;

    if (options.daemonToken !== undefined) {
      if (options.daemonToken.trim().length < 32) {
        throw new OrchestratorValidationError(
          'daemonToken must be at least 32 characters (256-bit entropy recommended).'
        );
      }
      this.daemonToken = options.daemonToken;
    } else {
      this.daemonToken = randomBytes(32).toString('hex');
    }

    const origins = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
    const allowedOrigins = new Set(origins.map((origin) => origin.trim()).filter(Boolean));
    const maxBodyBytes = options.maxBodyBytes ?? 4 * 1024 * 1024;
    const sseHeartbeatMs = options.sseHeartbeatMs ?? 15_000;

    this.router = new GatewayRpcRouter({
      maxBodyBytes,
      cloudConnector: options.cloudConnector
    });

    this.sseHub = new GatewaySseHub({
      orchestrator,
      generalWorkspaceRoot: options.generalWorkspaceRoot,
      sseHeartbeatMs
    });

    const mcpMemoryContext = options.sessionHost?.getMcpMemoryHostContext?.(options.appVersion);
    if (options.sessionHost?.attachMcpMemoryEndpoint) {
      options.sessionHost.attachMcpMemoryEndpoint({
        getUrl: () =>
          this.port !== undefined
            ? `http://127.0.0.1:${this.port}${MCP_MEMORY_HTTP_PATH}`
            : undefined,
        ...(options.mcpMemoryBridgeScriptPath !== undefined
          ? { bridgeScriptPath: options.mcpMemoryBridgeScriptPath }
          : {})
      });
    }

    if (options.runtimeSettings && options.sessionHost?.invalidateShareCrossEngineMemory) {
      this.unsubscribePreferencesChanged = options.runtimeSettings.onPreferencesChanged((next, prev) => {
        if (prev.shareCrossEngineMemory !== false && next.shareCrossEngineMemory === false) {
          const promise = Promise.resolve(
            options.sessionHost?.invalidateShareCrossEngineMemory?.()
          ).finally(() => {
            if (this.lastShareMemoryInvalidationPromise === promise) {
              this.lastShareMemoryInvalidationPromise = undefined;
            }
          });
          this.lastShareMemoryInvalidationPromise = promise;
        }
      });
    }

    this.httpServer = new GatewayHttpServer({
      daemonToken: this.daemonToken,
      requestedPort: options.port ?? 0,
      allowLanAccess: options.allowLanAccess,
      lanHostOverride: options.lanHostOverride?.trim() || undefined,
      beaconWriter: options.beaconWriter,
      emitBeaconToStdout: options.emitBeaconToStdout ?? false,
      allowedOrigins,
      requireOriginHeader: options.requireOriginHeader ?? false,
      router: this.router,
      sseHub: this.sseHub,
      ...(mcpMemoryContext !== undefined
        ? {
            mcpMemoryHandler: (req, res) =>
              handleMcpMemoryHttpRequest(req, res, mcpMemoryContext)
          }
        : {}),
      onBeforeStart: () => {
        this.unsubscribeOrchestratorEvents = this.orchestrator.onEvent((envelope) => {
          this.sseHub.broadcastEvent(envelope);
        });
        this.sseHub.startHeartbeat();
      },
      onStop: () => {
        mcpMemoryContext?.tokenRegistry.revokeAll();
        this.unsubscribePreferencesChanged?.();
        this.unsubscribePreferencesChanged = undefined;
        if (this.unsubscribeOrchestratorEvents) {
          this.unsubscribeOrchestratorEvents();
          this.unsubscribeOrchestratorEvents = undefined;
        }
        this.sseHub.stopAndCloseAll();
      }
    });

    this.registerBuiltinMethods(options);
  }

  get token(): string {
    return this.daemonToken;
  }

  get port(): number | undefined {
    return this.httpServer.port;
  }

  get activeSseClientCount(): number {
    return this.sseHub.activeClientCount;
  }

  registerMethod(method: string, handler: RpcMethodHandler): void {
    this.router.registerMethod(method, handler);
  }

  /**
   * Dispatches a registered JSON-RPC method handler directly in-process (used by
   * `CloudConnector` Host-Node WebSocket relay so remote RPCs avoid HTTP loopback overhead).
   */
  async invokeRpcMethod(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    return this.router.invokeRpcMethod(method, params);
  }

  isLanAccessAllowed(): boolean {
    return this.httpServer.isLanAccessAllowed();
  }

  getLanPairingInfo(deviceName = 'Fugue Desktop'): CloudLanPairingInfo | undefined {
    return this.httpServer.getLanPairingInfo(deviceName);
  }

  async syncLanListener(): Promise<void> {
    return this.httpServer.syncLanListener();
  }

  async start(): Promise<StartedDaemonGateway> {
    return this.httpServer.start();
  }

  async stop(): Promise<void> {
    return this.httpServer.stop();
  }

  /**
   * Forwards a live `EventEnvelope` received from a remote Host Node over `/v1/relay`
   * to connected SSE subscribers without mutating local SQLite `highestSentSeqByProject` cursors.
   */
  broadcastExternalRelayEvent(envelope: EventEnvelope): void {
    this.sseHub.broadcastExternalRelayEvent(envelope);
  }

  /**
   * Emits a transient global event (e.g., `acp.lifecycle.progress`) to all open SSE subscribers
   * without mutating SQLite event log sequences.
   */
  broadcastGlobalEvent(
    payload: AgentEventPayload,
    meta?: { agentId?: string; runId?: string }
  ): void {
    this.sseHub.broadcastGlobalEvent({
      seq: 0,
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: meta?.agentId ?? 'system',
      runId: meta?.runId ?? 'system_lifecycle',
      timestamp: Date.now(),
      payload
    });
  }

  private registerBuiltinMethods(options: LocalDaemonGatewayOptions): void {
    const registerMethod = this.registerMethod.bind(this);
    const watchdog = options.watchdog ?? new StallWatchdog(this.orchestrator);
    const worktreeManager = options.worktreeManager ?? new GitWorktreeManager();
    const fetchProviderModelsImpl = options.fetchProviderModelsImpl ?? fetchProviderModels;

    registerSystemAndCloudRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      resourceGovernor: options.resourceGovernor,
      runtimeSettings: options.runtimeSettings,
      skillsManager: options.skillsManager,
      cloudConnector: options.cloudConnector,
      sessionHost: options.sessionHost,
      waitPendingShareMemoryInvalidation: () =>
        this.lastShareMemoryInvalidationPromise ?? Promise.resolve(),
      syncLanListener: () => this.syncLanListener()
    });

    registerDiagnosticsRpcMethods({
      registerMethod,
      appVersion: options.appVersion,
      providerVault: options.providerVault,
      runtimeSettings: options.runtimeSettings,
      acpController: options.acpController
    });

    registerProjectAndAgentRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      worktreeManager,
      sessionHost: options.sessionHost,
      providerVault: options.providerVault,
      runtimeSettings: options.runtimeSettings,
      modelRegistry: options.modelRegistry,
      generalWorkspaceRoot: options.generalWorkspaceRoot
    });

    registerWorkspaceRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      ...(options.sessionHost?.generateShortTextWithModel
        ? {
            generateCommitMessageWithLlm: options.sessionHost.generateShortTextWithModel.bind(
              options.sessionHost
            )
          }
        : {})
    });

    registerKnowledgeBaseRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      knowledgeEngine: options.knowledgeEngine,
      knowledgeStore: options.knowledgeStore,
      knowledgeIngestion: options.knowledgeIngestion,
      kbEmbeddingController: options.kbEmbeddingController,
      defaultEmbeddingModel: options.defaultEmbeddingModel ?? 'hash-embed-v1',
      defaultEmbeddingDim: options.defaultEmbeddingDim ?? 128
    });

    registerCollabAndSwarmRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      watchdog,
      swarmEngine: options.swarmEngine
    });

    registerSessionRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      sessionHost: options.sessionHost
    });

    registerProviderAndBridgeRpcMethods({
      registerMethod,
      orchestrator: this.orchestrator,
      sessionHost: options.sessionHost,
      providerVault: options.providerVault,
      runtimeSettings: options.runtimeSettings,
      modelRegistry: options.modelRegistry,
      fetchProviderModelsImpl,
      configureBridgeFn: options.configureBridge,
      acpController: options.acpController,
      mcpController: options.mcpController
    });
  }
}
