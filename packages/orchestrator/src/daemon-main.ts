import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ACP_BRIDGE_CAPABILITIES,
  AcpBridge,
  CodexBridge,
  getAcpPresetSpec,
  OpenCodeBridge
} from '@fugue/bridges';
import {
  GeminiEmbeddingProvider,
  HashEmbeddingProvider,
  KnowledgeIngestionPipeline,
  OpenAICompatEmbeddingProvider,
  SqliteKnowledgeStore,
  SqliteTemporalKnowledgeEngine,
  type EmbeddingProvider,
  type FetchLike
} from '@fugue/knowledge';
import {
  DEFAULT_REASONING_EFFORTS,
  inferProviderAccountId,
  type AcpAgentDescriptor,
  type AcpConfigureAgentRpcParams,
  type AcpRemoveCustomAgentRpcResult,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary,
  type CloudDeviceEngineCapability,
  type EmbeddingProviderConfig,
  type EventEnvelope,
  type KbEmbeddingActiveStatus,
  type KbGetEmbeddingConfigRpcResult,
  type KbUpdateEmbeddingConfigRpcParams,
  type KbUpdateEmbeddingConfigRpcResult,
  type McpServerConfig,
  type McpServerConfigItem,
  type McpServerRuntimeStatus,
  type ModelProfile,
  type ModelProviderAdapter
} from '@fugue/protocol';
import {
  createProviderAdapter,
  inferModelThinkingCapabilities,
  redactKeyFragments,
  type fetchProviderModels,
  ModelRegistry
} from '@fugue/providers';
import {
  createCoreToolSet,
  createGeneralPurposeTools,
  McpToolManager,
  type BrowserActRequest,
  type BrowserActResult,
  type BrowserBridgeDriver,
  type BrowserConsoleEntry,
  type BrowserGateStatus,
  type BrowserInspectRequest,
  type BrowserInspectResult,
  type BrowserOpenRequest,
  type BrowserOpenResult,
  type BrowserScreenshotRequest,
  type BrowserScreenshotResult
} from '@fugue/tools';
import { FileTier0AnchorStore, JsonlTraceRecorder } from '@fugue/trace';
import { WorkspaceCheckpointManager } from './checkpoint-manager.js';
import {
  CloudConnector,
  type CloudFetchLike,
  type RelayWebSocketFactory
} from './cloud-connector.js';
import {
  DEFAULT_ALLOWED_ORIGINS,
  LocalDaemonGateway,
  type GatewayAcpController,
  type GatewayKnowledgeEmbeddingController,
  type GatewayMcpController,
  type StartedDaemonGateway
} from './gateway.js';
import {
  LocalWorkspaceOrchestrator,
  OrchestratorValidationError,
  StallWatchdog
} from './orchestrator.js';
import { LocalProviderVault } from './provider-vault.js';
import { AdaptiveResourceGovernor } from './resource-governor.js';
import {
  RuntimeSettingsStore,
  type StoredAcpAgentConfig,
  type StoredBridgeConfig,
  type StoredBridgeConfigInput,
  type StoredBridgeEngineType
} from './runtime-config.js';
import {
  AgentSessionHost,
  type BridgeRegistrationMetadata,
  type BridgedAgentEngineType,
  type ProviderResolver,
  type SessionBridge
} from './session-host.js';
import { SkillsManager } from './skills-manager.js';
import { OrchestratorStore } from './store.js';
import { SwarmEngine } from './swarm-engine.js';
import { GitWorktreeManager } from './worktree-manager.js';

export type DaemonEnv = Readonly<Record<string, string | undefined>>;

export type DaemonBridgeFactory = (
  engineType: BridgedAgentEngineType,
  config: StoredBridgeConfig
) => SessionBridge;

export type DaemonAcpBridgeFactory = (config: StoredAcpAgentConfig) => SessionBridge;

export interface StartLocalDaemonOverrides {
  /** Override whether the single-line JSON DaemonHandshakeBeacon is written to stdout (default: true). */
  emitBeaconToStdout?: boolean;
  /** Optional custom callback receiving the single-line JSON DaemonHandshakeBeacon. */
  beaconWriter?: (jsonLine: string) => void;
  /** Optional custom provider or per-agent resolver for native inference turns. */
  provider?: ModelProviderAdapter | ProviderResolver;
  /** Optional pre-configured external bridges (`bridge:opencode`, `bridge:codex`, `acp:*`). */
  bridges?: Partial<Record<BridgedAgentEngineType, SessionBridge>>;
  /** Optional factory invoked when a legacy bridge is enabled via persisted settings or `bridge.configure`. */
  bridgeFactory?: DaemonBridgeFactory;
  /** Optional factory invoked when a Universal ACP agent is enabled via persisted settings or `acp.configureAgent`. */
  acpBridgeFactory?: DaemonAcpBridgeFactory;
  /** Optional default Fugue Cloud base URL override for `CloudConnector` (`v0.7.0`). */
  cloudServerUrl?: string;
  /** Optional HTTP fetch implementation override for offline `cloud.*` unit/E2E tests. */
  cloudFetchImpl?: CloudFetchLike;
  /** Optional WebSocket factory override for offline `/v1/relay` Host-Node unit/E2E tests. */
  cloudWebSocketFactory?: RelayWebSocketFactory;
  /** Optional callback receiving live `EventEnvelope`s forwarded from a remote Host Node over `/v1/relay`. */
  onRemoteRelayEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  /**
   * Override whether zero-account LAN direct pairing (`fugue://lan?...` + Bearer-authenticated LAN access)
   * is enabled out-of-the-box before `hostRelayEnabled` is toggled (default: `true` unless `FUGUE_DISABLE_LAN_PAIRING=1`).
   */
  allowLanPairing?: boolean;
  /** Optional LAN IPv4 host override for deterministic LAN pairing tests. */
  lanHostOverride?: string;
  /** Optional override for `provider.fetchModels` in offline tests. */
  fetchProviderModelsImpl?: typeof fetchProviderModels;
  /** Optional custom EmbeddingProvider for the temporal knowledge engine. */
  embedder?: EmbeddingProvider;
  /** Optional custom fetch implementation for embedding HTTP requests (offline tests). */
  embeddingFetchImpl?: FetchLike;
  /** Optional SSE heartbeat interval override (ms). */
  sseHeartbeatMs?: number;
  /** Attach SIGINT/SIGTERM graceful shutdown handlers (default: false when called programmatically; true when executed directly). */
  installSignalHandlers?: boolean;
  /** Start background zero-token StallWatchdog interval sweep (default: 0 / disabled unless > 0). */
  watchdogIntervalMs?: number;
  /** Automatically launch idle agents on orchestrator wakeups (default: true). */
  autoStartOnWakeup?: boolean;
  /** Automatically resume eligible recent interrupted WORKING agents after restart / update (default: true). */
  autoResumeOnStartup?: boolean;
  /** Delay (ms) after HTTP/SSE gateway starts before triggering auto-resume runs (default: 800). */
  autoResumeDelayMs?: number;
  /** Optional custom BrowserBridgeDriver override for offline tests (uses Node IPC to Electron host by default when `process.send` exists). */
  browserDriver?: BrowserBridgeDriver;
  /** Optional home directory override for deterministic offline `skills.importExternal` tests. */
  skillsHomeDir?: string;
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
}

export interface RunningLocalDaemon {
  dataDir: string;
  store: OrchestratorStore;
  orchestrator: LocalWorkspaceOrchestrator;
  modelRegistry: ModelRegistry;
  providerVault: LocalProviderVault;
  runtimeSettings: RuntimeSettingsStore;
  knowledgeStore: SqliteKnowledgeStore;
  knowledgeEngine: SqliteTemporalKnowledgeEngine;
  knowledgeIngestion: KnowledgeIngestionPipeline;
  checkpointManager: WorkspaceCheckpointManager;
  skillsManager: SkillsManager;
  anchors: FileTier0AnchorStore;
  trace: JsonlTraceRecorder;
  sessionHost: AgentSessionHost;
  swarmEngine: SwarmEngine;
  resourceGovernor: AdaptiveResourceGovernor;
  watchdog: StallWatchdog;
  cloudConnector: CloudConnector;
  gateway: LocalDaemonGateway;
  started: StartedDaemonGateway;
  shutdown(): Promise<void>;
}

const PROVIDER_ACCOUNT_LABELS: Readonly<Record<string, string>> = {
  deepseek: 'DeepSeek',
  openai: 'OpenAI',
  anthropic: 'Anthropic Claude',
  gemini: 'Google Gemini',
  custom: 'Custom OpenAI-Compatible'
};

function formatProviderAccountLabel(accountId: string): string {
  return PROVIDER_ACCOUNT_LABELS[accountId] ?? accountId;
}

const DEFAULT_MCP_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_BROWSER_IPC_TIMEOUT_MS = 25_000;

interface DaemonBrowserIpcResponsePayload {
  tabId?: string;
  url?: string;
  title?: string;
  domSummary?: string;
  textSummary?: string;
  consoleErrors?: Array<string | BrowserConsoleEntry>;
  mimeType?: 'image/png' | 'image/jpeg';
  dataBase64?: string;
  width?: number;
  height?: number;
  executed?: boolean;
  ok?: boolean;
  detail?: string;
  gate?: BrowserGateStatus;
  gateDetected?: BrowserGateStatus;
}

interface DaemonBrowserIpcResponse {
  type: 'fugue:browser-rpc:response';
  requestId: string;
  ok: boolean;
  result?: DaemonBrowserIpcResponsePayload;
  error?: string;
}

/**
 * Creates a `BrowserBridgeDriver` communicating over Node parent IPC (`process.send` /
 * `process.on('message')`) with the Electron main process `ElectronBrowserViewManager`.
 */
export function createNodeIpcBrowserBridgeDriver(options?: {
  send?: (msg: unknown) => void;
  subscribe?: (listener: (msg: unknown) => void) => () => void;
  timeoutMs?: number;
}): { driver: BrowserBridgeDriver; dispose: () => void } | undefined {
  const sendFn =
    options?.send ??
    (typeof process.send === 'function'
      ? (msg: unknown) => {
          process.send!(msg);
        }
      : undefined);
  if (!sendFn) {
    return undefined;
  }

  const timeoutMs = Math.max(1_000, options?.timeoutMs ?? DEFAULT_BROWSER_IPC_TIMEOUT_MS);
  const pending = new Map<
    string,
    {
      resolve: (payload: DaemonBrowserIpcResponsePayload) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const onMessage = (raw: unknown): void => {
    if (
      !raw ||
      typeof raw !== 'object' ||
      (raw as { type?: unknown }).type !== 'fugue:browser-rpc:response'
    ) {
      return;
    }
    const res = raw as DaemonBrowserIpcResponse;
    const entry = pending.get(res.requestId);
    if (!entry) {
      return;
    }
    pending.delete(res.requestId);
    clearTimeout(entry.timer);
    if (!res.ok) {
      entry.reject(new Error(res.error || 'Browser IPC request failed.'));
      return;
    }
    entry.resolve(res.result ?? {});
  };

  const unsubscribe = options?.subscribe
    ? options.subscribe(onMessage)
    : (() => {
        process.on('message', onMessage);
        return () => {
          process.off('message', onMessage);
        };
      })();

  const callIpc = (
    method: 'open' | 'inspect' | 'screenshot' | 'act',
    params: Record<string, unknown>
  ): Promise<DaemonBrowserIpcResponsePayload> =>
    new Promise<DaemonBrowserIpcResponsePayload>((resolve, reject) => {
      const requestId = `br_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`Timed out waiting for Electron browser IPC "${method}" response.`));
      }, timeoutMs);
      timer.unref?.();
      pending.set(requestId, { resolve, reject, timer });
      try {
        sendFn({
          type: 'fugue:browser-rpc:request',
          requestId,
          method,
          params
        });
      } catch (err) {
        pending.delete(requestId);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

  const normalizeConsoleErrors = (
    raw?: Array<string | BrowserConsoleEntry>
  ): BrowserConsoleEntry[] => {
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.map((item) =>
      typeof item === 'string' ? { level: 'error', message: item } : item
    );
  };

  const driver: BrowserBridgeDriver = {
    async open(req: BrowserOpenRequest): Promise<BrowserOpenResult> {
      const defaultTabId = req.tabId?.trim() || `agent-browser-${req.agentId || 'main'}`;
      const res = await callIpc('open', {
        projectId: req.projectId,
        agentId: req.agentId,
        tabId: defaultTabId,
        url: req.url
      });
      const gate = res.gate ?? res.gateDetected;
      return {
        tabId: res.tabId || defaultTabId,
        url: res.url || req.url,
        ...(res.title !== undefined ? { title: res.title } : {}),
        ...(gate !== undefined ? { gate } : {})
      };
    },
    async inspect(req: BrowserInspectRequest): Promise<BrowserInspectResult> {
      const defaultTabId = req.tabId?.trim() || `agent-browser-${req.agentId || 'main'}`;
      const res = await callIpc('inspect', {
        projectId: req.projectId,
        agentId: req.agentId,
        tabId: defaultTabId,
        ...(req.selector !== undefined ? { selector: req.selector } : {})
      });
      const gate = res.gate ?? res.gateDetected;
      return {
        tabId: res.tabId || defaultTabId,
        url: res.url || '',
        title: res.title || '',
        textSummary: res.textSummary ?? res.domSummary ?? '',
        consoleErrors: normalizeConsoleErrors(res.consoleErrors),
        ...(gate !== undefined ? { gate } : {})
      };
    },
    async screenshot(req: BrowserScreenshotRequest): Promise<BrowserScreenshotResult> {
      const defaultTabId = req.tabId?.trim() || `agent-browser-${req.agentId || 'main'}`;
      const format = req.format === 'jpeg' ? 'jpeg' : 'png';
      const res = await callIpc('screenshot', {
        projectId: req.projectId,
        agentId: req.agentId,
        tabId: defaultTabId,
        format
      });
      const gate = res.gate ?? res.gateDetected;
      return {
        tabId: res.tabId || defaultTabId,
        url: res.url || '',
        mimeType: res.mimeType ?? (format === 'jpeg' ? 'image/jpeg' : 'image/png'),
        dataBase64: res.dataBase64 ?? '',
        ...(res.width !== undefined ? { width: res.width } : {}),
        ...(res.height !== undefined ? { height: res.height } : {}),
        ...(gate !== undefined ? { gate } : {})
      };
    },
    async act(req: BrowserActRequest): Promise<BrowserActResult> {
      const defaultTabId = req.tabId?.trim() || `agent-browser-${req.agentId || 'main'}`;
      const res = await callIpc('act', {
        projectId: req.projectId,
        agentId: req.agentId,
        tabId: defaultTabId,
        action: req.action,
        ...(req.selector !== undefined ? { selector: req.selector } : {}),
        ...(req.text !== undefined ? { value: req.text, text: req.text } : {}),
        ...(req.deltaY !== undefined ? { deltaY: req.deltaY } : {})
      });
      const gate = res.gate ?? res.gateDetected;
      return {
        ok: res.ok ?? res.executed !== false,
        tabId: res.tabId || defaultTabId,
        url: res.url || '',
        ...(res.title !== undefined ? { title: res.title } : {}),
        ...(res.detail !== undefined ? { detail: res.detail } : {}),
        ...(gate !== undefined ? { gate } : {})
      };
    }
  };

  const dispose = (): void => {
    unsubscribe();
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Daemon shutting down.'));
    }
    pending.clear();
  };

  return { driver, dispose };
}

function cloneMcpStatus(status: McpServerRuntimeStatus): McpServerRuntimeStatus {
  return {
    id: status.id,
    connected: status.connected,
    toolCount: status.toolCount,
    toolNames: [...status.toolNames],
    ...(status.lastError !== undefined ? { lastError: status.lastError } : {})
  };
}

function toMcpServerConfig(
  item: McpServerConfigItem,
  timeoutMs = DEFAULT_MCP_CONNECT_TIMEOUT_MS
): McpServerConfig {
  if (item.transport === 'stdio') {
    const command = item.command?.trim() ?? '';
    if (command.length === 0) {
      throw new OrchestratorValidationError(
        `MCP stdio server "${item.name}" requires a non-empty command.`
      );
    }
    return {
      serverId: item.id,
      displayName: item.name,
      transport: {
        kind: 'stdio',
        command,
        ...(item.args && item.args.length > 0 ? { args: [...item.args] } : {})
      },
      defaultPermission: 'ask_user',
      timeoutMs
    };
  }
  const url = item.url?.trim() ?? '';
  if (url.length === 0) {
    throw new OrchestratorValidationError(
      `MCP HTTP server "${item.name}" requires a non-empty url.`
    );
  }
  return {
    serverId: item.id,
    displayName: item.name,
    transport: {
      kind: 'streamable-http',
      url,
      ...(item.headers && Object.keys(item.headers).length > 0
        ? { headers: { ...item.headers } }
        : {})
    },
    defaultPermission: 'ask_user',
    timeoutMs
  };
}

function createTimedAbortSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal
): { signal: AbortSignal; cleanup(): void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const onParentAbort = (): void => {
    controller.abort(parentSignal?.reason ?? new Error('Aborted'));
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    }
  };
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim().length === 0) {
    return 0;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new OrchestratorValidationError(
      `Invalid FUGUE_DAEMON_PORT: "${raw}" (expected integer 0..65535).`
    );
  }
  const port = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new OrchestratorValidationError(
      `FUGUE_DAEMON_PORT out of range (0..65535): ${port}.`
    );
  }
  return port;
}

function parseAllowedOrigins(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_ALLOWED_ORIGINS;
  }
  const parsed = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return parsed.length > 0 ? parsed : DEFAULT_ALLOWED_ORIGINS;
}

function isLoopbackEmbeddingUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function inferDefaultEmbeddingDimensions(
  mode: 'openai-compat' | 'gemini' | 'hash',
  modelId?: string
): number {
  if (mode === 'hash') {
    return 128;
  }
  if (mode === 'gemini') {
    return 768;
  }
  const lower = (modelId ?? '').toLowerCase();
  if (lower.includes('3-large')) return 3072;
  if (lower.includes('bge-m3') || lower.includes('bge-large') || lower.includes('e5-large')) {
    return 1024;
  }
  if (lower.includes('nomic-embed') || lower.includes('bge-base') || lower.includes('m3e')) {
    return 768;
  }
  return 1536;
}

export interface ResolvedEmbeddingRuntime {
  embedder: EmbeddingProvider;
  status: KbEmbeddingActiveStatus;
}

export function resolveConfiguredEmbeddingProvider(
  config: EmbeddingProviderConfig,
  options: {
    env: DaemonEnv;
    providerVault?: LocalProviderVault;
    fetchImpl?: FetchLike;
  }
): ResolvedEmbeddingRuntime {
  const { env, providerVault, fetchImpl } = options;

  const buildHashFallback = (configured: boolean, detail: string): ResolvedEmbeddingRuntime => {
    const dimensions = config.mode === 'hash' && config.dimensions ? config.dimensions : 128;
    const embedder = new HashEmbeddingProvider({ dimensions });
    return {
      embedder,
      status: {
        activeMode: 'hash',
        modelId: embedder.modelId,
        dimensions: embedder.dimensions,
        configured,
        detail
      }
    };
  };

  if (config.mode === 'hash') {
    return buildHashFallback(true, 'Local zero-dependency hash projection.');
  }

  const buildOpenAiCompat = (
    explicitBaseUrl?: string,
    explicitModel?: string,
    explicitDims?: number,
    credentialProviderId?: string
  ): ResolvedEmbeddingRuntime => {
    const vaultCred = credentialProviderId
      ? providerVault?.resolveRawCredentialByAccountId(credentialProviderId)
      : (providerVault?.resolveRawCredential('openai-compat', 'openai') ??
        providerVault?.resolveRawCredential('openai-compat'));
    const envApiKey = env.FUGUE_EMBEDDING_API_KEY?.trim() || env.OPENAI_API_KEY?.trim();
    const apiKey = vaultCred?.apiKey || envApiKey;
    const baseUrl =
      explicitBaseUrl?.trim() ||
      vaultCred?.baseUrl ||
      env.FUGUE_EMBEDDING_BASE_URL?.trim() ||
      'https://api.openai.com/v1';
    const modelId =
      explicitModel?.trim() || env.FUGUE_EMBEDDING_MODEL?.trim() || 'text-embedding-3-small';
    const dimensions = explicitDims ?? inferDefaultEmbeddingDimensions('openai-compat', modelId);
    const allowKeyless = isLoopbackEmbeddingUrl(baseUrl);

    if (!apiKey && !allowKeyless) {
      return buildHashFallback(
        false,
        `Missing API key for OpenAI-compatible embedding endpoint (${baseUrl}); using local hash fallback.`
      );
    }

    const embedder = new OpenAICompatEmbeddingProvider({
      modelId,
      dimensions,
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
      ...(fetchImpl ? { fetchImpl } : {})
    });
    return {
      embedder,
      status: {
        activeMode: 'openai-compat',
        modelId: embedder.modelId,
        dimensions: embedder.dimensions,
        configured: true,
        baseUrl,
        ...(credentialProviderId ? { credentialProviderId } : {}),
        detail: allowKeyless && !apiKey ? 'Local OpenAI-compatible endpoint' : 'OpenAI-compatible /embeddings'
      }
    };
  };

  const buildGemini = (
    explicitBaseUrl?: string,
    explicitModel?: string,
    explicitDims?: number,
    credentialProviderId?: string
  ): ResolvedEmbeddingRuntime => {
    const vaultCred = credentialProviderId
      ? providerVault?.resolveRawCredentialByAccountId(credentialProviderId)
      : providerVault?.resolveRawCredential('gemini', 'gemini');
    const apiKey =
      vaultCred?.apiKey || env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();
    const baseUrl =
      explicitBaseUrl?.trim() ||
      vaultCred?.baseUrl ||
      'https://generativelanguage.googleapis.com/v1beta';
    const modelId = explicitModel?.trim() || 'text-embedding-004';
    const dimensions = explicitDims ?? inferDefaultEmbeddingDimensions('gemini', modelId);

    if (!apiKey) {
      return buildHashFallback(
        false,
        'Missing Google Gemini API key for embeddings; using local hash fallback.'
      );
    }

    const embedder = new GeminiEmbeddingProvider({
      modelId,
      dimensions,
      baseUrl,
      apiKey,
      ...(fetchImpl ? { fetchImpl } : {})
    });
    return {
      embedder,
      status: {
        activeMode: 'gemini',
        modelId: embedder.modelId,
        dimensions: embedder.dimensions,
        configured: true,
        baseUrl,
        ...(credentialProviderId ? { credentialProviderId } : {}),
        detail: 'Google Gemini :embedContent'
      }
    };
  };

  if (config.mode === 'openai-compat') {
    return buildOpenAiCompat(
      config.baseUrl,
      config.model,
      config.dimensions,
      config.credentialProviderId
    );
  }

  if (config.mode === 'gemini') {
    return buildGemini(
      config.baseUrl,
      config.model,
      config.dimensions,
      config.credentialProviderId
    );
  }

  // mode === 'auto'
  const envBaseUrl = env.FUGUE_EMBEDDING_BASE_URL?.trim();
  const envModel = env.FUGUE_EMBEDDING_MODEL?.trim();
  const envDimRaw = env.FUGUE_EMBEDDING_DIM?.trim();
  if (envBaseUrl && envModel && envDimRaw && /^\d+$/.test(envDimRaw)) {
    const parsedDim = Number.parseInt(envDimRaw, 10);
    if (parsedDim > 0) {
      return buildOpenAiCompat(envBaseUrl, envModel, parsedDim, config.credentialProviderId);
    }
  }

  if (config.credentialProviderId || config.baseUrl) {
    const looksGemini =
      config.credentialProviderId === 'gemini' ||
      config.credentialProviderId === 'google' ||
      Boolean(config.baseUrl?.toLowerCase().includes('generativelanguage.googleapis.com'));
    return looksGemini
      ? buildGemini(config.baseUrl, config.model, config.dimensions, config.credentialProviderId)
      : buildOpenAiCompat(
          config.baseUrl,
          config.model,
          config.dimensions,
          config.credentialProviderId
        );
  }

  return buildHashFallback(
    true,
    'Auto mode using local hash projection (configure OpenAI-compatible or Gemini for neural embeddings).'
  );
}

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

  const dataDir = path.resolve(rawDataDir && rawDataDir.length > 0 ? rawDataDir : path.join(homedir(), '.fugue'));

  await mkdir(dataDir, { recursive: true });

  const providerVault = new LocalProviderVault({
    dataDir,
    env: safeDaemonEnv,
    ...(capturedVaultKey !== undefined ? { encryptionKeyHex: capturedVaultKey } : {})
  });
  const runtimeSettings = new RuntimeSettingsStore({ dataDir });
  const store = new OrchestratorStore(path.join(dataDir, 'orchestrator.sqlite'));
  const orchestrator = new LocalWorkspaceOrchestrator({
    store,
    ...(overrides.now !== undefined ? { now: overrides.now } : {})
  });
  const interruptedAgentClaims = orchestrator.claimInterruptedAgents();
  await runtimeSettings.healStaleModelContextLimits();
  const modelRegistry = new ModelRegistry();

  // Restore user-persisted model configurations (enablement, sweet spots, custom remote models).
  for (const item of runtimeSettings.listConfiguredModels()) {
    const existing = modelRegistry.getScoped({
      modelId: item.modelId,
      providerId: item.providerId,
      provider: item.provider,
      dialect: item.dialect,
      baseUrl: item.baseUrl
    });
    const inferred = inferModelThinkingCapabilities(item.modelId, item.provider, item.dialect);
    const thinkingSupport =
      item.thinkingSupport ?? existing?.capabilities.thinkingSupport ?? inferred.thinkingSupport;
    const supportedReasoningEfforts =
      thinkingSupport === 'effort_levels'
        ? item.supportedReasoningEfforts && item.supportedReasoningEfforts.length > 0
          ? [...item.supportedReasoningEfforts]
          : existing?.capabilities.supportedReasoningEfforts &&
              existing.capabilities.supportedReasoningEfforts.length > 0
            ? [...existing.capabilities.supportedReasoningEfforts]
            : inferred.supportedReasoningEfforts ?? [...DEFAULT_REASONING_EFFORTS]
        : undefined;
    const defaultReasoningEffort =
      thinkingSupport === 'effort_levels'
        ? (item.defaultReasoningEffort ??
          existing?.capabilities.defaultReasoningEffort ??
          inferred.defaultReasoningEffort)
        : undefined;
    const providerId = inferProviderAccountId({
      provider: item.provider,
      providerId: item.providerId,
      dialect: item.dialect,
      baseUrl: item.baseUrl,
      modelId: item.modelId
    });
    const restoredProfile: ModelProfile = {
      id: item.modelId,
      displayName: item.displayName,
      provider: item.provider,
      providerId,
      dialect: item.dialect,
      maxContextWindow: item.maxContextWindow,
      effectiveContextLimit: item.effectiveContextLimit,
      maxOutputTokens: item.maxOutputTokens,
      capabilities: {
        tools: existing?.capabilities.tools ?? true,
        thinking: thinkingSupport !== 'none',
        vision:
          existing?.capabilities.vision ??
          (item.provider === 'anthropic' || item.provider === 'gemini'),
        promptCaching: existing?.capabilities.promptCaching ?? true,
        thinkingSupport,
        ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
        ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
      },
      ...(existing?.pricingPerMillion ? { pricingPerMillion: existing.pricingPerMillion } : {}),
      trustDomain: item.trustDomain,
      ...(item.baseUrl !== undefined ? { baseUrl: item.baseUrl } : {})
    };
    try {
      if (item.providerId === 'custom' || (item.baseUrl && !existing)) {
        modelRegistry.registerScoped(restoredProfile);
      } else {
        modelRegistry.register(restoredProfile);
      }
    } catch {
      // Skip invalid persisted entry without blocking daemon startup.
    }
  }

  const knowledgeStore = new SqliteKnowledgeStore({
    dbPath: path.join(dataDir, 'knowledge.sqlite')
  });
  const initialEmbeddingResolved: ResolvedEmbeddingRuntime = overrides.embedder
    ? {
        embedder: overrides.embedder,
        status: {
          activeMode: 'hash',
          modelId: overrides.embedder.modelId,
          dimensions: overrides.embedder.dimensions,
          configured: true,
          detail: 'Custom injected embedding provider.'
        }
      }
    : resolveConfiguredEmbeddingProvider(runtimeSettings.getEmbeddingConfig(), {
        env: safeDaemonEnv,
        providerVault,
        ...(overrides.embeddingFetchImpl ? { fetchImpl: overrides.embeddingFetchImpl } : {})
      });
  let activeEmbedder = initialEmbeddingResolved.embedder;
  let activeEmbeddingStatus = initialEmbeddingResolved.status;

  const knowledgeIngestion = new KnowledgeIngestionPipeline({
    store: knowledgeStore,
    embedder: activeEmbedder
  });
  const knowledgeEngine = new SqliteTemporalKnowledgeEngine({
    store: knowledgeStore,
    embedder: activeEmbedder
  });

  const kbEmbeddingController: GatewayKnowledgeEmbeddingController = {
    getConfig: (): KbGetEmbeddingConfigRpcResult => {
      const savedConfig = runtimeSettings.getEmbeddingConfig();
      if (!overrides.embedder && !activeEmbeddingStatus.configured && savedConfig.mode !== 'hash') {
        const refreshed = resolveConfiguredEmbeddingProvider(savedConfig, {
          env: safeDaemonEnv,
          providerVault,
          ...(overrides.embeddingFetchImpl ? { fetchImpl: overrides.embeddingFetchImpl } : {})
        });
        if (refreshed.status.configured) {
          activeEmbedder = refreshed.embedder;
          activeEmbeddingStatus = refreshed.status;
          knowledgeEngine.setEmbedder(activeEmbedder);
          knowledgeIngestion.setEmbedder(activeEmbedder);
        }
      }
      return {
        config: savedConfig,
        status: { ...activeEmbeddingStatus }
      };
    },
    updateConfig: async (
      params: KbUpdateEmbeddingConfigRpcParams
    ): Promise<KbUpdateEmbeddingConfigRpcResult> => {
      const savedConfig = await runtimeSettings.updateEmbeddingConfig(params);
      const next = resolveConfiguredEmbeddingProvider(savedConfig, {
        env: safeDaemonEnv,
        providerVault,
        ...(overrides.embeddingFetchImpl ? { fetchImpl: overrides.embeddingFetchImpl } : {})
      });
      activeEmbedder = next.embedder;
      activeEmbeddingStatus = next.status;
      knowledgeEngine.setEmbedder(activeEmbedder);
      knowledgeIngestion.setEmbedder(activeEmbedder);
      return {
        config: savedConfig,
        status: { ...activeEmbeddingStatus }
      };
    },
    getActiveEmbedder: () => activeEmbedder
  };

  const anchors = new FileTier0AnchorStore({ baseDir: path.join(dataDir, 'anchors') });
  const trace = new JsonlTraceRecorder({ baseDir: path.join(dataDir, 'traces') });

  const defaultProviderResolver: ProviderResolver = (_agent, model) => {
    const credential = providerVault.resolveAuthForModel(model);
    if (!credential) {
      const accountId = inferProviderAccountId({
        provider: model.provider,
        providerId: model.providerId,
        dialect: model.dialect,
        baseUrl: model.baseUrl,
        modelId: model.id
      });
      const accountLabel = formatProviderAccountLabel(accountId);
      throw new OrchestratorValidationError(
        `No API key configured for ${accountLabel} (${model.id}). Open Settings → Model Providers → ${accountLabel} to save your API key.`
      );
    }
    return createProviderAdapter(model, credential);
  };

  const defaultBridgeFactory: DaemonBridgeFactory = (engineType, cfg) => {
    if (engineType === 'bridge:codex') {
      return new CodexBridge({
        ...(cfg.binaryPath !== undefined ? { binaryPath: cfg.binaryPath } : {}),
        model: cfg.model ?? 'gpt-6.3-astra',
        reasoningEffort: cfg.reasoningEffort ?? 'default'
      });
    }
    return new OpenCodeBridge({
      ...(cfg.endpointUrl !== undefined ? { baseUrl: cfg.endpointUrl } : {}),
      ...(cfg.model !== undefined ? { modelId: cfg.model } : {}),
      ...(cfg.reasoningEffort !== undefined ? { reasoningEffort: cfg.reasoningEffort } : {})
    });
  };
  const bridgeFactory = overrides.bridgeFactory ?? defaultBridgeFactory;

  const toBridgeMetadata = (
    engineType: BridgedAgentEngineType,
    cfg: StoredBridgeConfig
  ): BridgeRegistrationMetadata => ({
    ...(engineType === 'bridge:codex' && cfg.binaryPath !== undefined
      ? { binaryOrEndpoint: cfg.binaryPath }
      : {}),
    ...(engineType === 'bridge:opencode'
      ? { binaryOrEndpoint: cfg.endpointUrl ?? 'http://127.0.0.1:4096' }
      : {}),
    ...(cfg.model !== undefined ? { model: cfg.model } : {}),
    ...(cfg.reasoningEffort !== undefined ? { reasoningEffort: cfg.reasoningEffort } : {}),
    fallbackModelId: cfg.fallbackModelId ?? null
  });

  const defaultAcpBridgeFactory: DaemonAcpBridgeFactory = (cfg) => {
    const preset = cfg.presetId !== 'custom' ? getAcpPresetSpec(cfg.presetId) : undefined;
    const isDefaultCommand = preset !== undefined && cfg.command === preset.command;
    return new AcpBridge({
      engineType: cfg.engineType,
      presetId: cfg.presetId,
      command: cfg.command,
      args: cfg.args,
      ...(isDefaultCommand && preset?.fallbackLaunchers
        ? { fallbackLaunchers: preset.fallbackLaunchers }
        : {}),
      ...(isDefaultCommand && preset?.fallbackToCodexExec !== undefined
        ? { fallbackToCodexExec: preset.fallbackToCodexExec }
        : {}),
      ...(cfg.env !== undefined ? { env: cfg.env } : {}),
      ...(cfg.defaultModel !== undefined ? { model: cfg.defaultModel } : {})
    });
  };
  const acpBridgeFactory = overrides.acpBridgeFactory ?? defaultAcpBridgeFactory;

  const toAcpBridgeMetadata = (cfg: StoredAcpAgentConfig): BridgeRegistrationMetadata => ({
    binaryOrEndpoint: cfg.command,
    ...(cfg.defaultModel !== undefined ? { model: cfg.defaultModel } : {}),
    fallbackModelId: cfg.fallbackModelId ?? null,
    capabilities: { ...ACP_BRIDGE_CAPABILITIES }
  });

  const mcpClientVersion = env.FUGUE_APP_VERSION?.trim() || '0.8.0';
  const mcpManager = new McpToolManager({
    clientInfo: { name: 'fugue-daemon', version: mcpClientVersion }
  });
  const mcpStatuses = new Map<string, McpServerRuntimeStatus>();
  const mcpLocks = new Map<string, Promise<unknown>>();
  const mcpShutdownAbort = new AbortController();
  let mcpShuttingDown = false;

  const withMcpServerLock = <T>(id: string, task: () => Promise<T>): Promise<T> => {
    const prev = mcpLocks.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tracked = next.finally(() => {
      if (mcpLocks.get(id) === tracked) {
        mcpLocks.delete(id);
      }
    });
    mcpLocks.set(id, tracked);
    return next;
  };

  const probeEphemeralMcpServer = async (
    server: McpServerConfigItem
  ): Promise<McpServerRuntimeStatus> => {
    const probeManager = new McpToolManager({
      clientInfo: { name: 'fugue-daemon-probe', version: mcpClientVersion }
    });
    const timed = createTimedAbortSignal(DEFAULT_MCP_CONNECT_TIMEOUT_MS, mcpShutdownAbort.signal);
    try {
      const tools = await probeManager.registerServer(toMcpServerConfig(server), timed.signal);
      const toolNames = tools.map((tool) => tool.definition.name);
      return {
        id: server.id,
        connected: true,
        toolCount: toolNames.length,
        toolNames
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      return {
        id: server.id,
        connected: false,
        toolCount: 0,
        toolNames: [],
        lastError: redactKeyFragments(rawMsg)
      };
    } finally {
      timed.cleanup();
      await probeManager.closeAll().catch(() => undefined);
    }
  };

  const syncMcpServer = (server: McpServerConfigItem): Promise<McpServerRuntimeStatus> =>
    withMcpServerLock(server.id, async () => {
      await mcpManager.unregisterServer(server.id).catch(() => undefined);
      if (mcpShuttingDown || !server.enabled) {
        const disabledStatus: McpServerRuntimeStatus = {
          id: server.id,
          connected: false,
          toolCount: 0,
          toolNames: []
        };
        mcpStatuses.set(server.id, disabledStatus);
        return cloneMcpStatus(disabledStatus);
      }

      const timed = createTimedAbortSignal(DEFAULT_MCP_CONNECT_TIMEOUT_MS, mcpShutdownAbort.signal);
      try {
        const tools = await mcpManager.registerServer(toMcpServerConfig(server), timed.signal);
        if (mcpShuttingDown) {
          await mcpManager.unregisterServer(server.id).catch(() => undefined);
          const closedStatus: McpServerRuntimeStatus = {
            id: server.id,
            connected: false,
            toolCount: 0,
            toolNames: []
          };
          mcpStatuses.set(server.id, closedStatus);
          return cloneMcpStatus(closedStatus);
        }
        const toolNames = tools.map((tool) => tool.definition.name);
        const connectedStatus: McpServerRuntimeStatus = {
          id: server.id,
          connected: true,
          toolCount: toolNames.length,
          toolNames
        };
        mcpStatuses.set(server.id, connectedStatus);
        return cloneMcpStatus(connectedStatus);
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const failedStatus: McpServerRuntimeStatus = {
          id: server.id,
          connected: false,
          toolCount: 0,
          toolNames: [],
          lastError: redactKeyFragments(rawMsg)
        };
        mcpStatuses.set(server.id, failedStatus);
        return cloneMcpStatus(failedStatus);
      } finally {
        timed.cleanup();
      }
    });

  const mcpController: GatewayMcpController = {
    listStatuses: () => Array.from(mcpStatuses.values(), cloneMcpStatus),
    syncServer: (server) => syncMcpServer(server),
    removeServer: (id) =>
      withMcpServerLock(id, async () => {
        await mcpManager.unregisterServer(id).catch(() => undefined);
        mcpStatuses.delete(id);
      }),
    testServer: async (server, options) => {
      if (options?.persisted && server.enabled) {
        return syncMcpServer(server);
      }
      const probeStatus = await probeEphemeralMcpServer(server);
      if (options?.persisted) {
        mcpStatuses.set(server.id, probeStatus);
      }
      return cloneMcpStatus(probeStatus);
    }
  };

  const resourceGovernor = new AdaptiveResourceGovernor();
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
        return { imported: false, detail: 'MCP server with same name already configured.' };
      }
      const saved = await runtimeSettings.upsertMcpServer(candidate);
      mcpStatuses.set(saved.id, {
        id: saved.id,
        connected: false,
        toolCount: 0,
        toolNames: []
      });
      return {
        imported: true,
        detail: 'Imported (disabled by default; enable in MCP Settings).'
      };
    }
  });
  const ipcBrowser = overrides.browserDriver ? undefined : createNodeIpcBrowserBridgeDriver();
  const activeBrowserDriver = overrides.browserDriver ?? ipcBrowser?.driver;

  // Zero cold-start probing: ONLY register bridges that were explicitly overridden or previously opted-in (`enabled: true`).
  const sessionHost = new AgentSessionHost({
    orchestrator,
    knowledge: knowledgeEngine,
    checkpointManager,
    skillsManager,
    ...(activeBrowserDriver !== undefined ? { browserDriver: activeBrowserDriver } : {}),
    anchors,
    trace,
    modelRegistry,
    resourceGovernor,
    baseTools: () => createCoreToolSet(),
    generalTools: () => createGeneralPurposeTools(),
    getExtraTools: () => mcpManager.getTools(),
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
    const persistedBridges = runtimeSettings.getBridgeConfigs();
    for (const engineType of ['bridge:codex', 'bridge:opencode'] as const) {
      const cfg = persistedBridges[engineType];
      if (cfg.enabled) {
        const instance = bridgeFactory(engineType, cfg);
        sessionHost.registerBridge(instance, toBridgeMetadata(engineType, cfg));
        sessionHost.setBridgeFallbackModelId(engineType, cfg.fallbackModelId ?? null);
      }
    }
    // Zero cold-start probing: ONLY instantiate & register Universal ACP agents explicitly opted-in (`enabled: true`).
    for (const acpCfg of runtimeSettings.listStoredAcpAgents()) {
      if (acpCfg.enabled) {
        const acpInstance = acpBridgeFactory(acpCfg);
        sessionHost.registerBridge(acpInstance, toAcpBridgeMetadata(acpCfg));
        sessionHost.setBridgeFallbackModelId(acpCfg.engineType, acpCfg.fallbackModelId ?? null);
      }
    }
  }

  const configureBridge = async (
    params: BridgeConfigureRpcParams
  ): Promise<BridgeStatusSummary> => {
    if (params.engineType !== 'bridge:codex' && params.engineType !== 'bridge:opencode') {
      throw new OrchestratorValidationError(
        `bridge.configure only supports bridge:codex|bridge:opencode, got "${params.engineType}". Use acp.configureAgent for ACP agents.`
      );
    }
    const legacyEngine: StoredBridgeEngineType = params.engineType;
    const existing = runtimeSettings.getBridgeConfig(legacyEngine);
    if (!params.enabled) {
      await runtimeSettings.setBridgeConfig(legacyEngine, {
        ...existing,
        enabled: false
      });
      sessionHost.unregisterBridge(legacyEngine);
      return {
        engineType: legacyEngine,
        enabled: false,
        available: false
      };
    }

    const nextConfig: StoredBridgeConfigInput = {
      ...existing,
      enabled: true,
      ...(params.binaryPath !== undefined ? { binaryPath: params.binaryPath } : {}),
      ...(params.endpointUrl !== undefined ? { endpointUrl: params.endpointUrl } : {}),
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(params.reasoningEffort !== undefined ? { reasoningEffort: params.reasoningEffort } : {}),
      ...(params.fallbackModelId !== undefined ? { fallbackModelId: params.fallbackModelId } : {})
    };
    const saved = await runtimeSettings.setBridgeConfig(legacyEngine, nextConfig);
    const bridgeInstance = bridgeFactory(legacyEngine, saved);
    sessionHost.registerBridge(bridgeInstance, toBridgeMetadata(legacyEngine, saved));
    sessionHost.setBridgeFallbackModelId(legacyEngine, saved.fallbackModelId ?? null);
    const status = await sessionHost.probeBridgeStatus(
      legacyEngine,
      params.probeNow !== false
    );
    void cloudConnectorRef?.notifyCapabilitiesChanged();
    return status;
  };

  let cloudConnectorRef: CloudConnector | undefined;
  let gatewayRef: LocalDaemonGateway | undefined;

  const toAcpAgentDescriptor = async (
    cfg: StoredAcpAgentConfig,
    probeNow: boolean
  ): Promise<AcpAgentDescriptor> => {
    const status = await sessionHost.probeBridgeStatus(cfg.engineType, probeNow);
    const effectiveEnabled = cfg.enabled || status.enabled;
    const fallbackModelId = status.fallbackModelId ?? cfg.fallbackModelId;
    return {
      engineType: cfg.engineType,
      presetId: cfg.presetId,
      id: cfg.id,
      displayName: cfg.displayName,
      ...(cfg.description !== undefined ? { description: cfg.description } : {}),
      enabled: effectiveEnabled,
      available: effectiveEnabled ? status.available : false,
      command: cfg.command,
      args: [...cfg.args],
      ...(cfg.env !== undefined ? { env: { ...cfg.env } } : {}),
      ...(cfg.defaultModel !== undefined ? { defaultModel: cfg.defaultModel } : {}),
      ...(fallbackModelId !== undefined ? { fallbackModelId } : {}),
      ...(status.quotaExhausted !== undefined ? { quotaExhausted: status.quotaExhausted } : {}),
      ...(status.detail !== undefined ? { detail: status.detail } : {}),
      capabilities: status.capabilities
        ? { ...status.capabilities }
        : { ...ACP_BRIDGE_CAPABILITIES }
    };
  };

  const acpController: GatewayAcpController = {
    listAgents: async (): Promise<AcpAgentDescriptor[]> => {
      const stored = runtimeSettings.listStoredAcpAgents();
      return Promise.all(stored.map((cfg) => toAcpAgentDescriptor(cfg, true)));
    },
    configureAgent: async (params: AcpConfigureAgentRpcParams): Promise<AcpAgentDescriptor> => {
      const saved = await runtimeSettings.upsertStoredAcpAgent(params);
      if (!saved.enabled) {
        sessionHost.unregisterBridge(saved.engineType);
        sessionHost.setBridgeFallbackModelId(saved.engineType, null);
        const descriptor = await toAcpAgentDescriptor(saved, false);
        void cloudConnectorRef?.notifyCapabilitiesChanged();
        return descriptor;
      }

      const bridgeInstance = acpBridgeFactory(saved);
      sessionHost.registerBridge(bridgeInstance, toAcpBridgeMetadata(saved));
      sessionHost.setBridgeFallbackModelId(saved.engineType, saved.fallbackModelId ?? null);
      const descriptor = await toAcpAgentDescriptor(saved, params.probeNow !== false);
      void cloudConnectorRef?.notifyCapabilitiesChanged();
      return descriptor;
    },
    removeCustomAgent: async (id: string): Promise<AcpRemoveCustomAgentRpcResult> => {
      const removed = await runtimeSettings.removeCustomAcpAgent(id);
      if (removed.engineType) {
        sessionHost.unregisterBridge(removed.engineType);
        sessionHost.setBridgeFallbackModelId(removed.engineType, null);
      }
      void cloudConnectorRef?.notifyCapabilitiesChanged();
      return {
        ok: removed.removed,
        id: removed.id
      };
    }
  };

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

  const defaultCloudUrl =
    overrides.cloudServerUrl?.trim() ||
    safeDaemonEnv.FUGUE_CLOUD_SERVER_URL?.trim() ||
    safeDaemonEnv.FUGUE_CLOUD_URL?.trim();
  const cloudConnector = new CloudConnector({
    dataDir,
    orchestrator,
    providerVault,
    runtimeSettings,
    skillsManager,
    appVersion: mcpClientVersion,
    ...(defaultCloudUrl ? { defaultServerUrl: defaultCloudUrl } : {}),
    getActiveRunCount: () => resourceGovernor.getStatus().activeRuns,
    getDeviceEngines: async (): Promise<CloudDeviceEngineCapability[]> => {
      const capabilities: CloudDeviceEngineCapability[] = [];
      const acpAgents = await acpController.listAgents();
      for (const acp of acpAgents) {
        if (acp.enabled) {
          capabilities.push({
            engineType: acp.engineType,
            displayName: acp.displayName,
            ...(acp.defaultModel !== undefined ? { modelId: acp.defaultModel } : {}),
            available: acp.available && !acp.quotaExhausted
          });
        }
      }
      const configuredModels = runtimeSettings
        .listConfiguredModels()
        .filter((m) => m.enabled);
      for (const item of configuredModels) {
        const profile = modelRegistry.getScoped({
          modelId: item.modelId,
          providerId: item.providerId,
          provider: item.provider,
          dialect: item.dialect,
          baseUrl: item.baseUrl
        });
        const hasAuth =
          Boolean(overrides.provider) ||
          (profile ? Boolean(providerVault.resolveAuthForModel(profile)) : false);
        capabilities.push({
          engineType: 'native',
          displayName: item.displayName,
          modelId: item.modelId,
          available: hasAuth
        });
      }
      if (configuredModels.length === 0 && overrides.provider) {
        capabilities.push({
          engineType: 'native',
          displayName: 'Fugue Native',
          available: true
        });
      }
      return capabilities;
    },
    onRemoteRelayEvent: (sourceDeviceId, envelope) => {
      overrides.onRemoteRelayEvent?.(sourceDeviceId, envelope);
      gatewayRef?.broadcastExternalRelayEvent(envelope);
    },
    onStandaloneSessionSynced: (agentId) => {
      sessionHost.reloadAgentMessagesFromStore(agentId);
    },
    onModelConfigSynced: (item, deleted) => {
      if (deleted) {
        return;
      }
      const inferred = inferModelThinkingCapabilities(item.modelId, item.provider, item.dialect);
      const thinkingSupport = item.thinkingSupport ?? inferred.thinkingSupport;
      const providerId = inferProviderAccountId({
        provider: item.provider,
        providerId: item.providerId,
        dialect: item.dialect,
        baseUrl: item.baseUrl,
        modelId: item.modelId
      });
      const profile: ModelProfile = {
        id: item.modelId,
        displayName: item.displayName,
        provider: item.provider,
        providerId,
        dialect: item.dialect,
        maxContextWindow: item.maxContextWindow,
        effectiveContextLimit: item.effectiveContextLimit,
        maxOutputTokens: item.maxOutputTokens,
        capabilities: {
          tools: true,
          thinking: thinkingSupport !== 'none',
          vision: item.provider === 'anthropic' || item.provider === 'gemini',
          promptCaching: true,
          thinkingSupport,
          ...(item.supportedReasoningEfforts !== undefined
            ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
            : {}),
          ...(item.defaultReasoningEffort !== undefined
            ? { defaultReasoningEffort: item.defaultReasoningEffort }
            : {})
        },
        trustDomain: item.trustDomain,
        ...(item.baseUrl !== undefined ? { baseUrl: item.baseUrl } : {})
      };
      try {
        if (item.providerId === 'custom' || item.baseUrl) {
          modelRegistry.registerScoped(profile);
        } else {
          modelRegistry.register(profile);
        }
      } catch {
        // Ignore invalid custom synced model specs
      }
    },
    ...(overrides.cloudFetchImpl !== undefined ? { fetchImpl: overrides.cloudFetchImpl } : {}),
    ...(overrides.cloudWebSocketFactory !== undefined
      ? { webSocketFactory: overrides.cloudWebSocketFactory }
      : {}),
    ...(overrides.now !== undefined ? { now: overrides.now } : {})
  });
  cloudConnectorRef = cloudConnector;

  const defaultLanPairingEnabled =
    overrides.allowLanPairing ?? safeDaemonEnv.FUGUE_DISABLE_LAN_PAIRING !== '1';

  const gateway = new LocalDaemonGateway(orchestrator, {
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
    mcpController,
    generalWorkspaceRoot,
    worktreeManager,
    ...(overrides.fetchProviderModelsImpl !== undefined
      ? { fetchProviderModelsImpl: overrides.fetchProviderModelsImpl }
      : {}),
    modelRegistry,
    knowledgeEngine,
    knowledgeStore,
    knowledgeIngestion,
    kbEmbeddingController,
    skillsManager,
    defaultEmbeddingModel: activeEmbedder.modelId,
    defaultEmbeddingDim: activeEmbedder.dimensions,
    emitBeaconToStdout: overrides.emitBeaconToStdout ?? true,
    ...(overrides.beaconWriter !== undefined ? { beaconWriter: overrides.beaconWriter } : {}),
    ...(overrides.sseHeartbeatMs !== undefined ? { sseHeartbeatMs: overrides.sseHeartbeatMs } : {})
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
  } catch (err) {
    cloudConnector.close();
    ipcBrowser?.dispose();
    mcpShuttingDown = true;
    mcpShutdownAbort.abort();
    await mcpManager.closeAll().catch(() => undefined);
    swarmEngine.close();
    watchdog.stop();
    sessionHost.close();
    knowledgeStore.close();
    store.close();
    throw err;
  }

  // Best-effort non-blocking MCP server connection on daemon startup (never blocks handshake or crashes daemon).
  for (const persistedMcp of runtimeSettings.listMcpServers()) {
    mcpStatuses.set(persistedMcp.id, {
      id: persistedMcp.id,
      connected: false,
      toolCount: 0,
      toolNames: []
    });
    if (persistedMcp.enabled) {
      void syncMcpServer(persistedMcp).catch(() => undefined);
    }
  }

  if (overrides.watchdogIntervalMs !== undefined && overrides.watchdogIntervalMs > 0) {
    watchdog.start(overrides.watchdogIntervalMs);
  }

  const canRunModelOnAutoResume = (agent: { engineType: string; modelId: string }): boolean => {
    if (overrides.provider) {
      return true;
    }
    if (agent.engineType !== 'native') {
      return true;
    }
    const vaultState = providerVault.getVaultState();
    if (vaultState === 'locked' || vaultState === 'corrupt') {
      return false;
    }
    const profile = modelRegistry.get(agent.modelId);
    if (!profile) {
      return false;
    }
    return Boolean(providerVault.resolveAuthForModel(profile));
  };

  const hasActivePersistedSwarm = store
    .listSwarmSessions()
    .some((s) => s.status === 'active');

  let autoResumeTimer: ReturnType<typeof setTimeout> | undefined;
  if (
    (overrides.autoResumeOnStartup ?? true) &&
    (interruptedAgentClaims.length > 0 || hasActivePersistedSwarm)
  ) {
    const delayMs = Math.max(0, overrides.autoResumeDelayMs ?? 800);
    autoResumeTimer = setTimeout(() => {
      autoResumeTimer = undefined;
      if (mcpShuttingDown) {
        return;
      }
      void (async () => {
        if (interruptedAgentClaims.length > 0) {
          await sessionHost
            .autoResumeInterruptedAgents(interruptedAgentClaims, {
              canRunModel: canRunModelOnAutoResume
            })
            .catch(() => undefined);
        }
        if (!mcpShuttingDown) {
          await swarmEngine
            .autoResumeInterruptedSwarms({
              canRunModel: canRunModelOnAutoResume
            })
            .catch(() => undefined);
        }
      })();
    }, delayMs);
    autoResumeTimer.unref?.();
  }

  let shutdownPromise: Promise<void> | undefined;
  let detachSignals: (() => void) | undefined;

  const shutdown = (): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      detachSignals?.();
      if (autoResumeTimer !== undefined) {
        clearTimeout(autoResumeTimer);
        autoResumeTimer = undefined;
      }
      ipcBrowser?.dispose();
      cloudConnector.close();
      mcpShuttingDown = true;
      mcpShutdownAbort.abort();
      swarmEngine.close();
      watchdog.stop();
      await gateway.stop();
      await mcpManager.closeAll().catch(() => undefined);
      sessionHost.close();
      knowledgeStore.close();
      store.close();
    })();
    return shutdownPromise;
  };

  if (overrides.installSignalHandlers) {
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

  return {
    dataDir,
    store,
    orchestrator,
    modelRegistry,
    providerVault,
    runtimeSettings,
    knowledgeStore,
    knowledgeEngine,
    knowledgeIngestion,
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
