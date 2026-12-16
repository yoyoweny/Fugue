import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  type AgentEngineType,
  type AgentInstanceSummary,
  type AnchoredStateCard,
  type BlackboardTask,
  type BoardMessage,
  type BridgeStatusSummary,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type CollabGroup,
  type CollabGroupMember,
  type ContextProjectionTelemetry,
  type ExecutionPermissionPolicy,
  type KnowledgeCollection,
  type KnowledgeDocumentMeta,
  type ModelProfile,
  type PersistedToolStep,
  type ProjectWorkspace,
  type ProviderCredentialStatus,
  type ProviderModelConfigItem,
  type RedactedRequestSnapshot,
  type TokenUsage,
  type UserChoiceOption
} from '@fugue/protocol';

function cloneDefaultPermissionPolicy(): ExecutionPermissionPolicy {
  return {
    ...DEFAULT_EXECUTION_PERMISSION_POLICY,
    allowedCommandPrefixes: [...DEFAULT_EXECUTION_PERMISSION_POLICY.allowedCommandPrefixes],
    deniedCommandPatterns: [...DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns]
  };
}

export type WorkbenchTabId = 'chat' | 'collab' | 'knowledge' | 'models';

export type RightPanelTabId =
  | 'diff'
  | 'files'
  | 'terminal'
  | 'side-chat'
  | 'preview'
  | 'artifact'
  | 'inspector'
  | 'swarm';

export type WorkbenchPaneTabKind =
  | 'new-tab'
  | 'files'
  | 'terminal'
  | 'diff'
  | 'browser'
  | 'artifact'
  | 'subchat'
  | 'swarm'
  | 'inspector';

export type ArtifactPreviewLanguage = 'html' | 'svg' | 'mermaid';

export interface WorkbenchPaneTab {
  id: string;
  kind: WorkbenchPaneTabKind;
  title: string;
  filePath?: string;
  scrollLine?: number;
  url?: string;
  ptySessionId?: string;
  artifactLang?: ArtifactPreviewLanguage;
  artifactCode?: string;
  createdAt: number;
}

export interface OpenWorkbenchTabSpec {
  kind: WorkbenchPaneTabKind;
  title?: string;
  filePath?: string;
  scrollLine?: number;
  url?: string;
  ptySessionId?: string;
  artifactLang?: ArtifactPreviewLanguage;
  artifactCode?: string;
  id?: string;
  reuseSingleton?: boolean;
}

export interface PendingUserChoice {
  callId: string;
  /** Scoped composite key (`${projectId}:${agentId}:${runId}:${callId}`) preventing cross-turn/agent collisions. */
  scopedKey?: string;
  projectId: string;
  agentId: string;
  runId: string;
  question: string;
  options: UserChoiceOption[];
  allowMultiple: boolean;
  allowCustomInput: boolean;
  requestedAt: number;
}

export interface ResolvedUserChoice {
  callId: string;
  /** Scoped composite key (`${projectId}:${agentId}:${runId}:${callId}`) preventing cross-turn/agent collisions. */
  scopedKey?: string;
  runId?: string;
  projectId: string;
  agentId: string;
  question: string;
  options: UserChoiceOption[];
  selectedOptionIds: string[];
  selectedLabels: string[];
  customText?: string;
  cancelled?: boolean;
  resolvedAt: number;
}

export interface SideChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  thinking?: string;
  modelId?: string;
  createdAt: number;
}

export interface BridgeFallbackNotice {
  fromEngine: Exclude<AgentEngineType, 'native'>;
  toModelId: string;
  reason: 'quota_exhausted' | 'rate_limited' | 'unavailable' | 'error';
  detail: string;
}

export interface ChatTurnMessage {
  id: string;
  /** Final message/turn ID when multiple turns of one run merged into a single bubble (used as fork cutoff). */
  lastMessageId?: string;
  agentId: string;
  projectId: string;
  runId?: string;
  modelId?: string;
  role: 'user' | 'assistant' | 'system';
  kind?: 'chat' | 'bridge_fallback' | 'error' | 'aborted';
  turn: number;
  thinking?: string;
  text: string;
  /** Optional multimodal image attachments submitted with user turns. */
  attachments?: ChatImageAttachment[];
  /** Optional extracted text/code/document attachments submitted with user turns. */
  fileAttachments?: ChatFileAttachment[];
  /** True when a pre-turn workspace file checkpoint exists for file restoration on rewind. */
  hasCheckpoint?: boolean;
  toolSteps?: PersistedToolStep[];
  streaming?: boolean;
  fallbackNotice?: BridgeFallbackNotice;
  errorDetail?: string;
  isCredentialError?: boolean;
  errorCode?: 'missing_key' | 'auth_rejected' | 'generic';
  failedPrompt?: string;
  createdAt: number;
}

export interface MultiAgentDiffCard {
  id: string;
  projectId: string;
  agentId: string;
  agentLabel: string;
  branchName?: string;
  filePath: string;
  toolName: string;
  summary: string;
  diffPreview: string;
  additions: number;
  deletions: number;
  timestamp: number;
}

export interface PendingToolApproval {
  callId: string;
  /** Scoped composite key (`${projectId}:${agentId}:${runId}:${callId}`) preventing cross-turn/agent collisions. */
  scopedKey?: string;
  projectId: string;
  agentId: string;
  runId: string;
  toolName: string;
  args: Record<string, unknown>;
  requestedAt: number;
  status: 'pending' | 'approved' | 'rejected';
  feedback?: string;
}

export interface InspectorTurnTelemetry {
  id: string;
  projectId: string;
  agentId: string;
  runId?: string;
  turn: number;
  modelId: string;
  estimatedInputTokens: number;
  calibrationFactor: number;
  effectiveContextLimit: number;
  triggerThreshold: number;
  cacheBreakpoints: number[];
  requestSnapshot?: RedactedRequestSnapshot;
  projection?: ContextProjectionTelemetry;
  usage?: TokenUsage;
  stopReason?: string;
  ttftMs?: number;
  totalLatencyMs?: number;
  timestamp: number;
}

export interface InspectorCompactionRecord {
  id: string;
  projectId: string;
  agentId: string;
  beforeTokens: number;
  afterTokens: number;
  previousStateCard?: AnchoredStateCard;
  stateCard: AnchoredStateCard;
  timestamp: number;
}

export interface KnowledgeDocumentExcerpt {
  docId: string;
  sectionId: string;
  sectionPath: string;
  lines: Array<{ lineNumber: number; content: string }>;
}

export interface WorkbenchDataset {
  projects: ProjectWorkspace[];
  agents: AgentInstanceSummary[];
  collabGroups: CollabGroup[];
  collabMembers: CollabGroupMember[];
  tasks: BlackboardTask[];
  boardMessages: BoardMessage[];
  messages: ChatTurnMessage[];
  diffs: MultiAgentDiffCard[];
  approvals: PendingToolApproval[];
  models: ModelProfile[];
  configuredModels: ProviderModelConfigItem[];
  providerCredentials: ProviderCredentialStatus[];
  bridgeStatuses: BridgeStatusSummary[];
  permissionPolicy: ExecutionPermissionPolicy;
  kbCollections: KnowledgeCollection[];
  kbDocuments: KnowledgeDocumentMeta[];
  kbExcerpts: Record<string, KnowledgeDocumentExcerpt>;
  inspectorTurns: InspectorTurnTelemetry[];
  compactions: InspectorCompactionRecord[];
}

const BASE_TIME = Date.UTC(2026, 2, 15, 9, 30, 0);

export function createEmptyWorkbenchDataset(): WorkbenchDataset {
  return {
    projects: [],
    agents: [],
    collabGroups: [],
    collabMembers: [],
    tasks: [],
    boardMessages: [],
    messages: [],
    diffs: [],
    approvals: [],
    models: [],
    configuredModels: [],
    providerCredentials: [
      { provider: 'openai-compat', configured: false, source: 'none' },
      { provider: 'anthropic', configured: false, source: 'none' },
      { provider: 'gemini', configured: false, source: 'none' }
    ],
    bridgeStatuses: [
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
    ],
    permissionPolicy: cloneDefaultPermissionPolicy(),
    kbCollections: [],
    kbDocuments: [],
    kbExcerpts: {},
    inspectorTurns: [],
    compactions: []
  };
}

export function createDemoWorkbenchSnapshot(): WorkbenchDataset {
  const projects: ProjectWorkspace[] = [
    {
      projectId: 'proj-checkout-core',
      name: 'Checkout Engine v3',
      workspaceRoot: '/workspaces/checkout-engine',
      createdAt: BASE_TIME - 86_400_000 * 12
    },
    {
      projectId: 'proj-telemetry-sdk',
      name: 'Edge Telemetry SDK',
      workspaceRoot: '/workspaces/edge-telemetry-sdk',
      createdAt: BASE_TIME - 86_400_000 * 5
    }
  ];

  // Project A: 10 agents (8 grouped into an intent-driven Ad-Hoc CollabGroup + 2 ungrouped standalone chats)
  // Project B: 3 isolated standalone agents
  const agents: AgentInstanceSummary[] = [
    {
      agentId: 'agent-lead-3',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-3 · Checkout Lead',
      engineType: 'native',
      modelId: 'claude-sonnet-4-5',
      isolationMode: 'shared_tree',
      lifecycleState: 'WORKING',
      createdAt: BASE_TIME - 7_200_000
    },
    {
      agentId: 'agent-design-4',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-4 · UI Systems',
      engineType: 'native',
      modelId: 'gemini-2.5-pro',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: BASE_TIME - 7_100_000
    },
    {
      agentId: 'agent-fe-1',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-1 · Payment Sheet FE',
      engineType: 'native',
      modelId: 'claude-sonnet-4-5',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/fe-1',
      worktreeBranch: 'ca/checkout/fe-1',
      lifecycleState: 'WORKING',
      createdAt: BASE_TIME - 7_000_000
    },
    {
      agentId: 'agent-fe-2',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-2 · Order Summary FE',
      engineType: 'bridge:opencode',
      modelId: 'gpt-4.1',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/fe-2',
      worktreeBranch: 'ca/checkout/fe-2',
      lifecycleState: 'AWAITING_APPROVAL',
      createdAt: BASE_TIME - 6_900_000
    },
    {
      agentId: 'agent-be-5',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-5 · Auth & Idempotency',
      engineType: 'native',
      modelId: 'deepseek-reasoner',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/be-auth',
      worktreeBranch: 'ca/checkout/be-auth',
      lifecycleState: 'WORKING',
      createdAt: BASE_TIME - 6_800_000
    },
    {
      agentId: 'agent-be-6',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-6 · Payment Intents',
      engineType: 'bridge:codex',
      modelId: 'o3',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/be-pay',
      worktreeBranch: 'ca/checkout/be-pay',
      lifecycleState: 'WAITING',
      createdAt: BASE_TIME - 6_700_000
    },
    {
      agentId: 'agent-be-7',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-7 · Ledger Journal',
      engineType: 'native',
      modelId: 'qwen3-coder-plus',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/checkout-engine/.worktrees/be-ledger',
      worktreeBranch: 'ca/checkout/be-ledger',
      lifecycleState: 'WAITING',
      createdAt: BASE_TIME - 6_600_000
    },
    {
      agentId: 'agent-be-8',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-8 · Webhook Worker',
      engineType: 'native',
      modelId: 'local-qwen3-32b',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: BASE_TIME - 6_500_000
    },
    // Ungrouped Standalone Chats in Project A (zero group board noise)
    {
      agentId: 'agent-solo-9',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-9 · Quick SQLite Q&A',
      engineType: 'native',
      modelId: 'deepseek-chat',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: BASE_TIME - 3_600_000
    },
    {
      agentId: 'agent-solo-10',
      projectId: 'proj-checkout-core',
      displayName: 'Agent-10 · Pricing Experiment',
      engineType: 'bridge:codex',
      modelId: 'gpt-4.1',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: BASE_TIME - 2_400_000
    },
    // Project B isolated standalone agents
    {
      agentId: 'agent-tel-1',
      projectId: 'proj-telemetry-sdk',
      displayName: 'SDK Core Architect',
      engineType: 'native',
      modelId: 'claude-sonnet-4-5',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: BASE_TIME - 5_400_000
    },
    {
      agentId: 'agent-tel-2',
      projectId: 'proj-telemetry-sdk',
      displayName: 'Ring Buffer Profiler',
      engineType: 'bridge:opencode',
      modelId: 'gpt-4.1',
      isolationMode: 'git_worktree',
      worktreePath: '/workspaces/edge-telemetry-sdk/.worktrees/profiler',
      worktreeBranch: 'ca/telemetry/profiler',
      lifecycleState: 'WAITING',
      createdAt: BASE_TIME - 4_800_000
    },
    {
      agentId: 'agent-tel-3',
      projectId: 'proj-telemetry-sdk',
      displayName: 'Offline Queue Spec Chat',
      engineType: 'native',
      modelId: 'local-qwen3-32b',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: BASE_TIME - 4_200_000
    }
  ];

  const collabGroups: CollabGroup[] = [
    {
      groupId: 'grp-checkout-revamp',
      projectId: 'proj-checkout-core',
      name: 'Checkout Revamp 8-Agent Squad',
      sharedGoal:
        'Ship tokenized idempotent checkout v3 with PCI-DSS v2 compliance, double-entry ledger guarantees, and zero-jank split payment UI.',
      leadAgentId: 'agent-lead-3',
      status: 'active',
      createdAt: BASE_TIME - 6_400_000
    }
  ];

  const collabMembers: CollabGroupMember[] = [
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-lead-3',
      memberAlias: 'lead',
      roleDirective:
        'Act as non-coding technical lead: freeze shared API contracts, dispatch parallel tasks, audit diffs against security policy, and unblock stalls.',
      focusScope: 'contracts/ & release readiness',
      joinedAt: BASE_TIME - 6_400_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-design-4',
      memberAlias: 'designer',
      roleDirective:
        'Own accessible payment sheet specs, dark-mode contrast tokens, and inline error state geometry.',
      focusScope: 'design-tokens/ & ui-spec.md',
      joinedAt: BASE_TIME - 6_390_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-fe-1',
      memberAlias: 'fe-1',
      roleDirective:
        'Implement PaymentSheet drawer, card tokenization bridge, and optimistic validation states.',
      focusScope: 'src/web/payment-sheet/',
      joinedAt: BASE_TIME - 6_380_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-fe-2',
      memberAlias: 'fe-2',
      roleDirective:
        'Build OrderSummary totals breakdown, promo code validation, and localized currency formatting via OpenCode bridge.',
      focusScope: 'src/web/order-summary/',
      joinedAt: BASE_TIME - 6_370_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-be-5',
      memberAlias: 'be-auth',
      roleDirective:
        'Enforce scoped idempotency keys, HMAC replay checks, and key-rotation policy v3.1.',
      focusScope: 'src/services/idempotency/',
      joinedAt: BASE_TIME - 6_360_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-be-6',
      memberAlias: 'be-pay',
      roleDirective:
        'Implement PaymentIntent state machine and 3DS challenge transitions via Codex bridge.',
      focusScope: 'src/services/payment-intent/',
      joinedAt: BASE_TIME - 6_350_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-be-7',
      memberAlias: 'be-ledger',
      roleDirective:
        'Guarantee atomic double-entry ledger postings and settlement reconciliation queries.',
      focusScope: 'src/services/ledger/',
      joinedAt: BASE_TIME - 6_340_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-be-8',
      memberAlias: 'be-webhooks',
      roleDirective:
        'Deliver signed merchant webhooks with exponential backoff and dead-letter inspection.',
      focusScope: 'src/services/webhooks/',
      joinedAt: BASE_TIME - 6_330_000
    }
  ];

  const tasks: BlackboardTask[] = [
    {
      taskId: 'task-contracts',
      groupId: 'grp-checkout-revamp',
      title: 'Freeze Checkout v3 OpenAPI & UI Token Contract',
      briefContext:
        'Publish canonical PaymentIntent, IdempotencyHeader, and PaymentSheet accessibility contracts shared by FE & BE pools.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml', 'contracts/ui-tokens.json'],
      acceptanceCriteria: 'Schema lint passes; FE & BE members sign off on error envelope fields.',
      status: 'completed',
      assigneeAgentId: 'agent-design-4',
      dependsOn: [],
      deliverableSummary: 'Published checkout-v3.openapi.yaml & WCAG AA dark-surface tokens.',
      updatedAt: BASE_TIME - 4_200_000
    },
    {
      taskId: 'task-idempotency',
      groupId: 'grp-checkout-revamp',
      title: 'Idempotency Key Lease & Replay Guard',
      briefContext:
        'Enforce 24h scoped idempotency key locking with SHA-256 request body fingerprinting per POL-DATA-SEC v3.1.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml'],
      acceptanceCriteria: 'Concurrent duplicate POSTs return cached result; mismatched payloads return HTTP 409.',
      status: 'in_progress',
      assigneeAgentId: 'agent-be-5',
      dependsOn: ['task-contracts'],
      updatedAt: BASE_TIME - 900_000
    },
    {
      taskId: 'task-payment-sheet',
      groupId: 'grp-checkout-revamp',
      title: 'Tokenized PaymentSheet Drawer (FE-1)',
      briefContext:
        'Wire PaymentSheet against tokenized card vault without storing PAN fields in React state.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml', 'contracts/ui-tokens.json'],
      acceptanceCriteria: 'Zero PAN fields in DOM/state; keyboard navigation + native <dialog> verification.',
      status: 'in_progress',
      assigneeAgentId: 'agent-fe-1',
      dependsOn: ['task-contracts'],
      updatedAt: BASE_TIME - 600_000
    },
    {
      taskId: 'task-order-summary',
      groupId: 'grp-checkout-revamp',
      title: 'Order Summary & Promo Validator (FE-2 / OpenCode)',
      briefContext:
        'Implement live subtotal/tax breakdown and server-verified promo code recalculation.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml'],
      acceptanceCriteria: 'Unit tests cover multi-currency rounding and expired promo feedback.',
      status: 'blocked',
      assigneeAgentId: 'agent-fe-2',
      dependsOn: ['task-contracts'],
      deliverableSummary: 'Awaiting human approval to run integration test suite.',
      updatedAt: BASE_TIME - 300_000
    },
    {
      taskId: 'task-payment-intents',
      groupId: 'grp-checkout-revamp',
      title: 'PaymentIntent 3DS State Machine (BE-6 / Codex)',
      briefContext:
        'Implement requires_action -> processing -> succeeded transitions backed by idempotency middleware.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml'],
      acceptanceCriteria: 'No illegal state transitions; idempotent retries on 3DS callback.',
      status: 'ready',
      assigneeAgentId: 'agent-be-6',
      dependsOn: ['task-idempotency'],
      updatedAt: BASE_TIME - 1_500_000
    },
    {
      taskId: 'task-ledger-webhooks',
      groupId: 'grp-checkout-revamp',
      title: 'Double-Entry Ledger & Signed Webhooks',
      briefContext:
        'Commit balanced debit/credit rows in one transaction and enqueue Ed25519-signed merchant webhooks.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml'],
      acceptanceCriteria: 'Ledger invariant sum(debits)==sum(credits) holds under fault injection.',
      status: 'pending',
      assigneeAgentId: 'agent-be-7',
      dependsOn: ['task-payment-intents'],
      updatedAt: BASE_TIME - 2_100_000
    }
  ];

  const boardMessages: BoardMessage[] = [
    {
      msgSeq: 1,
      groupId: 'grp-checkout-revamp',
      authorAgentId: 'agent-lead-3',
      mentions: ['designer', 'fe-1', 'fe-2', 'be-auth'],
      relatedTaskId: 'task-contracts',
      content:
        'Squad formed from 8 of 10 project agents (Solo-9 & Solo-10 remain ungrouped). @designer please finalize token contract first so @fe-1, @fe-2, and @be-auth can run in parallel.',
      createdAt: BASE_TIME - 5_800_000
    },
    {
      msgSeq: 2,
      groupId: 'grp-checkout-revamp',
      authorAgentId: 'agent-design-4',
      mentions: ['lead', 'fe-1', 'fe-2'],
      relatedTaskId: 'task-contracts',
      content:
        'Published `contracts/ui-tokens.json` and OpenAPI error envelope schemas. High-contrast focus rings (>=3:1) and modal backdrop scroll containment verified.',
      createdAt: BASE_TIME - 4_200_000
    },
    {
      msgSeq: 3,
      groupId: 'grp-checkout-revamp',
      authorAgentId: 'agent-be-5',
      mentions: ['lead', 'be-pay'],
      relatedTaskId: 'task-idempotency',
      content:
        'Verified active policy `POL-DATA-SEC v3.1` via `kb_search` (v2.0 was auto-filtered as superseded). Key rotation TTL is now 24h with SHA-256 body digest check. @be-pay middleware signature is ready.',
      createdAt: BASE_TIME - 1_100_000
    },
    {
      msgSeq: 4,
      groupId: 'grp-checkout-revamp',
      authorAgentId: 'agent-fe-2',
      mentions: ['lead'],
      relatedTaskId: 'task-order-summary',
      content:
        'OpenCode bridge finished promo validator patch in `ca/checkout/fe-2`. Paused in `AWAITING_APPROVAL` for `run_shell` (`pnpm --filter checkout-web test`).',
      createdAt: BASE_TIME - 280_000
    }
  ];

  const messages: ChatTurnMessage[] = [
    {
      id: 'msg-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      role: 'user',
      turn: 1,
      text: 'Act as the technical lead for the Checkout v3 revamp—coordinate Agents 1, 2, 4, 5, 6, 7, and 8 while leaving Agents 9 and 10 untouched. Verify our idempotency and card tokenization rules against the active enterprise policies before merging.',
      createdAt: BASE_TIME - 5_900_000
    },
    {
      id: 'msg-2',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      role: 'assistant',
      turn: 1,
      thinking:
        'Checked workspace_list_agents() -> 10 project agents. Formed Ad-Hoc CollabGroup "Checkout Revamp 8-Agent Squad" scoped strictly to 8 members; Solo-9 and Solo-10 stay completely isolated with zero board injection. Queried kb_search("idempotency key rotation card tokenization") with default status=active temporal filter.',
      text: 'I formed the scoped **Checkout Revamp 8-Agent Squad** (`grp-checkout-revamp`) without touching Standalone Agents 9 or 10.\n\nTwo active enterprise compliance rules govern this merge:\n1. **Idempotency & Replay Protection**: Under the active security policy [[cite:doc-sec-v3#L42-L58]], every mutating payment endpoint must persist a tenant-scoped idempotency key for 24 hours alongside a SHA-256 request payload digest and return `HTTP 409` on payload mismatch.\n2. **Zero-PAN Frontend Tokenization**: Per the active PCI gateway standard [[cite:doc-pci-v2#L114-L129]], raw card numbers must never enter client JS state or trace logs—`fe-1` must exchange directly for single-use vault tokens (`tok_live_*`).\n\nBoth `fe-1` (`ca/checkout/fe-1`) and `be-auth` (`ca/checkout/be-auth`) have clean diffs ready below, and `fe-2` (`bridge:opencode`) is awaiting your approval to run the web test suite.',
      createdAt: BASE_TIME - 420_000
    },
    {
      id: 'msg-fe1-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-1',
      role: 'user',
      turn: 1,
      text: 'Implement the tokenized PaymentSheet submit flow in your isolated worktree and confirm zero PAN retention.',
      createdAt: BASE_TIME - 1_800_000
    },
    {
      id: 'msg-fe1-2',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-1',
      role: 'assistant',
      turn: 1,
      thinking:
        'Verified PaymentSheet.tsx uses hosted vault iframe postMessage token exchange and only commits opaque paymentTokenId to Zustand store. Checked PCI requirement doc-pci-v2#L114-L129.',
      text: 'Updated `src/web/payment-sheet/usePaymentSubmit.ts` in worktree `ca/checkout/fe-1` to exchange directly for single-use vault tokens and attach a deterministic UUIDv7 `Idempotency-Key` header per [[cite:doc-pci-v2#L114-L129]].',
      createdAt: BASE_TIME - 650_000
    },
    {
      id: 'msg-fe2-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-2',
      role: 'assistant',
      turn: 1,
      text: 'Patched `src/web/order-summary/promoCalculator.ts` via `bridge:opencode`. Waiting for approval to execute `pnpm --filter checkout-web test` inside worktree `ca/checkout/fe-2`.',
      createdAt: BASE_TIME - 300_000
    },
    {
      id: 'msg-solo9-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-solo-9',
      role: 'user',
      turn: 1,
      text: 'Quick standalone question: why does SQLite WAL mode perform well for concurrent readers?',
      createdAt: BASE_TIME - 2_000_000
    },
    {
      id: 'msg-solo9-2',
      projectId: 'proj-checkout-core',
      agentId: 'agent-solo-9',
      role: 'assistant',
      turn: 1,
      text: 'In WAL mode, writers append pages to the `-wal` file rather than overwriting the main database file in place, so readers never block writers and writers never block readers. Because this agent is ungrouped, zero squad board messages or task snapshots are mounted in my Tier-0 prompt.',
      createdAt: BASE_TIME - 1_950_000
    },
    {
      id: 'msg-tel1-1',
      projectId: 'proj-telemetry-sdk',
      agentId: 'agent-tel-1',
      role: 'user',
      turn: 1,
      text: 'Verify our Edge Telemetry SDK offline ring-buffer flush threshold against the project spec.',
      createdAt: BASE_TIME - 1_500_000
    },
    {
      id: 'msg-tel1-2',
      projectId: 'proj-telemetry-sdk',
      agentId: 'agent-tel-1',
      role: 'assistant',
      turn: 1,
      text: 'Confirmed in isolated workspace `/workspaces/edge-telemetry-sdk`: per [[cite:doc-tel-spec-v1#L18-L32]], batches flush every 500 events or 64 KiB compressed payload, whichever occurs first.',
      createdAt: BASE_TIME - 1_420_000
    }
  ];

  const diffs: MultiAgentDiffCard[] = [
    {
      id: 'diff-be-auth-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-be-5',
      agentLabel: 'be-auth (deepseek-reasoner)',
      branchName: 'ca/checkout/be-auth',
      filePath: 'src/services/idempotency/guard.ts',
      toolName: 'edit_file',
      summary: 'Enforce 24h scoped idempotency TTL & SHA-256 request fingerprint check',
      additions: 14,
      deletions: 3,
      timestamp: BASE_TIME - 780_000,
      diffPreview: [
        '@@ -38,9 +38,20 @@ export async function acquireIdempotencyLease(ctx: LeaseContext) {',
        '-  const ttlSeconds = 3600;',
        '-  const existing = await store.findByKey(ctx.key);',
        '-  if (existing) return existing.cachedResponse;',
        '+  const ttlSeconds = 86_400; // POL-DATA-SEC v3.1 (24h retention)',
        '+  const payloadDigest = sha256Canonical(ctx.body);',
        '+  const existing = await store.findByTenantAndKey(ctx.tenantId, ctx.key);',
        '+  if (existing) {',
        '+    if (existing.payloadDigest !== payloadDigest) {',
        '+      throw new IdempotencyPayloadMismatchError(ctx.key);',
        '+    }',
        '+    return existing.cachedResponse;',
        '+  }',
        '+  await store.reserve({ tenantId: ctx.tenantId, key: ctx.key, payloadDigest, ttlSeconds });',
        '   return undefined;',
        ' }'
      ].join('\n')
    },
    {
      id: 'diff-fe-1-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-1',
      agentLabel: 'fe-1 (claude-sonnet-4-5)',
      branchName: 'ca/checkout/fe-1',
      filePath: 'src/web/payment-sheet/usePaymentSubmit.ts',
      toolName: 'edit_file',
      summary: 'Exchange vaulted card token without storing PAN in client state',
      additions: 9,
      deletions: 4,
      timestamp: BASE_TIME - 610_000,
      diffPreview: [
        '@@ -19,8 +19,13 @@ export async function submitCheckout(vaultRef: VaultIframeHandle, amount: number',
        '-  const cardPayload = await vaultRef.readCardFields();',
        '-  return api.post("/v3/payments", { card: cardPayload, amount });',
        '+  const { tokenId, expiresAt } = await vaultRef.tokenizeOnce();',
        '+  const idempotencyKey = crypto.randomUUID();',
        '+  return api.post(',
        '+    "/v3/payments",',
        '+    { paymentTokenId: tokenId, tokenExpiresAt: expiresAt, amount },',
        '+    { headers: { "Idempotency-Key": idempotencyKey } }',
        '+  );',
        ' }'
      ].join('\n')
    }
  ];

  const approvals: PendingToolApproval[] = [
    {
      callId: 'call-opencode-test-42',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-2',
      runId: 'run-fe2-009',
      toolName: 'run_shell',
      args: {
        command: 'pnpm --filter checkout-web test -- promoCalculator.test.ts',
        cwd: '/workspaces/checkout-engine/.worktrees/fe-2',
        timeoutMs: 60_000
      },
      requestedAt: BASE_TIME - 260_000,
      status: 'pending'
    }
  ];

  const models: ModelProfile[] = [
    {
      id: 'claude-sonnet-4-5',
      displayName: 'Anthropic Claude Sonnet 4.5',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com/v1',
      maxContextWindow: 200_000,
      effectiveContextLimit: 180_000,
      maxOutputTokens: 16_384,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
      },
      pricingPerMillion: { input: 3.0, cacheRead: 0.3, cacheWrite: 3.75, output: 15.0 },
      trustDomain: 'public_cloud'
    },
    {
      id: 'gpt-4.1',
      displayName: 'OpenAI GPT-4.1',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      baseUrl: 'https://api.openai.com/v1',
      maxContextWindow: 1_047_576,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 32_768,
      capabilities: {
        tools: true,
        thinking: false,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'none'
      },
      pricingPerMillion: { input: 2.0, cacheRead: 0.5, output: 8.0 },
      trustDomain: 'public_cloud'
    },
    {
      id: 'o3',
      displayName: 'OpenAI o3 (Codex Bridge)',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      baseUrl: 'https://api.openai.com/v1',
      maxContextWindow: 200_000,
      effectiveContextLimit: 160_000,
      maxOutputTokens: 100_000,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      pricingPerMillion: { input: 2.0, cacheRead: 0.5, output: 8.0 },
      trustDomain: 'external_bridge'
    },
    {
      id: 'gemini-2.5-pro',
      displayName: 'Google Gemini 2.5 Pro',
      provider: 'gemini',
      dialect: 'gemini-native',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      maxContextWindow: 1_048_576,
      effectiveContextLimit: 320_000,
      maxOutputTokens: 65_536,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      pricingPerMillion: { input: 1.25, cacheRead: 0.31, output: 10.0 },
      trustDomain: 'public_cloud'
    },
    {
      id: 'deepseek-reasoner',
      displayName: 'DeepSeek Reasoner (R1)',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      baseUrl: 'https://api.deepseek.com/v1',
      maxContextWindow: 128_000,
      effectiveContextLimit: 104_000,
      maxOutputTokens: 16_384,
      capabilities: {
        tools: true,
        thinking: true,
        vision: false,
        promptCaching: true,
        thinkingSupport: 'always_on'
      },
      pricingPerMillion: { input: 0.55, cacheRead: 0.14, output: 2.19 },
      trustDomain: 'public_cloud'
    },
    {
      id: 'qwen3-coder-plus',
      displayName: 'Qwen3 Coder Plus (Enterprise LAN)',
      provider: 'openai-compat',
      dialect: 'qwen-compatible',
      baseUrl: 'https://llm.enterprise.internal/v1',
      maxContextWindow: 262_144,
      effectiveContextLimit: 192_000,
      maxOutputTokens: 16_384,
      capabilities: {
        tools: true,
        thinking: true,
        vision: false,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      pricingPerMillion: { input: 0.4, cacheRead: 0.1, output: 1.2 },
      trustDomain: 'enterprise_lan'
    },
    {
      id: 'local-qwen3-32b',
      displayName: 'Local Qwen3-32B (On-Device)',
      provider: 'openai-compat',
      dialect: 'qwen-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      maxContextWindow: 131_072,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 8_192,
      capabilities: {
        tools: true,
        thinking: true,
        vision: false,
        promptCaching: false,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      trustDomain: 'private_local'
    }
  ];

  const kbCollections: KnowledgeCollection[] = [
    {
      collectionId: 'col-global-security',
      name: 'Enterprise Data Security Policies',
      scope: 'global',
      defaultTier: 'confidential',
      embeddingModel: 'bge-m3-int8',
      embeddingDim: 1024,
      createdAt: BASE_TIME - 86_400_000 * 90
    },
    {
      collectionId: 'col-global-payments',
      name: 'Payment & PCI Tokenization Standards',
      scope: 'global',
      defaultTier: 'internal',
      embeddingModel: 'bge-m3-int8',
      embeddingDim: 1024,
      createdAt: BASE_TIME - 86_400_000 * 60
    },
    {
      collectionId: 'col-proj-checkout',
      name: 'Checkout Engine v3 Architecture Specs',
      scope: 'project',
      projectId: 'proj-checkout-core',
      defaultTier: 'internal',
      embeddingModel: 'bge-m3-int8',
      embeddingDim: 1024,
      createdAt: BASE_TIME - 86_400_000 * 14
    },
    {
      collectionId: 'col-proj-telemetry',
      name: 'Edge Telemetry Protocol Specs',
      scope: 'project',
      projectId: 'proj-telemetry-sdk',
      defaultTier: 'public',
      embeddingModel: 'bge-m3-int8',
      embeddingDim: 1024,
      createdAt: BASE_TIME - 86_400_000 * 5
    }
  ];

  const kbDocuments: KnowledgeDocumentMeta[] = [
    {
      docId: 'doc-sec-v1',
      collectionId: 'col-global-security',
      lineageId: 'POL-DATA-SEC',
      title: 'API Idempotency & Secret Handling Policy',
      version: 'v1.0',
      status: 'superseded',
      effectiveFrom: '2024-01-01',
      effectiveUntil: '2025-02-28',
      changeSummary: 'Initial 1-hour idempotency TTL baseline.',
      accessTier: 'internal',
      sourceUri: 'kb://policies/POL-DATA-SEC-v1.0.md',
      fileSha256: '4a9f0c11b2e0d41a',
      indexedAt: BASE_TIME - 86_400_000 * 400
    },
    {
      docId: 'doc-sec-v2',
      collectionId: 'col-global-security',
      lineageId: 'POL-DATA-SEC',
      title: 'API Idempotency & Secret Handling Policy',
      version: 'v2.0',
      status: 'superseded',
      effectiveFrom: '2025-03-01',
      effectiveUntil: '2026-02-28',
      supersedesDocId: 'doc-sec-v1',
      changeSummary: 'Extended TTL to 12h and added tenant scoping.',
      accessTier: 'internal',
      sourceUri: 'kb://policies/POL-DATA-SEC-v2.0.md',
      fileSha256: '7c31b5e921f041de',
      indexedAt: BASE_TIME - 86_400_000 * 180
    },
    {
      docId: 'doc-sec-v3',
      collectionId: 'col-global-security',
      lineageId: 'POL-DATA-SEC',
      title: 'API Idempotency & Secret Handling Policy',
      version: 'v3.1',
      status: 'active',
      effectiveFrom: '2026-03-01',
      supersedesDocId: 'doc-sec-v2',
      changeSummary: 'Mandates 24h retention, SHA-256 request digest verification, and HTTP 409 on payload mismatch.',
      accessTier: 'internal',
      sourceUri: 'kb://policies/POL-DATA-SEC-v3.1.md',
      fileSha256: '9f84e2a001bc67e2',
      indexedAt: BASE_TIME - 86_400_000 * 14
    },
    {
      docId: 'doc-sec-vault-conf',
      collectionId: 'col-global-security',
      lineageId: 'POL-HSM-KEY',
      title: 'HSM Master Key Rotation Runbook',
      version: 'v4.0',
      status: 'active',
      effectiveFrom: '2026-01-15',
      changeSummary: 'Private-LAN & local-model clearance required; never routed to public cloud models.',
      accessTier: 'confidential',
      sourceUri: 'kb://policies/POL-HSM-KEY-v4.0.md',
      fileSha256: '2b77aa094f8d22e1',
      indexedAt: BASE_TIME - 86_400_000 * 45
    },
    {
      docId: 'doc-pci-v1',
      collectionId: 'col-global-payments',
      lineageId: 'POL-PCI-TOKEN',
      title: 'Card Vault Tokenization Standard',
      version: 'v1.0',
      status: 'archived',
      effectiveFrom: '2023-06-01',
      effectiveUntil: '2025-08-31',
      changeSummary: 'Legacy server-proxied tokenization flow (deprecated).',
      accessTier: 'internal',
      sourceUri: 'kb://payments/POL-PCI-TOKEN-v1.0.md',
      fileSha256: '11a8cc40de9231fa',
      indexedAt: BASE_TIME - 86_400_000 * 500
    },
    {
      docId: 'doc-pci-v2',
      collectionId: 'col-global-payments',
      lineageId: 'POL-PCI-TOKEN',
      title: 'Card Vault Tokenization Standard',
      version: 'v2.0',
      status: 'active',
      effectiveFrom: '2025-09-01',
      supersedesDocId: 'doc-pci-v1',
      changeSummary: 'Requires isolated vault iframe single-use token exchange; zero PAN in React state or logs.',
      accessTier: 'internal',
      sourceUri: 'kb://payments/POL-PCI-TOKEN-v2.0.md',
      fileSha256: '5e29f4d87c0018be',
      indexedAt: BASE_TIME - 86_400_000 * 120
    },
    {
      docId: 'doc-checkout-api-v3',
      collectionId: 'col-proj-checkout',
      lineageId: 'SPEC-CHECKOUT-API',
      title: 'Checkout v3 State Machine & Ledger Spec',
      version: 'v3.0',
      status: 'active',
      effectiveFrom: '2026-03-05',
      changeSummary: 'Defines PaymentIntent transitions and balanced double-entry journal invariants.',
      accessTier: 'internal',
      sourceUri: 'docs/specs/checkout-v3.md',
      fileSha256: 'a90e7f33c41289b0',
      indexedAt: BASE_TIME - 86_400_000 * 8
    },
    {
      docId: 'doc-tel-spec-v1',
      collectionId: 'col-proj-telemetry',
      lineageId: 'SPEC-TELEMETRY-RING',
      title: 'Edge Telemetry Offline Ring Buffer Spec',
      version: 'v1.2',
      status: 'active',
      effectiveFrom: '2026-02-10',
      changeSummary: 'Specifies 500-event / 64 KiB flush threshold and monotonic sequence recovery.',
      accessTier: 'public',
      sourceUri: 'docs/specs/offline-ring-buffer.md',
      fileSha256: '8d112fa44190ef33',
      indexedAt: BASE_TIME - 86_400_000 * 4
    }
  ];

  const kbExcerpts: Record<string, KnowledgeDocumentExcerpt> = {
    'doc-sec-v3': {
      docId: 'doc-sec-v3',
      sectionId: 'sec-4-2-idempotency',
      sectionPath: 'Ch.4 Mutating APIs > 4.2 Idempotency & Replay Guards',
      lines: [
        { lineNumber: 42, content: '### 4.2 Mandatory Idempotency Retention (Effective 2026-03-01)' },
        { lineNumber: 44, content: 'All mutating checkout and ledger endpoints MUST require an `Idempotency-Key` header.' },
        { lineNumber: 47, content: 'Keys MUST be scoped by `(tenant_id, idempotency_key)` and retained for at least **24 hours (86,400s)**.' },
        { lineNumber: 51, content: 'Each lease stores the canonical SHA-256 digest of the original JSON request payload.' },
        { lineNumber: 55, content: 'Replays with matching digests return the original cached status & body; replays with' },
        { lineNumber: 58, content: 'differing digests MUST fail fast with **HTTP 409 Conflict (`IDEMPOTENCY_PAYLOAD_MISMATCH`)**.' }
      ]
    },
    'doc-pci-v2': {
      docId: 'doc-pci-v2',
      sectionId: 'sec-6-1-vault-tokens',
      sectionPath: 'Ch.6 Client Tokenization > 6.1 Zero-PAN Frontend Boundary',
      lines: [
        { lineNumber: 114, content: '### 6.1 Zero-PAN Client Boundary (v2.0 Active)' },
        { lineNumber: 117, content: 'Primary Account Numbers (PAN) and CVV codes MUST never enter application JS memory,' },
        { lineNumber: 120, content: 'component state stores, HTTP telemetry snapshots, or `.trace/*.jsonl` logs.' },
        { lineNumber: 124, content: 'Frontend payment sheets MUST invoke `vaultRef.tokenizeOnce()` inside the hosted vault frame' },
        { lineNumber: 129, content: 'and transmit only the opaque single-use `paymentTokenId` (`tok_live_*`) with an `Idempotency-Key`.' }
      ]
    },
    'doc-tel-spec-v1': {
      docId: 'doc-tel-spec-v1',
      sectionId: 'sec-2-flush-policy',
      sectionPath: 'Ch.2 Transport > 2.1 Ring Buffer Flush Watermarks',
      lines: [
        { lineNumber: 18, content: '### 2.1 Flush Watermarks' },
        { lineNumber: 22, content: 'The embedded ring buffer accumulates telemetry frames in memory and flushes asynchronously' },
        { lineNumber: 27, content: 'when either **500 events** are queued OR the compressed payload exceeds **64 KiB**.' },
        { lineNumber: 32, content: 'Backpressure drops oldest debug spans first while preserving fatal crash envelopes.' }
      ]
    }
  };

  const previousStateCard: AnchoredStateCard = {
    compactionGeneration: 2,
    slot1_goalAndHardConstraintsRef: [
      'Ship Checkout v3 with 8-agent squad; leave Solo-9 and Solo-10 isolated',
      'Zero PAN fields in client JS memory or trace logs'
    ],
    slot2_architecturalConsensus: [
      'OpenAPI v3 error envelope frozen in contracts/checkout-v3.openapi.yaml',
      'Worktree isolation enabled for FE-1, FE-2, BE-5, BE-6, BE-7'
    ],
    slot3_modifiedFilesLedger: [
      {
        path: 'contracts/checkout-v3.openapi.yaml',
        symbolsChanged: ['PaymentIntent', 'ErrorEnvelope'],
        changeSummary: 'Defined canonical v3 payment schemas'
      },
      {
        path: 'src/services/idempotency/guard.ts',
        symbolsChanged: ['acquireIdempotencyLease'],
        changeSummary: 'Added initial 12h tenant-scoped lease lookup'
      }
    ],
    slot4_ruledOutHypothesesAndFixes: [
      {
        issue: 'Duplicate retry race under concurrent checkout POSTs',
        failedAttempt: 'In-memory Map lock per Node worker process',
        rootCauseOrResolution: 'Fails across multiple workers; replaced with SQLite/DB atomic lease row'
      }
    ],
    slot5_keyUserDirectivesVerbatim: [
      'Act as the project lead—do not write feature code yourself; coordinate the 8 agents.'
    ],
    slot6_currentActiveFocus: 'Auditing idempotency TTL against enterprise policy before unlocking BE-6',
    slot7_pendingNextSteps: [
      'Verify POL-DATA-SEC active version via kb_search',
      'Review FE-1 vault tokenization diff',
      'Approve FE-2 OpenCode test execution'
    ]
  };

  const nextStateCard: AnchoredStateCard = {
    compactionGeneration: 3,
    slot1_goalAndHardConstraintsRef: [
      'Ship Checkout v3 with 8-agent squad; leave Solo-9 and Solo-10 isolated',
      'Zero PAN fields in client JS memory or trace logs',
      'Enforce POL-DATA-SEC v3.1 (24h TTL + SHA-256 digest + HTTP 409 mismatch)'
    ],
    slot2_architecturalConsensus: [
      'OpenAPI v3 error envelope frozen in contracts/checkout-v3.openapi.yaml',
      'Worktree isolation enabled for FE-1, FE-2, BE-5, BE-6, BE-7',
      'Single-use vault tokens (tok_live_*) exchanged exclusively inside hosted iframe'
    ],
    slot3_modifiedFilesLedger: [
      {
        path: 'contracts/checkout-v3.openapi.yaml',
        symbolsChanged: ['PaymentIntent', 'ErrorEnvelope'],
        changeSummary: 'Defined canonical v3 payment schemas'
      },
      {
        path: 'src/services/idempotency/guard.ts',
        symbolsChanged: ['acquireIdempotencyLease', 'sha256Canonical'],
        changeSummary: 'Upgraded to 24h TTL with SHA-256 digest mismatch HTTP 409 guard'
      },
      {
        path: 'src/web/payment-sheet/usePaymentSubmit.ts',
        symbolsChanged: ['submitCheckout'],
        changeSummary: 'Switched to vaultRef.tokenizeOnce() and UUIDv7 Idempotency-Key'
      }
    ],
    slot4_ruledOutHypothesesAndFixes: [
      {
        issue: 'Duplicate retry race under concurrent checkout POSTs',
        failedAttempt: 'In-memory Map lock per Node worker process',
        rootCauseOrResolution: 'Replaced with atomic tenant-scoped lease + SHA-256 body fingerprint'
      },
      {
        issue: 'Stale 12h TTL cited from POL-DATA-SEC v2.0',
        failedAttempt: 'Unfiltered full-text lookup returned superseded v2.0 clause',
        rootCauseOrResolution: 'Temporal filter status=active resolved authoritative v3.1 (24h TTL)'
      }
    ],
    slot5_keyUserDirectivesVerbatim: [
      'Act as the project lead—do not write feature code yourself; coordinate the 8 agents.'
    ],
    slot6_currentActiveFocus: 'Unblocking FE-2 approval gate and handing off verified idempotency contract to BE-6',
    slot7_pendingNextSteps: [
      'Approve FE-2 OpenCode test execution',
      'Start PaymentIntent 3DS state machine in BE-6 (ca/checkout/be-pay)',
      'Run double-entry ledger invariant verification with BE-7'
    ]
  };

  const inspectorTurns: InspectorTurnTelemetry[] = [
    {
      id: 'insp-turn-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      turn: 11,
      modelId: 'claude-sonnet-4-5',
      estimatedInputTokens: 118_420,
      calibrationFactor: 1.044,
      effectiveContextLimit: 180_000,
      triggerThreshold: 163_616,
      cacheBreakpoints: [0, 1, 2],
      usage: {
        inputTokens: 119_100,
        cacheReadTokens: 98_240,
        cacheWriteTokens: 12_450,
        outputTokens: 1_280,
        reasoningTokens: 420
      },
      stopReason: 'tool_use',
      ttftMs: 495,
      totalLatencyMs: 2_840,
      timestamp: BASE_TIME - 820_000,
      requestSnapshot: {
        url: 'https://api.anthropic.com/v1/messages',
        headers: {
          'content-type': 'application/json',
          'x-api-key': '[REDACTED]',
          'anthropic-version': '2023-06-01'
        },
        body: {
          model: 'claude-sonnet-4-5',
          max_tokens: 16384,
          stream: true,
          system: [
            { segment: 'S1_GLOBAL_STATIC', cache_control: { type: 'ephemeral' }, chars: 14_210 },
            { segment: 'S2_TIER0_ANCHORS_AND_KB_CATALOG', cache_control: { type: 'ephemeral' }, chars: 9_840 },
            { segment: 'S3_STATE_CARD_GEN2', cache_control: { type: 'ephemeral' }, chars: 3_620 }
          ],
          messages_count: 14,
          tools_count: 12
        }
      }
    },
    {
      id: 'insp-turn-2',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      turn: 12,
      modelId: 'claude-sonnet-4-5',
      estimatedInputTokens: 132_940,
      calibrationFactor: 1.032,
      effectiveContextLimit: 180_000,
      triggerThreshold: 163_616,
      cacheBreakpoints: [0, 1, 2],
      usage: {
        inputTokens: 133_400,
        cacheReadTokens: 116_850,
        cacheWriteTokens: 4_120,
        outputTokens: 1_940,
        reasoningTokens: 580
      },
      stopReason: 'end_turn',
      ttftMs: 385,
      totalLatencyMs: 2_310,
      timestamp: BASE_TIME - 420_000,
      requestSnapshot: {
        url: 'https://api.anthropic.com/v1/messages',
        headers: {
          'content-type': 'application/json',
          'x-api-key': '[REDACTED]',
          'anthropic-version': '2023-06-01'
        },
        body: {
          model: 'claude-sonnet-4-5',
          max_tokens: 16384,
          stream: true,
          system: [
            { segment: 'S1_GLOBAL_STATIC', cache_control: { type: 'ephemeral' }, chars: 14_210 },
            { segment: 'S2_TIER0_ANCHORS_AND_KB_CATALOG', cache_control: { type: 'ephemeral' }, chars: 9_840 },
            { segment: 'S3_STATE_CARD_GEN3', cache_control: { type: 'ephemeral' }, chars: 4_195 }
          ],
          messages_count: 8,
          tools_count: 12,
          prefix_byte_aligned: true
        }
      }
    },
    {
      id: 'insp-turn-tel-1',
      projectId: 'proj-telemetry-sdk',
      agentId: 'agent-tel-1',
      turn: 3,
      modelId: 'claude-sonnet-4-5',
      estimatedInputTokens: 28_600,
      calibrationFactor: 1.018,
      effectiveContextLimit: 180_000,
      triggerThreshold: 163_616,
      cacheBreakpoints: [0, 1],
      usage: {
        inputTokens: 28_920,
        cacheReadTokens: 24_110,
        cacheWriteTokens: 1_840,
        outputTokens: 640
      },
      stopReason: 'end_turn',
      ttftMs: 310,
      totalLatencyMs: 1_450,
      timestamp: BASE_TIME - 1_420_000,
      requestSnapshot: {
        url: 'https://api.anthropic.com/v1/messages',
        headers: {
          'content-type': 'application/json',
          'x-api-key': '[REDACTED]'
        },
        body: {
          model: 'claude-sonnet-4-5',
          max_tokens: 16384,
          stream: true,
          system: [
            { segment: 'S1_GLOBAL_STATIC', cache_control: { type: 'ephemeral' }, chars: 14_210 },
            { segment: 'S2_TIER0_ANCHORS_AND_KB_CATALOG', cache_control: { type: 'ephemeral' }, chars: 4_310 }
          ],
          messages_count: 4,
          tools_count: 9
        }
      }
    }
  ];

  const compactions: InspectorCompactionRecord[] = [
    {
      id: 'cmp-gen-3',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      beforeTokens: 164_820,
      afterTokens: 48_910,
      previousStateCard,
      stateCard: nextStateCard,
      timestamp: BASE_TIME - 520_000
    }
  ];

  const providerCredentials: ProviderCredentialStatus[] = [
    {
      provider: 'openai-compat',
      configured: true,
      source: 'env',
      maskedHint: '****9a4f',
      baseUrl: 'https://api.openai.com/v1'
    },
    {
      provider: 'anthropic',
      configured: true,
      source: 'vault',
      maskedHint: '****3c1e'
    },
    {
      provider: 'gemini',
      configured: false,
      source: 'none'
    }
  ];

  const configuredModels: ProviderModelConfigItem[] = models.map((model) => ({
    modelId: model.id,
    displayName: model.displayName,
    provider: model.provider,
    dialect: model.dialect,
    enabled:
      model.id === 'claude-sonnet-4-5' ||
      model.id === 'gpt-4.1' ||
      model.id === 'deepseek-reasoner' ||
      model.id === 'o3',
    maxContextWindow: model.maxContextWindow,
    effectiveContextLimit: model.effectiveContextLimit,
    maxOutputTokens: model.maxOutputTokens,
    trustDomain: model.trustDomain ?? 'public_cloud',
    ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
    ...(model.capabilities.thinkingSupport !== undefined
      ? { thinkingSupport: model.capabilities.thinkingSupport }
      : {}),
    ...(model.capabilities.supportedReasoningEfforts !== undefined
      ? { supportedReasoningEfforts: [...model.capabilities.supportedReasoningEfforts] }
      : {})
  }));

  const bridgeStatuses: BridgeStatusSummary[] = [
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

  return {
    projects,
    agents,
    collabGroups,
    collabMembers,
    tasks,
    boardMessages,
    messages,
    diffs,
    approvals,
    models,
    configuredModels,
    providerCredentials,
    bridgeStatuses,
    permissionPolicy: cloneDefaultPermissionPolicy(),
    kbCollections,
    kbDocuments,
    kbExcerpts,
    inspectorTurns,
    compactions
  };
}
