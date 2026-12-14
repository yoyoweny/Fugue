import { realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ExternalRuntimeBridge } from '@consumagent/bridges';
import {
  HashEmbeddingProvider,
  KnowledgeIngestionPipeline,
  OpenAICompatEmbeddingProvider,
  SqliteKnowledgeStore,
  SqliteTemporalKnowledgeEngine,
  type EmbeddingProvider
} from '@consumagent/knowledge';
import type { ModelProfile, ModelProviderAdapter } from '@consumagent/protocol';
import { createProviderAdapter, ModelRegistry } from '@consumagent/providers';
import { createCoreToolSet } from '@consumagent/tools';
import { FileTier0AnchorStore, JsonlTraceRecorder } from '@consumagent/trace';
import {
  DEFAULT_ALLOWED_ORIGINS,
  LocalDaemonGateway,
  type StartedDaemonGateway
} from './gateway.js';
import {
  LocalWorkspaceOrchestrator,
  OrchestratorValidationError,
  StallWatchdog
} from './orchestrator.js';
import {
  AgentSessionHost,
  type BridgedAgentEngineType,
  type ProviderResolver
} from './session-host.js';
import { OrchestratorStore } from './store.js';

export type DaemonEnv = Readonly<Record<string, string | undefined>>;

export interface StartLocalDaemonOverrides {
  /** Override whether the single-line JSON DaemonHandshakeBeacon is written to stdout (default: true). */
  emitBeaconToStdout?: boolean;
  /** Optional custom callback receiving the single-line JSON DaemonHandshakeBeacon. */
  beaconWriter?: (jsonLine: string) => void;
  /** Optional custom provider or per-agent resolver for native inference turns. */
  provider?: ModelProviderAdapter | ProviderResolver;
  /** Optional pre-configured external bridges (`bridge:opencode`, `bridge:codex`). */
  bridges?: Partial<Record<BridgedAgentEngineType, ExternalRuntimeBridge>>;
  /** Optional custom EmbeddingProvider for the temporal knowledge engine. */
  embedder?: EmbeddingProvider;
  /** Optional SSE heartbeat interval override (ms). */
  sseHeartbeatMs?: number;
  /** Attach SIGINT/SIGTERM graceful shutdown handlers (default: false when called programmatically; true when executed directly). */
  installSignalHandlers?: boolean;
  /** Start background zero-token StallWatchdog interval sweep (default: 0 / disabled unless > 0). */
  watchdogIntervalMs?: number;
  /** Automatically launch idle agents on orchestrator wakeups (default: true). */
  autoStartOnWakeup?: boolean;
}

export interface RunningLocalDaemon {
  dataDir: string;
  store: OrchestratorStore;
  orchestrator: LocalWorkspaceOrchestrator;
  modelRegistry: ModelRegistry;
  knowledgeStore: SqliteKnowledgeStore;
  knowledgeEngine: SqliteTemporalKnowledgeEngine;
  knowledgeIngestion: KnowledgeIngestionPipeline;
  anchors: FileTier0AnchorStore;
  trace: JsonlTraceRecorder;
  sessionHost: AgentSessionHost;
  watchdog: StallWatchdog;
  gateway: LocalDaemonGateway;
  started: StartedDaemonGateway;
  shutdown(): Promise<void>;
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim().length === 0) {
    return 0;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new OrchestratorValidationError(
      `Invalid CONSUMAGENT_DAEMON_PORT: "${raw}" (expected integer 0..65535).`
    );
  }
  const port = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new OrchestratorValidationError(
      `CONSUMAGENT_DAEMON_PORT out of range (0..65535): ${port}.`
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

function resolveApiKeyFromEnv(model: ModelProfile, env: DaemonEnv): string | undefined {
  const generic = env.CONSUMAGENT_API_KEY?.trim();
  switch (model.provider) {
    case 'anthropic':
      return env.ANTHROPIC_API_KEY?.trim() || generic;
    case 'gemini':
      return env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || generic;
    case 'openai-compat': {
      switch (model.dialect) {
        case 'deepseek-reasoning':
          return env.DEEPSEEK_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || generic;
        case 'qwen-compatible':
          return env.DASHSCOPE_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || generic;
        case 'glm-compatible':
          return env.ZHIPU_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || generic;
        case 'minimax-compatible':
          return env.MINIMAX_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || generic;
        default:
          return env.OPENAI_API_KEY?.trim() || generic;
      }
    }
    default:
      return generic;
  }
}

function resolveEmbedderFromEnv(env: DaemonEnv): EmbeddingProvider {
  const embedBaseUrl = env.CONSUMAGENT_EMBEDDING_BASE_URL?.trim();
  const embedModel = env.CONSUMAGENT_EMBEDDING_MODEL?.trim();
  const embedDimRaw = env.CONSUMAGENT_EMBEDDING_DIM?.trim();
  if (embedBaseUrl && embedModel && embedDimRaw && /^\d+$/.test(embedDimRaw)) {
    const dimensions = Number.parseInt(embedDimRaw, 10);
    if (dimensions > 0) {
      const apiKey = env.CONSUMAGENT_EMBEDDING_API_KEY?.trim() || env.OPENAI_API_KEY?.trim();
      return new OpenAICompatEmbeddingProvider({
        modelId: embedModel,
        dimensions,
        baseUrl: embedBaseUrl,
        ...(apiKey ? { apiKey } : {})
      });
    }
  }
  return new HashEmbeddingProvider({ dimensions: 128 });
}

/**
 * Bootstraps the complete headless ConsumAgent Sidecar daemon from environment
 * variables (`CONSUMAGENT_DAEMON_TOKEN`, `CONSUMAGENT_DAEMON_PORT`,
 * `CONSUMAGENT_ALLOWED_ORIGINS`, `CONSUMAGENT_DATA_DIR`), binding strictly to
 * `127.0.0.1` and emitting a single-line JSON `DaemonHandshakeBeacon` on ready.
 */
export async function startLocalDaemonFromEnv(
  env: DaemonEnv = process.env,
  overrides: StartLocalDaemonOverrides = {}
): Promise<RunningLocalDaemon> {
  const daemonToken = env.CONSUMAGENT_DAEMON_TOKEN?.trim() || undefined;
  const port = parsePort(env.CONSUMAGENT_DAEMON_PORT);
  const allowedOrigins = parseAllowedOrigins(env.CONSUMAGENT_ALLOWED_ORIGINS);
  const rawDataDir = env.CONSUMAGENT_DATA_DIR?.trim();
  const dataDir = path.resolve(rawDataDir && rawDataDir.length > 0 ? rawDataDir : path.join(homedir(), '.consumagent'));

  await mkdir(dataDir, { recursive: true });

  const store = new OrchestratorStore(path.join(dataDir, 'orchestrator.sqlite'));
  const orchestrator = new LocalWorkspaceOrchestrator({ store });
  const modelRegistry = new ModelRegistry();

  const knowledgeStore = new SqliteKnowledgeStore({
    dbPath: path.join(dataDir, 'knowledge.sqlite')
  });
  const embedder = overrides.embedder ?? resolveEmbedderFromEnv(env);
  const knowledgeIngestion = new KnowledgeIngestionPipeline({
    store: knowledgeStore,
    embedder
  });
  const knowledgeEngine = new SqliteTemporalKnowledgeEngine({
    store: knowledgeStore,
    embedder
  });

  const anchors = new FileTier0AnchorStore({ baseDir: path.join(dataDir, 'anchors') });
  const trace = new JsonlTraceRecorder({ baseDir: path.join(dataDir, 'traces') });

  const defaultProviderResolver: ProviderResolver = (_agent, model) => {
    const apiKey = resolveApiKeyFromEnv(model, env);
    return createProviderAdapter(model, {
      ...(apiKey !== undefined ? { apiKey } : {})
    });
  };

  const sessionHost = new AgentSessionHost({
    orchestrator,
    knowledge: knowledgeEngine,
    anchors,
    trace,
    modelRegistry,
    baseTools: () => createCoreToolSet(),
    provider: overrides.provider ?? defaultProviderResolver,
    ...(overrides.bridges !== undefined ? { bridges: overrides.bridges } : {}),
    autoStartOnWakeup: overrides.autoStartOnWakeup ?? true
  });

  const watchdog = new StallWatchdog(orchestrator, {
    cooldownMs: 30_000,
    hasPendingApprovals: (groupId) => sessionHost.hasPendingApprovalsForGroup(groupId)
  });

  const gateway = new LocalDaemonGateway(orchestrator, {
    ...(daemonToken !== undefined ? { daemonToken } : {}),
    port,
    allowedOrigins,
    watchdog,
    sessionHost,
    modelRegistry,
    knowledgeEngine,
    knowledgeStore,
    knowledgeIngestion,
    defaultEmbeddingModel: embedder.modelId,
    defaultEmbeddingDim: embedder.dimensions,
    emitBeaconToStdout: overrides.emitBeaconToStdout ?? true,
    ...(overrides.beaconWriter !== undefined ? { beaconWriter: overrides.beaconWriter } : {}),
    ...(overrides.sseHeartbeatMs !== undefined ? { sseHeartbeatMs: overrides.sseHeartbeatMs } : {})
  });

  let started: StartedDaemonGateway;
  try {
    started = await gateway.start();
  } catch (err) {
    watchdog.stop();
    sessionHost.close();
    knowledgeStore.close();
    store.close();
    throw err;
  }

  if (overrides.watchdogIntervalMs !== undefined && overrides.watchdogIntervalMs > 0) {
    watchdog.start(overrides.watchdogIntervalMs);
  }

  let shutdownPromise: Promise<void> | undefined;
  let detachSignals: (() => void) | undefined;

  const shutdown = (): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      detachSignals?.();
      watchdog.stop();
      await gateway.stop();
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
    knowledgeStore,
    knowledgeEngine,
    knowledgeIngestion,
    anchors,
    trace,
    sessionHost,
    watchdog,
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
    process.stderr.write(`[consumagent-daemon] fatal startup error: ${detail}\n`);
    process.exit(1);
  });
}
