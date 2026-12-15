import {
  ALL_REASONING_EFFORTS,
  computeOutputReserve,
  computeTriggerThreshold,
  DEFAULT_REASONING_EFFORTS,
  inferProviderAccountId,
  normalizeReasoningEffort,
  resolveModelThinkingSupport,
  type AgentEngineType,
  type AgentInstanceSummary,
  type AgentUpdateConfigRpcParams,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary,
  type EventEnvelope,
  type ExplicitReasoningEffort,
  type ModelProfile,
  type ModelTrustDomain,
  type ModelUpdateConfigRpcParams,
  type ProjectInspectGitRpcResult,
  type ProjectWorkspace,
  type ProviderCredentialStatus,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderFetchModelsRpcResult,
  type ProviderFetchedModelItem,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type ThinkingSupportMode,
  type WorkspaceIsolationMode
} from '@fugue/protocol';
import {
  DaemonGatewayClient,
  resolveDaemonConnection,
  type DaemonConnectionInfo,
  type EventStreamStatus,
  type EventStreamSubscription
} from '../services/daemon-client';
import {
  createDemoWorkbenchSnapshot,
  type ChatTurnMessage,
  type InspectorCompactionRecord,
  type InspectorTurnTelemetry,
  type MultiAgentDiffCard,
  type PendingToolApproval,
  type WorkbenchDataset,
  type WorkbenchTabId
} from './demo-data';
import { StreamDeltaBatcher, type StreamDeltaBatchFlush } from './stream-buffer';

export const GENERAL_PROJECT_ID = '__general__';

export type ThemePreference = 'system' | 'dark' | 'light';
export type LocalePreference = 'system' | 'zh-CN' | 'en';
export type SendShortcutPreference = 'enter' | 'mod-enter';
export type ActiveMainView = 'chat' | 'collab' | 'knowledge';

export interface ActiveCitationModal {
  docId: string;
  startLine: number;
  endLine: number;
}

export interface NewChatDraftState {
  projectId: string | null;
  baseBranch: string | null;
  isolationMode: WorkspaceIsolationMode;
  engineType: AgentEngineType;
  modelId: string;
  reasoningEffort: ReasoningEffortLevel;
}

export interface AgentRunActivity {
  phase: 'connecting' | 'thinking' | 'responding' | 'tool';
  toolName?: string;
  startedAt: number;
}

function isCredentialFailureMessage(message: string): boolean {
  return /no api key|api key|credential|unauthorized|invalid_api_key|authentication|forbidden|\b401\b|\b403\b|未配置/i.test(
    message
  );
}

function omitRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) {
    return record;
  }
  const next = { ...record };
  delete next[key];
  return next;
}

export interface WorkbenchState extends WorkbenchDataset {
  connectionMode: 'connecting' | 'live' | 'demo';
  connectionNote: string;
  daemonInfo?: DaemonConnectionInfo;
  streamStatus: EventStreamStatus;
  lastSeenSeqByProject: Record<string, number>;
  activeProjectId: string;
  activeAgentId: string;
  newChatDraft: NewChatDraftState | null;
  projectGitById: Record<string, ProjectInspectGitRpcResult>;
  projectGitLoadingById: Record<string, boolean>;
  activeMainView: ActiveMainView;
  activeTab: WorkbenchTabId;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  sendShortcut: SendShortcutPreference;
  reasoningEffortByAgent: Record<string, ReasoningEffortLevel>;
  agentActivityById: Record<string, AgentRunActivity>;
  providerAccounts: ProviderCredentialStatus[];
  fetchedModelsByProvider: Partial<Record<ProviderFamily, ProviderFetchedModelItem[]>>;
  fetchedModelsByAccount: Record<string, ProviderFetchedModelItem[]>;
  projectSettingsProjectId: string | null;
  selectedInspectorTurnId?: string;
  activeCitation: ActiveCitationModal | null;
  statusBanner?: string;
}

type StoreListener = () => void;

const STORAGE_KEYS = {
  theme: 'fugue.pref.theme',
  locale: 'fugue.pref.locale',
  sendShortcut: 'fugue.pref.sendShortcut',
  reasoningEffortByAgent: 'fugue.pref.reasoningEffortByAgent'
} as const;

const VALID_THEMES: ReadonlySet<string> = new Set<ThemePreference>(['system', 'dark', 'light']);
const VALID_LOCALES: ReadonlySet<string> = new Set<LocalePreference>(['system', 'zh-CN', 'en']);
const VALID_SHORTCUTS: ReadonlySet<string> = new Set<SendShortcutPreference>([
  'enter',
  'mod-enter'
]);

function getSafeStorage(): Storage | undefined {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    if (
      storage &&
      typeof storage.getItem === 'function' &&
      typeof storage.setItem === 'function'
    ) {
      return storage;
    }
  } catch {
    // Ignore restricted/unavailable localStorage in Node or hardened WebViews.
  }
  return undefined;
}

function readStoredPreference<T extends string>(
  key: string,
  validValues: ReadonlySet<string>,
  fallback: T
): T {
  const storage = getSafeStorage();
  if (!storage) {
    return fallback;
  }
  try {
    const raw = storage.getItem(key);
    if (raw && validValues.has(raw)) {
      return raw as T;
    }
  } catch {
    // Ignore read failure.
  }
  return fallback;
}

function writeStoredValue(key: string, value: string): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(key, value);
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

function readStoredReasoningMap(): Record<string, ReasoningEffortLevel> {
  const storage = getSafeStorage();
  if (!storage) {
    return {};
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.reasoningEffortByAgent);
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, ReasoningEffortLevel> = {};
    for (const [agentId, level] of Object.entries(parsed as Record<string, unknown>)) {
      const normalized = normalizeReasoningEffort(level);
      if (normalized) {
        result[agentId] = normalized;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function normalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  const stripped = trimmed.replace(/[\\/]+$/, '');
  return stripped.length > 0 ? stripped : trimmed;
}

function extractFolderBasename(workspaceRoot: string): string {
  const normalized = normalizeWorkspacePath(workspaceRoot);
  const segments = normalized.split(/[\\/]+/).filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? 'Workspace';
}

function isGenericAgentTitle(displayName: string): boolean {
  const trimmed = displayName.trim();
  return (
    trimmed.length === 0 ||
    trimmed === 'New Chat' ||
    trimmed === '新对话' ||
    trimmed.startsWith('Chat ') ||
    trimmed.startsWith('对话 ')
  );
}

function deriveAgentTitleFromPrompt(prompt: string, maxChars = 24): string {
  const firstNonEmptyLine =
    prompt
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find((line) => line.length > 0) ?? prompt.replace(/\s+/g, ' ').trim();

  if (firstNonEmptyLine.length <= maxChars) {
    return firstNonEmptyLine;
  }
  return `${firstNonEmptyLine.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function clampSweetSpot(
  effectiveContextLimit: number,
  maxContextWindow: number,
  maxOutputTokens: number
): number {
  const reserve = computeOutputReserve({ maxOutputTokens });
  const minValid = Math.min(maxContextWindow, reserve + 4_096);
  return Math.min(maxContextWindow, Math.max(minValid, Math.round(effectiveContextLimit)));
}

function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 4) {
    return '****';
  }
  return `****${trimmed.slice(-4)}`;
}

function defaultProviderCredentials(): ProviderCredentialStatus[] {
  return [
    { provider: 'openai-compat', configured: false, source: 'none' },
    { provider: 'anthropic', configured: false, source: 'none' },
    { provider: 'gemini', configured: false, source: 'none' }
  ];
}

function defaultProviderAccounts(): ProviderCredentialStatus[] {
  return [
    { provider: 'openai-compat', providerId: 'openai', configured: false, source: 'none' },
    { provider: 'openai-compat', providerId: 'deepseek', configured: false, source: 'none' },
    { provider: 'anthropic', providerId: 'anthropic', configured: false, source: 'none' },
    { provider: 'gemini', providerId: 'gemini', configured: false, source: 'none' },
    { provider: 'openai-compat', providerId: 'custom', configured: false, source: 'none' }
  ];
}

function deriveAccountsFromFamilyCredentials(
  credentials: readonly ProviderCredentialStatus[]
): ProviderCredentialStatus[] {
  const canonical = defaultProviderAccounts();
  return canonical.map((slot) => {
    const direct = credentials.find((c) => c.providerId === slot.providerId);
    if (direct) {
      return { ...direct, provider: slot.provider, providerId: slot.providerId };
    }
    const familyMatch = credentials.find(
      (c) =>
        c.provider === slot.provider &&
        c.configured &&
        inferProviderAccountId({
          provider: c.provider,
          providerId: c.providerId,
          baseUrl: c.baseUrl
        }) === slot.providerId
    );
    if (familyMatch) {
      return { ...familyMatch, provider: slot.provider, providerId: slot.providerId };
    }
    return slot;
  });
}

function defaultDisabledBridgeStatuses(): BridgeStatusSummary[] {
  return [
    {
      engineType: 'bridge:codex',
      enabled: false,
      available: false,
      model: 'gpt-6.3-astra',
      reasoningEffort: 'default',
      quotaExhausted: false,
      detail: 'Disabled by default (strict opt-in — zero unsolicited local probing).'
    },
    {
      engineType: 'bridge:opencode',
      enabled: false,
      available: false,
      model: 'gpt-4.1',
      quotaExhausted: false,
      detail: 'Disabled by default (strict opt-in — zero unsolicited local probing).'
    }
  ];
}

function inferTrustDomainFromBaseUrl(baseUrl?: string): ModelTrustDomain {
  if (!baseUrl) {
    return 'public_cloud';
  }
  const lower = baseUrl.toLowerCase();
  if (
    lower.includes('127.0.0.1') ||
    lower.includes('localhost') ||
    lower.includes('[::1]')
  ) {
    return 'private_local';
  }
  if (lower.includes('.internal') || lower.includes('.local')) {
    return 'enterprise_lan';
  }
  return 'public_cloud';
}

function defaultDialectForProvider(provider: ProviderFamily): ProviderDialect {
  if (provider === 'anthropic') {
    return 'anthropic-messages';
  }
  if (provider === 'gemini') {
    return 'gemini-native';
  }
  return 'openai-standard';
}

function createDemoFetchedModels(
  provider: ProviderFamily,
  accountId?: string
): ProviderFetchedModelItem[] {
  if (provider === 'anthropic') {
    return [
      {
        id: 'claude-sonnet-4-5',
        displayName: 'Anthropic Claude Sonnet 4.5',
        provider: 'anthropic',
        providerId: 'anthropic',
        dialect: 'anthropic-messages',
        maxContextWindow: 200_000,
        effectiveContextLimit: 180_000,
        maxOutputTokens: 16_384,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
      },
      {
        id: 'claude-opus-4-1',
        displayName: 'Anthropic Claude Opus 4.1',
        provider: 'anthropic',
        providerId: 'anthropic',
        dialect: 'anthropic-messages',
        maxContextWindow: 200_000,
        effectiveContextLimit: 160_000,
        maxOutputTokens: 16_384,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
      }
    ];
  }
  if (provider === 'gemini') {
    return [
      {
        id: 'gemini-2.5-pro',
        displayName: 'Google Gemini 2.5 Pro',
        provider: 'gemini',
        providerId: 'gemini',
        dialect: 'gemini-native',
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 320_000,
        maxOutputTokens: 65_536,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      {
        id: 'gemini-2.5-flash',
        displayName: 'Google Gemini 2.5 Flash',
        provider: 'gemini',
        providerId: 'gemini',
        dialect: 'gemini-native',
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 256_000,
        maxOutputTokens: 65_536,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      }
    ];
  }
  const resolvedAccount = accountId?.trim().toLowerCase() || 'openai';
  if (resolvedAccount === 'deepseek') {
    return [
      {
        id: 'deepseek-chat',
        displayName: 'DeepSeek Chat (V3)',
        provider: 'openai-compat',
        providerId: 'deepseek',
        dialect: 'deepseek-reasoning',
        maxContextWindow: 128_000,
        effectiveContextLimit: 104_000,
        maxOutputTokens: 8_192,
        thinkingSupport: 'none'
      },
      {
        id: 'deepseek-reasoner',
        displayName: 'DeepSeek Reasoner',
        provider: 'openai-compat',
        providerId: 'deepseek',
        dialect: 'deepseek-reasoning',
        maxContextWindow: 128_000,
        effectiveContextLimit: 104_000,
        maxOutputTokens: 16_384,
        thinkingSupport: 'always_on'
      }
    ];
  }
  if (resolvedAccount !== 'openai') {
    return [
      {
        id: 'qwen3-coder-plus',
        displayName: 'Qwen3 Coder Plus',
        provider: 'openai-compat',
        providerId: resolvedAccount,
        dialect: 'openai-standard',
        maxContextWindow: 262_144,
        effectiveContextLimit: 192_000,
        maxOutputTokens: 16_384,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      }
    ];
  }
  return [
    {
      id: 'gpt-4.1',
      displayName: 'OpenAI GPT-4.1',
      provider: 'openai-compat',
      providerId: 'openai',
      dialect: 'openai-standard',
      maxContextWindow: 1_047_576,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 32_768,
      thinkingSupport: 'none'
    },
    {
      id: 'o3',
      displayName: 'OpenAI o3',
      provider: 'openai-compat',
      providerId: 'openai',
      dialect: 'openai-standard',
      maxContextWindow: 200_000,
      effectiveContextLimit: 160_000,
      maxOutputTokens: 100_000,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high']
    }
  ];
}

function syncModelProfileFromConfig(
  existingModels: readonly ModelProfile[],
  config: ProviderModelConfigItem
): ModelProfile[] {
  const existing = existingModels.find((m) => m.id === config.modelId);
  const resolvedProviderId = inferProviderAccountId({
    provider: config.provider,
    providerId: config.providerId ?? existing?.providerId,
    dialect: config.dialect,
    baseUrl: config.baseUrl ?? existing?.baseUrl,
    modelId: config.modelId
  });
  const resolvedMode =
    config.thinkingSupport ??
    existing?.capabilities.thinkingSupport ??
    (existing?.capabilities.thinking ? 'effort_levels' : 'none');
  const resolvedEfforts =
    resolvedMode === 'effort_levels'
      ? config.supportedReasoningEfforts && config.supportedReasoningEfforts.length > 0
        ? [...config.supportedReasoningEfforts]
        : existing?.capabilities.supportedReasoningEfforts &&
            existing.capabilities.supportedReasoningEfforts.length > 0
          ? [...existing.capabilities.supportedReasoningEfforts]
          : [...DEFAULT_REASONING_EFFORTS]
      : undefined;

  const resolvedDefaultEffort =
    resolvedMode === 'effort_levels'
      ? (config.defaultReasoningEffort ?? existing?.capabilities.defaultReasoningEffort)
      : undefined;

  if (existing) {
    return existingModels.map((m) =>
      m.id === config.modelId
        ? {
            ...m,
            displayName: config.displayName,
            provider: config.provider,
            providerId: resolvedProviderId,
            dialect: config.dialect,
            maxContextWindow: config.maxContextWindow,
            effectiveContextLimit: config.effectiveContextLimit,
            maxOutputTokens: config.maxOutputTokens,
            capabilities: {
              ...m.capabilities,
              thinking: resolvedMode !== 'none',
              thinkingSupport: resolvedMode,
              ...(resolvedEfforts !== undefined
                ? { supportedReasoningEfforts: resolvedEfforts }
                : { supportedReasoningEfforts: undefined }),
              ...(resolvedDefaultEffort !== undefined
                ? { defaultReasoningEffort: resolvedDefaultEffort }
                : { defaultReasoningEffort: undefined })
            },
            trustDomain: config.trustDomain,
            ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {})
          }
        : m
    );
  }
  const created: ModelProfile = {
    id: config.modelId,
    displayName: config.displayName,
    provider: config.provider,
    providerId: resolvedProviderId,
    dialect: config.dialect,
    ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
    maxContextWindow: config.maxContextWindow,
    effectiveContextLimit: config.effectiveContextLimit,
    maxOutputTokens: config.maxOutputTokens,
    capabilities: {
      tools: true,
      thinking: resolvedMode !== 'none',
      vision: config.provider !== 'openai-compat' || config.dialect === 'openai-standard',
      promptCaching: config.trustDomain !== 'private_local',
      thinkingSupport: resolvedMode,
      ...(resolvedEfforts !== undefined ? { supportedReasoningEfforts: resolvedEfforts } : {}),
      ...(resolvedDefaultEffort !== undefined
        ? { defaultReasoningEffort: resolvedDefaultEffort }
        : {})
    },
    trustDomain: config.trustDomain
  };
  return [...existingModels, created];
}

export interface ResolvedThinkingCapability {
  mode: ThinkingSupportMode;
  efforts: readonly ExplicitReasoningEffort[];
  defaultEffort?: ExplicitReasoningEffort;
}

/**
 * Resolves the authoritative thinking capability for an engine + model pair across
 * Codex CLI bridges, configured user overrides, and built-in model profiles.
 */
export function resolveActiveThinkingCapability(
  engineType: AgentEngineType,
  modelId: string,
  models: readonly ModelProfile[],
  configuredModels: readonly ProviderModelConfigItem[]
): ResolvedThinkingCapability {
  if (engineType === 'bridge:codex') {
    return {
      mode: 'effort_levels',
      efforts: ALL_REASONING_EFFORTS
    };
  }
  if (engineType === 'bridge:opencode') {
    return { mode: 'none', efforts: [] };
  }

  const configured = configuredModels.find((item) => item.modelId === modelId);
  if (configured?.thinkingSupport !== undefined) {
    if (configured.thinkingSupport === 'none') {
      return { mode: 'none', efforts: [] };
    }
    if (configured.thinkingSupport === 'always_on') {
      return { mode: 'always_on', efforts: [] };
    }
    const efforts =
      configured.supportedReasoningEfforts && configured.supportedReasoningEfforts.length > 0
        ? configured.supportedReasoningEfforts
        : DEFAULT_REASONING_EFFORTS;
    return {
      mode: 'effort_levels',
      efforts,
      ...(configured.defaultReasoningEffort !== undefined
        ? { defaultEffort: configured.defaultReasoningEffort }
        : {})
    };
  }

  const profile = models.find((m) => m.id === modelId);
  if (profile) {
    return resolveModelThinkingSupport(profile.capabilities);
  }

  return { mode: 'none', efforts: [] };
}

export interface CreateWorkbenchAgentInput {
  displayName: string;
  engineType: AgentEngineType;
  modelId: string;
  projectId?: string;
  isolationMode?: WorkspaceIsolationMode;
  baseBranch?: string;
  reasoningEffort?: ReasoningEffortLevel;
}

export interface CreateStandaloneChatOptions {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
}

export interface CreateNewChatOptions {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  isolationMode?: WorkspaceIsolationMode;
  baseBranch?: string;
}

export interface UpdateAgentConfigPatch {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  isolationMode?: WorkspaceIsolationMode;
}

/**
 * Reactive Desktop Workbench state engine supporting both:
 * - Live authenticated daemon mode (JSON-RPC 2.0 + gapless SSE + 60fps rAF stream coalescing)
 * - Interactive Demo Mode (rich 2-project, 10-agent squad + standalone simulation)
 */
export class WorkbenchStore {
  private state: WorkbenchState;
  private readonly listeners = new Set<StoreListener>();
  private client: DaemonGatewayClient | undefined;
  private activeSubscription: EventStreamSubscription | undefined;
  private activeStreamProjectId: string | undefined;
  private readonly batcher: StreamDeltaBatcher;
  private demoStreamTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(initialDataset: WorkbenchDataset = createDemoWorkbenchSnapshot()) {
    const visibleProjects = initialDataset.projects.filter(
      (p) => p.projectId !== GENERAL_PROJECT_ID
    );
    const firstProject = visibleProjects[0];
    const firstAgent =
      initialDataset.agents.find((a) => a.projectId === firstProject?.projectId) ??
      initialDataset.agents[0];
    const latestTurn = [...initialDataset.inspectorTurns]
      .filter((t) => t.agentId === firstAgent?.agentId)
      .sort((a, b) => b.turn - a.turn)[0];

    this.state = {
      ...initialDataset,
      projects: visibleProjects,
      bridgeStatuses:
        initialDataset.bridgeStatuses.length > 0
          ? initialDataset.bridgeStatuses
          : defaultDisabledBridgeStatuses(),
      configuredModels: initialDataset.configuredModels ?? [],
      connectionMode: 'demo',
      connectionNote: 'Initializing Fugue Workbench...',
      streamStatus: 'closed',
      lastSeenSeqByProject: {},
      activeProjectId:
        firstAgent?.projectId === GENERAL_PROJECT_ID
          ? ''
          : (firstProject?.projectId ?? ''),
      activeAgentId: firstAgent?.agentId ?? '',
      newChatDraft: null,
      projectGitById: {},
      projectGitLoadingById: {},
      activeMainView: 'chat',
      activeTab: 'chat',
      sidebarOpen: true,
      inspectorOpen: false,
      themePreference: readStoredPreference<ThemePreference>(
        STORAGE_KEYS.theme,
        VALID_THEMES,
        'system'
      ),
      localePreference: readStoredPreference<LocalePreference>(
        STORAGE_KEYS.locale,
        VALID_LOCALES,
        'system'
      ),
      sendShortcut: readStoredPreference<SendShortcutPreference>(
        STORAGE_KEYS.sendShortcut,
        VALID_SHORTCUTS,
        'enter'
      ),
      reasoningEffortByAgent: readStoredReasoningMap(),
      agentActivityById: {},
      providerAccounts: deriveAccountsFromFamilyCredentials(initialDataset.providerCredentials),
      fetchedModelsByProvider: {},
      fetchedModelsByAccount: {},
      projectSettingsProjectId: null,
      selectedInspectorTurnId: latestTurn?.id,
      activeCitation: null
    };

    this.batcher = new StreamDeltaBatcher({
      onFlush: (batches) => this.applyStreamBatches(batches)
    });
  }

  subscribe = (listener: StoreListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): WorkbenchState => this.state;

  async bootstrap(): Promise<void> {
    this.setState((prev) => ({
      ...prev,
      connectionMode: 'connecting',
      connectionNote: 'Checking local Tauri daemon IPC handshake...'
    }));

    const resolved = await resolveDaemonConnection();
    if (resolved.mode === 'demo') {
      this.setState((prev) => ({
        ...prev,
        connectionMode: 'demo',
        connectionNote: resolved.reason,
        streamStatus: 'closed'
      }));
      return;
    }

    const client = new DaemonGatewayClient({
      baseUrl: resolved.connection.baseUrl,
      daemonToken: resolved.connection.daemonToken
    });
    this.client = client;

    try {
      await client.ping();
      const [rawProjects, standaloneAgents, modelRes, configuredModelsRes, credRes, bridgeRes] =
        await Promise.all([
          client.listProjects(),
          client.listAgents(GENERAL_PROJECT_ID).catch(() => []),
          client.listModelProfiles().catch(() => ({ models: this.state.models })),
          client.listConfiguredModels().catch(() => ({ models: [] })),
          client
            .listProviderCredentials()
            .catch(() => ({
              credentials: defaultProviderCredentials(),
              accounts: defaultProviderAccounts()
            })),
          client.listBridgeStatus().catch(() => ({ bridges: defaultDisabledBridgeStatuses() }))
        ]);

      const projects = rawProjects.filter((p) => p.projectId !== GENERAL_PROJECT_ID);
      const bridgeStatuses =
        bridgeRes.bridges.length > 0 ? bridgeRes.bridges : defaultDisabledBridgeStatuses();
      const providerCredentials =
        credRes.credentials.length > 0 ? credRes.credentials : defaultProviderCredentials();
      const providerAccounts =
        credRes.accounts && credRes.accounts.length > 0
          ? credRes.accounts
          : deriveAccountsFromFamilyCredentials(providerCredentials);

      if (projects.length === 0) {
        const firstStandalone = standaloneAgents[0];
        this.setState((prev) => ({
          ...prev,
          connectionMode: 'live',
          daemonInfo: resolved.connection,
          connectionNote: `Connected to local daemon on 127.0.0.1:${resolved.connection.port}`,
          projects: [],
          agents: standaloneAgents,
          collabGroups: [],
          collabMembers: [],
          tasks: [],
          boardMessages: [],
          messages: [],
          diffs: [],
          approvals: [],
          inspectorTurns: [],
          compactions: [],
          models: modelRes.models.length > 0 ? modelRes.models : prev.models,
          configuredModels: configuredModelsRes.models,
          fetchedModelsByProvider: {},
          fetchedModelsByAccount: {},
          providerCredentials,
          providerAccounts,
          bridgeStatuses,
          kbCollections: [],
          kbDocuments: [],
          activeProjectId: '',
          activeAgentId: firstStandalone?.agentId ?? '',
          inspectorOpen: false,
          projectSettingsProjectId: null,
          selectedInspectorTurnId: undefined
        }));
        this.connectProjectStream(GENERAL_PROJECT_ID);
        return;
      }

      const activeProject = projects[0];
      if (!activeProject) {
        return;
      }

      const [projectAgentsLists, collabGroups, kbCollections] = await Promise.all([
        Promise.all(projects.map((p) => client.listAgents(p.projectId).catch(() => []))),
        client.listCollabGroups(activeProject.projectId),
        client.listKbCollections({ projectId: activeProject.projectId }).catch(() => [])
      ]);

      const groupMembersLists = await Promise.all(
        collabGroups.map((g) => client.listCollabMembers(g.groupId).catch(() => []))
      );
      const groupTaskLists = await Promise.all(
        collabGroups.map((g) => client.listGroupTasks(g.groupId).catch(() => []))
      );
      const groupBoardLists = await Promise.all(
        collabGroups.map((g) =>
          client.listBoardMessages({ groupId: g.groupId, limit: 100 }).catch(() => [])
        )
      );
      const kbDocLists = await Promise.all(
        kbCollections.map((c) => client.listKbDocuments({ collectionId: c.collectionId }).catch(() => []))
      );

      const allAgents = [...standaloneAgents, ...projectAgentsLists.flat()];
      const activeProjectAgents = projectAgentsLists[0] ?? [];
      const firstAgent = activeProjectAgents[0] ?? standaloneAgents[0];

      this.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        daemonInfo: resolved.connection,
        connectionNote: `Live daemon authenticated on 127.0.0.1:${resolved.connection.port}`,
        projects,
        agents: allAgents,
        collabGroups,
        collabMembers: groupMembersLists.flat(),
        tasks: groupTaskLists.flat(),
        boardMessages: groupBoardLists.flat(),
        models: modelRes.models.length > 0 ? modelRes.models : prev.models,
        configuredModels: configuredModelsRes.models,
        fetchedModelsByProvider: {},
        fetchedModelsByAccount: {},
        providerCredentials,
        providerAccounts,
        bridgeStatuses,
        kbCollections,
        kbDocuments: kbDocLists.flat(),
        messages: [],
        diffs: [],
        approvals: [],
        inspectorTurns: [],
        compactions: [],
        activeProjectId:
          firstAgent?.projectId === GENERAL_PROJECT_ID ? '' : activeProject.projectId,
        activeAgentId: firstAgent?.agentId ?? '',
        inspectorOpen: false,
        projectSettingsProjectId: null,
        selectedInspectorTurnId: undefined
      }));

      this.connectProjectStream(activeProject.projectId || GENERAL_PROJECT_ID);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.client = undefined;
      this.setState((prev) => ({
        ...prev,
        connectionMode: 'demo',
        connectionNote: `Live daemon connection failed (${detail}); switched to Interactive Demo Mode.`
      }));
    }
  }

  selectProject(projectId: string): void {
    const projectAgents = this.state.agents.filter((a) => a.projectId === projectId);
    const nextAgentId = projectAgents[0]?.agentId ?? '';
    const latestTurn = [...this.state.inspectorTurns]
      .filter((t) => t.projectId === projectId && t.agentId === nextAgentId)
      .sort((a, b) => b.turn - a.turn)[0];

    this.setState((prev) => ({
      ...prev,
      activeProjectId: projectId,
      activeAgentId: nextAgentId,
      newChatDraft: null,
      selectedInspectorTurnId: latestTurn?.id
    }));

    if (this.client && this.state.connectionMode === 'live') {
      void this.refreshLiveProject(projectId);
      this.connectProjectStream(projectId);
    }
  }

  selectAgent(agentId: string): void {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent) {
      return;
    }
    const latestTurn = [...this.state.inspectorTurns]
      .filter((t) => t.agentId === agentId)
      .sort((a, b) => b.turn - a.turn)[0];
    const nextProjectId = agent.projectId === GENERAL_PROJECT_ID ? '' : agent.projectId;

    this.setState((prev) => ({
      ...prev,
      activeProjectId: nextProjectId,
      activeAgentId: agentId,
      newChatDraft: null,
      selectedInspectorTurnId: latestTurn?.id
    }));

    if (this.client && this.state.connectionMode === 'live') {
      this.connectProjectStream(agent.projectId);
    }
  }

  openProjectSettings(projectId: string | null): void {
    this.setState((prev) => ({ ...prev, projectSettingsProjectId: projectId }));
  }

  listEnabledModels(): ProviderModelConfigItem[] {
    return this.state.configuredModels.filter((model) => model.enabled);
  }

  getStandaloneChats(): AgentInstanceSummary[] {
    return this.state.agents.filter((agent) => agent.projectId === GENERAL_PROJECT_ID);
  }

  getProjectAgents(projectId: string): AgentInstanceSummary[] {
    return this.state.agents.filter((agent) => agent.projectId === projectId);
  }

  setActiveTab(tab: WorkbenchTabId): void {
    this.setState((prev) => ({
      ...prev,
      activeTab: tab,
      activeMainView:
        tab === 'chat' || tab === 'collab' || tab === 'knowledge' ? tab : prev.activeMainView
    }));
  }

  setActiveMainView(view: ActiveMainView): void {
    this.setState((prev) => ({
      ...prev,
      activeMainView: view,
      activeTab: view
    }));
  }

  setSidebarOpen(open: boolean): void {
    this.setState((prev) => ({ ...prev, sidebarOpen: open }));
  }

  toggleSidebar(): void {
    this.setState((prev) => ({ ...prev, sidebarOpen: !prev.sidebarOpen }));
  }

  toggleInspector(open?: boolean): void {
    this.setState((prev) => ({
      ...prev,
      inspectorOpen: open !== undefined ? open : !prev.inspectorOpen
    }));
  }

  setThemePreference(pref: ThemePreference): void {
    writeStoredValue(STORAGE_KEYS.theme, pref);
    this.setState((prev) => ({ ...prev, themePreference: pref }));
  }

  setLocalePreference(pref: LocalePreference): void {
    writeStoredValue(STORAGE_KEYS.locale, pref);
    this.setState((prev) => ({ ...prev, localePreference: pref }));
  }

  setSendShortcut(pref: SendShortcutPreference): void {
    writeStoredValue(STORAGE_KEYS.sendShortcut, pref);
    this.setState((prev) => ({ ...prev, sendShortcut: pref }));
  }

  selectInspectorTurn(turnId: string): void {
    this.setState((prev) => ({ ...prev, selectedInspectorTurnId: turnId }));
  }

  openCitation(docId: string, startLine: number, endLine: number): void {
    this.setState((prev) => ({
      ...prev,
      activeCitation: { docId, startLine, endLine }
    }));
  }

  closeCitation(): void {
    this.setState((prev) => ({ ...prev, activeCitation: null }));
  }

  async sendPrompt(text: string): Promise<void> {
    const prompt = text.trim();
    if (!prompt) {
      return;
    }

    if (!this.state.activeAgentId) {
      await this.createStandaloneChat();
    }

    const { activeAgentId, connectionMode } = this.state;
    if (!activeAgentId) {
      return;
    }

    const activeAgent = this.state.agents.find((a) => a.agentId === activeAgentId);
    const targetProjectId =
      activeAgent?.projectId || this.state.activeProjectId || GENERAL_PROJECT_ID;

    if (activeAgent && isGenericAgentTitle(activeAgent.displayName)) {
      const autoTitle = deriveAgentTitleFromPrompt(prompt, 24);
      if (autoTitle.length > 0) {
        await this.renameAgent(activeAgentId, autoTitle).catch(() => undefined);
      }
    }

    const agentMessages = this.state.messages.filter((m) => m.agentId === activeAgentId);
    const nextTurn = (agentMessages[agentMessages.length - 1]?.turn ?? 0) + 1;
    const reasoningEffort: ReasoningEffortLevel =
      normalizeReasoningEffort(this.state.reasoningEffortByAgent[activeAgentId]) ?? 'default';

    const userMsg: ChatTurnMessage = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      projectId: targetProjectId,
      agentId: activeAgentId,
      role: 'user',
      turn: nextTurn,
      text: prompt,
      createdAt: Date.now()
    };

    const startedAt = Date.now();
    this.setState((prev) => ({
      ...prev,
      messages: [...prev.messages, userMsg],
      agents: prev.agents.map((a) =>
        a.agentId === activeAgentId ? { ...a, lifecycleState: 'WORKING' } : a
      ),
      agentActivityById: {
        ...prev.agentActivityById,
        [activeAgentId]: { phase: 'connecting', startedAt }
      }
    }));

    if (connectionMode === 'live' && this.client) {
      this.connectProjectStream(targetProjectId);
      try {
        const sendResult = await this.client.sendSessionPrompt({
          projectId: targetProjectId,
          agentId: activeAgentId,
          prompt,
          reasoningEffort
        });
        if (sendResult && !sendResult.accepted) {
          const detail = 'A previous turn is still running for this conversation.';
          this.setState((prev) => ({
            ...prev,
            agents: prev.agents.map((a) =>
              a.agentId === activeAgentId ? { ...a, lifecycleState: 'WAITING' } : a
            ),
            agentActivityById: omitRecordKey(prev.agentActivityById, activeAgentId),
            messages: [
              ...prev.messages,
              {
                id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                projectId: targetProjectId,
                agentId: activeAgentId,
                role: 'system',
                kind: 'error',
                turn: nextTurn,
                text: detail,
                errorDetail: detail,
                createdAt: Date.now()
              }
            ],
            statusBanner: detail
          }));
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        this.setState((prev) => ({
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === activeAgentId ? { ...a, lifecycleState: 'WAITING' } : a
          ),
          agentActivityById: omitRecordKey(prev.agentActivityById, activeAgentId),
          messages: [
            ...prev.messages,
            {
              id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              projectId: targetProjectId,
              agentId: activeAgentId,
              role: 'system',
              kind: 'error',
              turn: nextTurn,
              text: detail,
              errorDetail: detail,
              isCredentialError: isCredentialFailureMessage(detail),
              createdAt: Date.now()
            }
          ],
          statusBanner: `Failed to send prompt: ${detail}`
        }));
      }
      return;
    }

    this.simulateDemoStreamingTurn(targetProjectId, activeAgentId, nextTurn, prompt);
  }

  async abortActiveRun(agentId: string): Promise<void> {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    if (!agent) {
      return;
    }
    if (this.state.connectionMode === 'live' && this.client) {
      try {
        await this.client.abortSession({
          projectId: agent.projectId,
          agentId
        });
      } catch {
        // Fall through to restore UI responsiveness if the run already terminated.
      }
      this.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((a) =>
          a.agentId === agentId ? { ...a, lifecycleState: 'WAITING' } : a
        ),
        agentActivityById: omitRecordKey(prev.agentActivityById, agentId),
        messages: prev.messages.map((m) =>
          m.agentId === agentId && m.streaming ? { ...m, streaming: false } : m
        )
      }));
      return;
    }

    for (const timer of this.demoStreamTimers) {
      clearTimeout(timer);
    }
    this.demoStreamTimers.clear();
    this.batcher.flushNow();
    this.setState((prev) => ({
      ...prev,
      agents: prev.agents.map((a) =>
        a.agentId === agentId ? { ...a, lifecycleState: 'WAITING' } : a
      ),
      agentActivityById: omitRecordKey(prev.agentActivityById, agentId),
      messages: prev.messages.map((m) =>
        m.agentId === agentId && m.streaming ? { ...m, streaming: false } : m
      )
    }));
  }

  async sendChatMessage(promptText: string): Promise<void> {
    return this.sendPrompt(promptText);
  }

  async resolveToolApproval(callId: string, approved: boolean, feedback?: string): Promise<void> {
    const approval = this.state.approvals.find((a) => a.callId === callId);
    if (!approval || approval.status !== 'pending') {
      return;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.approveTool({
        projectId: approval.projectId,
        agentId: approval.agentId,
        runId: approval.runId,
        callId: approval.callId,
        approved,
        ...(feedback?.trim() ? { feedback: feedback.trim() } : {})
      });
    }

    const trimmedFeedback = feedback?.trim();
    this.setState((prev) => ({
      ...prev,
      approvals: prev.approvals.map((a) =>
        a.callId === callId
          ? {
              ...a,
              status: approved ? 'approved' : 'rejected',
              ...(trimmedFeedback ? { feedback: trimmedFeedback } : {})
            }
          : a
      ),
      agents: prev.agents.map((ag) =>
        ag.agentId === approval.agentId
          ? { ...ag, lifecycleState: approved ? 'WORKING' : 'WAITING' }
          : ag
      ),
      tasks: prev.tasks.map((task) =>
        task.assigneeAgentId === approval.agentId && task.status === 'blocked'
          ? {
              ...task,
              status: approved ? 'in_progress' : 'blocked',
              deliverableSummary: approved
                ? 'Tool approval granted — running verification tests.'
                : `Rejected with steering feedback: ${trimmedFeedback || 'revise command'}`
            }
          : task
      ),
      statusBanner: approved
        ? `Approved ${approval.toolName} (${approval.callId}).`
        : `Rejected ${approval.toolName} with steering feedback.`
    }));
  }

  async updateModelSweetSpot(modelId: string, requestedLimit: number): Promise<void> {
    const model = this.state.models.find((m) => m.id === modelId);
    if (!model) {
      return;
    }
    const clamped = clampSweetSpot(requestedLimit, model.maxContextWindow, model.maxOutputTokens);

    this.setState((prev) => ({
      ...prev,
      models: prev.models.map((m) =>
        m.id === modelId ? { ...m, effectiveContextLimit: clamped } : m
      ),
      configuredModels: prev.configuredModels.map((cm) =>
        cm.modelId === modelId ? { ...cm, effectiveContextLimit: clamped } : cm
      )
    }));

    if (this.state.connectionMode === 'live' && this.client) {
      try {
        const updated = await this.client.updateModelSweetSpot({
          modelId,
          effectiveContextLimit: clamped
        });
        this.setState((prev) => ({
          ...prev,
          models: prev.models.map((m) => (m.id === modelId ? updated : m))
        }));
      } catch (err) {
        this.setState((prev) => ({
          ...prev,
          statusBanner: `Sweet-spot update rejected: ${err instanceof Error ? err.message : String(err)}`
        }));
      }
    }
  }

  async postHumanBoardMessage(groupId: string, content: string, mentions: string[]): Promise<void> {
    const trimmed = content.trim();
    if (!trimmed) {
      return;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      const res = await this.client.postBoardMessage({
        groupId,
        mentions,
        content: trimmed
      });
      this.setState((prev) => ({
        ...prev,
        boardMessages: [...prev.boardMessages, res.message]
      }));
      return;
    }

    const nextSeq =
      this.state.boardMessages.reduce((max, item) => Math.max(max, item.msgSeq), 0) + 1;
    const msg = {
      msgSeq: nextSeq,
      groupId,
      mentions,
      content: trimmed,
      createdAt: Date.now()
    };

    this.setState((prev) => ({
      ...prev,
      boardMessages: [...prev.boardMessages, msg]
    }));
  }

  async registerProject(name: string, workspaceRoot: string): Promise<ProjectWorkspace> {
    const cleanName = name.trim();
    const cleanRoot = workspaceRoot.trim();
    if (!cleanName || !cleanRoot) {
      throw new Error('Project name and workspace folder path are required.');
    }

    let created: ProjectWorkspace;
    if (this.state.connectionMode === 'live' && this.client) {
      created = await this.client.registerProject(cleanName, cleanRoot);
    } else {
      created = {
        projectId: `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        workspaceRoot: cleanRoot,
        createdAt: Date.now()
      };
    }

    this.setState((prev) => ({
      ...prev,
      projects: [
        ...prev.projects.filter((p) => p.projectId !== created.projectId),
        created
      ],
      activeProjectId: created.projectId,
      activeAgentId:
        prev.agents.find((a) => a.projectId === created.projectId)?.agentId ?? '',
      selectedInspectorTurnId: undefined,
      statusBanner: `Registered workspace "${created.name}" (${created.workspaceRoot}).`
    }));

    if (this.state.connectionMode === 'live' && this.client) {
      await this.refreshLiveProject(created.projectId);
      this.connectProjectStream(created.projectId);
    }

    return created;
  }

  async createAgent(input: CreateWorkbenchAgentInput): Promise<AgentInstanceSummary> {
    const projectId = input.projectId ?? this.state.activeProjectId;
    const cleanName = input.displayName.trim();
    const cleanModelId = input.modelId.trim();
    if (!projectId) {
      throw new Error('Register or select a Project Workspace before creating an agent.');
    }
    if (!cleanName || !cleanModelId) {
      throw new Error('Agent display name and model ID are required.');
    }

    let created: AgentInstanceSummary;
    if (this.state.connectionMode === 'live' && this.client) {
      created = await this.client.createAgent({
        projectId,
        displayName: cleanName,
        engineType: input.engineType,
        modelId: cleanModelId,
        ...(input.isolationMode ? { isolationMode: input.isolationMode } : {}),
        ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {})
      });
    } else {
      const slug = cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 18) || 'agent';
      created = {
        agentId: `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        projectId,
        displayName: cleanName,
        engineType: input.engineType,
        modelId: cleanModelId,
        isolationMode: input.isolationMode ?? 'shared_tree',
        ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
        ...(input.isolationMode === 'git_worktree'
          ? { worktreeBranch: `ca/${projectId.replace(/^proj[-_]?/, '').slice(0, 10)}/${slug}` }
          : {}),
        lifecycleState: 'WAITING',
        createdAt: Date.now()
      };
    }

    this.setState((prev) => ({
      ...prev,
      agents: [...prev.agents.filter((a) => a.agentId !== created.agentId), created],
      activeProjectId: created.projectId,
      activeAgentId: created.agentId,
      activeMainView: 'chat',
      activeTab: 'chat',
      statusBanner: `Created ${created.displayName} (${created.engineType} · ${created.modelId}).`
    }));

    return created;
  }

  async addProjectWorkspace(
    workspaceRoot: string,
    name?: string
  ): Promise<ProjectWorkspace | undefined> {
    const trimmedRoot = workspaceRoot.trim();
    if (!trimmedRoot) {
      return undefined;
    }

    const normalizedTarget = normalizeWorkspacePath(trimmedRoot);
    const existing = this.state.projects.find(
      (project) => normalizeWorkspacePath(project.workspaceRoot) === normalizedTarget
    );
    if (existing) {
      this.selectProject(existing.projectId);
      return existing;
    }

    const derivedName = name?.trim() || extractFolderBasename(trimmedRoot);
    return this.registerProject(derivedName, trimmedRoot);
  }

  async createStandaloneChat(options?: CreateStandaloneChatOptions): Promise<void> {
    const defaults = this.resolveDefaultAgentSpec();
    const displayName = options?.displayName?.trim() || this.getDefaultChatTitle();
    const engineType = options?.engineType ?? defaults.engineType;
    const modelId = options?.modelId?.trim() || defaults.modelId;
    const reasoningEffort: ReasoningEffortLevel =
      normalizeReasoningEffort(options?.reasoningEffort) ?? 'default';

    let created: AgentInstanceSummary;
    if (this.state.connectionMode === 'live' && this.client) {
      created = await this.client.createStandaloneChat({
        displayName,
        engineType,
        modelId,
        reasoningEffort
      });
    } else {
      created = {
        agentId: `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        projectId: GENERAL_PROJECT_ID,
        displayName,
        engineType,
        modelId,
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: Date.now()
      };
    }

    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...this.state.reasoningEffortByAgent,
      [created.agentId]: reasoningEffort
    };
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    this.setState((prev) => ({
      ...prev,
      agents: [...prev.agents.filter((a) => a.agentId !== created.agentId), created],
      projects: prev.projects.filter((p) => p.projectId !== GENERAL_PROJECT_ID),
      reasoningEffortByAgent: nextEffortMap,
      activeProjectId: '',
      activeAgentId: created.agentId,
      newChatDraft: null,
      activeMainView: 'chat',
      activeTab: 'chat',
      selectedInspectorTurnId: undefined
    }));

    if (this.state.connectionMode === 'live' && this.client) {
      this.connectProjectStream(GENERAL_PROJECT_ID);
    }
  }

  async createProjectAgent(projectId: string, options?: CreateNewChatOptions): Promise<void> {
    const cleanProjectId = projectId.trim();
    if (!cleanProjectId || cleanProjectId === GENERAL_PROJECT_ID) {
      throw new Error('A valid local Project Workspace ID is required to create a project agent.');
    }
    await this.createNewChat(cleanProjectId, options);
  }

  async openProjectWithDefaultAgent(workspaceRoot: string, name?: string): Promise<void> {
    const trimmedRoot = workspaceRoot.trim();
    if (!trimmedRoot) {
      throw new Error('Workspace folder path is required.');
    }

    const normalizedTarget = normalizeWorkspacePath(trimmedRoot);
    const existingProject = this.state.projects.find(
      (project) => normalizeWorkspacePath(project.workspaceRoot) === normalizedTarget
    );

    let projectId: string;
    if (existingProject) {
      projectId = existingProject.projectId;
      this.selectProject(projectId);
      if (this.client && this.state.connectionMode === 'live') {
        await this.refreshLiveProject(projectId);
      }
    } else {
      const derivedName = name?.trim() || extractFolderBasename(trimmedRoot);
      const registered = await this.registerProject(derivedName, trimmedRoot);
      projectId = registered.projectId;
    }

    const projectAgents = this.state.agents.filter((agent) => agent.projectId === projectId);
    if (projectAgents.length === 0) {
      await this.createNewChat(projectId);
    }

    this.setActiveMainView('chat');
  }

  async createNewChat(projectId?: string, options?: CreateNewChatOptions): Promise<void> {
    const targetProjectId = projectId ?? this.state.activeProjectId;
    if (!targetProjectId || targetProjectId === GENERAL_PROJECT_ID) {
      await this.createStandaloneChat({
        displayName: options?.displayName,
        engineType: options?.engineType,
        modelId: options?.modelId,
        reasoningEffort: options?.reasoningEffort
      });
      return;
    }

    const defaults = this.resolveDefaultAgentSpec();
    const displayName = options?.displayName?.trim() || this.getDefaultChatTitle();
    const engineType = options?.engineType ?? defaults.engineType;
    const modelId = options?.modelId?.trim() || defaults.modelId;
    const reasoningEffort: ReasoningEffortLevel =
      normalizeReasoningEffort(options?.reasoningEffort) ?? 'default';

    const created = await this.createAgent({
      projectId: targetProjectId,
      displayName,
      engineType,
      modelId,
      ...(options?.isolationMode ? { isolationMode: options.isolationMode } : {}),
      ...(options?.baseBranch ? { baseBranch: options.baseBranch } : {}),
      reasoningEffort
    });

    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...this.state.reasoningEffortByAgent,
      [created.agentId]: reasoningEffort
    };
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    this.setState((prev) => ({
      ...prev,
      reasoningEffortByAgent: nextEffortMap,
      newChatDraft: null,
      activeMainView: 'chat',
      activeTab: 'chat'
    }));
  }

  async inspectProjectGit(
    projectId: string,
    force = false
  ): Promise<ProjectInspectGitRpcResult | undefined> {
    const cleanProjectId = projectId.trim();
    if (!cleanProjectId || cleanProjectId === GENERAL_PROJECT_ID) {
      return undefined;
    }
    if (!force && this.state.projectGitById[cleanProjectId]) {
      return this.state.projectGitById[cleanProjectId];
    }

    this.setState((prev) => ({
      ...prev,
      projectGitLoadingById: {
        ...prev.projectGitLoadingById,
        [cleanProjectId]: true
      }
    }));

    let result: ProjectInspectGitRpcResult;
    try {
      if (this.state.connectionMode === 'live' && this.client) {
        result = await this.client.inspectProjectGit(cleanProjectId);
      } else {
        const project = this.state.projects.find((p) => p.projectId === cleanProjectId);
        const rootLower = (project?.workspaceRoot ?? '').toLowerCase();
        if (cleanProjectId === 'proj-checkout-core') {
          result = {
            projectId: cleanProjectId,
            isGitRepo: true,
            currentBranch: 'main',
            branches: ['main', 'feat/checkout-v3', 'fix/idempotency-ttl'],
            hasChanges: true
          };
        } else if (cleanProjectId === 'proj-telemetry-sdk') {
          result = {
            projectId: cleanProjectId,
            isGitRepo: true,
            currentBranch: 'main',
            branches: ['main', 'perf/ring-buffer'],
            hasChanges: false
          };
        } else if (
          rootLower.includes('notes') ||
          rootLower.includes('plain') ||
          rootLower.includes('docs-only')
        ) {
          result = {
            projectId: cleanProjectId,
            isGitRepo: false,
            branches: []
          };
        } else {
          result = {
            projectId: cleanProjectId,
            isGitRepo: true,
            currentBranch: 'main',
            branches: ['main'],
            hasChanges: false
          };
        }
      }
    } catch {
      result = {
        projectId: cleanProjectId,
        isGitRepo: false,
        branches: []
      };
    }

    this.setState((prev) => {
      const nextLoading = { ...prev.projectGitLoadingById };
      delete nextLoading[cleanProjectId];

      let nextDraft = prev.newChatDraft;
      if (nextDraft && nextDraft.projectId === cleanProjectId) {
        if (result.isGitRepo) {
          const validBranch =
            nextDraft.baseBranch && result.branches.includes(nextDraft.baseBranch)
              ? nextDraft.baseBranch
              : (result.currentBranch ?? result.branches[0] ?? null);
          nextDraft = {
            ...nextDraft,
            baseBranch: validBranch
          };
        } else {
          nextDraft = {
            ...nextDraft,
            baseBranch: null,
            isolationMode: 'shared_tree'
          };
        }
      }

      return {
        ...prev,
        projectGitById: {
          ...prev.projectGitById,
          [cleanProjectId]: result
        },
        projectGitLoadingById: nextLoading,
        newChatDraft: nextDraft
      };
    });

    return result;
  }

  startNewChatDraft(projectId?: string | null): void {
    const defaults = this.resolveDefaultAgentSpec();
    const targetProjectId =
      projectId && projectId.trim().length > 0 && projectId !== GENERAL_PROJECT_ID
        ? projectId.trim()
        : null;
    const cachedGit = targetProjectId ? this.state.projectGitById[targetProjectId] : undefined;

    this.setState((prev) => ({
      ...prev,
      activeAgentId: '',
      activeProjectId: targetProjectId ?? '',
      activeMainView: 'chat',
      activeTab: 'chat',
      inspectorOpen: false,
      newChatDraft: {
        projectId: targetProjectId,
        baseBranch: cachedGit?.isGitRepo
          ? (cachedGit.currentBranch ?? cachedGit.branches[0] ?? null)
          : null,
        isolationMode: 'shared_tree',
        engineType: defaults.engineType,
        modelId: defaults.modelId,
        reasoningEffort: 'default'
      }
    }));

    if (targetProjectId) {
      void this.inspectProjectGit(targetProjectId, true);
    }
  }

  setDraftProject(projectId: string | null): void {
    const targetProjectId =
      projectId && projectId.trim().length > 0 && projectId !== GENERAL_PROJECT_ID
        ? projectId.trim()
        : null;
    const cachedGit = targetProjectId ? this.state.projectGitById[targetProjectId] : undefined;

    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      return {
        ...prev,
        activeAgentId: '',
        activeProjectId: targetProjectId ?? '',
        activeMainView: 'chat',
        activeTab: 'chat',
        newChatDraft: {
          ...prev.newChatDraft,
          projectId: targetProjectId,
          baseBranch: cachedGit?.isGitRepo
            ? (cachedGit.currentBranch ?? cachedGit.branches[0] ?? null)
            : null,
          isolationMode: targetProjectId ? prev.newChatDraft.isolationMode : 'shared_tree'
        }
      };
    });

    if (targetProjectId) {
      void this.inspectProjectGit(targetProjectId, true);
    }
  }

  setDraftBranch(branch: string | null): void {
    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          baseBranch: branch && branch.trim().length > 0 ? branch.trim() : null
        }
      };
    });
  }

  setDraftIsolationMode(isolationMode: WorkspaceIsolationMode): void {
    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          isolationMode
        }
      };
    });
  }

  setDraftModel(engineType: AgentEngineType, modelId: string): void {
    const cleanModelId = modelId.trim();
    if (!cleanModelId) {
      return;
    }
    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      const cap = resolveActiveThinkingCapability(
        engineType,
        cleanModelId,
        prev.models,
        prev.configuredModels
      );
      const currentEffort = prev.newChatDraft.reasoningEffort;
      const nextEffort: ReasoningEffortLevel =
        cap.mode === 'effort_levels' &&
        (currentEffort === 'default' || cap.efforts.includes(currentEffort))
          ? currentEffort
          : 'default';
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          engineType,
          modelId: cleanModelId,
          reasoningEffort: nextEffort
        }
      };
    });
  }

  setDraftReasoningEffort(effort: ReasoningEffortLevel): void {
    const normalized = normalizeReasoningEffort(effort) ?? 'default';
    this.setState((prev) => {
      if (!prev.newChatDraft) {
        return prev;
      }
      return {
        ...prev,
        newChatDraft: {
          ...prev.newChatDraft,
          reasoningEffort: normalized
        }
      };
    });
  }

  cancelNewChatDraft(): void {
    this.setState((prev) => ({
      ...prev,
      newChatDraft: null
    }));
  }

  async submitDraftPrompt(text: string): Promise<void> {
    const prompt = text.trim();
    if (!prompt) {
      return;
    }
    const draft = this.state.newChatDraft;
    if (!draft) {
      await this.sendPrompt(prompt);
      return;
    }

    const title = deriveAgentTitleFromPrompt(prompt, 24) || this.getDefaultChatTitle();
    const gitInfo = draft.projectId ? this.state.projectGitById[draft.projectId] : undefined;
    const isGitRepo = Boolean(gitInfo?.isGitRepo);

    if (!draft.projectId) {
      await this.createStandaloneChat({
        displayName: title,
        engineType: draft.engineType,
        modelId: draft.modelId,
        reasoningEffort: draft.reasoningEffort
      });
    } else {
      await this.createNewChat(draft.projectId, {
        displayName: title,
        engineType: draft.engineType,
        modelId: draft.modelId,
        reasoningEffort: draft.reasoningEffort,
        isolationMode: isGitRepo ? draft.isolationMode : 'shared_tree',
        ...(isGitRepo && draft.baseBranch ? { baseBranch: draft.baseBranch } : {})
      });
    }

    this.setState((prev) => ({
      ...prev,
      newChatDraft: null
    }));

    await this.sendPrompt(prompt);
  }

  async renameAgent(agentId: string, displayName: string): Promise<void> {
    const cleanName = displayName.trim();
    if (!cleanName) {
      return;
    }
    await this.updateAgentConfig(agentId, { displayName: cleanName });
  }

  async updateAgentConfig(agentId: string, patch: UpdateAgentConfigPatch): Promise<void> {
    const existing = this.state.agents.find((agent) => agent.agentId === agentId);
    if (!existing) {
      return;
    }

    const cleanName = patch.displayName?.trim();
    const cleanModelId = patch.modelId?.trim();
    const nextEffortMap: Record<string, ReasoningEffortLevel> =
      patch.reasoningEffort !== undefined
        ? { ...this.state.reasoningEffortByAgent, [agentId]: patch.reasoningEffort }
        : this.state.reasoningEffortByAgent;

    if (patch.reasoningEffort !== undefined) {
      writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));
    }

    const optimistic: AgentInstanceSummary = {
      ...existing,
      ...(cleanName ? { displayName: cleanName } : {}),
      ...(patch.engineType !== undefined ? { engineType: patch.engineType } : {}),
      ...(cleanModelId ? { modelId: cleanModelId } : {}),
      ...(patch.isolationMode !== undefined ? { isolationMode: patch.isolationMode } : {})
    };

    this.setState((prev) => ({
      ...prev,
      agents: prev.agents.map((agent) => (agent.agentId === agentId ? optimistic : agent)),
      reasoningEffortByAgent: nextEffortMap
    }));

    if (this.state.connectionMode === 'live' && this.client) {
      const rpcParams: AgentUpdateConfigRpcParams = {
        agentId,
        ...(cleanName ? { displayName: cleanName } : {}),
        ...(patch.engineType !== undefined ? { engineType: patch.engineType } : {}),
        ...(cleanModelId ? { modelId: cleanModelId } : {}),
        ...(patch.isolationMode !== undefined ? { isolationMode: patch.isolationMode } : {}),
        ...(patch.reasoningEffort !== undefined ? { reasoningEffort: patch.reasoningEffort } : {})
      };
      const updated = await this.client.updateAgentConfig(rpcParams);
      this.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((agent) => (agent.agentId === agentId ? updated : agent))
      }));
    }
  }

  async deleteAgent(agentId: string): Promise<void> {
    const target = this.state.agents.find((agent) => agent.agentId === agentId);
    if (!target) {
      return;
    }

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.deleteAgent(agentId);
    }

    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...this.state.reasoningEffortByAgent
    };
    delete nextEffortMap[agentId];
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    this.setState((prev) => {
      const remainingAgents = prev.agents.filter((agent) => agent.agentId !== agentId);
      const preferredBucketProjectId =
        target.projectId === GENERAL_PROJECT_ID ? GENERAL_PROJECT_ID : prev.activeProjectId;
      const sameBucketAgents = remainingAgents.filter(
        (agent) => agent.projectId === preferredBucketProjectId
      );
      const nextAgent =
        prev.activeAgentId === agentId
          ? (sameBucketAgents[0] ?? remainingAgents[0])
          : remainingAgents.find((a) => a.agentId === prev.activeAgentId);
      const nextActiveAgentId = nextAgent?.agentId ?? '';
      const nextActiveProjectId =
        nextAgent?.projectId === GENERAL_PROJECT_ID
          ? ''
          : (nextAgent?.projectId ?? prev.activeProjectId);
      const latestTurn = [...prev.inspectorTurns]
        .filter((t) => t.agentId === nextActiveAgentId)
        .sort((a, b) => b.turn - a.turn)[0];

      return {
        ...prev,
        agents: remainingAgents,
        collabMembers: prev.collabMembers.filter((member) => member.agentId !== agentId),
        reasoningEffortByAgent: nextEffortMap,
        activeProjectId: nextActiveProjectId,
        activeAgentId: nextActiveAgentId,
        selectedInspectorTurnId: latestTurn?.id,
        statusBanner: `Deleted agent "${target.displayName}".`
      };
    });
  }

  async fetchProviderModels(
    provider: ProviderFamily,
    apiKey?: string,
    baseUrl?: string,
    providerId?: string
  ): Promise<ProviderFetchModelsRpcResult> {
    const cleanKey = apiKey?.trim() || undefined;
    const cleanBaseUrl = baseUrl?.trim() || undefined;
    const cleanProviderId = providerId?.trim().toLowerCase() || undefined;
    const accountId =
      cleanProviderId ?? inferProviderAccountId({ provider, baseUrl: cleanBaseUrl });

    let refreshedCredentials: ProviderCredentialStatus[] | undefined;
    let refreshedAccounts: ProviderCredentialStatus[] | undefined;
    let result: ProviderFetchModelsRpcResult;
    if (this.state.connectionMode === 'live' && this.client) {
      result = await this.client.fetchProviderModels({
        provider,
        ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
        ...(cleanKey ? { apiKey: cleanKey } : {}),
        ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
      });
      if (cleanKey && result.source === 'remote') {
        const credList = await this.client.listProviderCredentials().catch(() => undefined);
        refreshedCredentials = credList?.credentials;
        refreshedAccounts = credList?.accounts;
      }
    } else {
      result = {
        provider,
        providerId: accountId,
        models: createDemoFetchedModels(provider, accountId),
        source: 'catalog'
      };
    }

    const resolvedAccountId = result.providerId?.trim().toLowerCase() || accountId;
    const taggedFetchedModels: ProviderFetchedModelItem[] = result.models.map((item) => ({
      ...item,
      providerId:
        item.providerId?.trim().toLowerCase() ||
        resolvedAccountId ||
        inferProviderAccountId({
          provider: item.provider,
          dialect: item.dialect,
          baseUrl: cleanBaseUrl,
          modelId: item.id
        })
    }));
    const trustDomain = inferTrustDomainFromBaseUrl(cleanBaseUrl);

    this.setState((prev) => {
      const existingById = new Map(prev.configuredModels.map((item) => [item.modelId, item]));
      const mergedById = new Map(prev.configuredModels.map((item) => [item.modelId, item]));
      let nextModels = prev.models;

      for (const fetched of taggedFetchedModels) {
        const itemProviderId =
          fetched.providerId ??
          resolvedAccountId ??
          inferProviderAccountId({
            provider: fetched.provider,
            dialect: fetched.dialect,
            baseUrl: cleanBaseUrl,
            modelId: fetched.id
          });
        const existing = existingById.get(fetched.id);
        if (!existing) {
          const added: ProviderModelConfigItem = {
            modelId: fetched.id,
            displayName: fetched.displayName,
            provider: fetched.provider,
            providerId: itemProviderId,
            dialect: fetched.dialect,
            enabled: false,
            maxContextWindow: fetched.maxContextWindow,
            effectiveContextLimit: fetched.effectiveContextLimit,
            maxOutputTokens: fetched.maxOutputTokens,
            trustDomain,
            ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {}),
            ...(fetched.thinkingSupport !== undefined
              ? { thinkingSupport: fetched.thinkingSupport }
              : {}),
            ...(fetched.supportedReasoningEfforts !== undefined
              ? { supportedReasoningEfforts: [...fetched.supportedReasoningEfforts] }
              : {}),
            ...(fetched.defaultReasoningEffort !== undefined
              ? { defaultReasoningEffort: fetched.defaultReasoningEffort }
              : {})
          };
          mergedById.set(fetched.id, added);
          nextModels = syncModelProfileFromConfig(nextModels, added);
        } else {
          const existingAccountId = inferProviderAccountId({
            provider: existing.provider,
            providerId: existing.providerId,
            dialect: existing.dialect,
            baseUrl: existing.baseUrl,
            modelId: existing.modelId
          });
          if (existing.provider === fetched.provider && existingAccountId === itemProviderId) {
            // Backfill live server-published effort levels & context bounds onto already-saved models
            const nextThinkingSupport = fetched.thinkingSupport ?? existing.thinkingSupport;
            const nextSupportedEfforts =
              nextThinkingSupport === 'effort_levels'
                ? (fetched.supportedReasoningEfforts ?? existing.supportedReasoningEfforts)
                : undefined;
            const nextDefaultEffort =
              nextThinkingSupport === 'effort_levels'
                ? (fetched.defaultReasoningEffort ?? existing.defaultReasoningEffort)
                : undefined;
            const refreshed: ProviderModelConfigItem = {
              ...existing,
              providerId: existing.providerId ?? itemProviderId,
              displayName: fetched.displayName || existing.displayName,
              dialect: fetched.dialect,
              maxContextWindow: fetched.maxContextWindow,
              effectiveContextLimit: Math.min(existing.effectiveContextLimit, fetched.maxContextWindow),
              maxOutputTokens: fetched.maxOutputTokens,
              ...(existing.baseUrl
                ? { baseUrl: existing.baseUrl }
                : cleanBaseUrl
                  ? { baseUrl: cleanBaseUrl }
                  : {}),
              ...(nextThinkingSupport !== undefined ? { thinkingSupport: nextThinkingSupport } : {}),
              ...(nextSupportedEfforts !== undefined
                ? { supportedReasoningEfforts: [...nextSupportedEfforts] }
                : { supportedReasoningEfforts: undefined }),
              ...(nextDefaultEffort !== undefined
                ? { defaultReasoningEffort: nextDefaultEffort }
                : { defaultReasoningEffort: undefined })
            };
            mergedById.set(fetched.id, refreshed);
            nextModels = syncModelProfileFromConfig(nextModels, refreshed);
          }
        }
      }

      const nextProviderCredentials = refreshedCredentials ?? prev.providerCredentials;
      const nextProviderAccounts =
        refreshedAccounts && refreshedAccounts.length > 0
          ? refreshedAccounts
          : refreshedCredentials
            ? deriveAccountsFromFamilyCredentials(nextProviderCredentials)
            : prev.providerAccounts;

      return {
        ...prev,
        providerCredentials: nextProviderCredentials,
        providerAccounts: nextProviderAccounts,
        fetchedModelsByProvider: {
          ...prev.fetchedModelsByProvider,
          [provider]: taggedFetchedModels
        },
        fetchedModelsByAccount: {
          ...prev.fetchedModelsByAccount,
          [resolvedAccountId]: taggedFetchedModels
        },
        configuredModels: Array.from(mergedById.values()),
        models: nextModels
      };
    });

    return {
      ...result,
      providerId: resolvedAccountId,
      models: taggedFetchedModels
    };
  }

  async updateModelConfig(params: ModelUpdateConfigRpcParams): Promise<void> {
    let saved: ProviderModelConfigItem;

    if (this.state.connectionMode === 'live' && this.client) {
      const rpcSaved = await this.client.updateModelConfig(params);
      const resolvedProviderId = inferProviderAccountId({
        provider: rpcSaved.provider,
        providerId: rpcSaved.providerId ?? params.providerId,
        dialect: rpcSaved.dialect,
        baseUrl: rpcSaved.baseUrl,
        modelId: rpcSaved.modelId
      });
      saved = { ...rpcSaved, providerId: resolvedProviderId };
    } else {
      const existing = this.state.configuredModels.find((m) => m.modelId === params.modelId);
      const profileFallback = this.state.models.find((m) => m.id === params.modelId);
      const normalizedParamAccount = params.providerId?.trim().toLowerCase();
      const fetchedFallback =
        (normalizedParamAccount
          ? this.state.fetchedModelsByAccount[normalizedParamAccount]?.find(
              (item) => item.id === params.modelId
            )
          : undefined) ??
        Object.values(this.state.fetchedModelsByAccount)
          .flat()
          .find((item) => item.id === params.modelId) ??
        Object.values(this.state.fetchedModelsByProvider)
          .flatMap((list) => list ?? [])
          .find((item) => item.id === params.modelId);

      const provider =
        params.provider ??
        existing?.provider ??
        fetchedFallback?.provider ??
        profileFallback?.provider ??
        'openai-compat';
      const maxContextWindow = Math.max(
        4_096,
        Math.round(
          params.maxContextWindow ??
            existing?.maxContextWindow ??
            fetchedFallback?.maxContextWindow ??
            profileFallback?.maxContextWindow ??
            128_000
        )
      );
      const maxOutputTokens = Math.max(
        1_024,
        Math.round(
          params.maxOutputTokens ??
            existing?.maxOutputTokens ??
            fetchedFallback?.maxOutputTokens ??
            profileFallback?.maxOutputTokens ??
            16_384
        )
      );
      const rawEffective =
        params.effectiveContextLimit ??
        existing?.effectiveContextLimit ??
        fetchedFallback?.effectiveContextLimit ??
        profileFallback?.effectiveContextLimit ??
        Math.min(maxContextWindow, 128_000);
      const effectiveContextLimit = clampSweetSpot(
        rawEffective,
        maxContextWindow,
        maxOutputTokens
      );

      const resolvedBaseUrl =
        params.baseUrl !== undefined
          ? params.baseUrl.trim() || undefined
          : existing?.baseUrl ?? profileFallback?.baseUrl;

      const resolvedDialect =
        params.dialect ??
        existing?.dialect ??
        fetchedFallback?.dialect ??
        profileFallback?.dialect ??
        defaultDialectForProvider(provider);

      const resolvedProviderId = inferProviderAccountId({
        provider,
        providerId:
          params.providerId ??
          existing?.providerId ??
          fetchedFallback?.providerId ??
          profileFallback?.providerId,
        dialect: resolvedDialect,
        baseUrl: resolvedBaseUrl,
        modelId: params.modelId
      });

      const resolvedThinkingSupport =
        params.thinkingSupport ??
        existing?.thinkingSupport ??
        fetchedFallback?.thinkingSupport ??
        profileFallback?.capabilities.thinkingSupport;
      const resolvedSupportedEfforts =
        resolvedThinkingSupport === 'effort_levels'
          ? params.supportedReasoningEfforts && params.supportedReasoningEfforts.length > 0
            ? [...params.supportedReasoningEfforts]
            : existing?.supportedReasoningEfforts && existing.supportedReasoningEfforts.length > 0
              ? [...existing.supportedReasoningEfforts]
              : fetchedFallback?.supportedReasoningEfforts &&
                  fetchedFallback.supportedReasoningEfforts.length > 0
                ? [...fetchedFallback.supportedReasoningEfforts]
                : profileFallback?.capabilities.supportedReasoningEfforts &&
                    profileFallback.capabilities.supportedReasoningEfforts.length > 0
                  ? [...profileFallback.capabilities.supportedReasoningEfforts]
                  : [...DEFAULT_REASONING_EFFORTS]
          : undefined;

      const resolvedDefaultEffort =
        resolvedThinkingSupport === 'effort_levels'
          ? (params.defaultReasoningEffort ??
            existing?.defaultReasoningEffort ??
            fetchedFallback?.defaultReasoningEffort ??
            profileFallback?.capabilities.defaultReasoningEffort)
          : undefined;

      saved = {
        modelId: params.modelId,
        displayName:
          params.displayName?.trim() ||
          existing?.displayName ||
          fetchedFallback?.displayName ||
          profileFallback?.displayName ||
          params.modelId,
        provider,
        providerId: resolvedProviderId,
        dialect: resolvedDialect,
        enabled: params.enabled ?? existing?.enabled ?? false,
        maxContextWindow,
        effectiveContextLimit,
        maxOutputTokens,
        trustDomain:
          params.trustDomain ??
          existing?.trustDomain ??
          profileFallback?.trustDomain ??
          inferTrustDomainFromBaseUrl(resolvedBaseUrl),
        ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
        ...(resolvedThinkingSupport !== undefined ? { thinkingSupport: resolvedThinkingSupport } : {}),
        ...(resolvedSupportedEfforts !== undefined
          ? { supportedReasoningEfforts: resolvedSupportedEfforts }
          : {}),
        ...(resolvedDefaultEffort !== undefined
          ? { defaultReasoningEffort: resolvedDefaultEffort }
          : {})
      };
    }

    this.setState((prev) => {
      const exists = prev.configuredModels.some((item) => item.modelId === saved.modelId);
      const nextConfigured = exists
        ? prev.configuredModels.map((item) => (item.modelId === saved.modelId ? saved : item))
        : [...prev.configuredModels, saved];
      const nextModels = syncModelProfileFromConfig(prev.models, saved);

      return {
        ...prev,
        configuredModels: nextConfigured,
        models: nextModels
      };
    });
  }

  async configureBridge(params: BridgeConfigureRpcParams): Promise<BridgeStatusSummary> {
    let updated: BridgeStatusSummary;

    if (this.state.connectionMode === 'live' && this.client) {
      updated = await this.client.configureBridge(params);
    } else {
      const prev = this.state.bridgeStatuses.find((b) => b.engineType === params.engineType);
      const model =
        params.model?.trim() ||
        prev?.model ||
        (params.engineType === 'bridge:codex' ? 'gpt-6.3-astra' : 'gpt-4.1');
      const reasoningEffort =
        normalizeReasoningEffort(params.reasoningEffort) ??
        normalizeReasoningEffort(prev?.reasoningEffort) ??
        'default';
      const fallbackModelId = params.fallbackModelId ?? prev?.fallbackModelId;
      const binaryOrEndpoint =
        params.binaryPath?.trim() ||
        params.endpointUrl?.trim() ||
        prev?.binaryOrEndpoint ||
        (params.engineType === 'bridge:codex'
          ? '/opt/homebrew/bin/codex'
          : 'http://127.0.0.1:4096');

      if (!params.enabled) {
        updated = {
          engineType: params.engineType,
          enabled: false,
          available: false,
          model,
          reasoningEffort,
          ...(fallbackModelId ? { fallbackModelId } : {}),
          quotaExhausted: false,
          detail: 'Disabled by user (strict opt-in).'
        };
      } else {
        const probeNow = params.probeNow !== false;
        updated = {
          engineType: params.engineType,
          enabled: true,
          available: probeNow,
          binaryOrEndpoint,
          model,
          reasoningEffort,
          ...(fallbackModelId ? { fallbackModelId } : {}),
          quotaExhausted: false,
          detail: probeNow
            ? `Opt-in ${params.engineType} enabled and verified.`
            : `Opt-in ${params.engineType} enabled (probe skipped).`
        };
      }
    }

    this.setState((prev) => {
      const exists = prev.bridgeStatuses.some((b) => b.engineType === updated.engineType);
      const nextBridges = exists
        ? prev.bridgeStatuses.map((b) => (b.engineType === updated.engineType ? updated : b))
        : [...prev.bridgeStatuses, updated];
      return {
        ...prev,
        bridgeStatuses: nextBridges,
        statusBanner: updated.enabled
          ? `Enabled ${updated.engineType} (${updated.available ? 'available' : 'unavailable'}).`
          : `Disabled ${updated.engineType}.`
      };
    });

    return updated;
  }

  async setProviderCredential(
    provider: ProviderFamily,
    apiKey: string,
    baseUrl?: string,
    providerId?: string
  ): Promise<void> {
    const cleanKey = apiKey.trim();
    const cleanBaseUrl = baseUrl?.trim() || undefined;
    const cleanProviderId = providerId?.trim().toLowerCase() || undefined;
    if (!cleanKey) {
      throw new Error('API key must be non-empty.');
    }
    const accountId =
      cleanProviderId ?? inferProviderAccountId({ provider, baseUrl: cleanBaseUrl });

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.setProviderCredential({
        provider,
        ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
        apiKey: cleanKey,
        ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
      });
      await this.refreshRuntimeSettings();
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Saved ${accountId} API credential to local 0o600 vault.`
      }));
      return;
    }

    const maskedHint = maskApiKey(cleanKey);
    const updatedFamilyStatus: ProviderCredentialStatus = {
      provider,
      configured: true,
      source: 'vault',
      maskedHint,
      ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
    };
    const updatedAccountStatus: ProviderCredentialStatus = {
      ...updatedFamilyStatus,
      providerId: accountId
    };

    this.setState((prev) => {
      const shouldUpdateFamily = provider !== 'openai-compat' || !cleanProviderId;
      const nextCreds = shouldUpdateFamily
        ? prev.providerCredentials.some((c) => c.provider === provider)
          ? prev.providerCredentials.map((c) => (c.provider === provider ? updatedFamilyStatus : c))
          : [...prev.providerCredentials, updatedFamilyStatus]
        : prev.providerCredentials;

      const accountExists = prev.providerAccounts.some((a) => a.providerId === accountId);
      const nextAccounts = accountExists
        ? prev.providerAccounts.map((a) =>
            a.providerId === accountId ? updatedAccountStatus : a
          )
        : [...prev.providerAccounts, updatedAccountStatus];

      return {
        ...prev,
        providerCredentials: nextCreds,
        providerAccounts: nextAccounts,
        statusBanner: `Updated ${accountId} credential (${maskedHint}) in demo state.`
      };
    });
  }

  async clearProviderCredential(provider: ProviderFamily, providerId?: string): Promise<void> {
    const cleanProviderId = providerId?.trim().toLowerCase() || undefined;

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.clearProviderCredential({
        provider,
        ...(cleanProviderId ? { providerId: cleanProviderId } : {})
      });
      await this.refreshRuntimeSettings();
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Cleared ${cleanProviderId ?? provider} credential from local vault.`
      }));
      return;
    }

    this.setState((prev) => {
      const legacyFamilyCred = prev.providerCredentials.find((c) => c.provider === provider);
      const inferredLegacyAccount =
        legacyFamilyCred?.configured
          ? inferProviderAccountId({
              provider: legacyFamilyCred.provider,
              providerId: legacyFamilyCred.providerId,
              baseUrl: legacyFamilyCred.baseUrl
            })
          : undefined;

      const targetAccountId =
        cleanProviderId ??
        (provider !== 'openai-compat' ? provider : inferredLegacyAccount);

      const shouldClearFamily =
        !cleanProviderId ||
        provider !== 'openai-compat' ||
        inferredLegacyAccount === cleanProviderId;

      const nextCreds = shouldClearFamily
        ? prev.providerCredentials.map((c) =>
            c.provider === provider ? { provider, configured: false, source: 'none' as const } : c
          )
        : prev.providerCredentials;

      const nextAccounts = targetAccountId
        ? prev.providerAccounts.map((a) =>
            a.providerId === targetAccountId
              ? { provider, providerId: targetAccountId, configured: false, source: 'none' as const }
              : a
          )
        : prev.providerAccounts;

      return {
        ...prev,
        providerCredentials: nextCreds,
        providerAccounts: nextAccounts,
        statusBanner: `Cleared ${cleanProviderId ?? provider} credential in demo state.`
      };
    });
  }

  async refreshRuntimeSettings(): Promise<void> {
    if (this.state.connectionMode !== 'live' || !this.client) {
      return;
    }
    const client = this.client;
    const [credRes, bridgeRes, modelRes, configuredRes] = await Promise.all([
      client.listProviderCredentials().catch(() => undefined),
      client.listBridgeStatus().catch(() => undefined),
      client.listModelProfiles().catch(() => undefined),
      client.listConfiguredModels().catch(() => undefined)
    ]);

    this.setState((prev) => {
      const providerCredentials = credRes?.credentials ?? prev.providerCredentials;
      const providerAccounts = credRes
        ? credRes.accounts && credRes.accounts.length > 0
          ? credRes.accounts
          : deriveAccountsFromFamilyCredentials(providerCredentials)
        : prev.providerAccounts;
      return {
        ...prev,
        providerCredentials,
        providerAccounts,
        bridgeStatuses:
          bridgeRes && bridgeRes.bridges.length > 0 ? bridgeRes.bridges : prev.bridgeStatuses,
        models: modelRes && modelRes.models.length > 0 ? modelRes.models : prev.models,
        configuredModels: configuredRes?.models ?? prev.configuredModels
      };
    });
  }

  applyEnvelope(envelope: EventEnvelope): void {
    this.ingestEnvelope(envelope);
  }

  ingestEnvelope(envelope: EventEnvelope): void {
    this.setState((prev) => ({
      ...prev,
      lastSeenSeqByProject: {
        ...prev.lastSeenSeqByProject,
        [envelope.projectId]: Math.max(
          prev.lastSeenSeqByProject[envelope.projectId] ?? 0,
          envelope.seq
        )
      }
    }));

    if (this.batcher.pushEnvelope(envelope)) {
      return;
    }

    const { payload } = envelope;

    switch (payload.type) {
      case 'run.started': {
        this.setState((prev) => ({
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId ? { ...a, lifecycleState: 'WORKING' } : a
          ),
          agentActivityById: {
            ...prev.agentActivityById,
            [envelope.agentId]: prev.agentActivityById[envelope.agentId] ?? {
              phase: 'connecting',
              startedAt: envelope.timestamp
            }
          }
        }));
        break;
      }
      case 'run.paused': {
        this.setState((prev) => ({
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId
              ? {
                  ...a,
                  lifecycleState:
                    payload.reason === 'approval_pending' ? 'AWAITING_APPROVAL' : 'PAUSED'
                }
              : a
          ),
          agentActivityById: omitRecordKey(prev.agentActivityById, envelope.agentId)
        }));
        break;
      }
      case 'run.finished': {
        this.batcher.flushNow();
        this.setState((prev) => {
          const updatedMessages = prev.messages.map((m) =>
            m.agentId === envelope.agentId && m.streaming ? { ...m, streaming: false } : m
          );
          const agentMsgs = updatedMessages.filter(
            (m) => m.projectId === envelope.projectId && m.agentId === envelope.agentId
          );
          const lastMsg = agentMsgs[agentMsgs.length - 1];
          const currentTurn = lastMsg?.turn ?? 1;

          let nextMessages = updatedMessages;
          let nextBanner = prev.statusBanner;

          if (payload.status === 'failed') {
            const detail =
              payload.error?.trim() || 'Model request failed with an unknown error.';
            const errId = `run-err-${envelope.runId}-${envelope.seq}`;
            if (!updatedMessages.some((m) => m.id === errId)) {
              nextMessages = [
                ...updatedMessages,
                {
                  id: errId,
                  projectId: envelope.projectId,
                  agentId: envelope.agentId,
                  role: 'system',
                  kind: 'error',
                  turn: currentTurn,
                  text: detail,
                  errorDetail: detail,
                  isCredentialError: isCredentialFailureMessage(detail),
                  createdAt: envelope.timestamp
                }
              ];
            }
            nextBanner = detail;
          } else if (payload.status === 'aborted') {
            const hasAssistantOutput =
              lastMsg?.role === 'assistant' &&
              (lastMsg.text.trim().length > 0 || Boolean(lastMsg.thinking?.trim()));
            const abortId = `run-abort-${envelope.runId}-${envelope.seq}`;
            if (!hasAssistantOutput && !updatedMessages.some((m) => m.id === abortId)) {
              nextMessages = [
                ...updatedMessages,
                {
                  id: abortId,
                  projectId: envelope.projectId,
                  agentId: envelope.agentId,
                  role: 'system',
                  kind: 'aborted',
                  turn: currentTurn,
                  text: 'Generation stopped.',
                  createdAt: envelope.timestamp
                }
              ];
            }
          }

          return {
            ...prev,
            agents: prev.agents.map((a) =>
              a.agentId === envelope.agentId ? { ...a, lifecycleState: 'WAITING' } : a
            ),
            agentActivityById: omitRecordKey(prev.agentActivityById, envelope.agentId),
            messages: nextMessages,
            statusBanner: nextBanner
          };
        });
        break;
      }
      case 'turn.llm_request': {
        const agent = this.state.agents.find((a) => a.agentId === envelope.agentId);
        const model = this.state.models.find((m) => m.id === (payload.modelId ?? agent?.modelId));
        const effectiveContextLimit =
          payload.effectiveContextLimit ?? model?.effectiveContextLimit ?? 180_000;
        const triggerThreshold =
          payload.triggerThreshold ??
          (model ? computeTriggerThreshold(model) : Math.max(1, effectiveContextLimit - 16_384));

        const telemetry: InspectorTurnTelemetry = {
          id: `${envelope.runId}-turn-${payload.turn}`,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          turn: payload.turn,
          modelId: payload.modelId ?? agent?.modelId ?? 'unknown',
          estimatedInputTokens: payload.estimatedInputTokens,
          calibrationFactor: payload.calibrationFactor,
          effectiveContextLimit,
          triggerThreshold,
          cacheBreakpoints: payload.cacheBreakpoints,
          requestSnapshot: payload.requestSnapshot,
          timestamp: envelope.timestamp
        };

        this.setState((prev) => ({
          ...prev,
          inspectorTurns: [...prev.inspectorTurns, telemetry],
          selectedInspectorTurnId:
            prev.activeAgentId === envelope.agentId ? telemetry.id : prev.selectedInspectorTurnId
        }));
        break;
      }
      case 'turn.llm_response': {
        this.setState((prev) => {
          const turns = [...prev.inspectorTurns];
          for (let i = turns.length - 1; i >= 0; i -= 1) {
            const candidate = turns[i];
            if (
              candidate &&
              candidate.agentId === envelope.agentId &&
              candidate.turn === payload.turn
            ) {
              turns[i] = {
                ...candidate,
                usage: payload.usage,
                stopReason: payload.stopReason,
                ttftMs: payload.ttftMs,
                totalLatencyMs: payload.totalLatencyMs
              };
              break;
            }
          }
          return { ...prev, inspectorTurns: turns };
        });
        break;
      }
      case 'tool.approval_required': {
        const approval: PendingToolApproval = {
          callId: payload.callId,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          runId: envelope.runId,
          toolName: payload.toolName,
          args: payload.args,
          requestedAt: envelope.timestamp,
          status: 'pending'
        };
        this.setState((prev) => ({
          ...prev,
          approvals: [
            ...prev.approvals.filter((a) => a.callId !== payload.callId),
            approval
          ]
        }));
        break;
      }
      case 'tool.started': {
        this.setState((prev) => ({
          ...prev,
          agentActivityById: {
            ...prev.agentActivityById,
            [envelope.agentId]: {
              phase: 'tool',
              toolName: payload.toolName,
              startedAt: prev.agentActivityById[envelope.agentId]?.startedAt ?? envelope.timestamp
            }
          }
        }));
        break;
      }
      case 'tool.finished': {
        this.setState((prev) => ({
          ...prev,
          agentActivityById: {
            ...prev.agentActivityById,
            [envelope.agentId]: {
              phase: 'connecting',
              startedAt: prev.agentActivityById[envelope.agentId]?.startedAt ?? envelope.timestamp
            }
          }
        }));
        if (payload.diffPreview && payload.filePath) {
          const agent = this.state.agents.find((a) => a.agentId === envelope.agentId);
          const lines = payload.diffPreview.split('\n');
          const additions = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
          const deletions = lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length;
          const diffCard: MultiAgentDiffCard = {
            id: `diff-${payload.callId}`,
            projectId: envelope.projectId,
            agentId: envelope.agentId,
            agentLabel: agent?.displayName ?? envelope.agentId,
            branchName: agent?.worktreeBranch,
            filePath: payload.filePath,
            toolName: payload.toolName,
            summary: payload.outputPreview.slice(0, 140),
            diffPreview: payload.diffPreview,
            additions,
            deletions,
            timestamp: envelope.timestamp
          };
          this.setState((prev) => ({
            ...prev,
            diffs: [diffCard, ...prev.diffs]
          }));
        }
        break;
      }
      case 'context.compacted': {
        const record: InspectorCompactionRecord = {
          id: `cmp-${envelope.runId}-${envelope.seq}`,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          beforeTokens: payload.beforeTokens,
          afterTokens: payload.afterTokens,
          previousStateCard: payload.previousStateCard,
          stateCard: payload.stateCard,
          timestamp: envelope.timestamp
        };
        this.setState((prev) => ({
          ...prev,
          compactions: [record, ...prev.compactions]
        }));
        break;
      }
      case 'collab.board_posted': {
        this.setState((prev) => ({
          ...prev,
          boardMessages: [
            ...prev.boardMessages.filter((m) => m.msgSeq !== payload.message.msgSeq),
            payload.message
          ].sort((a, b) => a.msgSeq - b.msgSeq)
        }));
        break;
      }
      case 'collab.task_updated': {
        this.setState((prev) => ({
          ...prev,
          tasks: [
            ...prev.tasks.filter((t) => t.taskId !== payload.task.taskId),
            payload.task
          ]
        }));
        break;
      }
      case 'bridge.fallback': {
        const agentMessages = this.state.messages.filter(
          (m) => m.projectId === envelope.projectId && m.agentId === envelope.agentId
        );
        const currentTurn = agentMessages[agentMessages.length - 1]?.turn ?? 1;
        const noticeMsg: ChatTurnMessage = {
          id: `fallback-${envelope.runId}-${envelope.seq}`,
          projectId: envelope.projectId,
          agentId: envelope.agentId,
          role: 'system',
          kind: 'bridge_fallback',
          turn: currentTurn,
          text: `Automatic fallback from ${payload.fromEngine} to native model ${payload.toModelId} (${payload.reason}): ${payload.detail}`,
          fallbackNotice: {
            fromEngine: payload.fromEngine,
            toModelId: payload.toModelId,
            reason: payload.reason,
            detail: payload.detail
          },
          createdAt: envelope.timestamp
        };

        this.setState((prev) => ({
          ...prev,
          messages: [...prev.messages, noticeMsg],
          bridgeStatuses: prev.bridgeStatuses.map((b) =>
            b.engineType === payload.fromEngine
              ? {
                  ...b,
                  quotaExhausted:
                    payload.reason === 'quota_exhausted' ? true : b.quotaExhausted,
                  detail: payload.detail
                }
              : b
          ),
          statusBanner: `Bridge fallback (${payload.fromEngine} → ${payload.toModelId}, ${payload.reason}): ${payload.detail}`
        }));
        break;
      }
      default:
        break;
    }
  }

  dispose(): void {
    this.activeSubscription?.close();
    this.activeSubscription = undefined;
    this.activeStreamProjectId = undefined;
    this.batcher.dispose();
    for (const timer of this.demoStreamTimers) {
      clearTimeout(timer);
    }
    this.demoStreamTimers.clear();
  }

  private applyStreamBatches(batches: StreamDeltaBatchFlush[]): void {
    if (batches.length === 0) {
      return;
    }

    this.setState((prev) => {
      const nextMessages = [...prev.messages];
      const nextActivity = { ...prev.agentActivityById };

      for (const batch of batches) {
        nextActivity[batch.agentId] = {
          phase: batch.channel === 'thinking' ? 'thinking' : 'responding',
          startedAt: nextActivity[batch.agentId]?.startedAt ?? Date.now()
        };
        const idx = nextMessages.findIndex(
          (m) =>
            m.role === 'assistant' &&
            m.projectId === batch.projectId &&
            m.agentId === batch.agentId &&
            m.turn === batch.turn
        );

        if (idx === -1) {
          nextMessages.push({
            id: `stream-${batch.agentId}-${batch.turn}`,
            projectId: batch.projectId,
            agentId: batch.agentId,
            role: 'assistant',
            turn: batch.turn,
            thinking: batch.channel === 'thinking' ? batch.delta : undefined,
            text: batch.channel === 'text' ? batch.delta : '',
            streaming: true,
            createdAt: Date.now()
          });
        } else {
          const current = nextMessages[idx];
          if (!current) {
            continue;
          }
          nextMessages[idx] = {
            ...current,
            thinking:
              batch.channel === 'thinking'
                ? `${current.thinking ?? ''}${batch.delta}`
                : current.thinking,
            text: batch.channel === 'text' ? `${current.text}${batch.delta}` : current.text,
            streaming: true
          };
        }
      }

      return { ...prev, messages: nextMessages, agentActivityById: nextActivity };
    });
  }

  private simulateDemoStreamingTurn(
    projectId: string,
    agentId: string,
    turn: number,
    prompt: string
  ): void {
    const agent = this.state.agents.find((a) => a.agentId === agentId);
    const model = this.state.models.find((m) => m.id === agent?.modelId) ?? this.state.models[0];
    const effectiveLimit = model?.effectiveContextLimit ?? 180_000;
    const triggerThreshold = model ? computeTriggerThreshold(model) : 163_616;
    const priorTurn = [...this.state.inspectorTurns]
      .filter((t) => t.agentId === agentId)
      .sort((a, b) => b.turn - a.turn)[0];
    const estimatedInputTokens = Math.min(
      Math.round(triggerThreshold * 0.94),
      (priorTurn?.estimatedInputTokens ?? 42_000) + Math.max(1_240, prompt.length * 14)
    );

    const turnId = `demo-turn-${agentId}-${turn}-${Date.now()}`;
    const newTelemetry: InspectorTurnTelemetry = {
      id: turnId,
      projectId,
      agentId,
      turn,
      modelId: model?.id ?? 'claude-sonnet-4-5',
      estimatedInputTokens,
      calibrationFactor: 1.028,
      effectiveContextLimit: effectiveLimit,
      triggerThreshold,
      cacheBreakpoints: [0, 1, 2],
      timestamp: Date.now(),
      requestSnapshot: {
        url: `${model?.baseUrl ?? 'https://api.anthropic.com/v1'}/messages`,
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer [REDACTED]'
        },
        body: {
          model: model?.id ?? 'claude-sonnet-4-5',
          stream: true,
          cache_breakpoints: [0, 1, 2],
          user_prompt_preview: prompt.slice(0, 120)
        }
      }
    };

    this.setState((prev) => ({
      ...prev,
      inspectorTurns: [...prev.inspectorTurns, newTelemetry],
      selectedInspectorTurnId: turnId
    }));

    const thinkingChunks = [
      'Checking Tier-0 anchors and active KB temporal filter (status=active)... ',
      'Segment 1-3 prefix cache aligned; estimating token headroom under sweet-spot budget.'
    ];
    const citationRef =
      projectId === 'proj-telemetry-sdk'
        ? '[[cite:doc-tel-spec-v1#L18-L32]]'
        : '[[cite:doc-sec-v3#L42-L58]]';

    const replyChunks = [
      'Acknowledged — running inside isolated project scope `',
      projectId,
      '` with 60fps rAF stream batching.\n\n',
      'Per the active governing specification ',
      citationRef,
      ', every state mutation stays strictly bounded by the configured sweet-spot trigger (',
      `${triggerThreshold.toLocaleString()} tokens`,
      ') while preserving prefix-cache byte alignment across turns.'
    ];

    let delay = 40;
    for (const chunk of thinkingChunks) {
      const timer = setTimeout(() => {
        this.demoStreamTimers.delete(timer);
        this.batcher.push({ projectId, agentId, turn, channel: 'thinking', delta: chunk });
      }, delay);
      this.demoStreamTimers.add(timer);
      delay += 55;
    }

    for (const chunk of replyChunks) {
      const timer = setTimeout(() => {
        this.demoStreamTimers.delete(timer);
        this.batcher.push({ projectId, agentId, turn, channel: 'text', delta: chunk });
      }, delay);
      this.demoStreamTimers.add(timer);
      delay += 45;
    }

    const doneTimer = setTimeout(() => {
      this.demoStreamTimers.delete(doneTimer);
      this.batcher.flushNow();
      const cacheReadTokens = Math.round(estimatedInputTokens * 0.875);
      this.setState((prev) => ({
        ...prev,
        agents: prev.agents.map((a) =>
          a.agentId === agentId ? { ...a, lifecycleState: 'WAITING' } : a
        ),
        agentActivityById: omitRecordKey(prev.agentActivityById, agentId),
        messages: prev.messages.map((m) =>
          m.agentId === agentId && m.turn === turn && m.role === 'assistant'
            ? { ...m, streaming: false }
            : m
        ),
        inspectorTurns: prev.inspectorTurns.map((t) =>
          t.id === turnId
            ? {
                ...t,
                usage: {
                  inputTokens: estimatedInputTokens,
                  cacheReadTokens,
                  cacheWriteTokens: 1_920,
                  outputTokens: 312,
                  reasoningTokens: 118
                },
                stopReason: 'end_turn',
                ttftMs: 340,
                totalLatencyMs: 1_180
              }
            : t
        )
      }));
    }, delay + 50);
    this.demoStreamTimers.add(doneTimer);
  }

  private async refreshLiveProject(projectId: string): Promise<void> {
    const client = this.client;
    if (!client) {
      return;
    }
    try {
      const [agents, collabGroups, kbCollections] = await Promise.all([
        client.listAgents(projectId),
        client.listCollabGroups(projectId),
        client.listKbCollections({ projectId }).catch(() => [])
      ]);
      const [members, tasks, boardMessages, docs] = await Promise.all([
        Promise.all(collabGroups.map((g) => client.listCollabMembers(g.groupId).catch(() => []))),
        Promise.all(collabGroups.map((g) => client.listGroupTasks(g.groupId).catch(() => []))),
        Promise.all(
          collabGroups.map((g) =>
            client.listBoardMessages({ groupId: g.groupId, limit: 100 }).catch(() => [])
          )
        ),
        Promise.all(kbCollections.map((c) => client.listKbDocuments({ collectionId: c.collectionId }).catch(() => [])))
      ]);

      this.setState((prev) => {
        const preservedOtherAgents = prev.agents.filter((a) => a.projectId !== projectId);
        const mergedAgents = [...preservedOtherAgents, ...agents];
        return {
          ...prev,
          agents: mergedAgents,
          collabGroups,
          collabMembers: members.flat(),
          tasks: tasks.flat(),
          boardMessages: boardMessages.flat(),
          kbCollections,
          kbDocuments: docs.flat(),
          activeAgentId:
            prev.activeProjectId === projectId
              ? (agents.find((a) => a.agentId === prev.activeAgentId)?.agentId ??
                agents[0]?.agentId ??
                '')
              : prev.activeAgentId
        };
      });
    } catch (err) {
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Failed to sync project ${projectId}: ${err instanceof Error ? err.message : String(err)}`
      }));
    }
  }

  private connectProjectStream(projectId: string): void {
    if (!this.client) {
      return;
    }
    if (this.activeStreamProjectId === projectId && this.activeSubscription) {
      return;
    }
    this.activeSubscription?.close();
    this.activeStreamProjectId = projectId;

    const lastSeenSeq = this.state.lastSeenSeqByProject[projectId] ?? 0;
    this.activeSubscription = this.client.subscribeEvents({
      projectId,
      lastSeenSeq,
      onEnvelope: (envelope) => this.ingestEnvelope(envelope),
      onStatusChange: (streamStatus) => {
        this.setState((prev) => ({ ...prev, streamStatus }));
      },
      onError: (err) => {
        this.setState((prev) => ({
          ...prev,
          statusBanner: `Daemon event stream warning: ${err.message}`
        }));
      }
    });
  }

  private getDefaultChatTitle(): string {
    if (this.state.localePreference === 'zh-CN') {
      return '新对话';
    }
    if (this.state.localePreference === 'en') {
      return 'New Chat';
    }
    if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
      if (navigator.language.toLowerCase().startsWith('zh')) {
        return '新对话';
      }
    }
    return 'New Chat';
  }

  private resolveDefaultAgentSpec(): { engineType: AgentEngineType; modelId: string } {
    // Strictly opt-in: NEVER pick an external bridge unless the user explicitly enabled it.
    const codexBridge = this.state.bridgeStatuses.find(
      (bridge) =>
        bridge.engineType === 'bridge:codex' &&
        bridge.enabled &&
        bridge.available &&
        !bridge.quotaExhausted
    );
    if (codexBridge) {
      return {
        engineType: 'bridge:codex',
        modelId: codexBridge.model?.trim() || 'gpt-6.3-astra'
      };
    }

    const enabledModel = this.state.configuredModels.find((model) => model.enabled);
    if (enabledModel) {
      return {
        engineType: 'native',
        modelId: enabledModel.modelId
      };
    }

    const configuredAccountIds = new Set(
      this.state.providerAccounts
        .filter((acct) => acct.configured && acct.providerId)
        .map((acct) => acct.providerId as string)
    );
    const configuredAccountModel = this.state.models.find((model) =>
      configuredAccountIds.has(
        inferProviderAccountId({
          provider: model.provider,
          providerId: model.providerId,
          dialect: model.dialect,
          baseUrl: model.baseUrl,
          modelId: model.id
        })
      )
    );
    if (configuredAccountModel) {
      return {
        engineType: 'native',
        modelId: configuredAccountModel.id
      };
    }

    const configuredProviders = new Set(
      this.state.providerCredentials
        .filter((cred) => cred.configured)
        .map((cred) => cred.provider)
    );
    const configuredNativeModel = this.state.models.find((model) =>
      configuredProviders.has(model.provider)
    );
    if (configuredNativeModel) {
      return {
        engineType: 'native',
        modelId: configuredNativeModel.id
      };
    }

    const fallbackModel =
      this.state.models.find((model) => model.id === 'gpt-4.1') ?? this.state.models[0];
    return {
      engineType: 'native',
      modelId: fallbackModel?.id ?? 'gpt-4.1'
    };
  }

  private setState(updater: (prev: WorkbenchState) => WorkbenchState): void {
    this.state = updater(this.state);
    for (const listener of this.listeners) {
      listener();
    }
  }
}
