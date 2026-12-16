import {
  ALL_REASONING_EFFORTS,
  clampSwarmMaxWorkers,
  computeOutputReserve,
  DEFAULT_EMBEDDING_PROVIDER_CONFIG,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES,
  DEFAULT_REASONING_EFFORTS,
  DEFAULT_SWARM_MAX_WORKERS,
  inferProviderAccountId,
  isAcpEngineType,
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  resolveModelThinkingSupport,
  type AcpAgentDescriptor,
  type AgentEngineType,
  type AgentInstanceSummary,
  type BridgeStatusSummary,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type CloudConnectionStatus,
  type ExecutionPermissionPolicy,
  type ExplicitReasoningEffort,
  type ExtractedDocumentFormat,
  type GeneralUserPreferences,
  type KbEmbeddingActiveStatus,
  type KbGetEmbeddingConfigRpcResult,
  type ModelProfile,
  type ModelTrustDomain,
  type PersistedChatItem,
  type PersistedInspectorTurn,
  type PersistedPendingApproval,
  type ProviderCredentialStatus,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderFetchedModelItem,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type ThinkingSupportMode,
  type UserChoiceOption,
  type UserChoiceRequest
} from '@fugue/protocol';
import type {
  ChatTurnMessage,
  InspectorTurnTelemetry,
  MultiAgentDiffCard,
  PendingToolApproval,
  PendingUserChoice
} from './demo-data';
import { RIGHT_PANEL_DEFAULT_WIDTH, clampRightPanelWidth } from './workbench-tabs-state';

export type ThemePreference = 'system' | 'dark' | 'light';
export type LocalePreference = 'system' | 'zh-CN' | 'en';
export type SendShortcutPreference = 'enter' | 'mod-enter';

export const STORAGE_KEYS = {
  theme: 'fugue.pref.theme',
  locale: 'fugue.pref.locale',
  sendShortcut: 'fugue.pref.sendShortcut',
  reasoningEffortByAgent: 'fugue.pref.reasoningEffortByAgent',
  autoDownloadUpdates: 'fugue.pref.autoDownloadUpdates',
  rightPanelWidth: 'fugue.pref.rightPanelWidth',
  pinnedAgentIds: 'fugue.pref.pinnedAgentIds'
} as const;

export const VALID_THEMES: ReadonlySet<string> = new Set<ThemePreference>(['system', 'dark', 'light']);
export const VALID_LOCALES: ReadonlySet<string> = new Set<LocalePreference>(['system', 'zh-CN', 'en']);
export const VALID_SHORTCUTS: ReadonlySet<string> = new Set<SendShortcutPreference>([
  'enter',
  'mod-enter'
]);

const SWARM_SLASH_PREFIX_REGEX = /^\/swarm(?:\s+|$)/i;

/**
 * Builds a collision-free scoped composite key for interactive approvals & user choices
 * (`${projectId}:${agentId}:${runId}:${callId}`), preventing fallback vendor call IDs such as
 * `gemini_call_0` from colliding across turns, runs, or agents.
 */
export function buildInteractionScopedKey(
  projectId: string,
  agentId: string,
  runId: string | undefined,
  callId: string
): string {
  return `${projectId}:${agentId}:${runId ?? ''}:${callId}`;
}

export function resolveInteractionScopedKey(entry: {
  scopedKey?: string;
  projectId: string;
  agentId: string;
  runId?: string;
  callId: string;
}): string {
  return (
    entry.scopedKey ??
    buildInteractionScopedKey(entry.projectId, entry.agentId, entry.runId, entry.callId)
  );
}

export function matchesInteractionKey(
  entry: {
    scopedKey?: string;
    projectId: string;
    agentId: string;
    runId?: string;
    callId: string;
  },
  keyOrCallId: string,
  scope?: { projectId?: string; agentId?: string; runId?: string }
): boolean {
  const entryKey = resolveInteractionScopedKey(entry);
  if (keyOrCallId === entryKey) {
    return true;
  }
  if (entry.callId !== keyOrCallId) {
    return false;
  }
  if (scope?.projectId !== undefined && entry.projectId !== scope.projectId) {
    return false;
  }
  if (scope?.agentId !== undefined && entry.agentId !== scope.agentId) {
    return false;
  }
  if (scope?.runId !== undefined && entry.runId !== undefined && entry.runId !== scope.runId) {
    return false;
  }
  return true;
}

export function defaultKbEmbeddingStatus(): KbEmbeddingActiveStatus {
  return {
    activeMode: 'hash',
    modelId: 'local-hash-256',
    dimensions: 256,
    configured: false
  };
}

export function defaultKbEmbeddingResult(): KbGetEmbeddingConfigRpcResult {
  return {
    config: { ...DEFAULT_EMBEDDING_PROVIDER_CONFIG },
    status: defaultKbEmbeddingStatus()
  };
}

export function inferFormatFromFileName(fileName: string): ExtractedDocumentFormat {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.pdf')) {
    return 'pdf';
  }
  if (lower.endsWith('.docx')) {
    return 'docx';
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return 'html';
  }
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
    return 'markdown';
  }
  return 'text';
}

export function generateClientId(prefix: string): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (randomUuid) {
    return `${prefix}-${randomUuid.replace(/-/g, '').slice(0, 12)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function classifyRunError(message: string): {
  isCredentialError: boolean;
  errorCode: 'missing_key' | 'auth_rejected' | 'generic';
} {
  if (
    /\bHTTP\s*(?:401|403)\b|\b401\b|\b403\b|unauthorized|forbidden|invalid_api_key|authentication_error|incorrect api key/i.test(
      message
    )
  ) {
    return { isCredentialError: true, errorCode: 'auth_rejected' };
  }
  if (/no api key|api key|credential|authentication|未配置|missing.*key/i.test(message)) {
    return { isCredentialError: true, errorCode: 'missing_key' };
  }
  return { isCredentialError: false, errorCode: 'generic' };
}

export function sortInspectorTurnsDesc(
  turns: readonly InspectorTurnTelemetry[]
): InspectorTurnTelemetry[] {
  return [...turns].sort((a, b) => b.timestamp - a.timestamp || b.turn - a.turn);
}

export function clonePermissionPolicy(
  policy?: ExecutionPermissionPolicy
): ExecutionPermissionPolicy {
  const source = policy ?? DEFAULT_EXECUTION_PERMISSION_POLICY;
  return {
    mode: normalizeExecutionPermissionMode(source.mode) ?? DEFAULT_EXECUTION_PERMISSION_POLICY.mode,
    workspaceWritePolicy: source.workspaceWritePolicy === 'ask' ? 'ask' : 'auto',
    allowSafeReadOnlyShell: Boolean(source.allowSafeReadOnlyShell),
    allowedCommandPrefixes: [...(source.allowedCommandPrefixes ?? [])],
    deniedCommandPatterns: [...(source.deniedCommandPatterns ?? [])]
  };
}

export function cloneGeneralPreferences(
  prefs?: Partial<GeneralUserPreferences>
): GeneralUserPreferences {
  return {
    customInstructions:
      typeof prefs?.customInstructions === 'string'
        ? prefs.customInstructions
        : DEFAULT_GENERAL_USER_PREFERENCES.customInstructions,
    defaultExpandThinking:
      typeof prefs?.defaultExpandThinking === 'boolean'
        ? prefs.defaultExpandThinking
        : DEFAULT_GENERAL_USER_PREFERENCES.defaultExpandThinking,
    desktopNotifications:
      typeof prefs?.desktopNotifications === 'boolean'
        ? prefs.desktopNotifications
        : DEFAULT_GENERAL_USER_PREFERENCES.desktopNotifications,
    ...(prefs?.swarmMaxWorkers !== undefined
      ? {
          swarmMaxWorkers: clampSwarmMaxWorkers(
            prefs.swarmMaxWorkers,
            DEFAULT_SWARM_MAX_WORKERS
          )
        }
      : {})
  };
}

export function hasSwarmSlashPrefix(text: string): boolean {
  return SWARM_SLASH_PREFIX_REGEX.test(text.trim());
}

export function resolveChoiceLabels(
  options: readonly UserChoiceOption[],
  selectedOptionIds: readonly string[]
): string[] {
  const labelById = new Map(options.map((opt) => [opt.id, opt.label]));
  return selectedOptionIds.map((id) => labelById.get(id) ?? id);
}

export function userChoiceRequestToPending(
  req: UserChoiceRequest,
  requestedAt = Date.now()
): PendingUserChoice {
  return {
    callId: req.callId,
    scopedKey: buildInteractionScopedKey(req.projectId, req.agentId, req.runId, req.callId),
    projectId: req.projectId,
    agentId: req.agentId,
    runId: req.runId,
    question: req.question,
    options: req.options.map((opt) => ({ ...opt })),
    allowMultiple: req.allowMultiple === true,
    allowCustomInput: req.allowCustomInput !== false,
    requestedAt
  };
}

export function sanitizeStringList(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of list) {
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export function cloneAttachments(
  attachments?: readonly ChatImageAttachment[]
): ChatImageAttachment[] | undefined {
  if (!attachments || attachments.length === 0) {
    return undefined;
  }
  return attachments.map((att) => ({ ...att }));
}

export function cloneFileAttachments(
  fileAttachments?: readonly ChatFileAttachment[]
): ChatFileAttachment[] | undefined {
  if (!fileAttachments || fileAttachments.length === 0) {
    return undefined;
  }
  return fileAttachments.map((att) => ({ ...att }));
}

export function isAssistantChatBubble(msg: ChatTurnMessage | undefined): msg is ChatTurnMessage {
  return Boolean(
    msg &&
      msg.role === 'assistant' &&
      (!msg.kind || msg.kind === 'chat') &&
      !msg.fallbackNotice
  );
}

/**
 * Merges canonical persisted history (`hydratedMessages`, already in SQLite `seq_order`)
 * with live in-flight messages for a busy/streaming agent WITHOUT duplicating persisted
 * turns (`stream-*` vs `run-*_msg_assistant_*`) and WITHOUT re-sorting `hydratedMessages`
 * by `createdAt` (which would misplace stale streaming bubbles into earlier turns).
 */
export function mergeHydratedWithLiveMessages(
  hydratedMessages: readonly ChatTurnMessage[],
  existingForAgent: readonly ChatTurnMessage[]
): ChatTurnMessage[] {
  if (existingForAgent.length === 0) {
    return [...hydratedMessages];
  }

  const hydratedIds = new Set<string>();
  const maxHydratedTurnByRun = new Map<string, number>();
  const hydratedToolCallIds = new Set<string>();
  const hydratedUserFingerprints = new Set<string>();
  const hydratedSystemFingerprints = new Set<string>();

  for (const msg of hydratedMessages) {
    hydratedIds.add(msg.id);
    if (msg.lastMessageId) {
      hydratedIds.add(msg.lastMessageId);
    }
    if (msg.role === 'assistant' && msg.runId) {
      const prevMax = maxHydratedTurnByRun.get(msg.runId) ?? -1;
      if (msg.turn > prevMax) {
        maxHydratedTurnByRun.set(msg.runId, msg.turn);
      }
    }
    if (msg.toolSteps) {
      for (const step of msg.toolSteps) {
        hydratedToolCallIds.add(step.callId);
      }
    }
    if (msg.role === 'user') {
      hydratedUserFingerprints.add(`${msg.runId ?? ''}:${msg.text}`);
    } else if (msg.kind && msg.kind !== 'chat') {
      hydratedSystemFingerprints.add(`${msg.runId ?? ''}:${msg.kind}:${msg.text}`);
    }
  }

  const unpersistedTail: ChatTurnMessage[] = [];
  for (const item of existingForAgent) {
    if (hydratedIds.has(item.id) || (item.lastMessageId && hydratedIds.has(item.lastMessageId))) {
      continue;
    }

    if (item.role === 'user') {
      if (hydratedUserFingerprints.has(`${item.runId ?? ''}:${item.text}`)) {
        continue;
      }
      unpersistedTail.push(item);
      continue;
    }

    if (item.role === 'assistant' && item.id.startsWith('stream-')) {
      const maxHydratedTurn = item.runId ? (maxHydratedTurnByRun.get(item.runId) ?? -1) : -1;
      const unpersistedRunningSteps = (item.toolSteps ?? []).filter(
        (step) => step.status === 'running' && !hydratedToolCallIds.has(step.callId)
      );
      if (maxHydratedTurn >= 0 && item.turn <= maxHydratedTurn) {
        if (unpersistedRunningSteps.length > 0) {
          unpersistedTail.push({
            ...item,
            thinking: undefined,
            text: '',
            toolSteps: unpersistedRunningSteps,
            streaming: true
          });
        }
        continue;
      }
      unpersistedTail.push(item);
      continue;
    }

    if (item.kind && item.kind !== 'chat') {
      if (hydratedSystemFingerprints.has(`${item.runId ?? ''}:${item.kind}:${item.text}`)) {
        continue;
      }
    }

    // Any remaining unpersisted live item (e.g. non-stream tail notice) appends chronologically at tail.
    if (item.streaming) {
      unpersistedTail.push(item);
    }
  }

  return unpersistedTail.length > 0
    ? [...hydratedMessages, ...unpersistedTail]
    : [...hydratedMessages];
}

/**
 * Coalesces per-file diff cards for an agent (`(projectId, agentId, filePath)`) so repeated
 * edits to the same file update one entry instead of stacking duplicate cards.
 */
export function coalesceAgentDiffCards(
  existing: readonly MultiAgentDiffCard[],
  incoming: MultiAgentDiffCard
): MultiAgentDiffCard[] {
  const normPath = incoming.filePath.trim();
  const filtered = existing.filter(
    (d) =>
      d.id !== incoming.id &&
      !(
        d.projectId === incoming.projectId &&
        d.agentId === incoming.agentId &&
        d.filePath.trim() === normPath
      )
  );
  return [...filtered, incoming];
}

export function persistedItemsToChatMessages(items: readonly PersistedChatItem[]): ChatTurnMessage[] {
  const result: ChatTurnMessage[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) {
      continue;
    }
    const base: ChatTurnMessage = {
      id: item.id,
      projectId: item.projectId,
      agentId: item.agentId,
      runId: item.runId,
      ...(item.modelId !== undefined ? { modelId: item.modelId } : {}),
      role: item.role,
      ...(item.kind !== undefined ? { kind: item.kind } : {}),
      turn: item.turn,
      ...(item.thinking !== undefined ? { thinking: item.thinking } : {}),
      text: item.text,
      ...(item.attachments && item.attachments.length > 0
        ? { attachments: cloneAttachments(item.attachments) }
        : {}),
      ...(item.fileAttachments && item.fileAttachments.length > 0
        ? {
            fileAttachments: item.fileAttachments.map((att) => ({ ...att }))
          }
        : {}),
      ...(item.hasCheckpoint ? { hasCheckpoint: true } : {}),
      ...(item.toolSteps && item.toolSteps.length > 0
        ? {
            toolSteps: item.toolSteps.map((step) => ({
              ...step,
              args: { ...step.args }
            }))
          }
        : {}),
      streaming: false,
      ...(item.fallbackNotice !== undefined ? { fallbackNotice: item.fallbackNotice } : {}),
      ...(item.errorDetail !== undefined ? { errorDetail: item.errorDetail } : {}),
      createdAt: item.createdAt
    };

    if (item.kind === 'error') {
      const detail = item.errorDetail ?? item.text;
      const classified = classifyRunError(detail);
      let failedPrompt: string | undefined;
      for (let j = i - 1; j >= 0; j -= 1) {
        const prev = items[j];
        if (!prev) {
          continue;
        }
        if (prev.role === 'user' && (prev.runId === item.runId || failedPrompt === undefined)) {
          failedPrompt = prev.text;
          if (prev.runId === item.runId) {
            break;
          }
        }
      }
      base.isCredentialError = classified.isCredentialError;
      base.errorCode = classified.errorCode;
      if (failedPrompt !== undefined) {
        base.failedPrompt = failedPrompt;
      }
    }

    // Merge consecutive zero-text assistant turns within the same run into one bubble,
    // recording `lastMessageId` so forking from the merged bubble preserves the final answer.
    const prevBubble = result[result.length - 1];
    if (
      prevBubble &&
      base.role === 'assistant' &&
      !base.kind &&
      !base.fallbackNotice &&
      prevBubble.role === 'assistant' &&
      !prevBubble.kind &&
      !prevBubble.fallbackNotice &&
      prevBubble.runId !== undefined &&
      prevBubble.runId === base.runId &&
      prevBubble.text.trim().length === 0
    ) {
      const mergedThinking =
        prevBubble.thinking && base.thinking
          ? `${prevBubble.thinking}\n\n${base.thinking}`
          : (base.thinking ?? prevBubble.thinking);
      const mergedSteps =
        prevBubble.toolSteps || base.toolSteps
          ? [...(prevBubble.toolSteps ?? []), ...(base.toolSteps ?? [])]
          : undefined;
      result[result.length - 1] = {
        ...prevBubble,
        lastMessageId: base.id,
        turn: Math.max(prevBubble.turn, base.turn),
        ...(base.modelId ? { modelId: base.modelId } : {}),
        ...(mergedThinking !== undefined ? { thinking: mergedThinking } : {}),
        text: base.text,
        ...(mergedSteps && mergedSteps.length > 0 ? { toolSteps: mergedSteps } : {})
      };
      continue;
    }

    result.push(base);
  }
  return result;
}

export function persistedTurnToTelemetry(turn: PersistedInspectorTurn): InspectorTurnTelemetry {
  return {
    id: turn.id,
    projectId: turn.projectId,
    agentId: turn.agentId,
    runId: turn.runId,
    turn: turn.turn,
    modelId: turn.modelId,
    estimatedInputTokens: turn.estimatedInputTokens,
    calibrationFactor: turn.calibrationFactor,
    effectiveContextLimit: turn.effectiveContextLimit,
    triggerThreshold: turn.triggerThreshold,
    cacheBreakpoints: [...turn.cacheBreakpoints],
    ...(turn.requestSnapshot !== undefined ? { requestSnapshot: turn.requestSnapshot } : {}),
    ...(turn.projection !== undefined ? { projection: turn.projection } : {}),
    ...(turn.usage !== undefined ? { usage: turn.usage } : {}),
    ...(turn.stopReason !== undefined ? { stopReason: turn.stopReason } : {}),
    ...(turn.ttftMs !== undefined ? { ttftMs: turn.ttftMs } : {}),
    ...(turn.totalLatencyMs !== undefined ? { totalLatencyMs: turn.totalLatencyMs } : {}),
    timestamp: turn.timestamp
  };
}

export function persistedApprovalToPending(
  approval: PersistedPendingApproval
): PendingToolApproval {
  return {
    callId: approval.callId,
    scopedKey: buildInteractionScopedKey(
      approval.projectId,
      approval.agentId,
      approval.runId,
      approval.callId
    ),
    projectId: approval.projectId,
    agentId: approval.agentId,
    runId: approval.runId,
    toolName: approval.toolName,
    args: { ...approval.args },
    requestedAt: approval.requestedAt,
    status: 'pending'
  };
}

export function mergeReasoningEffortsFromAgents(
  current: Readonly<Record<string, ReasoningEffortLevel>>,
  agents: readonly AgentInstanceSummary[]
): Record<string, ReasoningEffortLevel> {
  let changed = false;
  const next: Record<string, ReasoningEffortLevel> = { ...current };
  for (const agent of agents) {
    const normalized = normalizeReasoningEffort(agent.reasoningEffort);
    if (normalized !== undefined && next[agent.agentId] !== normalized) {
      next[agent.agentId] = normalized;
      changed = true;
    }
  }
  return changed ? next : (current as Record<string, ReasoningEffortLevel>);
}

export function omitRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) {
    return record;
  }
  const next = { ...record };
  delete next[key];
  return next;
}

export function groupMessagesByAgent(
  messages: readonly ChatTurnMessage[]
): Record<string, ChatTurnMessage[]> {
  const grouped: Record<string, ChatTurnMessage[]> = {};
  for (const msg of messages) {
    const bucket = grouped[msg.agentId];
    if (bucket) {
      bucket.push(msg);
    } else {
      grouped[msg.agentId] = [msg];
    }
  }
  return grouped;
}

export function sameMessageArray(
  prev: readonly ChatTurnMessage[] | undefined,
  next: readonly ChatTurnMessage[]
): boolean {
  if (!prev || prev.length !== next.length) {
    return false;
  }
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i] !== next[i]) {
      return false;
    }
  }
  return true;
}

export function reconcileMessagesByAgent(
  prevMap: Record<string, ChatTurnMessage[]>,
  nextMessages: readonly ChatTurnMessage[]
): Record<string, ChatTurnMessage[]> {
  const grouped = groupMessagesByAgent(nextMessages);
  const nextMap: Record<string, ChatTurnMessage[]> = {};
  const nextKeys = Object.keys(grouped);
  const prevKeys = Object.keys(prevMap);
  let changed = nextKeys.length !== prevKeys.length;

  for (const agentId of nextKeys) {
    const candidate = grouped[agentId]!;
    const existing = prevMap[agentId];
    if (sameMessageArray(existing, candidate)) {
      nextMap[agentId] = existing!;
    } else {
      nextMap[agentId] = candidate;
      changed = true;
    }
  }

  return changed ? nextMap : prevMap;
}

export function getSafeStorage(): Storage | undefined {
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

export function readStoredPreference<T extends string>(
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

export function writeStoredValue(key: string, value: string): void {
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

export function readStoredBooleanPreference(key: string, fallback: boolean): boolean {
  const storage = getSafeStorage();
  if (!storage) {
    return fallback;
  }
  try {
    const raw = storage.getItem(key);
    if (raw === 'true') {
      return true;
    }
    if (raw === 'false') {
      return false;
    }
  } catch {
    // Ignore read failure.
  }
  return fallback;
}

export function readStoredRightPanelWidth(): number {
  const storage = getSafeStorage();
  if (!storage) {
    return RIGHT_PANEL_DEFAULT_WIDTH;
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.rightPanelWidth);
    if (!raw) {
      return RIGHT_PANEL_DEFAULT_WIDTH;
    }
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) {
      return clampRightPanelWidth(parsed);
    }
  } catch {
    // Ignore read failure.
  }
  return RIGHT_PANEL_DEFAULT_WIDTH;
}

export function readStoredReasoningMap(): Record<string, ReasoningEffortLevel> {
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

export function readStoredPinnedAgentIds(): string[] {
  const storage = getSafeStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.pinnedAgentIds);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string') {
        const clean = item.trim();
        if (clean.length > 0 && !seen.has(clean)) {
          seen.add(clean);
          result.push(clean);
        }
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function sortAgentsWithPinnedFirst(
  agents: readonly AgentInstanceSummary[],
  pinnedAgentIds: readonly string[]
): AgentInstanceSummary[] {
  if (pinnedAgentIds.length === 0) {
    return [...agents];
  }
  const pinOrder = new Map<string, number>();
  pinnedAgentIds.forEach((id, idx) => {
    pinOrder.set(id, idx);
  });
  const pinned: AgentInstanceSummary[] = [];
  const unpinned: AgentInstanceSummary[] = [];
  for (const agent of agents) {
    if (pinOrder.has(agent.agentId)) {
      pinned.push(agent);
    } else {
      unpinned.push(agent);
    }
  }
  pinned.sort((a, b) => (pinOrder.get(a.agentId) ?? 0) - (pinOrder.get(b.agentId) ?? 0));
  return [...pinned, ...unpinned];
}

export function normalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  const stripped = trimmed.replace(/[\\/]+$/, '');
  return stripped.length > 0 ? stripped : trimmed;
}

export function extractFolderBasename(workspaceRoot: string): string {
  const normalized = normalizeWorkspacePath(workspaceRoot);
  const segments = normalized.split(/[\\/]+/).filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? 'Workspace';
}

export function isGenericAgentTitle(displayName: string): boolean {
  const trimmed = displayName.trim();
  return (
    trimmed.length === 0 ||
    trimmed === 'New Chat' ||
    trimmed === '新对话' ||
    trimmed.startsWith('Chat ') ||
    trimmed.startsWith('对话 ')
  );
}

export function deriveAgentTitleFromPrompt(prompt: string, maxChars = 24): string {
  const cleanedPrompt = prompt.trim().replace(/^\/swarm\s+/i, '');
  const source = cleanedPrompt.length > 0 ? cleanedPrompt : prompt;
  const firstNonEmptyLine =
    source
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .find((line) => line.length > 0) ?? source.replace(/\s+/g, ' ').trim();

  if (firstNonEmptyLine.length <= maxChars) {
    return firstNonEmptyLine;
  }
  return `${firstNonEmptyLine.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function clampSweetSpot(
  effectiveContextLimit: number,
  maxContextWindow: number,
  maxOutputTokens: number
): number {
  const reserve = computeOutputReserve({ maxOutputTokens });
  const minValid = Math.min(maxContextWindow, reserve + 4_096);
  return Math.min(maxContextWindow, Math.max(minValid, Math.round(effectiveContextLimit)));
}

export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 4) {
    return '****';
  }
  return `****${trimmed.slice(-4)}`;
}

export function defaultProviderCredentials(): ProviderCredentialStatus[] {
  return [
    { provider: 'openai-compat', configured: false, source: 'none' },
    { provider: 'anthropic', configured: false, source: 'none' },
    { provider: 'gemini', configured: false, source: 'none' }
  ];
}

export function defaultProviderAccounts(): ProviderCredentialStatus[] {
  return [
    { provider: 'openai-compat', providerId: 'openai', configured: false, source: 'none' },
    { provider: 'openai-compat', providerId: 'deepseek', configured: false, source: 'none' },
    { provider: 'anthropic', providerId: 'anthropic', configured: false, source: 'none' },
    { provider: 'gemini', providerId: 'gemini', configured: false, source: 'none' },
    { provider: 'openai-compat', providerId: 'custom', configured: false, source: 'none' }
  ];
}

export function deriveAccountsFromFamilyCredentials(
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

export function defaultDisabledBridgeStatuses(): BridgeStatusSummary[] {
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

export function defaultAcpAgentDescriptors(): AcpAgentDescriptor[] {
  const defaultCaps = {
    supportsInteractiveApproval: true,
    supportsSessionHistory: true,
    supportsMidRunModelSwitch: true,
    supportsTokenUsage: true
  };
  return [
    {
      engineType: 'acp:claude-code',
      presetId: 'claude-code',
      id: 'claude-code',
      displayName: 'Claude Code',
      description: 'Reuse your local Anthropic Claude Code subscription and native tools.',
      enabled: false,
      available: false,
      command: 'claude',
      args: ['--acp'],
      defaultModel: 'claude-sonnet-4-5',
      capabilities: { ...defaultCaps }
    },
    {
      engineType: 'acp:codex',
      presetId: 'codex',
      id: 'codex',
      displayName: 'Codex',
      description: 'Reuse your local OpenAI ChatGPT / Codex subscription and workspace tools.',
      enabled: false,
      available: false,
      command: 'codex',
      args: ['--acp'],
      defaultModel: 'gpt-5.3-codex',
      capabilities: { ...defaultCaps }
    },
    {
      engineType: 'acp:gemini',
      presetId: 'gemini',
      id: 'gemini',
      displayName: 'Gemini CLI',
      description: 'Reuse your local Google Gemini CLI subscription and file tools.',
      enabled: false,
      available: false,
      command: 'gemini',
      args: ['--experimental-acp'],
      defaultModel: 'gemini-2.5-pro',
      capabilities: { ...defaultCaps }
    },
    {
      engineType: 'acp:dsh',
      presetId: 'dsh',
      id: 'dsh',
      displayName: 'DeepSeek Harness',
      description: 'Connect your local DeepSeek CLI harness over ACP.',
      enabled: false,
      available: false,
      command: 'dsh',
      args: ['--profile', 'acp'],
      defaultModel: 'deepseek-reasoner',
      capabilities: { ...defaultCaps }
    },
    {
      engineType: 'acp:opencode',
      presetId: 'opencode',
      id: 'opencode',
      displayName: 'OpenCode',
      description: 'Connect your local OpenCode agent directly over ACP.',
      enabled: false,
      available: false,
      command: 'opencode',
      args: ['acp'],
      defaultModel: 'gpt-4.1',
      capabilities: { ...defaultCaps }
    }
  ];
}

export function defaultCloudConnectionStatus(): CloudConnectionStatus {
  return {
    loggedIn: false,
    serverUrl: 'https://cloud.fugue.dev',
    deviceId: 'local-device',
    deviceName: 'This Device',
    hostRelayEnabled: false,
    relayConnected: false,
    e2eeUnlocked: false,
    availableOAuthProviders: ['github', 'google', 'apple'],
    devices: []
  };
}

export function inferTrustDomainFromBaseUrl(baseUrl?: string): ModelTrustDomain {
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

export function defaultDialectForProvider(provider: ProviderFamily): ProviderDialect {
  if (provider === 'anthropic') {
    return 'anthropic-messages';
  }
  if (provider === 'gemini') {
    return 'gemini-native';
  }
  return 'openai-standard';
}

export function createDemoFetchedModels(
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

export function syncModelProfileFromConfig(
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
  if (engineType === 'bridge:codex' || engineType === 'acp:codex') {
    return {
      mode: 'effort_levels',
      efforts: ALL_REASONING_EFFORTS
    };
  }
  if (engineType === 'bridge:opencode' || isAcpEngineType(engineType)) {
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

export function clampEffortForCapability(
  engineType: AgentEngineType,
  modelId: string,
  requested: ReasoningEffortLevel | undefined,
  models: readonly ModelProfile[],
  configuredModels: readonly ProviderModelConfigItem[]
): ReasoningEffortLevel {
  const normalized = normalizeReasoningEffort(requested) ?? 'default';
  const cap = resolveActiveThinkingCapability(engineType, modelId, models, configuredModels);
  if (cap.mode !== 'effort_levels') {
    return 'default';
  }
  if (normalized === 'default' || cap.efforts.includes(normalized)) {
    return normalized;
  }
  return 'default';
}
