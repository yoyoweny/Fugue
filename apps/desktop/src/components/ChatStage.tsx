import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  ArrowClockwise,
  ArrowRight,
  ArrowUUpLeft,
  Bug,
  CaretDown,
  CaretRight,
  Check,
  Compass,
  Copy,
  FileText,
  FolderOpen,
  GitBranch,
  GitFork,
  Key,
  Laptop,
  ListChecks,
  PencilSimple,
  WarningCircle
} from '@phosphor-icons/react';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  isValidAgentEngineType,
  normalizeReasoningEffort,
  type AcpAgentDescriptor,
  type AgentEngineType,
  type AgentInstanceSummary,
  type AgentPlanSnapshot,
  type BridgeStatusSummary,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type CloudConnectionStatus,
  type ExecutionPermissionMode,
  type ExecutionPermissionPolicy,
  type ModelProfile,
  type ProjectInspectGitRpcResult,
  type ProjectWorkspace,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type SessionExtractFileAttachmentRpcParams,
  type SessionExtractFileAttachmentRpcResult,
  type UserChoiceAnswer,
  type WorkspaceIsolationMode,
  type WorkspaceTreeEntry
} from '@fugue/protocol';
import { pickChatAttachments } from '../services/desktop-bridge';
import {
  formatEffortLabel,
  formatEngineLabel,
  getMessages,
  type EffectiveLocale
} from '../i18n';
import type {
  ArtifactPreviewLanguage,
  ChatTurnMessage,
  MultiAgentDiffCard,
  PendingToolApproval,
  PendingUserChoice,
  ResolvedUserChoice
} from '../state/demo-data';
import type { SweetSpotGaugeMetrics } from '../state/inspector-metrics';
import {
  buildInteractionScopedKey,
  inferFormatFromFileName,
  resolveInteractionScopedKey
} from '../state/store-helpers';
import {
  GENERAL_PROJECT_ID,
  resolveActiveThinkingCapability,
  type AgentRunActivity,
  type NewChatDraftState,
  type PersistedUnsentAttachments,
  type RemoteExecutionTarget,
  type SendShortcutPreference,
  type UpdateAgentConfigPatch
} from '../state/workbench-store';
import {
  ApprovalCardsList,
  PendingChoicesList,
  ResolvedChoicesStrip
} from './chat/ApprovalChoiceCards';
import {
  ChatComposer,
  MAX_FILE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENTS,
  MAX_TEXT_FILE_EXTRACT_CHARS,
  SUPPORTED_IMAGE_MIME_TYPES
} from './chat/ChatComposer';
import { PlanStepsBar } from './chat/PlanStepsBar';
import {
  ThinkingBlock,
  ToolTimelineBlock,
  renderUnifiedDiff,
  shortenHomePath
} from './chat/ToolStepTimeline';
import { MarkdownContent, hasRichMarkdownOrMath } from './MarkdownContent';
import { TurnMinimap, type TurnMinimapEntry } from './TurnMinimap';
import { FugueMark } from './ui/FugueMark';
import type { SelectMenuOption } from './ui/SelectMenu';

export const DEFAULT_VISIBLE_MESSAGE_WINDOW = 80;
const MESSAGE_WINDOW_INCREMENT = 80;

export interface ChatStageProps {
  locale: EffectiveLocale;
  activeAgent: AgentInstanceSummary | null;
  newChatDraft?: NewChatDraftState | null;
  projects?: ProjectWorkspace[];
  draftProjectGit?: ProjectInspectGitRpcResult;
  draftProjectGitLoading?: boolean;
  workspaceTree?: WorkspaceTreeEntry[];
  onRequestWorkspaceTree?: () => void;
  allAgents?: AgentInstanceSummary[];
  projectAgents: AgentInstanceSummary[];
  enabledModels: ProviderModelConfigItem[];
  enabledBridges: BridgeStatusSummary[];
  acpAgents?: readonly AcpAgentDescriptor[];
  cloudStatus?: CloudConnectionStatus;
  activeRemoteTarget?: RemoteExecutionTarget | null;
  onRemoteTargetChange?: (composerKey: string, target: RemoteExecutionTarget | null) => void;
  models: ModelProfile[];
  sendShortcut: SendShortcutPreference;
  reasoningEffort: ReasoningEffortLevel;
  permissionPolicy?: ExecutionPermissionPolicy;
  permissionMode?: ExecutionPermissionMode;
  defaultExpandThinking?: boolean;
  showProjectionHint?: boolean;
  pendingComposerInsert?: {
    agentId: string;
    text: string;
    nonce: number;
    mode?: 'append' | 'replace';
  } | null;
  onConsumeComposerInsert?: () => void;
  previousDraft?: string;
  onRestorePreviousDraft?: () => void;
  onDismissPreviousDraft?: () => void;
  composerFocusNonce?: number;
  latestGauge?: SweetSpotGaugeMetrics;
  messages: ChatTurnMessage[];
  activeActivity?: AgentRunActivity;
  diffs: MultiAgentDiffCard[];
  approvals: PendingToolApproval[];
  pendingChoices?: PendingUserChoice[];
  resolvedChoices?: ResolvedUserChoice[];
  activePlan?: AgentPlanSnapshot | null;
  onApprovePlan?: () => void | Promise<void>;
  onDismissPlan?: () => void;
  onCompactSession?: (focus?: string) => void | Promise<void>;
  onPreviewArtifact?: (lang: ArtifactPreviewLanguage, code: string) => void;
  onExtractFileAttachment?: (
    params: SessionExtractFileAttachmentRpcParams
  ) => Promise<SessionExtractFileAttachmentRpcResult | null>;
  initialScrollTop?: number;
  onScrollTopChange?: (agentId: string, scrollTop: number) => void;
  persistedDraftsByKey?: Readonly<Record<string, string>>;
  persistedAttachmentsByKey?: Readonly<Record<string, PersistedUnsentAttachments>>;
  onPersistDraft?: (composerKey: string, text: string) => void;
  onPersistAttachments?: (composerKey: string, next: PersistedUnsentAttachments) => void;
  onSubmitChoice?: (callIdOrScopedKey: string, answer: UserChoiceAnswer) => void | Promise<void>;
  swarmMode?: boolean;
  onToggleSwarmMode?: () => void;
  onSendPrompt: (
    prompt: string,
    attachments?: readonly ChatImageAttachment[],
    fileAttachments?: readonly ChatFileAttachment[]
  ) => void | Promise<void>;
  onRetryFailedMessage?: (errorMsgId: string, prompt: string) => void | Promise<void>;
  onAbortRun?: (agentId: string) => void;
  onForkFromMessage?: (
    messageId: string,
    meta?: { lastMessageId?: string; runId?: string }
  ) => void | Promise<void>;
  onRewindToMessage?: (
    messageId: string,
    currentUnsentDraft?: string,
    options?: { restoreFiles?: boolean }
  ) => void | Promise<void>;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onResolveApproval: (
    callIdOrScopedKey: string,
    approved: boolean,
    feedback?: string,
    rememberForSession?: boolean
  ) => void;
  onSelectAgent: (agentId: string) => void;
  onOpenSettings: () => void;
  onOpenPermissionSettings?: () => void;
  onOpenInspector: () => void;
  onNewStandaloneChat: () => void;
  onUpdateAgentConfig: (agentId: string, patch: UpdateAgentConfigPatch) => Promise<void>;
  onChangePermissionMode?: (mode: ExecutionPermissionMode) => void;
  onDraftProjectChange?: (projectId: string | null) => void;
  onDraftAddProject?: () => void;
  onDraftBranchChange?: (branch: string | null) => void;
  onDraftIsolationChange?: (mode: WorkspaceIsolationMode) => void;
  onDraftModelChange?: (engineType: AgentEngineType, modelId: string) => void;
  onDraftEffortChange?: (effort: ReasoningEffortLevel) => void;
}

function resolveAssistantDisplayName(
  msgModelId: string | undefined,
  agentModelId: string | undefined,
  enabledModels: readonly ProviderModelConfigItem[],
  models: readonly ModelProfile[],
  acpAgents?: readonly AcpAgentDescriptor[]
): string {
  const targetModelId = (msgModelId ?? agentModelId ?? '').trim();
  if (!targetModelId) {
    return 'Fugue';
  }
  const configured = enabledModels.find((item) => item.modelId === targetModelId);
  if (configured?.displayName) {
    return configured.displayName;
  }
  const profile = models.find((item) => item.id === targetModelId);
  if (profile?.displayName) {
    return profile.displayName;
  }
  const acpMatch = acpAgents?.find(
    (item) =>
      item.id === targetModelId ||
      item.defaultModel === targetModelId ||
      item.engineType === targetModelId
  );
  if (acpMatch?.displayName) {
    return acpMatch.displayName;
  }
  return targetModelId;
}

export function buildEngineModelKey(engineType: AgentEngineType, modelId: string): string {
  return `${engineType}::${modelId}`;
}

export function buildRemoteEngineKey(
  deviceId: string,
  engineType: AgentEngineType,
  modelId: string
): string {
  return `remote::${deviceId}::${engineType}::${modelId}`;
}

export function parseRemoteEngineKey(
  encoded: string
): { deviceId: string; engineType: AgentEngineType; modelId: string } | null {
  if (!encoded.startsWith('remote::')) {
    return null;
  }
  const parts = encoded.split('::');
  if (parts.length < 4) {
    return null;
  }
  const deviceId = (parts[1] ?? '').trim();
  const engineTypeRaw = (parts[2] ?? '').trim();
  const modelId = parts.slice(3).join('::').trim();
  if (!deviceId || !isValidAgentEngineType(engineTypeRaw) || !modelId) {
    return null;
  }
  return {
    deviceId,
    engineType: engineTypeRaw,
    modelId
  };
}

export interface BuildGroupedModelSelectorOptionsInput {
  locale: EffectiveLocale;
  acpAgents?: readonly AcpAgentDescriptor[];
  enabledBridges: readonly BridgeStatusSummary[];
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  cloudStatus?: CloudConnectionStatus;
  effectiveEngineType: AgentEngineType;
  effectiveModelId: string;
  activeRemoteTarget?: RemoteExecutionTarget | null;
}

/**
 * Builds the 3-bucket human-centric composer engine/model selector options:
 * 1. Native Agents · Local Subscription (enabled ACP agents + non-duplicate legacy bridges)
 * 2. Other Online Devices (online Host-Node peers over E2EE Cloud Relay)
 * 3. Direct API Models (enabled native API models)
 * Empty buckets are omitted automatically; the active selection is always preserved.
 */
export function buildGroupedModelSelectorOptions({
  locale,
  acpAgents = [],
  enabledBridges,
  enabledModels,
  models,
  cloudStatus,
  effectiveEngineType,
  effectiveModelId,
  activeRemoteTarget
}: BuildGroupedModelSelectorOptionsInput): SelectMenuOption<string>[] {
  const m = getMessages(locale);
  const opts: SelectMenuOption<string>[] = [];
  const seenValues = new Set<string>();

  const pushUnique = (opt: SelectMenuOption<string>): void => {
    if (seenValues.has(opt.value)) {
      return;
    }
    seenValues.add(opt.value);
    opts.push(opt);
  };

  // Bucket 1: Native Agents · Local Subscription (ACP + deduped legacy bridges)
  const activeAcpAgents = acpAgents.filter((agent) => agent.enabled && agent.available);
  const coveredLegacyEngines = new Set<string>();
  for (const agent of activeAcpAgents) {
    if (agent.engineType === 'acp:codex' || agent.presetId === 'codex') {
      coveredLegacyEngines.add('bridge:codex');
    }
    if (agent.engineType === 'acp:opencode' || agent.presetId === 'opencode') {
      coveredLegacyEngines.add('bridge:opencode');
    }
    const modelId = agent.defaultModel?.trim() || agent.id;
    pushUnique({
      value: buildEngineModelKey(agent.engineType, modelId),
      label: agent.displayName || formatEngineLabel(agent.engineType, locale),
      group: m.composer.engineGroupLocalAcp,
      badge: agent.quotaExhausted ? m.composer.quotaFallbackBadge : m.composer.subscriptionBadge,
      badgeTone: agent.quotaExhausted ? 'amber' : 'muted'
    });
  }

  for (const bridge of enabledBridges) {
    if (coveredLegacyEngines.has(bridge.engineType)) {
      continue;
    }
    const bridgeModel = bridge.model ?? enabledModels[0]?.modelId ?? 'gpt-4.1';
    pushUnique({
      value: buildEngineModelKey(bridge.engineType, bridgeModel),
      label: formatEngineLabel(bridge.engineType, locale),
      group: m.composer.engineGroupLocalAcp,
      badge: bridge.quotaExhausted ? m.composer.quotaFallbackBadge : m.composer.subscriptionBadge,
      badgeTone: bridge.quotaExhausted ? 'amber' : 'muted'
    });
  }

  // Bucket 2: My Other Online Devices (Host-Node peers over E2EE Relay)
  const remoteHostDevices =
    cloudStatus?.loggedIn && Array.isArray(cloudStatus.devices)
      ? cloudStatus.devices.filter(
          (device) =>
            device.online &&
            device.isHostNode &&
            device.deviceId !== cloudStatus.deviceId
        )
      : [];

  for (const device of remoteHostDevices) {
    const availableEngines = device.engines.filter((eng) => eng.available);
    const remoteIcon = (
      <span className="inline-flex items-center gap-1">
        <Laptop
          size={13}
          weight="regular"
          className="text-[var(--ink-secondary)]"
          aria-hidden="true"
        />
        <span
          aria-hidden="true"
          className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--tone-emerald)]"
        />
      </span>
    );
    if (availableEngines.length > 0) {
      for (const eng of availableEngines) {
        const modelId = eng.modelId?.trim() || eng.engineType;
        pushUnique({
          value: buildRemoteEngineKey(device.deviceId, eng.engineType, modelId),
          label: `${device.name} · ${eng.displayName || formatEngineLabel(eng.engineType, locale)}`,
          group: m.composer.engineGroupRemoteDevices,
          icon: remoteIcon
        });
      }
    } else {
      pushUnique({
        value: buildRemoteEngineKey(device.deviceId, 'native', 'default'),
        label: device.name,
        group: m.composer.engineGroupRemoteDevices,
        icon: remoteIcon
      });
    }
  }

  // Bucket 3: Direct API Models
  for (const model of enabledModels) {
    pushUnique({
      value: buildEngineModelKey('native', model.modelId),
      label: model.displayName,
      group: m.composer.engineGroupDirectApi
    });
  }

  // Preserve the currently selected option if it isn't in the active pools (e.g. archived/disabled model)
  if (activeRemoteTarget) {
    const activeRemoteVal = buildRemoteEngineKey(
      activeRemoteTarget.deviceId,
      activeRemoteTarget.engineType,
      activeRemoteTarget.modelId
    );
    if (!seenValues.has(activeRemoteVal)) {
      opts.unshift({
        value: activeRemoteVal,
        label: `${activeRemoteTarget.deviceName} · ${activeRemoteTarget.displayName}`,
        group: m.composer.engineGroupRemoteDevices
      });
      seenValues.add(activeRemoteVal);
    }
  } else if (effectiveModelId) {
    const currentLocalVal = buildEngineModelKey(effectiveEngineType, effectiveModelId);
    const isCurrentMatched =
      seenValues.has(currentLocalVal) ||
      (effectiveEngineType !== 'native' &&
        (activeAcpAgents.some((a) => a.engineType === effectiveEngineType) ||
          enabledBridges.some((b) => b.engineType === effectiveEngineType)));
    if (!isCurrentMatched) {
      opts.unshift({
        value: currentLocalVal,
        label:
          effectiveEngineType !== 'native'
            ? formatEngineLabel(effectiveEngineType, locale)
            : resolveAssistantDisplayName(effectiveModelId, undefined, enabledModels, models, acpAgents)
      });
      seenValues.add(currentLocalVal);
    }
  }

  return opts;
}

function formatMessageClockTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  if (typeof document === 'undefined') {
    return false;
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

interface ChatMessageRowProps {
  msg: ChatTurnMessage;
  locale: EffectiveLocale;
  userTurnIndex?: number;
  assistantModelLabel: string;
  isLatestAssistant: boolean;
  isActivelyThinking: boolean;
  canFork: boolean;
  canRewind: boolean;
  isActionBusy: boolean;
  defaultExpandThinking: boolean;
  canRetryError: boolean;
  retryPrompt?: string;
  resolvedChoices?: readonly ResolvedUserChoice[];
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onPreviewArtifact?: (lang: ArtifactPreviewLanguage, code: string) => void;
  onOpenSettings: () => void;
  onRetryError: (errorMsgId: string, prompt: string) => void;
  onForkFromMessage: (
    messageId: string,
    meta?: { lastMessageId?: string; runId?: string }
  ) => void;
  onRewindToMessage: (messageId: string, hasCheckpoint?: boolean) => void;
}

const ChatMessageRow = memo(function ChatMessageRow({
  msg,
  locale,
  userTurnIndex,
  assistantModelLabel,
  isLatestAssistant,
  isActivelyThinking,
  canFork,
  canRewind,
  isActionBusy,
  defaultExpandThinking,
  canRetryError,
  retryPrompt,
  resolvedChoices,
  onOpenCitation,
  onPreviewArtifact,
  onOpenSettings,
  onRetryError,
  onForkFromMessage,
  onRewindToMessage
}: ChatMessageRowProps) {
  const m = getMessages(locale);
  const settledClass = msg.streaming ? '' : 'fg-msg-row-settled';
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const handleCopyMessage = useCallback(async () => {
    const ok = await copyTextToClipboard(msg.text);
    if (!ok) {
      return;
    }
    setCopied(true);
    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
    }, 1_800);
  }, [msg.text]);

  const timeLabel = formatMessageClockTime(msg.createdAt);

  if (msg.kind === 'error') {
    const errorHeading =
      msg.errorCode === 'missing_key'
        ? m.chat.missingKeyErrorTitle
        : msg.errorCode === 'auth_rejected'
          ? m.chat.authRejectedErrorTitle
          : msg.isCredentialError
            ? m.chat.credentialErrorTitle
            : m.chat.errorTitle;
    const showSettingsAction = Boolean(
      msg.isCredentialError ||
        msg.errorCode === 'missing_key' ||
        msg.errorCode === 'auth_rejected'
    );

    return (
      <div
        role="alert"
        className={`flex flex-col gap-2.5 rounded-xl bg-[var(--tone-rose-soft)] px-4 py-3 text-[13px] ${settledClass}`}
      >
        <div className="flex items-start gap-2.5">
          <WarningCircle
            size={16}
            weight="fill"
            className="mt-0.5 shrink-0 text-[var(--tone-rose)]"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1 flex flex-col gap-1">
            <span className="font-medium text-[var(--tone-rose)]">
              {errorHeading}
            </span>
            <p className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-[var(--ink-primary)] opacity-90">
              {msg.errorDetail ?? msg.text}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pl-6">
          {showSettingsAction && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
            >
              <Key size={13} weight="regular" aria-hidden="true" />
              <span>{m.chat.openProviderSettings}</span>
            </button>
          )}
          {canRetryError && retryPrompt && (
            <button
              type="button"
              onClick={() => onRetryError(msg.id, retryPrompt)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-elevated)] px-3 py-1 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
            >
              <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
              <span>{m.chat.retryPrompt}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (msg.kind === 'aborted') {
    return (
      <div
        role="status"
        className={`text-[12px] text-[var(--ink-muted)] select-none ${settledClass}`}
      >
        {m.chat.abortedNotice}
      </div>
    );
  }

  if (msg.kind === 'bridge_fallback' || msg.fallbackNotice) {
    const notice = msg.fallbackNotice;
    return (
      <div
        role="status"
        className={`flex items-center gap-2.5 rounded-lg bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--tone-amber)] ${settledClass}`}
      >
        <WarningCircle size={15} weight="fill" className="shrink-0" aria-hidden="true" />
        <span>
          {notice
            ? m.chat.fallbackBanner(
                formatEngineLabel(notice.fromEngine, locale),
                notice.toModelId,
                notice.detail
              )
            : msg.text}
        </span>
      </div>
    );
  }

  if (msg.role === 'user') {
    const richUserContent = hasRichMarkdownOrMath(msg.text);
    const hasAttachments = Boolean(msg.attachments && msg.attachments.length > 0);
    const hasFileAttachments = Boolean(msg.fileAttachments && msg.fileAttachments.length > 0);
    const copyLabel = copied ? m.chat.copiedMessage : m.chat.copyMessage;
    const undoLabel = m.chat.undoToHere;
    return (
      <div
        data-turn-msg-id={msg.id}
        data-turn-index={userTurnIndex}
        className={`group/msg scroll-mt-5 flex flex-col items-end ${settledClass}`}
      >
        <article
          className={`${
            richUserContent ? 'max-w-[85%]' : 'max-w-[80%]'
          } rounded-2xl rounded-br-sm bg-[var(--surface-user)] px-4 py-2.5 text-[14px] text-[var(--ink-primary)]`}
        >
          {hasAttachments && msg.attachments && (
            <div
              className={`flex flex-wrap gap-1.5 ${msg.text.length > 0 || hasFileAttachments ? 'mb-1.5' : ''}`}
            >
              {msg.attachments.map((att, idx) => (
                <img
                  key={att.id ?? `${msg.id}-att-${idx}`}
                  src={`data:${att.mimeType};base64,${att.dataBase64}`}
                  alt={att.fileName ?? `Attachment ${idx + 1}`}
                  className="max-h-[160px] max-w-[200px] rounded-lg object-cover ring-1 ring-inset ring-[var(--edge-whisper)]"
                />
              ))}
            </div>
          )}
          {hasFileAttachments && msg.fileAttachments && (
            <div
              data-testid="user-msg-file-attachments"
              className={`flex flex-wrap gap-1.5 ${msg.text.length > 0 ? 'mb-1.5' : ''}`}
            >
              {msg.fileAttachments.map((fileAtt) => (
                <span
                  key={fileAtt.id}
                  title={fileAtt.fileName}
                  className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 py-1 text-[12px] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)]"
                >
                  <FileText
                    size={13}
                    weight="regular"
                    className="shrink-0 text-[var(--ink-muted)]"
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium">{fileAtt.fileName}</span>
                  <span className="shrink-0 font-mono text-[10px] uppercase text-[var(--ink-muted)]">
                    {fileAtt.format}
                  </span>
                </span>
              ))}
            </div>
          )}
          {msg.text.length > 0 &&
            (richUserContent ? (
              <MarkdownContent
                compact
                text={msg.text}
                onOpenCitation={onOpenCitation}
                copyLabel={m.common.copy}
                copiedLabel={m.common.copied}
              />
            ) : (
              <div className="whitespace-pre-wrap break-words leading-relaxed">
                {msg.text}
              </div>
            ))}
        </article>

        <div
          data-testid="user-msg-actions"
          className="mt-1 flex h-6 items-center justify-end gap-1 pr-0.5 opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 transition-opacity duration-150"
        >
          <span className="mr-0.5 text-[11.5px] tabular-nums text-[var(--ink-muted)]">
            {timeLabel}
          </span>
          {msg.text.length > 0 && (
            <button
              type="button"
              aria-label={copyLabel}
              title={copyLabel}
              onClick={() => void handleCopyMessage()}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              {copied ? (
                <Check
                  size={13.5}
                  weight="bold"
                  className="text-[var(--tone-emerald)]"
                  aria-hidden="true"
                />
              ) : (
                <Copy size={13.5} weight="regular" aria-hidden="true" />
              )}
            </button>
          )}
          {canRewind && (
            <div className="relative group/undo">
              <button
                type="button"
                disabled={isActionBusy}
                aria-label={undoLabel}
                onClick={() => onRewindToMessage(msg.id, Boolean(msg.hasCheckpoint))}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ArrowUUpLeft size={13.5} weight="regular" aria-hidden="true" />
              </button>
              <span
                role="tooltip"
                className="pointer-events-none absolute bottom-[calc(100%+6px)] right-0 z-20 whitespace-nowrap rounded-full bg-[var(--surface-modal-nested)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[var(--shadow-popover)] opacity-0 group-hover/undo:opacity-100 group-focus-within/undo:opacity-100 transition-opacity duration-150"
              >
                {undoLabel}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  }

  const assistantCopyLabel = copied ? m.chat.copiedMessage : m.chat.copyMessage;
  const forkLabel = m.chat.forkFromHere;

  return (
    <article className={`group/msg flex flex-col gap-2 ${settledClass}`}>
      <div className="flex items-center gap-2.5 text-[12px] text-[var(--ink-muted)]">
        <span className="font-medium text-[var(--ink-secondary)]">
          {assistantModelLabel}
        </span>
        <span>{timeLabel}</span>
        {msg.streaming && (
          <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--accent-ink)]">
            <span className="fg-dot" data-state="WORKING" aria-hidden="true" />
            <span>{m.chat.streaming}</span>
          </span>
        )}
      </div>

      {msg.thinking && (
        <ThinkingBlock
          thinking={msg.thinking}
          hasText={msg.text.trim().length > 0}
          streaming={Boolean(msg.streaming)}
          hasToolSteps={Boolean(msg.toolSteps && msg.toolSteps.length > 0)}
          isActivelyThinking={isActivelyThinking}
          defaultExpanded={defaultExpandThinking}
          summaryLabel={m.chat.thinkingSummary(msg.thinking.length)}
        />
      )}

      {msg.toolSteps && msg.toolSteps.length > 0 && (
        <ToolTimelineBlock
          steps={msg.toolSteps}
          locale={locale}
          streaming={Boolean(msg.streaming)}
        />
      )}

      {resolvedChoices && resolvedChoices.length > 0 && (
        <ResolvedChoicesStrip locale={locale} choices={resolvedChoices} />
      )}

      {msg.text.length > 0 && (
        <MarkdownContent
          text={msg.text}
          onOpenCitation={onOpenCitation}
          onPreviewArtifact={onPreviewArtifact}
          previewArtifactLabel={locale === 'zh-CN' ? '在画布中预览 ↗' : 'Preview in Canvas ↗'}
          copyLabel={m.common.copy}
          copiedLabel={m.common.copied}
        />
      )}

      {!msg.streaming && (
        <div
          data-testid="assistant-msg-actions"
          className={`mt-1.5 flex h-6 items-center gap-1 transition-opacity duration-150 ${
            isLatestAssistant
              ? 'opacity-75 hover:opacity-100 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100'
              : 'opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100'
          }`}
        >
          {msg.text.length > 0 && (
            <button
              type="button"
              aria-label={assistantCopyLabel}
              title={assistantCopyLabel}
              onClick={() => void handleCopyMessage()}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              {copied ? (
                <Check
                  size={14}
                  weight="bold"
                  className="text-[var(--tone-emerald)]"
                  aria-hidden="true"
                />
              ) : (
                <Copy size={14} weight="regular" aria-hidden="true" />
              )}
            </button>
          )}
          {canFork && (
            <button
              type="button"
              disabled={isActionBusy}
              aria-label={forkLabel}
              title={forkLabel}
              onClick={() =>
                onForkFromMessage(msg.lastMessageId ?? msg.id, {
                  lastMessageId: msg.lastMessageId,
                  runId: msg.runId
                })
              }
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <GitFork size={14} weight="regular" aria-hidden="true" />
            </button>
          )}
          <span className="ml-1 text-[11.5px] tabular-nums text-[var(--ink-muted)]">
            {timeLabel}
          </span>
        </div>
      )}
    </article>
  );
});

export function ChatStage({
  locale,
  activeAgent,
  newChatDraft = null,
  projects = [],
  draftProjectGit,
  draftProjectGitLoading = false,
  workspaceTree,
  onRequestWorkspaceTree,
  allAgents,
  projectAgents,
  enabledModels,
  enabledBridges,
  acpAgents = [],
  cloudStatus,
  activeRemoteTarget = null,
  onRemoteTargetChange,
  models,
  sendShortcut,
  reasoningEffort,
  permissionPolicy,
  permissionMode,
  defaultExpandThinking = false,
  showProjectionHint = false,
  pendingComposerInsert = null,
  onConsumeComposerInsert,
  previousDraft,
  onRestorePreviousDraft,
  onDismissPreviousDraft,
  composerFocusNonce = 0,
  latestGauge,
  messages,
  activeActivity,
  diffs,
  approvals,
  pendingChoices = [],
  resolvedChoices = [],
  activePlan = null,
  onApprovePlan,
  onDismissPlan,
  onCompactSession,
  onPreviewArtifact,
  onExtractFileAttachment,
  initialScrollTop,
  onScrollTopChange,
  persistedDraftsByKey,
  persistedAttachmentsByKey,
  onPersistDraft,
  onPersistAttachments,
  onSubmitChoice,
  swarmMode = false,
  onToggleSwarmMode,
  onSendPrompt,
  onRetryFailedMessage,
  onAbortRun,
  onForkFromMessage,
  onRewindToMessage,
  onOpenCitation,
  onResolveApproval,
  onSelectAgent,
  onOpenSettings,
  onOpenPermissionSettings,
  onOpenInspector,
  onNewStandaloneChat,
  onUpdateAgentConfig,
  onChangePermissionMode,
  onDraftProjectChange,
  onDraftAddProject,
  onDraftBranchChange,
  onDraftIsolationChange,
  onDraftModelChange,
  onDraftEffortChange
}: ChatStageProps) {
  const m = getMessages(locale);
  const [draftsByKey, setDraftsByKey] = useState<Record<string, string>>(() => ({
    ...(persistedDraftsByKey ?? {})
  }));
  const [attachmentsByKey, setAttachmentsByKey] = useState<Record<string, ChatImageAttachment[]>>(
    () => {
      const seed: Record<string, ChatImageAttachment[]> = {};
      if (persistedAttachmentsByKey) {
        for (const [k, v] of Object.entries(persistedAttachmentsByKey)) {
          if (v.images && v.images.length > 0) {
            seed[k] = v.images;
          }
        }
      }
      return seed;
    }
  );
  const [fileAttachmentsByKey, setFileAttachmentsByKey] = useState<
    Record<string, ChatFileAttachment[]>
  >(() => {
    const seed: Record<string, ChatFileAttachment[]> = {};
    if (persistedAttachmentsByKey) {
      for (const [k, v] of Object.entries(persistedAttachmentsByKey)) {
        if (v.files && v.files.length > 0) {
          seed[k] = v.files;
        }
      }
    }
    return seed;
  });
  const [rewindConfirmMsgId, setRewindConfirmMsgId] = useState<string | null>(null);
  const [submittingByKey, setSubmittingByKey] = useState<Record<string, boolean>>({});
  const [busyMsgActionId, setBusyMsgActionId] = useState<string | null>(null);
  const busyMsgActionRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [engineSwitchNotice, setEngineSwitchNotice] = useState<string | null>(null);
  const engineSwitchTimerRef = useRef<number | null>(null);
  const [changesExpanded, setChangesExpanded] = useState(false);
  const [visibleWindowCount, setVisibleWindowCount] = useState<number>(
    DEFAULT_VISIBLE_MESSAGE_WINDOW
  );
  const pendingScrollAnchorRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(
    null
  );
  const stageWrapperRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const isDraftMode = !activeAgent && Boolean(newChatDraft);
  const composerKey = isDraftMode
    ? newChatDraft?.projectId
      ? `draft:project:${newChatDraft.projectId}`
      : 'draft:standalone'
    : activeAgent
      ? `agent:${activeAgent.agentId}`
      : 'idle';

  const draft = draftsByKey[composerKey] ?? '';
  const attachments = attachmentsByKey[composerKey] ?? [];
  const fileAttachments = fileAttachmentsByKey[composerKey] ?? [];
  const submitting = Boolean(submittingByKey[composerKey]);

  // Seed newly hydrated persisted drafts/attachments (e.g. after live bootstrap restore) without overwriting user typing.
  useEffect(() => {
    if (!persistedDraftsByKey) {
      return;
    }
    const persisted = persistedDraftsByKey[composerKey];
    if (persisted && !(composerKey in draftsByKey)) {
      setDraftsByKey((prev) =>
        composerKey in prev ? prev : { ...prev, [composerKey]: persisted }
      );
    }
  }, [composerKey, draftsByKey, persistedDraftsByKey]);

  useEffect(() => {
    if (!persistedAttachmentsByKey) {
      return;
    }
    const persisted = persistedAttachmentsByKey[composerKey];
    if (!persisted) {
      return;
    }
    if (persisted.images && persisted.images.length > 0 && !(composerKey in attachmentsByKey)) {
      setAttachmentsByKey((prev) =>
        composerKey in prev ? prev : { ...prev, [composerKey]: persisted.images! }
      );
    }
    if (persisted.files && persisted.files.length > 0 && !(composerKey in fileAttachmentsByKey)) {
      setFileAttachmentsByKey((prev) =>
        composerKey in prev ? prev : { ...prev, [composerKey]: persisted.files! }
      );
    }
  }, [attachmentsByKey, composerKey, fileAttachmentsByKey, persistedAttachmentsByKey]);

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const attachmentsByKeyRef = useRef(attachmentsByKey);
  attachmentsByKeyRef.current = attachmentsByKey;
  const fileAttachmentsByKeyRef = useRef(fileAttachmentsByKey);
  fileAttachmentsByKeyRef.current = fileAttachmentsByKey;

  // Ref-backed stable callbacks so memoized ChatMessageRow skips re-rendering settled turns
  const openCitationRef = useRef(onOpenCitation);
  openCitationRef.current = onOpenCitation;
  const previewArtifactRef = useRef(onPreviewArtifact);
  previewArtifactRef.current = onPreviewArtifact;
  const openSettingsRef = useRef(onOpenSettings);
  openSettingsRef.current = onOpenSettings;
  const retryFailedRef = useRef(onRetryFailedMessage);
  retryFailedRef.current = onRetryFailedMessage;
  const sendPromptRef = useRef(onSendPrompt);
  sendPromptRef.current = onSendPrompt;
  const forkFromMessageRef = useRef(onForkFromMessage);
  forkFromMessageRef.current = onForkFromMessage;
  const rewindToMessageRef = useRef(onRewindToMessage);
  rewindToMessageRef.current = onRewindToMessage;

  const stableOnOpenCitation = useCallback(
    (docId: string, startLine: number, endLine: number) => {
      openCitationRef.current(docId, startLine, endLine);
    },
    []
  );
  const stableOnPreviewArtifact = useCallback(
    (lang: ArtifactPreviewLanguage, code: string) => {
      previewArtifactRef.current?.(lang, code);
    },
    []
  );
  const stableOnOpenSettings = useCallback(() => {
    openSettingsRef.current();
  }, []);
  const stableOnRetryError = useCallback((errorMsgId: string, prompt: string) => {
    if (retryFailedRef.current) {
      void retryFailedRef.current(errorMsgId, prompt);
    } else {
      void sendPromptRef.current(prompt);
    }
  }, []);
  const stableOnForkFromMessage = useCallback(
    (messageId: string, meta?: { lastMessageId?: string; runId?: string }) => {
      const handler = forkFromMessageRef.current;
      if (!handler || busyMsgActionRef.current) {
        return;
      }
      busyMsgActionRef.current = true;
      setBusyMsgActionId(messageId);
      setSubmitError(null);
      void Promise.resolve(handler(messageId, meta))
        .catch((err) => {
          setSubmitError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          busyMsgActionRef.current = false;
          setBusyMsgActionId((prev) => (prev === messageId ? null : prev));
        });
    },
    []
  );

  const executeRewindToMessage = useCallback((messageId: string, restoreFiles?: boolean) => {
    const handler = rewindToMessageRef.current;
    if (!handler || busyMsgActionRef.current) {
      return;
    }
    busyMsgActionRef.current = true;
    setBusyMsgActionId(messageId);
    setSubmitError(null);
    const unsentDraft = draftRef.current;
    void Promise.resolve(
      handler(messageId, unsentDraft, restoreFiles ? { restoreFiles: true } : undefined)
    )
      .catch((err) => {
        setSubmitError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        busyMsgActionRef.current = false;
        setBusyMsgActionId((prev) => (prev === messageId ? null : prev));
      });
  }, []);

  const stableOnRewindToMessage = useCallback(
    (messageId: string, hasCheckpoint?: boolean) => {
      if (hasCheckpoint) {
        setRewindConfirmMsgId(messageId);
        return;
      }
      executeRewindToMessage(messageId, false);
    },
    [executeRewindToMessage]
  );

  const setDraftForKey = useCallback(
    (targetKey: string, next: string | ((prev: string) => string)) => {
      setDraftsByKey((prev) => {
        const current = prev[targetKey] ?? '';
        const resolved = typeof next === 'function' ? next(current) : next;
        if (resolved === current) {
          return prev;
        }
        onPersistDraft?.(targetKey, resolved);
        if (resolved.length === 0) {
          if (!(targetKey in prev)) {
            return prev;
          }
          const copy = { ...prev };
          delete copy[targetKey];
          return copy;
        }
        return { ...prev, [targetKey]: resolved };
      });
    },
    [onPersistDraft]
  );

  const setDraft = useCallback(
    (next: string | ((prev: string) => string)) => {
      setDraftForKey(composerKey, next);
    },
    [composerKey, setDraftForKey]
  );

  const setAttachmentsForKey = useCallback(
    (
      targetKey: string,
      next:
        | ChatImageAttachment[]
        | ((prev: ChatImageAttachment[]) => ChatImageAttachment[])
    ) => {
      setAttachmentsByKey((prev) => {
        const current = prev[targetKey] ?? [];
        const resolved = typeof next === 'function' ? next(current) : next;
        onPersistAttachments?.(targetKey, {
          ...(resolved.length > 0 ? { images: resolved } : {}),
          ...((fileAttachmentsByKeyRef.current[targetKey]?.length ?? 0) > 0
            ? { files: fileAttachmentsByKeyRef.current[targetKey] }
            : {})
        });
        if (resolved.length === 0) {
          if (!(targetKey in prev)) {
            return prev;
          }
          const copy = { ...prev };
          delete copy[targetKey];
          return copy;
        }
        return { ...prev, [targetKey]: resolved };
      });
    },
    [onPersistAttachments]
  );

  const setAttachments = useCallback(
    (
      next:
        | ChatImageAttachment[]
        | ((prev: ChatImageAttachment[]) => ChatImageAttachment[])
    ) => {
      setAttachmentsForKey(composerKey, next);
    },
    [composerKey, setAttachmentsForKey]
  );

  const setFileAttachmentsForKey = useCallback(
    (
      targetKey: string,
      next:
        | ChatFileAttachment[]
        | ((prev: ChatFileAttachment[]) => ChatFileAttachment[])
    ) => {
      setFileAttachmentsByKey((prev) => {
        const current = prev[targetKey] ?? [];
        const resolved = typeof next === 'function' ? next(current) : next;
        onPersistAttachments?.(targetKey, {
          ...((attachmentsByKeyRef.current[targetKey]?.length ?? 0) > 0
            ? { images: attachmentsByKeyRef.current[targetKey] }
            : {}),
          ...(resolved.length > 0 ? { files: resolved } : {})
        });
        if (resolved.length === 0) {
          if (!(targetKey in prev)) {
            return prev;
          }
          const copy = { ...prev };
          delete copy[targetKey];
          return copy;
        }
        return { ...prev, [targetKey]: resolved };
      });
    },
    [onPersistAttachments]
  );

  const setFileAttachments = useCallback(
    (
      next:
        | ChatFileAttachment[]
        | ((prev: ChatFileAttachment[]) => ChatFileAttachment[])
    ) => {
      setFileAttachmentsForKey(composerKey, next);
    },
    [composerKey, setFileAttachmentsForKey]
  );

  const handlePickNativeAttachments = useCallback(async (): Promise<boolean> => {
    const picked = await pickChatAttachments();
    if (picked.length === 0) {
      // Returning false falls back to browser `<input type="file">` only when running outside desktop shell.
      return typeof window !== 'undefined' && Boolean((window as { fugueDesktop?: { pickChatAttachments?: unknown } }).fugueDesktop?.pickChatAttachments);
    }

    const acceptedImages: ChatImageAttachment[] = [];
    const acceptedFiles: ChatFileAttachment[] = [];
    for (const item of picked) {
      if (
        item.kind === 'image' &&
        item.contentBase64 &&
        SUPPORTED_IMAGE_MIME_TYPES.has(item.mimeType as ChatImageAttachment['mimeType'])
      ) {
        acceptedImages.push({
          id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          mimeType: item.mimeType as ChatImageAttachment['mimeType'],
          dataBase64: item.contentBase64,
          fileName: item.fileName
        });
        continue;
      }

      if (item.content !== undefined && !item.isBinary) {
        const truncated = item.content.length > MAX_TEXT_FILE_EXTRACT_CHARS;
        acceptedFiles.push({
          id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          fileName: item.fileName,
          mimeType: item.mimeType,
          format: inferFormatFromFileName(item.fileName),
          textContent: truncated ? item.content.slice(0, MAX_TEXT_FILE_EXTRACT_CHARS) : item.content,
          sizeBytes: item.sizeBytes,
          ...(truncated ? { truncated: true } : {})
        });
      } else if (onExtractFileAttachment) {
        try {
          const extracted = await onExtractFileAttachment({
            fileName: item.fileName,
            mimeType: item.mimeType,
            ...(item.path ? { filePath: item.path } : {}),
            ...(item.contentBase64 ? { contentBase64: item.contentBase64 } : {})
          });
          if (extracted?.attachment) {
            acceptedFiles.push(extracted.attachment);
          }
        } catch (err) {
          setSubmitError(err instanceof Error ? err.message : String(err));
        }
      }
    }

    if (acceptedImages.length > 0) {
      setAttachments((prev) => [...prev, ...acceptedImages].slice(0, MAX_IMAGE_ATTACHMENTS));
    }
    if (acceptedFiles.length > 0) {
      setFileAttachments((prev) => [...prev, ...acceptedFiles].slice(0, MAX_FILE_ATTACHMENTS));
    }
    if (acceptedImages.length > 0 || acceptedFiles.length > 0) {
      setSubmitError(null);
    }
    return true;
  }, [onExtractFileAttachment, setAttachments, setFileAttachments]);

  const enabledAcpAgents = useMemo(
    () => acpAgents.filter((agent) => agent.enabled && agent.available),
    [acpAgents]
  );
  const hasOnlineRemoteHost = Boolean(
    cloudStatus?.loggedIn &&
      cloudStatus.devices.some(
        (device) =>
          device.online &&
          device.isHostNode &&
          device.deviceId !== cloudStatus.deviceId
      )
  );
  const effectiveEngineType: AgentEngineType =
    activeAgent?.engineType ?? newChatDraft?.engineType ?? 'native';
  const effectiveModelId: string =
    activeAgent?.modelId ??
    newChatDraft?.modelId ??
    enabledAcpAgents[0]?.defaultModel ??
    enabledAcpAgents[0]?.id ??
    enabledModels[0]?.modelId ??
    enabledBridges[0]?.model ??
    '';

  const activeModelProfile = useMemo(
    () => models.find((item) => item.id === effectiveModelId),
    [effectiveModelId, models]
  );
  const activeModelVisionSupported =
    effectiveEngineType === 'native' ? activeModelProfile?.capabilities.vision : undefined;

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const activeAgentPendingApprovals = activeAgent
    ? pendingApprovals.filter((a) => a.agentId === activeAgent.agentId)
    : [];
  const isWorking = activeAgent?.lifecycleState === 'WORKING';
  const isAwaitingApproval = activeAgent?.lifecycleState === 'AWAITING_APPROVAL';
  // Never lock out the composer while a tool approval or user choice is pending —
  // users can type directly to answer the choice or steer/supersede the approval.
  const isSendBlocked = Boolean(submitting);
  const isComposerLocked = Boolean(isWorking || isSendBlocked);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!isWorking) {
      setElapsedSec(0);
      return;
    }
    const baseStartedAt = activeActivity?.startedAt ?? Date.now();
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - baseStartedAt) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [isWorking, activeActivity?.startedAt]);

  // Reset message window and collapsed code changes section when switching conversations
  useEffect(() => {
    setVisibleWindowCount(DEFAULT_VISIBLE_MESSAGE_WINDOW);
    setChangesExpanded(false);
    pendingScrollAnchorRef.current = null;
  }, [activeAgent?.agentId]);

  const dedupedDiffs = useMemo(() => {
    if (diffs.length <= 1) {
      return diffs;
    }
    const latestByKey = new Map<string, MultiAgentDiffCard>();
    for (const diff of diffs) {
      const key = `${diff.projectId}:${diff.agentId}:${diff.filePath.trim()}`;
      const existing = latestByKey.get(key);
      if (!existing || diff.timestamp >= existing.timestamp) {
        latestByKey.set(key, diff);
      }
    }
    return Array.from(latestByKey.values());
  }, [diffs]);

  const diffTotals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const diff of dedupedDiffs) {
      additions += diff.additions;
      deletions += diff.deletions;
    }
    return { additions, deletions };
  }, [dedupedDiffs]);

  // Preserve reading scroll position when expanding earlier windowed messages
  useLayoutEffect(() => {
    const anchor = pendingScrollAnchorRef.current;
    const container = scrollContainerRef.current;
    if (!anchor || !container) {
      return;
    }
    pendingScrollAnchorRef.current = null;
    const delta = container.scrollHeight - anchor.prevScrollHeight;
    container.scrollTop = anchor.prevScrollTop + Math.max(0, delta);
  }, [visibleWindowCount]);

  const hiddenMessageCount = Math.max(0, messages.length - visibleWindowCount);
  const visibleMessages = useMemo(
    () => (hiddenMessageCount > 0 ? messages.slice(hiddenMessageCount) : messages),
    [hiddenMessageCount, messages]
  );

  const handleLoadEarlierMessages = useCallback(() => {
    const container = scrollContainerRef.current;
    if (container) {
      pendingScrollAnchorRef.current = {
        prevScrollHeight: container.scrollHeight,
        prevScrollTop: container.scrollTop
      };
    }
    setVisibleWindowCount((prev) => prev + MESSAGE_WINDOW_INCREMENT);
  }, []);

  const lastMessage = messages[messages.length - 1];
  const lastMessageTextLen = lastMessage?.text.length ?? 0;
  const lastMessageThinkingLen = lastMessage?.thinking?.length ?? 0;
  const lastMessageToolSteps = lastMessage?.toolSteps;
  const lastMessageToolStepsSig = lastMessageToolSteps
    ? lastMessageToolSteps.map((s) => `${s.callId}:${s.status}`).join('|')
    : '';
  const isStreamingLastMessage = Boolean(lastMessage?.role === 'assistant' && lastMessage.streaming);
  const hasActiveStreamingText = Boolean(
    lastMessage &&
      lastMessage.role === 'assistant' &&
      lastMessage.streaming &&
      lastMessage.text.trim().length > 0
  );
  const hasRunningToolStepInLastMessage = Boolean(
    lastMessage?.role === 'assistant' &&
      lastMessage.streaming &&
      lastMessageToolSteps?.some((step) => step.status === 'running')
  );
  const hasCompletedToolsInLastMessage = Boolean(
    lastMessage?.role === 'assistant' &&
      lastMessage.streaming &&
      (lastMessageToolSteps?.length ?? 0) > 0 &&
      !hasRunningToolStepInLastMessage
  );
  const isRunningTool = activeActivity?.phase === 'tool';
  const showWorkingStatusRow = Boolean(
    isWorking &&
      !hasRunningToolStepInLastMessage &&
      (isRunningTool || !hasActiveStreamingText) &&
      activeAgentPendingApprovals.length === 0 &&
      pendingChoices.length === 0
  );

  const { resolvedByScopedKey, resolvedByPlainCallId } = useMemo(() => {
    const byScoped = new Map<string, ResolvedUserChoice>();
    const byPlain = new Map<string, ResolvedUserChoice>();
    for (const item of resolvedChoices) {
      byScoped.set(resolveInteractionScopedKey(item), item);
      if (!byPlain.has(item.callId)) {
        byPlain.set(item.callId, item);
      }
    }
    return { resolvedByScopedKey: byScoped, resolvedByPlainCallId: byPlain };
  }, [resolvedChoices]);

  const { resolvedChoicesByMsgId, orphanResolvedChoices } = useMemo(() => {
    const byMsgId = new Map<string, readonly ResolvedUserChoice[]>();
    if (resolvedChoices.length === 0) {
      return {
        resolvedChoicesByMsgId: byMsgId,
        orphanResolvedChoices: [] as ResolvedUserChoice[]
      };
    }
    const attachedKeys = new Set<string>();
    for (const msg of messages) {
      const steps = msg.toolSteps;
      if (!steps || steps.length === 0) {
        continue;
      }
      const matched: ResolvedUserChoice[] = [];
      for (const step of steps) {
        const scoped = buildInteractionScopedKey(msg.projectId, msg.agentId, msg.runId, step.callId);
        const hit = resolvedByScopedKey.get(scoped) ?? resolvedByPlainCallId.get(step.callId);
        if (hit) {
          const hitKey = resolveInteractionScopedKey(hit);
          if (!attachedKeys.has(hitKey)) {
            matched.push(hit);
            attachedKeys.add(hitKey);
          }
        }
      }
      if (matched.length > 0) {
        byMsgId.set(msg.id, matched);
      }
    }
    return {
      resolvedChoicesByMsgId: byMsgId,
      orphanResolvedChoices: resolvedChoices.filter(
        (item) => !attachedKeys.has(resolveInteractionScopedKey(item))
      )
    };
  }, [messages, resolvedChoices, resolvedByScopedKey, resolvedByPlainCallId]);

  const { userTurns, userTurnIndexByMsgId } = useMemo(() => {
    const list: TurnMinimapEntry[] = [];
    const idxMap = new Map<string, number>();
    for (const msg of visibleMessages) {
      if (
        msg.role === 'user' &&
        msg.kind !== 'error' &&
        msg.kind !== 'aborted' &&
        msg.kind !== 'bridge_fallback' &&
        !msg.fallbackNotice
      ) {
        const idx = list.length;
        list.push({
          msgId: msg.id,
          index: idx,
          text: msg.text,
          createdAt: msg.createdAt
        });
        idxMap.set(msg.id, idx);
      }
    }
    return { userTurns: list, userTurnIndexByMsgId: idxMap };
  }, [visibleMessages]);

  const lastUserPrompt = [...messages].reverse().find((item) => item.role === 'user')?.text;
  const latestErrorMsgId = [...messages].reverse().find((item) => item.kind === 'error')?.id;

  const workingLabel = (() => {
    const phase = activeActivity?.phase ?? 'connecting';
    if (phase === 'tool') {
      return activeActivity?.toolName
        ? m.chat.statusRunningTool(activeActivity.toolName)
        : m.chat.toolRunning;
    }
    if (phase === 'thinking') {
      return m.chat.statusThinking;
    }
    if (phase === 'responding') {
      return hasCompletedToolsInLastMessage ? m.tools.processingOutput : m.chat.statusResponding;
    }
    return m.chat.statusConnecting;
  })();

  const handleMessagesScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    isNearBottomRef.current = distanceFromBottom <= 80;
    if (activeAgent?.agentId) {
      onScrollTopChange?.(activeAgent.agentId, container.scrollTop);
    }
  }, [activeAgent?.agentId, onScrollTopChange]);

  const initialScrollTopRef = useRef(initialScrollTop);
  initialScrollTopRef.current = initialScrollTop;

  // Restore saved scroll position (or snap to bottom) when switching conversations.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      isNearBottomRef.current = true;
      return;
    }
    const savedTop = initialScrollTopRef.current;
    if (typeof savedTop === 'number' && savedTop > 0) {
      container.scrollTop = savedTop;
      const distanceFromBottom =
        container.scrollHeight - container.scrollTop - container.clientHeight;
      isNearBottomRef.current = distanceFromBottom <= 80;
    } else {
      isNearBottomRef.current = true;
      container.scrollTop = container.scrollHeight;
    }
  }, [activeAgent?.agentId]);

  // Sticky-bottom auto-scroll as messages or streaming chunks arrive.
  useEffect(() => {
    if (!isNearBottomRef.current) {
      return;
    }
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    if (isStreamingLastMessage) {
      container.scrollTop = container.scrollHeight;
    } else if (
      messages.length > 0 ||
      showWorkingStatusRow ||
      activeAgentPendingApprovals.length > 0 ||
      pendingChoices.length > 0
    ) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [
    messages.length,
    lastMessageTextLen,
    lastMessageThinkingLen,
    lastMessageToolStepsSig,
    isStreamingLastMessage,
    showWorkingStatusRow,
    activeAgentPendingApprovals.length,
    pendingChoices.length
  ]);

  // Smoothly auto-grow composer textarea as the user types multi-line prompts or switches chats.
  useEffect(() => {
    const el = composerRef.current;
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
  }, [draft, composerKey]);

  useEffect(() => {
    if (isDraftMode) {
      composerRef.current?.focus();
    }
  }, [isDraftMode, newChatDraft?.projectId]);

  useEffect(() => {
    setSubmitError(null);
    setEngineSwitchNotice(null);
  }, [composerKey]);

  useEffect(() => {
    return () => {
      if (engineSwitchTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(engineSwitchTimerRef.current);
      }
    };
  }, []);

  const flashEngineSwitchNotice = useCallback((text: string) => {
    setEngineSwitchNotice(text);
    if (typeof window !== 'undefined') {
      if (engineSwitchTimerRef.current !== null) {
        window.clearTimeout(engineSwitchTimerRef.current);
      }
      engineSwitchTimerRef.current = window.setTimeout(() => {
        engineSwitchTimerRef.current = null;
        setEngineSwitchNotice(null);
      }, 3_500);
    }
  }, []);

  const consumedInsertNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!pendingComposerInsert || !activeAgent) {
      return;
    }
    if (pendingComposerInsert.agentId !== activeAgent.agentId) {
      return;
    }
    if (consumedInsertNonceRef.current === pendingComposerInsert.nonce) {
      return;
    }
    consumedInsertNonceRef.current = pendingComposerInsert.nonce;
    const isReplace = pendingComposerInsert.mode === 'replace';
    const snippet = isReplace ? pendingComposerInsert.text : pendingComposerInsert.text.trim();
    if (isReplace || snippet) {
      const targetKey = `agent:${pendingComposerInsert.agentId}`;
      setDraftForKey(targetKey, (prev) => {
        if (isReplace) {
          return snippet;
        }
        const existing = prev.trim();
        return existing ? `${prev.trimEnd()}\n\n${snippet}` : snippet;
      });
      setSubmitError(null);
      window.requestAnimationFrame(() => {
        const el = composerRef.current;
        if (el) {
          el.focus();
          const len = el.value.length;
          el.setSelectionRange(len, len);
        }
      });
    }
    onConsumeComposerInsert?.();
  }, [pendingComposerInsert, activeAgent, onConsumeComposerInsert, setDraftForKey]);

  const lastHandledFocusNonceRef = useRef(composerFocusNonce);
  useEffect(() => {
    if (composerFocusNonce <= 0 || composerFocusNonce === lastHandledFocusNonceRef.current) {
      return;
    }
    lastHandledFocusNonceRef.current = composerFocusNonce;
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  }, [composerFocusNonce]);

  const hasAnyActiveModel =
    enabledModels.length > 0 ||
    enabledAcpAgents.length > 0 ||
    enabledBridges.length > 0 ||
    hasOnlineRemoteHost;
  const thinkingCapability = resolveActiveThinkingCapability(
    effectiveEngineType,
    effectiveModelId,
    models,
    enabledModels
  );
  const normalizedEffort = normalizeReasoningEffort(reasoningEffort) ?? 'default';
  const validEffortValue: ReasoningEffortLevel =
    thinkingCapability.mode === 'effort_levels' &&
    (normalizedEffort === 'default' || thinkingCapability.efforts.includes(normalizedEffort))
      ? normalizedEffort
      : 'default';
  const availableEffortOptions: readonly ReasoningEffortLevel[] =
    thinkingCapability.mode === 'effort_levels'
      ? ['default', ...thinkingCapability.efforts]
      : [];

  const isInProject = Boolean(activeAgent && activeAgent.projectId !== GENERAL_PROJECT_ID);

  const triggerPromptSend = async (
    promptText: string,
    clearDraft: boolean,
    promptAttachments?: readonly ChatImageAttachment[],
    promptFileAttachments?: readonly ChatFileAttachment[]
  ) => {
    const trimmed = promptText.trim();
    const attached = promptAttachments ?? [];
    const fileAttached = promptFileAttachments ?? [];
    if ((!trimmed && attached.length === 0 && fileAttached.length === 0) || isSendBlocked) {
      return;
    }
    const sendingKey = composerKey;
    if ((trimmed === '/new' || trimmed === '/clear') && attached.length === 0 && fileAttached.length === 0) {
      if (clearDraft) {
        setDraftForKey(sendingKey, '');
      }
      setSubmitError(null);
      onNewStandaloneChat();
      return;
    }
    if (/^\/compact(?:\s+|$)/i.test(trimmed) && attached.length === 0 && fileAttached.length === 0) {
      const focus = trimmed.replace(/^\/compact/i, '').trim() || undefined;
      if (clearDraft) {
        setDraftForKey(sendingKey, '');
      }
      setSubmitError(null);
      if (onCompactSession) {
        await onCompactSession(focus);
      }
      return;
    }
    if (!hasAnyActiveModel) {
      onOpenSettings();
      return;
    }
    setSubmitError(null);
    setSubmittingByKey((prev) => ({ ...prev, [sendingKey]: true }));
    try {
      await onSendPrompt(
        trimmed,
        attached.length > 0 ? attached : undefined,
        fileAttached.length > 0 ? fileAttached : undefined
      );
      if (clearDraft) {
        setDraftForKey(sendingKey, '');
        setAttachmentsForKey(sendingKey, []);
        setFileAttachmentsForKey(sendingKey, []);
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingByKey((prev) => {
        if (!(sendingKey in prev)) {
          return prev;
        }
        const copy = { ...prev };
        delete copy[sendingKey];
        return copy;
      });
    }
  };

  const submitDraft = () => {
    void triggerPromptSend(draft, true, attachments, fileAttachments);
  };

  const handleStarterPrefill = (promptText: string) => {
    setDraft(promptText);
    setSubmitError(null);
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(promptText.length, promptText.length);
      }
    });
  };

  const handleModelSelectionChange = (encoded: string) => {
    const parsedRemote = parseRemoteEngineKey(encoded);
    if (parsedRemote) {
      const device = cloudStatus?.devices.find((d) => d.deviceId === parsedRemote.deviceId);
      const engineInfo = device?.engines.find(
        (e) =>
          e.engineType === parsedRemote.engineType &&
          (e.modelId ?? e.engineType) === parsedRemote.modelId
      );
      const deviceName = device?.name ?? parsedRemote.deviceId;
      const engineDisplay =
        engineInfo?.displayName ?? formatEngineLabel(parsedRemote.engineType, locale);
      onRemoteTargetChange?.(composerKey, {
        deviceId: parsedRemote.deviceId,
        deviceName,
        engineType: parsedRemote.engineType,
        modelId: parsedRemote.modelId,
        displayName: engineDisplay
      });
      flashEngineSwitchNotice(m.composer.remoteDeviceStatus(`${deviceName} · ${engineDisplay}`));
      return;
    }

    const wasRemote = Boolean(activeRemoteTarget);
    if (wasRemote) {
      onRemoteTargetChange?.(composerKey, null);
    }

    const sep = encoded.indexOf('::');
    if (sep < 0) {
      return;
    }
    const engineType = encoded.slice(0, sep) as AgentEngineType;
    const modelId = encoded.slice(sep + 2);
    if (isDraftMode) {
      onDraftModelChange?.(engineType, modelId);
      return;
    }
    if (activeAgent) {
      const nextCap = resolveActiveThinkingCapability(engineType, modelId, models, enabledModels);
      const nextEffort: ReasoningEffortLevel =
        nextCap.mode === 'effort_levels' &&
        (validEffortValue === 'default' || nextCap.efforts.includes(validEffortValue))
          ? validEffortValue
          : 'default';
      const didSwitchEngine =
        wasRemote || engineType !== activeAgent.engineType || modelId !== activeAgent.modelId;
      void onUpdateAgentConfig(activeAgent.agentId, {
        engineType,
        modelId,
        reasoningEffort: nextEffort
      });
      if (messages.length > 0 && didSwitchEngine) {
        const acpMatch = acpAgents.find((a) => a.engineType === engineType);
        const targetLabel =
          engineType !== 'native'
            ? (acpMatch?.displayName ?? formatEngineLabel(engineType, locale))
            : resolveAssistantDisplayName(modelId, undefined, enabledModels, models, acpAgents);
        flashEngineSwitchNotice(m.composer.engineHandoffStatus(targetLabel));
      }
    }
  };

  const handleEffortChange = (nextEffort: ReasoningEffortLevel) => {
    if (isDraftMode) {
      onDraftEffortChange?.(nextEffort);
      return;
    }
    if (activeAgent) {
      void onUpdateAgentConfig(activeAgent.agentId, {
        reasoningEffort: nextEffort
      });
    }
  };

  const resolvedPolicy = permissionPolicy ?? DEFAULT_EXECUTION_PERMISSION_POLICY;
  const effectivePermissionMode: ExecutionPermissionMode =
    permissionMode ??
    (isDraftMode ? newChatDraft?.permissionMode : activeAgent?.permissionMode) ??
    resolvedPolicy.mode;

  const handlePermissionModeChange = (nextMode: ExecutionPermissionMode) => {
    if (onChangePermissionMode) {
      onChangePermissionMode(nextMode);
      return;
    }
    if (!isDraftMode && activeAgent) {
      void onUpdateAgentConfig(activeAgent.agentId, {
        permissionMode: nextMode
      });
    }
  };

  const currentSelectorValue = useMemo(() => {
    if (activeRemoteTarget) {
      return buildRemoteEngineKey(
        activeRemoteTarget.deviceId,
        activeRemoteTarget.engineType,
        activeRemoteTarget.modelId
      );
    }
    if (effectiveEngineType !== 'native') {
      const matchingAcp = enabledAcpAgents.find((a) => a.engineType === effectiveEngineType);
      if (matchingAcp) {
        return buildEngineModelKey(
          matchingAcp.engineType,
          matchingAcp.defaultModel?.trim() || matchingAcp.id
        );
      }
      const matchingBridge = enabledBridges.find((b) => b.engineType === effectiveEngineType);
      if (matchingBridge) {
        return buildEngineModelKey(
          matchingBridge.engineType,
          matchingBridge.model ?? enabledModels[0]?.modelId ?? 'gpt-4.1'
        );
      }
    }
    return buildEngineModelKey(effectiveEngineType, effectiveModelId);
  }, [
    activeRemoteTarget,
    effectiveEngineType,
    effectiveModelId,
    enabledAcpAgents,
    enabledBridges,
    enabledModels
  ]);

  const selectedDraftProject = newChatDraft?.projectId
    ? projects.find((p) => p.projectId === newChatDraft.projectId) ?? null
    : null;
  const draftBranches = draftProjectGit?.isGitRepo ? draftProjectGit.branches : [];

  const modelSelectorOptions = useMemo<SelectMenuOption<string>[]>(
    () =>
      buildGroupedModelSelectorOptions({
        locale,
        acpAgents,
        enabledBridges,
        enabledModels,
        models,
        cloudStatus,
        effectiveEngineType,
        effectiveModelId,
        activeRemoteTarget
      }),
    [
      acpAgents,
      activeRemoteTarget,
      cloudStatus,
      effectiveEngineType,
      effectiveModelId,
      enabledBridges,
      enabledModels,
      locale,
      models
    ]
  );

  const effortSelectorOptions = useMemo<SelectMenuOption<ReasoningEffortLevel>[]>(
    () =>
      availableEffortOptions.map((level) => ({
        value: level,
        label: `${m.composer.effortPrefix}: ${formatEffortLabel(
          level,
          locale,
          level === 'default' ? thinkingCapability.defaultEffort : undefined
        )}`
      })),
    [availableEffortOptions, locale, m.composer.effortPrefix, thinkingCapability.defaultEffort]
  );

  return (
    <>
      <div ref={stageWrapperRef} className="relative flex flex-1 min-h-0 flex-col">
        {!isDraftMode && activeAgent && userTurns.length >= 2 && (
          <TurnMinimap
            locale={locale}
            title={activeAgent.displayName}
            turns={userTurns}
            scrollContainerRef={scrollContainerRef}
            stageWrapperRef={stageWrapperRef}
          />
        )}

        <div
          ref={scrollContainerRef}
          onScroll={handleMessagesScroll}
          className="fg-no-scrollbar fg-scroll-contain flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-8"
        >
          {isDraftMode ? (
            <div className="flex h-full min-h-[280px] flex-col items-center justify-center px-6 pb-6 text-center">
              {selectedDraftProject ? (
                <div className="flex w-full max-w-[600px] flex-col items-center">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-ink)]">
                    <FolderOpen size={22} weight="duotone" aria-hidden="true" />
                  </div>

                  <h1 className="mt-3.5 text-balance text-[22px] font-semibold tracking-[-0.025em] text-[var(--ink-primary)]">
                    {m.stage.projectDraftHeading(selectedDraftProject.name)}
                  </h1>

                  <div className="mt-1.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[12px] text-[var(--ink-muted)]">
                    <span
                      className="max-w-[320px] truncate font-mono"
                      title={selectedDraftProject.workspaceRoot}
                    >
                      {shortenHomePath(selectedDraftProject.workspaceRoot)}
                    </span>
                    <span aria-hidden="true">·</span>
                    {draftProjectGitLoading ? (
                      <span>{m.composer.checkingGit}</span>
                    ) : draftProjectGit?.isGitRepo ? (
                      <span className="inline-flex items-center gap-1 font-mono text-[var(--ink-secondary)]">
                        <GitBranch size={12} weight="regular" aria-hidden="true" />
                        <span>
                          {newChatDraft?.baseBranch ??
                            draftProjectGit.currentBranch ??
                            draftBranches[0] ??
                            'main'}
                        </span>
                      </span>
                    ) : (
                      <span>{m.stage.localFolderTag}</span>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{m.stage.createsAgentOnFirstMessage}</span>
                  </div>

                  <div className="mt-6 grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                    {(
                      [
                        {
                          key: 'exploreProject',
                          title: m.stage.projectStarters.exploreProject.title,
                          prompt: m.stage.projectStarters.exploreProject.prompt,
                          instant: true,
                          icon: (
                            <Compass
                              size={15}
                              weight="regular"
                              className="shrink-0 text-[var(--accent-ink)]"
                              aria-hidden="true"
                            />
                          )
                        },
                        {
                          key: 'reviewRecentChanges',
                          title: m.stage.projectStarters.reviewRecentChanges.title,
                          prompt: m.stage.projectStarters.reviewRecentChanges.prompt,
                          instant: true,
                          icon: (
                            <GitBranch
                              size={15}
                              weight="regular"
                              className="shrink-0 text-[var(--accent-ink)]"
                              aria-hidden="true"
                            />
                          )
                        },
                        {
                          key: 'diagnoseBug',
                          title: m.stage.projectStarters.diagnoseBug.title,
                          prompt: m.stage.projectStarters.diagnoseBug.prompt,
                          instant: false,
                          icon: (
                            <Bug
                              size={15}
                              weight="regular"
                              className="shrink-0 text-[var(--ink-secondary)]"
                              aria-hidden="true"
                            />
                          )
                        },
                        {
                          key: 'planFeature',
                          title: m.stage.projectStarters.planFeature.title,
                          prompt: m.stage.projectStarters.planFeature.prompt,
                          instant: false,
                          icon: (
                            <ListChecks
                              size={15}
                              weight="regular"
                              className="shrink-0 text-[var(--ink-secondary)]"
                              aria-hidden="true"
                            />
                          )
                        }
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        disabled={isComposerLocked}
                        onClick={() => {
                          if (item.instant) {
                            void triggerPromptSend(item.prompt, false);
                          } else {
                            handleStarterPrefill(item.prompt);
                          }
                        }}
                        className="group flex items-center justify-between gap-2.5 rounded-xl bg-[var(--surface-rail)] px-3.5 py-2.5 text-left text-[13px] text-[var(--ink-primary)] hover:bg-[var(--surface-field)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          {item.icon}
                          <span className="truncate font-medium">{item.title}</span>
                        </span>
                        {item.instant ? (
                          <ArrowRight
                            size={13}
                            weight="regular"
                            className="shrink-0 text-[var(--ink-muted)] group-hover:text-[var(--ink-primary)] transition-colors"
                            aria-hidden="true"
                          />
                        ) : (
                          <PencilSimple
                            size={13}
                            weight="regular"
                            className="shrink-0 text-[var(--ink-muted)] group-hover:text-[var(--ink-primary)] transition-colors"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex w-full max-w-[560px] flex-col items-center">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-composer)]">
                    <FugueMark size={24} />
                  </div>

                  <h1 className="mt-3.5 text-balance text-[22px] font-semibold tracking-[-0.025em] text-[var(--ink-primary)]">
                    {m.stage.standaloneDraftTitle}
                  </h1>

                  <p className="mt-1.5 max-w-[440px] text-balance text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                    {m.stage.standaloneDraftSubtitle}
                  </p>

                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                    {(
                      [
                        {
                          key: 'compareArchitectures',
                          title: m.stage.standaloneStarters.compareArchitectures.title,
                          prompt: m.stage.standaloneStarters.compareArchitectures.prompt
                        },
                        {
                          key: 'reviewRefactor',
                          title: m.stage.standaloneStarters.reviewRefactor.title,
                          prompt: m.stage.standaloneStarters.reviewRefactor.prompt
                        },
                        {
                          key: 'explainError',
                          title: m.stage.standaloneStarters.explainError.title,
                          prompt: m.stage.standaloneStarters.explainError.prompt
                        }
                      ] as const
                    ).map((chip) => (
                      <button
                        key={chip.key}
                        type="button"
                        onClick={() => handleStarterPrefill(chip.prompt)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-rail)] px-3.5 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-field)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                      >
                        <span>{chip.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="mx-auto max-w-[740px]">
              {hiddenMessageCount > 0 && (
                <div className="mb-5 flex justify-center">
                  <button
                    type="button"
                    data-testid="load-earlier-messages"
                    onClick={handleLoadEarlierMessages}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-rail)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-field)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                  >
                    <span>{m.chat.loadEarlierMessages(hiddenMessageCount)}</span>
                  </button>
                </div>
              )}

              {visibleMessages.length > 0 && (() => {
                let latestCompletedAssistantMsgId: string | undefined;
                for (let i = visibleMessages.length - 1; i >= 0; i -= 1) {
                  const cand = visibleMessages[i];
                  if (
                    cand &&
                    cand.role === 'assistant' &&
                    !cand.streaming &&
                    cand.kind !== 'error' &&
                    cand.kind !== 'aborted' &&
                    cand.kind !== 'bridge_fallback' &&
                    !cand.fallbackNotice
                  ) {
                    latestCompletedAssistantMsgId = cand.id;
                    break;
                  }
                }
                const canForkAny = Boolean(onForkFromMessage && activeAgent);
                const canRewindAny = Boolean(onRewindToMessage && activeAgent);
                return (
                  <div className="flex flex-col gap-7">
                    {visibleMessages.map((msg) => {
                      const retryPrompt =
                        msg.kind === 'error'
                          ? (msg.failedPrompt ?? (msg.id === latestErrorMsgId ? lastUserPrompt : undefined))
                          : undefined;
                      const canRetryError = Boolean(
                        msg.kind === 'error' &&
                          retryPrompt &&
                          !isComposerLocked &&
                          (msg.failedPrompt !== undefined || msg.id === latestErrorMsgId)
                      );
                      const assistantModelLabel =
                        msg.role === 'assistant' && !msg.kind && !msg.fallbackNotice
                          ? resolveAssistantDisplayName(
                              msg.modelId,
                              activeAgent?.modelId,
                              enabledModels,
                              models,
                              acpAgents
                            )
                          : '';

                      return (
                        <ChatMessageRow
                          key={msg.id}
                          msg={msg}
                          locale={locale}
                          userTurnIndex={userTurnIndexByMsgId.get(msg.id)}
                          assistantModelLabel={assistantModelLabel}
                          isLatestAssistant={msg.id === latestCompletedAssistantMsgId}
                          isActivelyThinking={Boolean(
                            msg.streaming && activeActivity?.phase === 'thinking'
                          )}
                          canFork={canForkAny}
                          canRewind={canRewindAny}
                          isActionBusy={
                            busyMsgActionId === msg.id ||
                            (msg.lastMessageId !== undefined &&
                              busyMsgActionId === msg.lastMessageId)
                          }
                          defaultExpandThinking={defaultExpandThinking}
                          canRetryError={canRetryError}
                          retryPrompt={retryPrompt}
                          resolvedChoices={resolvedChoicesByMsgId.get(msg.id)}
                          onOpenCitation={stableOnOpenCitation}
                          onPreviewArtifact={onPreviewArtifact ? stableOnPreviewArtifact : undefined}
                          onOpenSettings={stableOnOpenSettings}
                          onRetryError={stableOnRetryError}
                          onForkFromMessage={stableOnForkFromMessage}
                          onRewindToMessage={stableOnRewindToMessage}
                        />
                      );
                    })}
                  </div>
                );
              })()}

              {orphanResolvedChoices.length > 0 && (
                <ResolvedChoicesStrip
                  locale={locale}
                  choices={orphanResolvedChoices}
                  className="mt-4 flex flex-wrap items-center gap-1.5"
                />
              )}

              {showWorkingStatusRow && (
                <div
                  role="status"
                  aria-live="polite"
                  className="mt-6 flex items-center gap-2.5 text-[13px] text-[var(--ink-secondary)]"
                >
                  <span className="fg-dot-pulse" aria-hidden="true" />
                  <span>{workingLabel}</span>
                  {elapsedSec >= 2 && (
                    <span className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                      {elapsedSec}s
                    </span>
                  )}
                </div>
              )}

              {dedupedDiffs.length > 0 && (
                <section
                  data-testid="chat-code-changes"
                  className="mt-6 flex flex-col gap-2"
                  aria-label={m.chat.changesTitle(dedupedDiffs.length)}
                >
                  <button
                    type="button"
                    aria-expanded={changesExpanded}
                    onClick={() => setChangesExpanded((prev) => !prev)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl bg-[var(--surface-rail)] px-3 py-2 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-field)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer select-none"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 font-medium">
                      {changesExpanded ? (
                        <CaretDown
                          size={11}
                          weight="bold"
                          className="shrink-0 text-[var(--ink-muted)]"
                          aria-hidden="true"
                        />
                      ) : (
                        <CaretRight
                          size={11}
                          weight="bold"
                          className="shrink-0 text-[var(--ink-muted)]"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">{m.chat.changesTitle(dedupedDiffs.length)}</span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11.5px]">
                      {diffTotals.additions > 0 && (
                        <span className="text-[var(--tone-emerald)]">+{diffTotals.additions}</span>
                      )}
                      {diffTotals.deletions > 0 && (
                        <span className="text-[var(--tone-rose)]">-{diffTotals.deletions}</span>
                      )}
                    </span>
                  </button>

                  {changesExpanded && (
                    <div className="flex max-h-[300px] flex-col gap-1.5 overflow-y-auto">
                      {dedupedDiffs.map((diff) => (
                        <details
                          key={diff.id}
                          className="overflow-hidden rounded-xl bg-[var(--surface-code)]"
                        >
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[var(--surface-hover)] transition-colors">
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="truncate font-mono text-[12.5px] font-medium text-[var(--ink-primary)]">
                                {diff.filePath}
                              </span>
                              <span className="shrink-0 text-[12px] text-[var(--ink-muted)]">
                                {diff.agentLabel}
                              </span>
                              {diff.branchName && (
                                <span className="shrink-0 rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                                  {diff.branchName}
                                </span>
                              )}
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[12px]">
                              <span className="text-[var(--tone-emerald)]">+{diff.additions}</span>
                              <span className="text-[var(--tone-rose)]">-{diff.deletions}</span>
                            </span>
                          </summary>
                          <div className="overflow-x-auto px-3.5 pb-3 pt-1 font-mono text-[12px] leading-relaxed">
                            {diff.summary && (
                              <p className="mb-2 font-sans text-[12.5px] text-[var(--ink-secondary)]">
                                {diff.summary}
                              </p>
                            )}
                            <pre>{renderUnifiedDiff(diff.diffPreview)}</pre>
                          </div>
                        </details>
                      ))}
                    </div>
                  )}
                </section>
              )}

              <div ref={scrollEndRef} data-chat-scroll-end="true" aria-hidden="true" className="h-px w-full" />
            </div>
          )}
        </div>
      </div>

      {/* Sticky Composer Action Dock: keeps active plan, pending choices & cross-workspace approvals anchored above composer */}
      {(pendingApprovals.length > 0 ||
        (!isDraftMode && pendingChoices.length > 0 && onSubmitChoice) ||
        (!isDraftMode && activePlan && activePlan.steps.length > 0)) && (
        <div
          data-testid="composer-action-dock"
          className="shrink-0 px-6 pt-1 pb-1"
        >
          <div className="mx-auto flex max-w-[740px] flex-col gap-2">
            {!isDraftMode && activePlan && activePlan.steps.length > 0 && (
              <PlanStepsBar
                locale={locale}
                plan={activePlan}
                onApprovePlan={onApprovePlan}
                onDismiss={onDismissPlan}
              />
            )}
            {!isDraftMode && pendingChoices.length > 0 && onSubmitChoice && (
              <PendingChoicesList
                locale={locale}
                choices={pendingChoices}
                onSubmitChoice={onSubmitChoice}
              />
            )}
            <ApprovalCardsList
              locale={locale}
              approvals={pendingApprovals}
              activeAgent={activeAgent}
              allAgents={allAgents ?? projectAgents}
              projectAgents={projectAgents}
              projects={projects}
              resolvedPolicy={resolvedPolicy}
              onSelectAgent={onSelectAgent}
              onResolveApproval={onResolveApproval}
            />
          </div>
        </div>
      )}

      {/* Flat 2-Choice Checkpoint Rewind Confirm Modal */}
      {rewindConfirmMsgId && (
        <>
          <div
            aria-hidden="true"
            onClick={() => setRewindConfirmMsgId(null)}
            className="fixed inset-0 z-50 bg-[var(--scrim-base)] backdrop-blur-[2px]"
          />
          <div
            role="dialog"
            aria-modal="true"
            data-testid="checkpoint-rewind-dialog"
            aria-label={locale === 'zh-CN' ? '回退确认' : 'Rewind Confirmation'}
            className="fg-radix-content fixed top-1/2 left-1/2 z-[51] w-[420px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-[var(--surface-modal-nested)] p-5 ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[var(--shadow-dialog-nested)]"
          >
            <h3 className="text-[15px] font-semibold text-[var(--ink-primary)]">
              {locale === 'zh-CN' ? '回退到此消息' : 'Rewind to this message'}
            </h3>
            <p className="mt-2 text-[13px] leading-relaxed text-[var(--ink-secondary)]">
              {locale === 'zh-CN'
                ? '此轮对话前已保存工作区代码快照。你可以仅回退对话记录，或同时将代码文件还原到该时刻。'
                : 'A workspace file checkpoint was captured before this turn. Choose whether to rewind only the conversation or also restore code files.'}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setRewindConfirmMsgId(null)}
                className="rounded-lg px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {m.common.cancel}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="rewind-chat-only-btn"
                  onClick={() => {
                    const targetId = rewindConfirmMsgId;
                    setRewindConfirmMsgId(null);
                    executeRewindToMessage(targetId, false);
                  }}
                  className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                >
                  {locale === 'zh-CN' ? '仅回退对话' : 'Chat only'}
                </button>
                <button
                  type="button"
                  data-testid="rewind-restore-files-btn"
                  onClick={() => {
                    const targetId = rewindConfirmMsgId;
                    setRewindConfirmMsgId(null);
                    executeRewindToMessage(targetId, true);
                  }}
                  className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                >
                  {locale === 'zh-CN' ? '回退对话并还原代码文件' : 'Rewind & restore files'}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      <ChatComposer
        locale={locale}
        composerRef={composerRef}
        draft={draft}
        onDraftChange={setDraft}
        attachments={attachments}
        onAttachmentsChange={setAttachments}
        fileAttachments={fileAttachments}
        onFileAttachmentsChange={setFileAttachments}
        onExtractFileAttachment={onExtractFileAttachment}
        onPickNativeAttachments={handlePickNativeAttachments}
        onCompactSession={onCompactSession ? () => onCompactSession() : undefined}
        peerAgents={allAgents ?? projectAgents}
        previousDraft={previousDraft}
        onRestorePreviousDraft={onRestorePreviousDraft}
        onDismissPreviousDraft={onDismissPreviousDraft}
        activeAgent={activeAgent}
        newChatDraft={newChatDraft}
        isDraftMode={isDraftMode}
        isInProject={isInProject}
        hasAnyActiveModel={hasAnyActiveModel}
        activeModelVisionSupported={activeModelVisionSupported}
        projects={projects}
        draftProjectGit={draftProjectGit}
        draftProjectGitLoading={draftProjectGitLoading}
        workspaceTree={workspaceTree}
        onRequestWorkspaceTree={onRequestWorkspaceTree}
        messagesCount={messages.length}
        sendShortcut={sendShortcut}
        isWorking={isWorking}
        isAwaitingApproval={isAwaitingApproval}
        activeAgentPendingApprovalsCount={activeAgentPendingApprovals.length}
        pendingChoicesCount={pendingChoices.length}
        isSendBlocked={isSendBlocked}
        showProjectionHint={showProjectionHint}
        engineSwitchNotice={engineSwitchNotice}
        submitError={submitError}
        onSubmitErrorChange={setSubmitError}
        latestGauge={latestGauge}
        currentSelectorValue={currentSelectorValue}
        modelSelectorOptions={modelSelectorOptions}
        thinkingCapability={thinkingCapability}
        validEffortValue={validEffortValue}
        availableEffortOptions={availableEffortOptions}
        effortSelectorOptions={effortSelectorOptions}
        resolvedPolicy={resolvedPolicy}
        effectivePermissionMode={effectivePermissionMode}
        swarmMode={swarmMode}
        onToggleSwarmMode={onToggleSwarmMode}
        onSubmit={submitDraft}
        onAbortRun={onAbortRun}
        onOpenSettings={onOpenSettings}
        onOpenPermissionSettings={onOpenPermissionSettings}
        onOpenInspector={onOpenInspector}
        onNewStandaloneChat={onNewStandaloneChat}
        onModelSelectionChange={handleModelSelectionChange}
        onEffortChange={handleEffortChange}
        onPermissionModeChange={handlePermissionModeChange}
        onUpdateAgentConfig={onUpdateAgentConfig}
        onDraftProjectChange={onDraftProjectChange}
        onDraftAddProject={onDraftAddProject}
        onDraftBranchChange={onDraftBranchChange}
        onDraftIsolationChange={onDraftIsolationChange}
      />
    </>
  );
}
