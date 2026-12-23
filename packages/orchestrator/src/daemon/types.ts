import type { diagnoseAcpAgentHealth, SpawnLike } from '@fugue/bridges';
import type {
  EmbeddingProvider,
  FetchLike,
  KnowledgeIngestionPipeline,
  SqliteKnowledgeStore,
  SqliteTemporalKnowledgeEngine
} from '@fugue/knowledge';
import type {
  AcpRegistryMirrorId,
  EventEnvelope,
  KbEmbeddingActiveStatus,
  ModelProviderAdapter
} from '@fugue/protocol';
import type { fetchProviderModels, ModelRegistry } from '@fugue/providers';
import type { BrowserBridgeDriver } from '@fugue/tools';
import type { FileTier0AnchorStore, JsonlTraceRecorder } from '@fugue/trace';
import type { WorkspaceCheckpointManager } from '../checkpoint-manager.js';
import type {
  CloudConnector,
  CloudFetchLike,
  RelayWebSocketFactory
} from '../cloud-connector.js';
import {
  DEFAULT_ALLOWED_ORIGINS,
  type LocalDaemonGateway,
  type StartedDaemonGateway
} from '../gateway.js';
import {
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator,
  type StallWatchdog
} from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { AdaptiveResourceGovernor } from '../resource-governor.js';
import type {
  RuntimeSettingsStore,
  StoredAcpAgentConfig,
  StoredBridgeConfig
} from '../runtime-config.js';
import type {
  AgentSessionHost,
  BridgedAgentEngineType,
  ProviderResolver,
  SessionBridge
} from '../session-host.js';
import type { SkillsManager } from '../skills-manager.js';
import type { OrchestratorStore } from '../store.js';
import type { SwarmEngine } from '../swarm-engine.js';

export const DEFAULT_DAEMON_APP_VERSION = '0.10.0';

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
  /** Optional diagnostic probe override for deterministic offline `acp.probeAgents` tests. */
  acpDiagnoseHealthImpl?: typeof diagnoseAcpAgentHealth;
  /** Optional managed ACP lifecycle overrides for deterministic offline install/update/uninstall tests (`v0.10.0`). */
  acpManagerFetchImpl?: typeof fetch;
  acpManagerResolveRegistryUrl?: (mirror: AcpRegistryMirrorId) => string;
  acpManagerForceManagedRuntime?: boolean;
  acpManagerSpawnImpl?: SpawnLike;
  acpManagerHomeDir?: string;
  acpManagerEnv?: NodeJS.ProcessEnv;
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
  /** Optional explicit JS/MJS daemon script path backing `--mcp-memory-bridge` stdio fallback. */
  mcpMemoryBridgeScriptPath?: string;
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

export interface ResolvedEmbeddingRuntime {
  embedder: EmbeddingProvider;
  status: KbEmbeddingActiveStatus;
}

const PROVIDER_ACCOUNT_LABELS: Readonly<Record<string, string>> = {
  deepseek: 'DeepSeek',
  openai: 'OpenAI',
  anthropic: 'Anthropic Claude',
  gemini: 'Google Gemini',
  custom: 'Custom OpenAI-Compatible'
};

export function formatProviderAccountLabel(accountId: string): string {
  return Object.hasOwn(PROVIDER_ACCOUNT_LABELS, accountId)
    ? PROVIDER_ACCOUNT_LABELS[accountId]!
    : accountId;
}

export function parsePort(raw: string | undefined): number {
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

export function parseAllowedOrigins(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_ALLOWED_ORIGINS;
  }
  const parsed = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return parsed.length > 0 ? parsed : DEFAULT_ALLOWED_ORIGINS;
}
