import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent
} from 'react';
import {
  ArrowClockwise,
  ArrowRight,
  ArrowUp,
  CaretDown,
  CaretRight,
  GitBranch,
  Key,
  Sparkle,
  Stop,
  WarningCircle
} from '@phosphor-icons/react';
import {
  normalizeReasoningEffort,
  type AgentEngineType,
  type AgentInstanceSummary,
  type BridgeStatusSummary,
  type ModelProfile,
  type ProjectInspectGitRpcResult,
  type ProjectWorkspace,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type WorkspaceIsolationMode
} from '@fugue/protocol';
import { formatEffortLabel, formatEngineLabel, getMessages, type EffectiveLocale } from '../i18n';
import type {
  ChatTurnMessage,
  MultiAgentDiffCard,
  PendingToolApproval
} from '../state/demo-data';
import type { SweetSpotGaugeMetrics } from '../state/inspector-metrics';
import {
  GENERAL_PROJECT_ID,
  resolveActiveThinkingCapability,
  type AgentRunActivity,
  type NewChatDraftState,
  type SendShortcutPreference,
  type UpdateAgentConfigPatch
} from '../state/workbench-store';
import { MarkdownContent } from './MarkdownContent';
import { FugueMark } from './ui/FugueMark';
import { SelectMenu, type SelectMenuOption } from './ui/SelectMenu';

export interface ChatStageProps {
  locale: EffectiveLocale;
  activeAgent: AgentInstanceSummary | null;
  newChatDraft?: NewChatDraftState | null;
  projects?: ProjectWorkspace[];
  draftProjectGit?: ProjectInspectGitRpcResult;
  draftProjectGitLoading?: boolean;
  projectAgents: AgentInstanceSummary[];
  enabledModels: ProviderModelConfigItem[];
  enabledBridges: BridgeStatusSummary[];
  models: ModelProfile[];
  sendShortcut: SendShortcutPreference;
  reasoningEffort: ReasoningEffortLevel;
  latestGauge?: SweetSpotGaugeMetrics;
  messages: ChatTurnMessage[];
  activeActivity?: AgentRunActivity;
  diffs: MultiAgentDiffCard[];
  approvals: PendingToolApproval[];
  onSendPrompt: (prompt: string) => void | Promise<void>;
  onRetryFailedMessage?: (errorMsgId: string, prompt: string) => void | Promise<void>;
  onAbortRun?: (agentId: string) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onResolveApproval: (callId: string, approved: boolean, feedback?: string) => void;
  onSelectAgent: (agentId: string) => void;
  onOpenSettings: () => void;
  onOpenInspector: () => void;
  onNewStandaloneChat: () => void;
  onUpdateAgentConfig: (agentId: string, patch: UpdateAgentConfigPatch) => Promise<void>;
  onDraftProjectChange?: (projectId: string | null) => void;
  onDraftAddProject?: () => void;
  onDraftBranchChange?: (branch: string | null) => void;
  onDraftIsolationChange?: (mode: WorkspaceIsolationMode) => void;
  onDraftModelChange?: (engineType: AgentEngineType, modelId: string) => void;
  onDraftEffortChange?: (effort: ReasoningEffortLevel) => void;
}

const ADD_PROJECT_SENTINEL = '__fugue_add_project__';

function resolveAssistantDisplayName(
  msgModelId: string | undefined,
  agentModelId: string | undefined,
  enabledModels: readonly ProviderModelConfigItem[],
  models: readonly ModelProfile[]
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
  return targetModelId;
}

interface ThinkingBlockProps {
  thinking: string;
  hasText: boolean;
  streaming: boolean;
  summaryLabel: string;
}

function ThinkingBlock({ thinking, hasText, streaming, summaryLabel }: ThinkingBlockProps) {
  const [open, setOpen] = useState<boolean>(() => Boolean(streaming && !hasText));
  const userToggledRef = useRef(false);
  const autoCollapsedRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) {
      return;
    }
    if (streaming && !hasText) {
      setOpen(true);
      return;
    }
    if ((hasText || !streaming) && !autoCollapsedRef.current) {
      autoCollapsedRef.current = true;
      setOpen(false);
    }
  }, [streaming, hasText]);

  return (
    <div className="my-0.5 border-l-2 border-[var(--edge-subtle)] pl-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          userToggledRef.current = true;
          setOpen((prev) => !prev);
        }}
        className="inline-flex cursor-pointer items-center gap-1 select-none text-[12.5px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)] transition-colors"
      >
        {open ? (
          <CaretDown size={11} weight="bold" aria-hidden="true" />
        ) : (
          <CaretRight size={11} weight="bold" aria-hidden="true" />
        )}
        <span>{summaryLabel}</span>
      </button>
      {open && (
        <pre className="mt-1.5 max-h-[240px] overflow-y-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-[var(--ink-secondary)]">
          {thinking}
        </pre>
      )}
    </div>
  );
}

function summarizeToolIntent(
  toolName: string,
  args: Record<string, unknown>,
  locale: EffectiveLocale
): { headline: string; preview?: string } {
  const command = typeof args.command === 'string' ? args.command : undefined;
  const path =
    typeof args.path === 'string'
      ? args.path
      : typeof args.filePath === 'string'
        ? args.filePath
        : undefined;

  if (locale === 'zh-CN') {
    if (command) return { headline: '运行终端命令', preview: command };
    if (path && (toolName.includes('edit') || toolName.includes('write'))) {
      return { headline: `修改文件 ${path}` };
    }
    if (path) return { headline: `${toolName} · ${path}` };
    return { headline: `执行操作 ${toolName}` };
  }

  if (command) return { headline: 'Run terminal command', preview: command };
  if (path && (toolName.includes('edit') || toolName.includes('write'))) {
    return { headline: `Modify file ${path}` };
  }
  if (path) return { headline: `${toolName} · ${path}` };
  return { headline: `Run ${toolName}` };
}

function renderUnifiedDiff(diffText: string) {
  return diffText.split('\n').map((line, idx) => {
    let className = '';
    if (line.startsWith('+') && !line.startsWith('+++')) {
      className = 'diff-line-add';
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      className = 'diff-line-del';
    } else if (line.startsWith('@@')) {
      className = 'diff-line-hunk';
    }
    return (
      <span key={idx} className={className}>
        {line}
        {'\n'}
      </span>
    );
  });
}

function buildEngineModelKey(engineType: AgentEngineType, modelId: string): string {
  return `${engineType}::${modelId}`;
}

export function ChatStage({
  locale,
  activeAgent,
  newChatDraft = null,
  projects = [],
  draftProjectGit,
  draftProjectGitLoading = false,
  projectAgents,
  enabledModels,
  enabledBridges,
  models,
  sendShortcut,
  reasoningEffort,
  latestGauge,
  messages,
  activeActivity,
  diffs,
  approvals,
  onSendPrompt,
  onRetryFailedMessage,
  onAbortRun,
  onOpenCitation,
  onResolveApproval,
  onSelectAgent,
  onOpenSettings,
  onOpenInspector,
  onNewStandaloneChat,
  onUpdateAgentConfig,
  onDraftProjectChange,
  onDraftAddProject,
  onDraftBranchChange,
  onDraftIsolationChange,
  onDraftModelChange,
  onDraftEffortChange
}: ChatStageProps) {
  const m = getMessages(locale);
  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [feedbackByCallId, setFeedbackByCallId] = useState<Record<string, string>>({});
  const isComposingRef = useRef(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerId = useId();

  const isDraftMode = !activeAgent && Boolean(newChatDraft);
  const effectiveEngineType: AgentEngineType =
    activeAgent?.engineType ?? newChatDraft?.engineType ?? 'native';
  const effectiveModelId: string =
    activeAgent?.modelId ??
    newChatDraft?.modelId ??
    enabledModels[0]?.modelId ??
    enabledBridges[0]?.model ??
    '';

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const activeAgentPendingApprovals = pendingApprovals.filter(
    (a) => !activeAgent || a.agentId === activeAgent.agentId
  );
  const isWorking = activeAgent?.lifecycleState === 'WORKING';
  const isAwaitingApproval = activeAgent?.lifecycleState === 'AWAITING_APPROVAL';
  const isComposerLocked = Boolean(isWorking || isAwaitingApproval || submitting);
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

  const lastMessage = messages[messages.length - 1];
  const lastMessageTextLen = lastMessage?.text.length ?? 0;
  const lastMessageThinkingLen = lastMessage?.thinking?.length ?? 0;
  const isStreamingLastMessage = Boolean(lastMessage?.role === 'assistant' && lastMessage.streaming);
  const hasActiveStreamingText = Boolean(
    lastMessage &&
      lastMessage.role === 'assistant' &&
      lastMessage.streaming &&
      lastMessage.text.trim().length > 0
  );
  const isRunningTool = activeActivity?.phase === 'tool';
  const showWorkingStatusRow = Boolean(
    isWorking &&
      (isRunningTool || !hasActiveStreamingText) &&
      activeAgentPendingApprovals.length === 0
  );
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
      return m.chat.statusResponding;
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
  }, []);

  // Snap immediately to bottom when switching conversations.
  useEffect(() => {
    isNearBottomRef.current = true;
    const container = scrollContainerRef.current;
    if (container) {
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
    } else if (messages.length > 0 || showWorkingStatusRow || activeAgentPendingApprovals.length > 0) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [
    messages.length,
    lastMessageTextLen,
    lastMessageThinkingLen,
    isStreamingLastMessage,
    showWorkingStatusRow,
    activeAgentPendingApprovals.length
  ]);

  // Smoothly auto-grow composer textarea as the user types multi-line prompts.
  useEffect(() => {
    const el = composerRef.current;
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
  }, [draft]);

  useEffect(() => {
    if (isDraftMode) {
      composerRef.current?.focus();
    }
  }, [isDraftMode, newChatDraft?.projectId]);

  useEffect(() => {
    setSubmitError(null);
  }, [activeAgent?.agentId, isDraftMode]);

  const hasAnyActiveModel = enabledModels.length > 0 || enabledBridges.length > 0;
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
  const showSlashMenu = draft.startsWith('/') && !draft.includes(' ') && !draft.includes('\n');

  const submitDraft = async () => {
    const trimmed = draft.trim();
    if (!trimmed || isComposerLocked) {
      return;
    }
    if (trimmed === '/new') {
      setDraft('');
      setSubmitError(null);
      onNewStandaloneChat();
      return;
    }
    if (!hasAnyActiveModel) {
      onOpenSettings();
      return;
    }
    setSubmitError(null);
    setSubmitting(true);
    try {
      await onSendPrompt(trimmed);
      setDraft('');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitDraft();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (isComposingRef.current || native.isComposing || native.keyCode === 229) {
      return;
    }
    if (event.key !== 'Enter') {
      return;
    }
    if (sendShortcut === 'enter') {
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        if (!isComposerLocked) {
          void submitDraft();
        }
      }
    } else if ((event.metaKey || event.ctrlKey) && !event.shiftKey) {
      event.preventDefault();
      if (!isComposerLocked) {
        void submitDraft();
      }
    }
  };

  const handleModelSelectionChange = (encoded: string) => {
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
      void onUpdateAgentConfig(activeAgent.agentId, {
        engineType,
        modelId,
        reasoningEffort: nextEffort
      });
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

  const currentSelectorValue = buildEngineModelKey(effectiveEngineType, effectiveModelId);

  const currentSelectionIncluded =
    (effectiveEngineType === 'native' &&
      enabledModels.some((item) => item.modelId === effectiveModelId)) ||
    (effectiveEngineType !== 'native' &&
      enabledBridges.some((b) => b.engineType === effectiveEngineType));

  const fillPct = latestGauge ? Math.min(100, Math.round(latestGauge.fillPercent)) : 0;
  const horizonColor =
    latestGauge?.status === 'compacting'
      ? 'var(--tone-rose)'
      : latestGauge?.status === 'approaching'
        ? 'var(--tone-amber)'
        : 'var(--accent)';

  const selectedDraftProject = newChatDraft?.projectId
    ? projects.find((p) => p.projectId === newChatDraft.projectId) ?? null
    : null;
  const draftBranches = draftProjectGit?.isGitRepo ? draftProjectGit.branches : [];
  const canUseDraftWorktree = Boolean(
    draftProjectGit?.isGitRepo && draftProjectGit.worktreeSupported !== false
  );

  const draftProjectOptions = useMemo<SelectMenuOption<string>[]>(() => {
    const colon = locale === 'zh-CN' ? '：' : ': ';
    return [
      { value: '', label: `${m.composer.projectLabel}${colon}${m.composer.noProjectOption}` },
      ...projects.map((proj) => ({ value: proj.projectId, label: proj.name })),
      { value: ADD_PROJECT_SENTINEL, label: m.composer.addProjectOption }
    ];
  }, [locale, m.composer.addProjectOption, m.composer.noProjectOption, m.composer.projectLabel, projects]);

  const draftBranchOptions = useMemo<SelectMenuOption<string>[]>(
    () => draftBranches.map((branch) => ({ value: branch, label: branch })),
    [draftBranches]
  );

  const modelSelectorOptions = useMemo<SelectMenuOption<string>[]>(() => {
    const opts: SelectMenuOption<string>[] = [];
    if (!currentSelectionIncluded && effectiveModelId) {
      opts.push({
        value: buildEngineModelKey(effectiveEngineType, effectiveModelId),
        label: resolveAssistantDisplayName(effectiveModelId, undefined, enabledModels, models)
      });
    }
    for (const bridge of enabledBridges) {
      const bridgeModel = bridge.model ?? enabledModels[0]?.modelId ?? 'gpt-4.1';
      opts.push({
        value: buildEngineModelKey(bridge.engineType, bridgeModel),
        label: `${formatEngineLabel(bridge.engineType, locale)} · ${bridgeModel}`
      });
    }
    for (const model of enabledModels) {
      opts.push({
        value: buildEngineModelKey('native', model.modelId),
        label: model.displayName
      });
    }
    return opts;
  }, [
    currentSelectionIncluded,
    effectiveEngineType,
    effectiveModelId,
    enabledBridges,
    enabledModels,
    locale,
    models
  ]);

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
      <div
        ref={scrollContainerRef}
        onScroll={handleMessagesScroll}
        className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-8"
      >
        {isDraftMode ? (
          <div className="flex h-full min-h-[240px] flex-col items-center justify-center px-6 text-center">
            <div className="flex max-w-[400px] flex-col items-center gap-3">
              <FugueMark size={24} className="text-[var(--ink-muted)] opacity-55" />
              <p className="text-[14.5px] font-medium tracking-[-0.01em] text-[var(--ink-primary)]">
                {selectedDraftProject ? selectedDraftProject.name : m.stage.draftReadyTitle}
              </p>
              <p className="text-balance text-[13px] leading-relaxed text-[var(--ink-muted)]">
                {m.stage.draftReadySubtitle}
              </p>
            </div>
          </div>
        ) : (
        <div className="mx-auto max-w-[740px]">
          {messages.length > 0 && (
            <div className="flex flex-col gap-7">
              {messages.map((msg) => {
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
                  const retryPrompt =
                    msg.failedPrompt ?? (msg.id === latestErrorMsgId ? lastUserPrompt : undefined);
                  const canRetry = Boolean(
                    retryPrompt &&
                      !isComposerLocked &&
                      (msg.failedPrompt !== undefined || msg.id === latestErrorMsgId)
                  );

                  return (
                    <div
                      key={msg.id}
                      role="alert"
                      className="flex flex-col gap-2.5 rounded-xl bg-[var(--tone-rose-soft)] px-4 py-3 text-[13px] ring-1 ring-inset ring-[color-mix(in_oklab,var(--tone-rose)_28%,transparent)]"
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
                        {canRetry && retryPrompt && (
                          <button
                            type="button"
                            onClick={() => {
                              if (onRetryFailedMessage) {
                                void onRetryFailedMessage(msg.id, retryPrompt);
                              } else {
                                void onSendPrompt(retryPrompt);
                              }
                            }}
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
                      key={msg.id}
                      role="status"
                      className="text-[12px] text-[var(--ink-muted)] select-none"
                    >
                      {m.chat.abortedNotice}
                    </div>
                  );
                }

                if (msg.kind === 'bridge_fallback' || msg.fallbackNotice) {
                  const notice = msg.fallbackNotice;
                  return (
                    <div
                      key={msg.id}
                      role="status"
                      className="flex items-center gap-2.5 rounded-lg bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--tone-amber)]"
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
                  return (
                    <div key={msg.id} className="flex justify-end">
                      <article className="max-w-[80%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-[var(--surface-user)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--ink-primary)]">
                        {msg.text}
                      </article>
                    </div>
                  );
                }

                const assistantModelLabel = resolveAssistantDisplayName(
                  msg.modelId,
                  activeAgent?.modelId,
                  enabledModels,
                  models
                );

                return (
                  <article key={msg.id} className="flex flex-col gap-2">
                    <div className="flex items-center gap-2.5 text-[12px] text-[var(--ink-muted)]">
                      <span className="font-medium text-[var(--ink-secondary)]">
                        {assistantModelLabel}
                      </span>
                      <span>
                        {new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </span>
                      {msg.streaming && (
                        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--accent)]">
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
                        summaryLabel={m.chat.thinkingSummary(msg.thinking.length)}
                      />
                    )}

                    {msg.text.length > 0 && (
                      <MarkdownContent
                        text={msg.text}
                        onOpenCitation={onOpenCitation}
                        copyLabel={m.common.copy}
                        copiedLabel={m.common.copied}
                      />
                    )}
                  </article>
                );
              })}
            </div>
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

          {pendingApprovals.length > 0 && (
            <section className="mt-6 flex flex-col gap-3" aria-label={m.approval.title}>
              {pendingApprovals.map((approval) => {
                const feedbackId = `approval-feedback-${approval.callId}`;
                const feedbackValue = feedbackByCallId[approval.callId] ?? '';
                const requester =
                  projectAgents.find((a) => a.agentId === approval.agentId)?.displayName ??
                  approval.agentId;
                const intent = summarizeToolIntent(approval.toolName, approval.args, locale);

                return (
                  <article
                    key={approval.callId}
                    className="flex flex-col gap-3 rounded-xl bg-[var(--surface-elevated)] p-4 shadow-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--ink-primary)]">
                        <span className="fg-dot" data-state="AWAITING_APPROVAL" aria-hidden="true" />
                        <span>{m.approval.requestedBy(requester)}</span>
                        <span>{intent.headline}</span>
                      </div>

                      {activeAgent && approval.agentId !== activeAgent.agentId && (
                        <button
                          type="button"
                          onClick={() => onSelectAgent(approval.agentId)}
                          className="rounded-md bg-[var(--surface-field)] px-2.5 py-1 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                        >
                          {m.approval.switchToAgent}
                        </button>
                      )}
                    </div>

                    {intent.preview && (
                      <pre className="overflow-x-auto rounded-lg bg-[var(--surface-code)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink-primary)]">
                        {intent.preview}
                      </pre>
                    )}

                    <details className="border-l-2 border-[var(--edge-subtle)] pl-3">
                      <summary className="cursor-pointer select-none text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]">
                        {m.approval.viewArgs}
                      </summary>
                      <pre className="mt-1.5 overflow-x-auto font-mono text-[11.5px] text-[var(--ink-secondary)]">
                        {JSON.stringify(approval.args, null, 2)}
                      </pre>
                    </details>

                    <input
                      id={feedbackId}
                      type="text"
                      aria-label={m.approval.feedbackPlaceholder}
                      placeholder={m.approval.feedbackPlaceholder}
                      value={feedbackValue}
                      onChange={(e) =>
                        setFeedbackByCallId((prev) => ({
                          ...prev,
                          [approval.callId]: e.target.value
                        }))
                      }
                      className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                    />

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onResolveApproval(approval.callId, true)}
                        className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                      >
                        {m.approval.approve}
                      </button>
                      <button
                        type="button"
                        onClick={() => onResolveApproval(approval.callId, false, feedbackValue)}
                        className="rounded-lg bg-[var(--surface-field)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                      >
                        {m.approval.reject}
                      </button>
                    </div>
                  </article>
                );
              })}
            </section>
          )}

          {diffs.length > 0 && (
            <section className="mt-6 flex flex-col gap-2.5" aria-label={m.chat.changesTitle(diffs.length)}>
              <span className="text-[12px] font-medium text-[var(--ink-muted)]">
                {m.chat.changesTitle(diffs.length)}
              </span>
              {diffs.map((diff) => (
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
            </section>
          )}

          <div ref={scrollEndRef} />
        </div>
        )}
      </div>

      {/* Borderless Elevated Bottom Composer */}
      <div className="shrink-0 px-6 pt-2 pb-5">
        <div className="mx-auto max-w-[740px]">
          {/* New-Chat Draft Context Bar: Project Binding + Conditional Git Branch & Worktree */}
          {isDraftMode && newChatDraft && hasAnyActiveModel && (
            <div
              role="region"
              aria-label={m.composer.projectLabel}
              className="mb-2 flex flex-wrap items-center gap-1.5 px-1"
            >
              <div className="max-w-[240px]">
                <SelectMenu
                  compact
                  ariaLabel={m.composer.projectLabel}
                  value={newChatDraft.projectId ?? ''}
                  options={draftProjectOptions}
                  onChange={(val) => {
                    if (val === ADD_PROJECT_SENTINEL) {
                      onDraftAddProject?.();
                      return;
                    }
                    onDraftProjectChange?.(val || null);
                  }}
                />
              </div>

              {newChatDraft.projectId && draftProjectGitLoading && (
                <span className="px-2 py-1 text-[11.5px] text-[var(--ink-muted)]">
                  {m.composer.checkingGit}
                </span>
              )}

              {newChatDraft.projectId && !draftProjectGitLoading && draftProjectGit?.isGitRepo && (
                <>
                  {draftBranches.length > 0 && (
                    <div className="max-w-[200px]">
                      <SelectMenu
                        compact
                        ariaLabel={m.composer.branchLabel}
                        value={newChatDraft.baseBranch ?? draftBranches[0] ?? ''}
                        options={draftBranchOptions}
                        onChange={(val) => onDraftBranchChange?.(val || null)}
                      />
                    </div>
                  )}

                  {canUseDraftWorktree && (
                    <button
                      type="button"
                      aria-pressed={newChatDraft.isolationMode === 'git_worktree'}
                      title={
                        newChatDraft.isolationMode === 'git_worktree'
                          ? m.composer.worktreeActive
                          : m.composer.worktreeDraftTooltip
                      }
                      onClick={() =>
                        onDraftIsolationChange?.(
                          newChatDraft.isolationMode === 'git_worktree'
                            ? 'shared_tree'
                            : 'git_worktree'
                        )
                      }
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
                        newChatDraft.isolationMode === 'git_worktree'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <GitBranch size={13} weight="regular" aria-hidden="true" />
                      <span>{m.composer.worktreeToggle}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {submitError && (
            <div
              role="alert"
              className="mb-2 flex items-center gap-2 rounded-xl bg-[var(--tone-rose-soft)] px-3 py-2 text-[12px] text-[var(--tone-rose)]"
            >
              <WarningCircle size={14} weight="fill" className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 break-words">{submitError}</span>
            </div>
          )}
          {!hasAnyActiveModel ? (
            <div className="flex items-center justify-between gap-4 rounded-2xl bg-[var(--surface-elevated)] px-4 py-3.5 shadow-[var(--shadow-composer)]">
              <span className="text-[13px] text-[var(--ink-secondary)]">
                {m.composer.noModelsHint}
              </span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
              >
                <span>{m.composer.goToSettings}</span>
                <ArrowRight size={13} weight="regular" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <form
              onSubmit={handleSubmit}
              className="relative overflow-hidden rounded-2xl bg-[var(--surface-elevated)] px-4 pt-3.5 pb-2.5 shadow-[var(--shadow-composer)]"
            >
              {/* Flush 2px sweet-spot context horizon */}
              {latestGauge && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-[var(--surface-hover)]"
                >
                  <div
                    className="h-full transition-[width] duration-200"
                    style={{ width: `${fillPct}%`, backgroundColor: horizonColor }}
                  />
                </div>
              )}

              {showSlashMenu && (
                <div
                  role="listbox"
                  aria-label={m.composer.quickCommandsLabel}
                  className="mb-2 flex flex-col gap-0.5 rounded-xl bg-[var(--surface-field)] p-1.5"
                >
                  {isInProject && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraft(
                          locale === 'zh-CN'
                            ? '请拉上项目内的伙伴组成协作组，分工完成：'
                            : 'Team up with peers in this workspace to: '
                        );
                        composerRef.current?.focus();
                      }}
                      className="rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      {m.composer.slashTeamHint}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setDraft('');
                      setSubmitError(null);
                      onNewStandaloneChat();
                    }}
                    className="rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {m.composer.slashNewHint}
                  </button>
                </div>
              )}

              <label htmlFor={composerId} className="sr-only">
                {m.composer.placeholderEnter}
              </label>
              <textarea
                ref={composerRef}
                id={composerId}
                rows={1}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (submitError) {
                    setSubmitError(null);
                  }
                }}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false;
                }}
                onKeyDown={handleKeyDown}
                placeholder={
                  isDraftMode
                    ? sendShortcut === 'enter'
                      ? m.composer.draftPlaceholderEnter
                      : m.composer.draftPlaceholderModEnter
                    : sendShortcut === 'enter'
                      ? m.composer.placeholderEnter
                      : m.composer.placeholderModEnter
                }
                className="w-full max-h-[180px] min-h-[44px] resize-none overflow-y-auto bg-transparent text-[14px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
              />

              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <div className="max-w-[230px]">
                    <SelectMenu
                      compact
                      ariaLabel={m.composer.modelAndEffort}
                      value={currentSelectorValue}
                      options={modelSelectorOptions}
                      onChange={handleModelSelectionChange}
                    />
                  </div>

                  {thinkingCapability.mode === 'always_on' && (
                    <span
                      title={m.composer.alwaysThinkingTooltip}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-[var(--ink-muted)] select-none"
                    >
                      <Sparkle size={12} weight="fill" aria-hidden="true" />
                      <span>{m.composer.alwaysThinkingBadge}</span>
                    </span>
                  )}

                  {thinkingCapability.mode === 'effort_levels' &&
                    availableEffortOptions.length > 0 && (
                      <div className="max-w-[190px]">
                        <SelectMenu
                          compact
                          ariaLabel={m.composer.effortPrefix}
                          value={validEffortValue}
                          options={effortSelectorOptions}
                          onChange={(next) => handleEffortChange(next as ReasoningEffortLevel)}
                        />
                      </div>
                    )}

                  {!isDraftMode && activeAgent && isInProject && messages.length === 0 && (
                    <button
                      type="button"
                      aria-pressed={activeAgent.isolationMode === 'git_worktree'}
                      title={
                        activeAgent.isolationMode === 'git_worktree'
                          ? m.composer.worktreeActive
                          : m.composer.worktreeToggle
                      }
                      onClick={() => {
                        const nextMode: WorkspaceIsolationMode =
                          activeAgent.isolationMode === 'git_worktree'
                            ? 'shared_tree'
                            : 'git_worktree';
                        void onUpdateAgentConfig(activeAgent.agentId, {
                          isolationMode: nextMode
                        });
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] transition-colors cursor-pointer ${
                        activeAgent.isolationMode === 'git_worktree'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <GitBranch size={13} weight="regular" aria-hidden="true" />
                      <span>{m.composer.worktreeToggle}</span>
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2.5">
                  {latestGauge && (
                    <button
                      type="button"
                      title={m.composer.contextRingTitle(
                        fillPct,
                        latestGauge.estimatedInputTokens.toLocaleString(),
                        latestGauge.triggerThreshold.toLocaleString()
                      )}
                      onClick={onOpenInspector}
                      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                    >
                      <span
                        className="inline-block h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: horizonColor }}
                        aria-hidden="true"
                      />
                      <span>{fillPct}%</span>
                    </button>
                  )}

                  {isWorking && activeAgent ? (
                    <button
                      type="button"
                      onClick={() => onAbortRun?.(activeAgent.agentId)}
                      aria-label={m.composer.stop}
                      title={m.composer.stop}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface-active)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
                    >
                      <Stop size={14} weight="fill" aria-hidden="true" />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={!draft.trim() || isComposerLocked}
                      aria-label={m.composer.send}
                      title={m.composer.send}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      <ArrowUp size={15} weight="bold" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
