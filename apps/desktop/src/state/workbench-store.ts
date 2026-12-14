import {
  computeOutputReserve,
  computeTriggerThreshold,
  type AgentEngineType,
  type AgentInstanceSummary,
  type AgentUpdateConfigRpcParams,
  type EventEnvelope,
  type ProjectWorkspace,
  type ProviderCredentialStatus,
  type ProviderFamily,
  type ReasoningEffortLevel,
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

export type ThemePreference = 'system' | 'dark' | 'light';
export type LocalePreference = 'system' | 'zh-CN' | 'en';
export type SendShortcutPreference = 'enter' | 'mod-enter';
export type ActiveMainView = 'chat' | 'collab' | 'knowledge';

export interface ActiveCitationModal {
  docId: string;
  startLine: number;
  endLine: number;
}

export interface WorkbenchState extends WorkbenchDataset {
  connectionMode: 'connecting' | 'live' | 'demo';
  connectionNote: string;
  daemonInfo?: DaemonConnectionInfo;
  streamStatus: EventStreamStatus;
  lastSeenSeqByProject: Record<string, number>;
  activeProjectId: string;
  activeAgentId: string;
  activeMainView: ActiveMainView;
  activeTab: WorkbenchTabId;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  sendShortcut: SendShortcutPreference;
  reasoningEffortByAgent: Record<string, ReasoningEffortLevel>;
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
const VALID_REASONING_EFFORTS: ReadonlySet<string> = new Set<ReasoningEffortLevel>([
  'auto',
  'low',
  'medium',
  'high',
  'max'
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
      if (typeof level === 'string' && VALID_REASONING_EFFORTS.has(level)) {
        result[agentId] = level as ReasoningEffortLevel;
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

export interface CreateWorkbenchAgentInput {
  displayName: string;
  engineType: AgentEngineType;
  modelId: string;
  projectId?: string;
  isolationMode?: WorkspaceIsolationMode;
}

export interface CreateNewChatOptions {
  displayName?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  reasoningEffort?: ReasoningEffortLevel;
  isolationMode?: WorkspaceIsolationMode;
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
  private readonly batcher: StreamDeltaBatcher;
  private demoStreamTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(initialDataset: WorkbenchDataset = createDemoWorkbenchSnapshot()) {
    const firstProject = initialDataset.projects[0];
    const firstAgent =
      initialDataset.agents.find((a) => a.projectId === firstProject?.projectId) ??
      initialDataset.agents[0];
    const latestTurn = [...initialDataset.inspectorTurns]
      .filter((t) => t.agentId === firstAgent?.agentId)
      .sort((a, b) => b.turn - a.turn)[0];

    this.state = {
      ...initialDataset,
      connectionMode: 'demo',
      connectionNote: 'Initializing Fugue Workbench...',
      streamStatus: 'closed',
      lastSeenSeqByProject: {},
      activeProjectId: firstProject?.projectId ?? '',
      activeAgentId: firstAgent?.agentId ?? '',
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
      const [projects, modelRes, credRes, bridgeRes] = await Promise.all([
        client.listProjects(),
        client.listModelProfiles().catch(() => ({ models: this.state.models })),
        client
          .listProviderCredentials()
          .catch(() => ({ credentials: defaultProviderCredentials() })),
        client.listBridgeStatus().catch(() => ({ bridges: [] }))
      ]);

      if (projects.length === 0) {
        this.setState((prev) => ({
          ...prev,
          connectionMode: 'live',
          daemonInfo: resolved.connection,
          connectionNote: `Connected to local daemon on 127.0.0.1:${resolved.connection.port} — register your first local workspace to begin.`,
          projects: [],
          agents: [],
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
          providerCredentials:
            credRes.credentials.length > 0 ? credRes.credentials : defaultProviderCredentials(),
          bridgeStatuses: bridgeRes.bridges,
          kbCollections: [],
          kbDocuments: [],
          activeProjectId: '',
          activeAgentId: '',
          selectedInspectorTurnId: undefined
        }));
        return;
      }

      const activeProject = projects[0];
      if (!activeProject) {
        return;
      }

      const [agents, collabGroups, kbCollections] = await Promise.all([
        client.listAgents(activeProject.projectId),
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

      const firstAgent = agents[0];

      this.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        daemonInfo: resolved.connection,
        connectionNote: `Live daemon authenticated on 127.0.0.1:${resolved.connection.port}`,
        projects,
        agents,
        collabGroups,
        collabMembers: groupMembersLists.flat(),
        tasks: groupTaskLists.flat(),
        boardMessages: groupBoardLists.flat(),
        models: modelRes.models.length > 0 ? modelRes.models : prev.models,
        providerCredentials:
          credRes.credentials.length > 0 ? credRes.credentials : defaultProviderCredentials(),
        bridgeStatuses: bridgeRes.bridges,
        kbCollections,
        kbDocuments: kbDocLists.flat(),
        messages: [],
        diffs: [],
        approvals: [],
        inspectorTurns: [],
        compactions: [],
        activeProjectId: activeProject.projectId,
        activeAgentId: firstAgent?.agentId ?? '',
        selectedInspectorTurnId: undefined
      }));

      this.connectProjectStream(activeProject.projectId);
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

    this.setState((prev) => ({
      ...prev,
      activeProjectId: agent.projectId,
      activeAgentId: agentId,
      selectedInspectorTurnId: latestTurn?.id
    }));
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

    const { activeProjectId, activeAgentId, connectionMode } = this.state;
    if (!activeProjectId || !activeAgentId) {
      return;
    }

    const activeAgent = this.state.agents.find((a) => a.agentId === activeAgentId);
    if (activeAgent && isGenericAgentTitle(activeAgent.displayName)) {
      const autoTitle = deriveAgentTitleFromPrompt(prompt, 24);
      if (autoTitle.length > 0) {
        await this.renameAgent(activeAgentId, autoTitle).catch(() => undefined);
      }
    }

    const agentMessages = this.state.messages.filter((m) => m.agentId === activeAgentId);
    const nextTurn = (agentMessages[agentMessages.length - 1]?.turn ?? 0) + 1;
    const reasoningEffort: ReasoningEffortLevel =
      this.state.reasoningEffortByAgent[activeAgentId] ?? 'auto';

    const userMsg: ChatTurnMessage = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      projectId: activeProjectId,
      agentId: activeAgentId,
      role: 'user',
      turn: nextTurn,
      text: prompt,
      createdAt: Date.now()
    };

    this.setState((prev) => ({
      ...prev,
      messages: [...prev.messages, userMsg],
      agents: prev.agents.map((a) =>
        a.agentId === activeAgentId ? { ...a, lifecycleState: 'WORKING' } : a
      )
    }));

    if (connectionMode === 'live' && this.client) {
      try {
        await this.client.sendSessionPrompt({
          projectId: activeProjectId,
          agentId: activeAgentId,
          prompt,
          reasoningEffort
        });
      } catch (err) {
        this.setState((prev) => ({
          ...prev,
          statusBanner: `Failed to send prompt: ${err instanceof Error ? err.message : String(err)}`
        }));
      }
      return;
    }

    this.simulateDemoStreamingTurn(activeProjectId, activeAgentId, nextTurn, prompt);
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
        ...(input.isolationMode ? { isolationMode: input.isolationMode } : {})
      });
    } else {
      created = {
        agentId: `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        projectId,
        displayName: cleanName,
        engineType: input.engineType,
        modelId: cleanModelId,
        isolationMode: input.isolationMode ?? 'shared_tree',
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
    if (!targetProjectId) {
      throw new Error('Register or select a Project Workspace before creating a new chat.');
    }

    const defaults = this.resolveDefaultAgentSpec();
    const displayName = options?.displayName?.trim() || this.getDefaultChatTitle();
    const engineType = options?.engineType ?? defaults.engineType;
    const modelId = options?.modelId?.trim() || defaults.modelId;
    const reasoningEffort: ReasoningEffortLevel = options?.reasoningEffort ?? 'auto';

    const created = await this.createAgent({
      projectId: targetProjectId,
      displayName,
      engineType,
      modelId,
      ...(options?.isolationMode ? { isolationMode: options.isolationMode } : {})
    });

    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...this.state.reasoningEffortByAgent,
      [created.agentId]: reasoningEffort
    };
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    this.setState((prev) => ({
      ...prev,
      reasoningEffortByAgent: nextEffortMap,
      activeMainView: 'chat',
      activeTab: 'chat'
    }));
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
      const remainingProjectAgents = remainingAgents.filter(
        (agent) => agent.projectId === prev.activeProjectId
      );
      const nextActiveAgentId =
        prev.activeAgentId === agentId
          ? (remainingProjectAgents[0]?.agentId ?? '')
          : prev.activeAgentId;
      const latestTurn = [...prev.inspectorTurns]
        .filter((t) => t.agentId === nextActiveAgentId)
        .sort((a, b) => b.turn - a.turn)[0];

      return {
        ...prev,
        agents: remainingAgents,
        collabMembers: prev.collabMembers.filter((member) => member.agentId !== agentId),
        reasoningEffortByAgent: nextEffortMap,
        activeAgentId: nextActiveAgentId,
        selectedInspectorTurnId: latestTurn?.id,
        statusBanner: `Deleted agent "${target.displayName}".`
      };
    });
  }

  async setProviderCredential(
    provider: ProviderFamily,
    apiKey: string,
    baseUrl?: string
  ): Promise<void> {
    const cleanKey = apiKey.trim();
    const cleanBaseUrl = baseUrl?.trim() || undefined;
    if (!cleanKey) {
      throw new Error('API key must be non-empty.');
    }

    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.setProviderCredential({
        provider,
        apiKey: cleanKey,
        ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
      });
      await this.refreshRuntimeSettings();
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Saved ${provider} API credential to local 0o600 vault.`
      }));
      return;
    }

    const updatedStatus: ProviderCredentialStatus = {
      provider,
      configured: true,
      source: 'vault',
      maskedHint: maskApiKey(cleanKey),
      ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
    };

    this.setState((prev) => {
      const exists = prev.providerCredentials.some((c) => c.provider === provider);
      const nextCreds = exists
        ? prev.providerCredentials.map((c) => (c.provider === provider ? updatedStatus : c))
        : [...prev.providerCredentials, updatedStatus];
      return {
        ...prev,
        providerCredentials: nextCreds,
        statusBanner: `Updated ${provider} credential (${updatedStatus.maskedHint}) in demo state.`
      };
    });
  }

  async clearProviderCredential(provider: ProviderFamily): Promise<void> {
    if (this.state.connectionMode === 'live' && this.client) {
      await this.client.clearProviderCredential({ provider });
      await this.refreshRuntimeSettings();
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Cleared ${provider} credential from local vault.`
      }));
      return;
    }

    this.setState((prev) => ({
      ...prev,
      providerCredentials: prev.providerCredentials.map((c) =>
        c.provider === provider
          ? { provider, configured: false, source: 'none' }
          : c
      ),
      statusBanner: `Cleared ${provider} credential in demo state.`
    }));
  }

  async refreshRuntimeSettings(): Promise<void> {
    if (this.state.connectionMode !== 'live' || !this.client) {
      return;
    }
    const client = this.client;
    const [credRes, bridgeRes, modelRes] = await Promise.all([
      client.listProviderCredentials().catch(() => undefined),
      client.listBridgeStatus().catch(() => undefined),
      client.listModelProfiles().catch(() => undefined)
    ]);

    this.setState((prev) => ({
      ...prev,
      providerCredentials: credRes?.credentials ?? prev.providerCredentials,
      bridgeStatuses: bridgeRes?.bridges ?? prev.bridgeStatuses,
      models: modelRes && modelRes.models.length > 0 ? modelRes.models : prev.models
    }));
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
          )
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
          )
        }));
        break;
      }
      case 'run.finished': {
        this.batcher.flushNow();
        this.setState((prev) => ({
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === envelope.agentId ? { ...a, lifecycleState: 'WAITING' } : a
          ),
          messages: prev.messages.map((m) =>
            m.agentId === envelope.agentId && m.streaming ? { ...m, streaming: false } : m
          )
        }));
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
      case 'tool.finished': {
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

      for (const batch of batches) {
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

      return { ...prev, messages: nextMessages };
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

      this.setState((prev) => ({
        ...prev,
        agents,
        collabGroups,
        collabMembers: members.flat(),
        tasks: tasks.flat(),
        boardMessages: boardMessages.flat(),
        kbCollections,
        kbDocuments: docs.flat(),
        activeAgentId: agents[0]?.agentId ?? ''
      }));
    } catch (err) {
      this.setState((prev) => ({
        ...prev,
        statusBanner: `Failed to sync project ${projectId}: ${err instanceof Error ? err.message : String(err)}`
      }));
    }
  }

  private connectProjectStream(projectId: string): void {
    this.activeSubscription?.close();
    if (!this.client) {
      return;
    }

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
    const codexBridge = this.state.bridgeStatuses.find(
      (bridge) =>
        bridge.engineType === 'bridge:codex' && bridge.available && !bridge.quotaExhausted
    );
    if (codexBridge) {
      return {
        engineType: 'bridge:codex',
        modelId: codexBridge.model?.trim() || 'gpt-6.3-astra'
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
