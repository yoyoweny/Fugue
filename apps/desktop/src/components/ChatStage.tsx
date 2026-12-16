import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import {
  ArrowClockwise,
  ArrowRight,
  ArrowUp,
  ArrowUUpLeft,
  Bug,
  CaretDown,
  CaretRight,
  Check,
  CircleNotch,
  Compass,
  Copy,
  FileCode,
  FileText,
  FolderOpen,
  GitBranch,
  GitFork,
  Globe,
  HandPalm,
  Key,
  Lightning,
  ListChecks,
  MagnifyingGlass,
  PencilSimple,
  ShieldCheck,
  ShieldWarning,
  SlidersHorizontal,
  Sparkle,
  Stop,
  Terminal,
  UsersThree,
  WarningCircle,
  Wrench,
  XCircle
} from '@phosphor-icons/react';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  normalizeReasoningEffort,
  type AgentEngineType,
  type AgentInstanceSummary,
  type BridgeStatusSummary,
  type ExecutionPermissionMode,
  type ExecutionPermissionPolicy,
  type ModelProfile,
  type PersistedToolStep,
  type ProjectInspectGitRpcResult,
  type ProjectWorkspace,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type UserChoiceAnswer,
  type WorkspaceIsolationMode
} from '@fugue/protocol';
import {
  formatEffortLabel,
  formatEngineLabel,
  getMessages,
  type EffectiveLocale,
  type Messages
} from '../i18n';
import type {
  ChatTurnMessage,
  MultiAgentDiffCard,
  PendingToolApproval,
  PendingUserChoice,
  ResolvedUserChoice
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
import { ChoiceCard, ResolvedChoicePill } from './ChoiceCard';
import { MarkdownContent, hasRichMarkdownOrMath } from './MarkdownContent';
import { TurnMinimap, type TurnMinimapEntry } from './TurnMinimap';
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
  composerFocusNonce?: number;
  latestGauge?: SweetSpotGaugeMetrics;
  messages: ChatTurnMessage[];
  activeActivity?: AgentRunActivity;
  diffs: MultiAgentDiffCard[];
  approvals: PendingToolApproval[];
  pendingChoices?: PendingUserChoice[];
  resolvedChoices?: ResolvedUserChoice[];
  onSubmitChoice?: (callId: string, answer: UserChoiceAnswer) => void | Promise<void>;
  swarmMode?: boolean;
  onToggleSwarmMode?: () => void;
  onSendPrompt: (prompt: string) => void | Promise<void>;
  onRetryFailedMessage?: (errorMsgId: string, prompt: string) => void | Promise<void>;
  onAbortRun?: (agentId: string) => void;
  onForkFromMessage?: (messageId: string) => void | Promise<void>;
  onRewindToMessage?: (messageId: string) => void | Promise<void>;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onResolveApproval: (
    callId: string,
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
  defaultExpanded?: boolean;
  summaryLabel: string;
}

function ThinkingBlock({
  thinking,
  hasText,
  streaming,
  defaultExpanded = false,
  summaryLabel
}: ThinkingBlockProps) {
  const [open, setOpen] = useState<boolean>(() =>
    Boolean(defaultExpanded || (streaming && !hasText))
  );
  const userToggledRef = useRef(false);
  const autoCollapsedRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) {
      return;
    }
    if (defaultExpanded) {
      setOpen(true);
      autoCollapsedRef.current = false;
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
  }, [streaming, hasText, defaultExpanded]);

  return (
    <div
      className={
        open
          ? 'my-0.5 rounded-xl bg-[var(--surface-rail)]/70 px-3 py-2'
          : 'my-0.5'
      }
    >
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

function shortenHomePath(rawPath: string): string {
  return rawPath.replace(/^\/(?:Users|home)\/[^/]+/, '~');
}

function getStringArg(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function getNumberArg(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) {
    return `${Math.max(1, Math.round(durationMs))}ms`;
  }
  const sec = durationMs / 1000;
  return sec >= 10 ? `${Math.round(sec)}s` : `${sec.toFixed(1)}s`;
}

function countDiffChanges(diffPreview: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diffPreview.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

function matchesDeniedCommandPattern(
  command: string,
  patterns: readonly string[]
): string | undefined {
  const normCommand = command.replace(/\s+/g, ' ').toLowerCase();
  for (const rawPattern of patterns) {
    const trimmed = rawPattern.trim();
    if (!trimmed) {
      continue;
    }
    const normPattern = trimmed.replace(/\s+/g, ' ').toLowerCase();
    const rawLower = rawPattern.toLowerCase();
    if (rawLower.endsWith(' ')) {
      if (normCommand.includes(`${normPattern} `) || normCommand === normPattern) {
        return rawPattern;
      }
    } else if (normCommand.includes(normPattern)) {
      return rawPattern;
    }
  }
  return undefined;
}

function describeToolStep(
  step: PersistedToolStep,
  m: Messages
): {
  icon: ReactNode;
  verb: string;
  target?: string;
  metaText?: string;
} {
  const args = step.args;
  const pathArg = step.filePath ?? getStringArg(args, 'path') ?? getStringArg(args, 'filePath');

  switch (step.toolName) {
    case 'list_dir':
      return {
        icon: <FolderOpen size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.list_dir,
        target: pathArg ?? '.'
      };
    case 'find_files': {
      const pattern =
        getStringArg(args, 'pattern') ??
        getStringArg(args, 'query') ??
        getStringArg(args, 'subPath') ??
        '.';
      const matchCount = step.outputPreview
        ? step.outputPreview
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.length > 0 && !line.startsWith('[')).length
        : 0;
      return {
        icon: <MagnifyingGlass size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.find_files,
        target: pattern,
        metaText: step.status === 'completed' && matchCount > 0 ? m.tools.matchesCount(matchCount) : undefined
      };
    }
    case 'read_file': {
      const startLine = getNumberArg(args, 'startLine') ?? getNumberArg(args, 'offset');
      const endLine = getNumberArg(args, 'endLine');
      const lineSuffix =
        startLine !== undefined && endLine !== undefined
          ? `:${startLine}-${endLine}`
          : startLine !== undefined
            ? `:${startLine}`
            : '';
      return {
        icon: <FileText size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.read_file,
        target: pathArg ? `${pathArg}${lineSuffix}` : undefined
      };
    }
    case 'search_files': {
      const query = getStringArg(args, 'query') ?? getStringArg(args, 'pattern');
      return {
        icon: <MagnifyingGlass size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.search_files,
        target: query ? `"${query}"` : pathArg ?? '.'
      };
    }
    case 'edit_file':
      return {
        icon: <PencilSimple size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.edit_file,
        target: pathArg
      };
    case 'write_file':
      return {
        icon: <FileCode size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.write_file,
        target: pathArg
      };
    case 'run_shell': {
      const cmd = getStringArg(args, 'command')?.replace(/\s+/g, ' ').trim();
      return {
        icon: <Terminal size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.run_shell,
        target: cmd
      };
    }
    case 'web_search': {
      const query = getStringArg(args, 'query');
      return {
        icon: <Globe size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.web_search,
        target: query ? `"${query}"` : undefined
      };
    }
    case 'web_fetch': {
      const url = getStringArg(args, 'url');
      return {
        icon: <Globe size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.web_fetch,
        target: url
      };
    }
    case 'open_url': {
      const url = getStringArg(args, 'url');
      return {
        icon: <Globe size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.open_url,
        target: url
      };
    }
    case 'ask_user_choice': {
      const question = getStringArg(args, 'question');
      return {
        icon: <ListChecks size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.ask_user_choice,
        target: question
      };
    }
    case 'recall_session_history': {
      const query = getStringArg(args, 'query') ?? getStringArg(args, 'artifactId');
      return {
        icon: <MagnifyingGlass size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.recall_session_history,
        target: query ? `"${query}"` : undefined
      };
    }
    case 'swarm_spawn_worker':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_spawn_worker,
        target: getStringArg(args, 'name')
      };
    case 'swarm_post_board':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_post_board,
        target: getStringArg(args, 'content')?.slice(0, 60)
      };
    case 'swarm_read_board':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_read_board
      };
    case 'swarm_wait_board':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_wait_board
      };
    case 'swarm_status':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_status
      };
    case 'swarm_retire_worker':
      return {
        icon: <UsersThree size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.swarm_retire_worker,
        target: getStringArg(args, 'name')
      };
    default:
      return {
        icon: <Wrench size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />,
        verb: m.tools.verbs.generic(step.toolName),
        target: pathArg ?? getStringArg(args, 'command')?.replace(/\s+/g, ' ').trim()
      };
  }
}

function buildToolStepsSummary(
  steps: readonly PersistedToolStep[],
  locale: EffectiveLocale,
  m: Messages
): string {
  const counts = new Map<string, number>();
  for (const step of steps) {
    counts.set(step.toolName, (counts.get(step.toolName) ?? 0) + 1);
  }

  const phrases: string[] = [];
  for (const [toolName, count] of counts.entries()) {
    if (phrases.length >= 3) {
      break;
    }
    if (locale === 'zh-CN') {
      if (count === 1) {
        switch (toolName) {
          case 'list_dir':
            phrases.push(m.tools.verbs.list_dir);
            break;
          case 'find_files':
            phrases.push(m.tools.verbs.find_files);
            break;
          case 'read_file':
            phrases.push(m.tools.verbs.read_file);
            break;
          case 'search_files':
            phrases.push(m.tools.verbs.search_files);
            break;
          case 'edit_file':
            phrases.push(m.tools.verbs.edit_file);
            break;
          case 'write_file':
            phrases.push(m.tools.verbs.write_file);
            break;
          case 'run_shell':
            phrases.push(m.tools.verbs.run_shell);
            break;
          case 'web_search':
            phrases.push(m.tools.verbs.web_search);
            break;
          case 'web_fetch':
            phrases.push(m.tools.verbs.web_fetch);
            break;
          case 'open_url':
            phrases.push(m.tools.verbs.open_url);
            break;
          case 'ask_user_choice':
            phrases.push(m.tools.verbs.ask_user_choice);
            break;
          case 'recall_session_history':
            phrases.push(m.tools.verbs.recall_session_history);
            break;
          case 'swarm_spawn_worker':
            phrases.push(m.tools.verbs.swarm_spawn_worker);
            break;
          case 'swarm_post_board':
            phrases.push(m.tools.verbs.swarm_post_board);
            break;
          case 'swarm_read_board':
            phrases.push(m.tools.verbs.swarm_read_board);
            break;
          case 'swarm_wait_board':
            phrases.push(m.tools.verbs.swarm_wait_board);
            break;
          case 'swarm_status':
            phrases.push(m.tools.verbs.swarm_status);
            break;
          case 'swarm_retire_worker':
            phrases.push(m.tools.verbs.swarm_retire_worker);
            break;
          default:
            phrases.push(m.tools.verbs.generic(toolName));
        }
      } else {
        switch (toolName) {
          case 'read_file':
            phrases.push(`读取 ${count} 个文件`);
            break;
          case 'edit_file':
            phrases.push(`编辑 ${count} 个文件`);
            break;
          case 'write_file':
            phrases.push(`写入 ${count} 个文件`);
            break;
          case 'run_shell':
            phrases.push(`运行 ${count} 条命令`);
            break;
          case 'list_dir':
            phrases.push(`列出 ${count} 个目录`);
            break;
          case 'find_files':
            phrases.push(`查找文件 ×${count}`);
            break;
          case 'search_files':
            phrases.push(`搜索代码 ×${count}`);
            break;
          default:
            phrases.push(`${m.tools.verbs.generic(toolName)} ×${count}`);
        }
      }
    } else if (count === 1) {
      switch (toolName) {
        case 'list_dir':
          phrases.push('listed dir');
          break;
        case 'find_files':
          phrases.push('found files');
          break;
        case 'read_file':
          phrases.push('read 1 file');
          break;
        case 'search_files':
          phrases.push('searched code');
          break;
        case 'edit_file':
          phrases.push('edited 1 file');
          break;
        case 'write_file':
          phrases.push('wrote 1 file');
          break;
        case 'run_shell':
          phrases.push('ran command');
          break;
        case 'web_search':
          phrases.push('searched web');
          break;
        case 'web_fetch':
          phrases.push('fetched page');
          break;
        case 'open_url':
          phrases.push('opened URL');
          break;
        case 'ask_user_choice':
          phrases.push('asked choice');
          break;
        case 'recall_session_history':
          phrases.push('recalled history');
          break;
        case 'swarm_spawn_worker':
          phrases.push('spawned worker');
          break;
        case 'swarm_post_board':
          phrases.push('posted to board');
          break;
        default:
          phrases.push(`ran ${toolName}`);
      }
    } else {
      switch (toolName) {
        case 'read_file':
          phrases.push(`read ${count} files`);
          break;
        case 'edit_file':
          phrases.push(`edited ${count} files`);
          break;
        case 'write_file':
          phrases.push(`wrote ${count} files`);
          break;
        case 'run_shell':
          phrases.push(`ran ${count} commands`);
          break;
        case 'list_dir':
          phrases.push(`listed ${count} dirs`);
          break;
        case 'find_files':
          phrases.push(`found files ×${count}`);
          break;
        case 'search_files':
          phrases.push(`searched ×${count}`);
          break;
        default:
          phrases.push(`ran ${toolName} ×${count}`);
      }
    }
  }

  let totalMs = 0;
  for (const step of steps) {
    if (typeof step.durationMs === 'number' && step.durationMs > 0) {
      totalMs += step.durationMs;
    } else if (typeof step.finishedAt === 'number' && step.finishedAt > step.startedAt) {
      totalMs += step.finishedAt - step.startedAt;
    }
  }

  const summaryJoin = locale === 'zh-CN' ? '、' : ', ';
  const overflowSuffix = counts.size > 3 ? (locale === 'zh-CN' ? '等' : '…') : '';
  const durationText = totalMs > 0 ? formatDurationMs(totalMs) : undefined;
  return m.tools.stepsSummary(
    steps.length,
    `${phrases.join(summaryJoin)}${overflowSuffix}`,
    durationText
  );
}

interface ToolTimelineBlockProps {
  steps: readonly PersistedToolStep[];
  locale: EffectiveLocale;
  streaming: boolean;
}

function ToolTimelineBlock({ steps, locale, streaming }: ToolTimelineBlockProps) {
  const m = getMessages(locale);
  const hasRunning = steps.some((step) => step.status === 'running');
  const hasFailure = steps.some((step) => step.status === 'failed' || step.ok === false);
  const [open, setOpen] = useState<boolean>(() => Boolean(hasRunning || hasFailure || streaming));
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const userToggledRef = useRef(false);
  const autoCollapsedRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) {
      return;
    }
    if (hasRunning || hasFailure) {
      setOpen(true);
      autoCollapsedRef.current = false;
      return;
    }
    if (!streaming && !autoCollapsedRef.current) {
      autoCollapsedRef.current = true;
      setOpen(false);
    }
  }, [hasRunning, hasFailure, streaming]);

  const summaryLabel = useMemo(
    () => buildToolStepsSummary(steps, locale, m),
    [locale, m, steps]
  );

  const toggleExpanded = () => {
    userToggledRef.current = true;
    setOpen((prev) => !prev);
  };

  const toggleStepDetail = (callId: string) => {
    setExpandedSteps((prev) => ({
      ...prev,
      [callId]: !prev[callId]
    }));
  };

  return (
    <div className="my-0.5 rounded-xl bg-[var(--surface-rail)] px-3 py-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggleExpanded}
        className="flex w-full items-center justify-between gap-2 text-left text-[12.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer select-none"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <CaretDown size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          ) : (
            <CaretRight size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          )}
          {hasRunning ? (
            <CircleNotch
              size={13}
              weight="bold"
              className="shrink-0 animate-spin text-[var(--accent-ink)]"
              aria-hidden="true"
            />
          ) : hasFailure ? (
            <XCircle
              size={13}
              weight="fill"
              className="shrink-0 text-[var(--tone-rose)]"
              aria-hidden="true"
            />
          ) : (
            <Check
              size={13}
              weight="bold"
              className="shrink-0 text-[var(--tone-emerald)]"
              aria-hidden="true"
            />
          )}
          <span className="truncate">{summaryLabel}</span>
        </span>
      </button>

      {open && (
        <ul className="mt-1.5 flex flex-col gap-0.5" role="list">
          {steps.map((step) => {
            const desc = describeToolStep(step, m);
            const isFailed = step.status === 'failed' || step.ok === false;
            const isRunning = step.status === 'running';
            const hasDetail = Boolean(step.diffPreview || step.outputPreview);
            const isStepOpen = Boolean(expandedSteps[step.callId]);
            const diffStats = step.diffPreview ? countDiffChanges(step.diffPreview) : null;
            const durationMs =
              typeof step.durationMs === 'number'
                ? step.durationMs
                : typeof step.finishedAt === 'number' && step.finishedAt >= step.startedAt
                  ? step.finishedAt - step.startedAt
                  : undefined;

            return (
              <li key={step.callId} className="flex flex-col">
                <button
                  type="button"
                  disabled={!hasDetail}
                  aria-expanded={hasDetail ? isStepOpen : undefined}
                  onClick={() => {
                    if (hasDetail) {
                      toggleStepDetail(step.callId);
                    }
                  }}
                  className={`flex min-h-[28px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] transition-colors ${
                    hasDetail ? 'hover:bg-[var(--surface-hover)] cursor-pointer' : 'cursor-default'
                  }`}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    {isRunning ? (
                      <CircleNotch
                        size={13}
                        weight="bold"
                        className="shrink-0 animate-spin text-[var(--accent-ink)]"
                        aria-hidden="true"
                      />
                    ) : isFailed ? (
                      <XCircle
                        size={13}
                        weight="fill"
                        className="shrink-0 text-[var(--tone-rose)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Check
                        size={13}
                        weight="bold"
                        className="shrink-0 text-[var(--tone-emerald)]"
                        aria-hidden="true"
                      />
                    )}
                    {desc.icon}
                    <span
                      className={`shrink-0 ${
                        isFailed ? 'font-medium text-[var(--tone-rose)]' : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      {desc.verb}
                    </span>
                    {desc.target && (
                      <span
                        title={desc.target}
                        className="min-w-0 truncate font-mono text-[12px] text-[var(--ink-primary)]"
                      >
                        {desc.target}
                      </span>
                    )}
                  </span>

                  <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-[var(--ink-muted)]">
                    {diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) && (
                      <span className="inline-flex items-center gap-1">
                        <span className="text-[var(--tone-emerald)]">+{diffStats.additions}</span>
                        <span className="text-[var(--tone-rose)]">-{diffStats.deletions}</span>
                      </span>
                    )}
                    {!diffStats && desc.metaText && <span>{desc.metaText}</span>}
                    {isFailed && <span className="font-sans text-[var(--tone-rose)]">{m.tools.stepFailed}</span>}
                    {durationMs !== undefined && !isRunning && <span>{formatDurationMs(durationMs)}</span>}
                  </span>
                </button>

                {hasDetail && isStepOpen && (
                  <div className="mb-1 ml-5 mt-1 max-h-[220px] overflow-auto rounded-lg bg-[var(--surface-code)] p-2.5 font-mono text-[11.5px] leading-relaxed">
                    {step.diffPreview ? (
                      <pre>{renderUnifiedDiff(step.diffPreview)}</pre>
                    ) : (
                      <pre className="whitespace-pre-wrap break-words text-[var(--ink-secondary)]">
                        {step.outputPreview || m.tools.noOutput}
                      </pre>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function summarizeApprovalCard(
  toolName: string,
  args: Record<string, unknown>,
  m: Messages
): {
  kind: 'shell' | 'file' | 'generic';
  title: string;
  command?: string;
  cwd?: string;
  filePath?: string;
} {
  const command = getStringArg(args, 'command');
  const cwd = getStringArg(args, 'cwd');
  const filePath = getStringArg(args, 'path') ?? getStringArg(args, 'filePath');

  if (toolName === 'run_shell' || command) {
    return {
      kind: 'shell',
      title: m.approval.runCommandTitle,
      command,
      cwd
    };
  }
  if (toolName === 'edit_file' || toolName.includes('edit')) {
    return {
      kind: 'file',
      title: m.approval.editFileTitle,
      filePath
    };
  }
  if (toolName === 'write_file' || toolName.includes('write')) {
    return {
      kind: 'file',
      title: m.approval.writeFileTitle,
      filePath
    };
  }
  return {
    kind: 'generic',
    title: m.approval.genericActionTitle(toolName),
    filePath
  };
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
  canFork: boolean;
  canRewind: boolean;
  isActionBusy: boolean;
  defaultExpandThinking: boolean;
  canRetryError: boolean;
  retryPrompt?: string;
  resolvedChoices?: readonly ResolvedUserChoice[];
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onOpenSettings: () => void;
  onRetryError: (errorMsgId: string, prompt: string) => void;
  onForkFromMessage: (messageId: string) => void;
  onRewindToMessage: (messageId: string) => void;
}

const ChatMessageRow = memo(function ChatMessageRow({
  msg,
  locale,
  userTurnIndex,
  assistantModelLabel,
  isLatestAssistant,
  canFork,
  canRewind,
  isActionBusy,
  defaultExpandThinking,
  canRetryError,
  retryPrompt,
  resolvedChoices,
  onOpenCitation,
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
    const copyLabel = copied ? m.chat.copiedMessage : m.chat.copyMessage;
    const undoLabel = m.chat.undoToHere;
    return (
      <div
        data-turn-msg-id={msg.id}
        data-turn-index={userTurnIndex}
        className={`group/msg scroll-mt-5 flex flex-col items-end ${settledClass}`}
      >
        {richUserContent ? (
          <article className="max-w-[85%] rounded-2xl rounded-br-sm bg-[var(--surface-user)] px-4 py-2.5 text-[14px] text-[var(--ink-primary)]">
            <MarkdownContent
              compact
              text={msg.text}
              onOpenCitation={onOpenCitation}
              copyLabel={m.common.copy}
              copiedLabel={m.common.copied}
            />
          </article>
        ) : (
          <article className="max-w-[80%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-[var(--surface-user)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--ink-primary)]">
            {msg.text}
          </article>
        )}

        <div
          data-testid="user-msg-actions"
          className="mt-1 flex h-6 items-center justify-end gap-1 pr-0.5 opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 transition-opacity duration-150"
        >
          <span className="mr-0.5 text-[11.5px] tabular-nums text-[var(--ink-muted)]">
            {timeLabel}
          </span>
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
          {canRewind && (
            <div className="relative group/undo">
              <button
                type="button"
                disabled={isActionBusy}
                aria-label={undoLabel}
                onClick={() => onRewindToMessage(msg.id)}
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
        <div className="flex flex-wrap items-center gap-1.5">
          {resolvedChoices.map((resolved) => (
            <ResolvedChoicePill
              key={resolved.callId}
              locale={locale}
              resolved={resolved}
            />
          ))}
        </div>
      )}

      {msg.text.length > 0 && (
        <MarkdownContent
          text={msg.text}
          onOpenCitation={onOpenCitation}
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
              onClick={() => onForkFromMessage(msg.id)}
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
  projectAgents,
  enabledModels,
  enabledBridges,
  models,
  sendShortcut,
  reasoningEffort,
  permissionPolicy,
  permissionMode,
  defaultExpandThinking = false,
  showProjectionHint = false,
  pendingComposerInsert = null,
  onConsumeComposerInsert,
  composerFocusNonce = 0,
  latestGauge,
  messages,
  activeActivity,
  diffs,
  approvals,
  pendingChoices = [],
  resolvedChoices = [],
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
  const [draftsByKey, setDraftsByKey] = useState<Record<string, string>>({});
  const [submittingByKey, setSubmittingByKey] = useState<Record<string, boolean>>({});
  const [busyMsgActionId, setBusyMsgActionId] = useState<string | null>(null);
  const busyMsgActionRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [feedbackByCallId, setFeedbackByCallId] = useState<Record<string, string>>({});
  const [argsOpenByCallId, setArgsOpenByCallId] = useState<Record<string, boolean>>({});
  const [noteOpenByCallId, setNoteOpenByCallId] = useState<Record<string, boolean>>({});
  const isComposingRef = useRef(false);
  const stageWrapperRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerId = useId();

  // Ref-backed stable callbacks so memoized ChatMessageRow skips re-rendering settled turns
  const openCitationRef = useRef(onOpenCitation);
  openCitationRef.current = onOpenCitation;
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
  const stableOnForkFromMessage = useCallback((messageId: string) => {
    const handler = forkFromMessageRef.current;
    if (!handler || busyMsgActionRef.current) {
      return;
    }
    busyMsgActionRef.current = true;
    setBusyMsgActionId(messageId);
    setSubmitError(null);
    void Promise.resolve(handler(messageId))
      .catch((err) => {
        setSubmitError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        busyMsgActionRef.current = false;
        setBusyMsgActionId((prev) => (prev === messageId ? null : prev));
      });
  }, []);
  const stableOnRewindToMessage = useCallback((messageId: string) => {
    const handler = rewindToMessageRef.current;
    if (!handler || busyMsgActionRef.current) {
      return;
    }
    busyMsgActionRef.current = true;
    setBusyMsgActionId(messageId);
    setSubmitError(null);
    void Promise.resolve(handler(messageId))
      .catch((err) => {
        setSubmitError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        busyMsgActionRef.current = false;
        setBusyMsgActionId((prev) => (prev === messageId ? null : prev));
      });
  }, []);

  const isDraftMode = !activeAgent && Boolean(newChatDraft);
  const composerKey = isDraftMode
    ? newChatDraft?.projectId
      ? `draft:project:${newChatDraft.projectId}`
      : 'draft:standalone'
    : activeAgent
      ? `agent:${activeAgent.agentId}`
      : 'idle';

  const draft = draftsByKey[composerKey] ?? '';
  const submitting = Boolean(submittingByKey[composerKey]);

  const setDraftForKey = useCallback(
    (targetKey: string, next: string | ((prev: string) => string)) => {
      setDraftsByKey((prev) => {
        const current = prev[targetKey] ?? '';
        const resolved = typeof next === 'function' ? next(current) : next;
        if (resolved === current) {
          return prev;
        }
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
    []
  );

  const setDraft = useCallback(
    (next: string | ((prev: string) => string)) => {
      setDraftForKey(composerKey, next);
    },
    [composerKey, setDraftForKey]
  );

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
  const isSendBlocked = Boolean(
    isAwaitingApproval ||
      activeAgentPendingApprovals.length > 0 ||
      pendingChoices.length > 0 ||
      submitting
  );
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
  const resolvedByCallId = useMemo(
    () => new Map<string, ResolvedUserChoice>(resolvedChoices.map((item) => [item.callId, item])),
    [resolvedChoices]
  );
  const { resolvedChoicesByMsgId, orphanResolvedChoices } = useMemo(() => {
    const byMsgId = new Map<string, readonly ResolvedUserChoice[]>();
    if (resolvedChoices.length === 0) {
      return { resolvedChoicesByMsgId: byMsgId, orphanResolvedChoices: [] as ResolvedUserChoice[] };
    }
    const attachedCallIds = new Set<string>();
    for (const msg of messages) {
      const steps = msg.toolSteps;
      if (!steps || steps.length === 0) {
        continue;
      }
      const matched: ResolvedUserChoice[] = [];
      for (const step of steps) {
        const hit = resolvedByCallId.get(step.callId);
        if (hit) {
          matched.push(hit);
          attachedCallIds.add(step.callId);
        }
      }
      if (matched.length > 0) {
        byMsgId.set(msg.id, matched);
      }
    }
    return {
      resolvedChoicesByMsgId: byMsgId,
      orphanResolvedChoices: resolvedChoices.filter((item) => !attachedCallIds.has(item.callId))
    };
  }, [messages, resolvedChoices, resolvedByCallId]);
  const { userTurns, userTurnIndexByMsgId } = useMemo(() => {
    const list: TurnMinimapEntry[] = [];
    const idxMap = new Map<string, number>();
    for (const msg of messages) {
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
  }, [messages]);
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
  }, [composerKey]);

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

  const triggerPromptSend = async (promptText: string, clearDraft: boolean) => {
    const trimmed = promptText.trim();
    if (!trimmed || isSendBlocked) {
      return;
    }
    const sendingKey = composerKey;
    if (trimmed === '/new') {
      if (clearDraft) {
        setDraftForKey(sendingKey, '');
      }
      setSubmitError(null);
      onNewStandaloneChat();
      return;
    }
    if (!hasAnyActiveModel) {
      onOpenSettings();
      return;
    }
    setSubmitError(null);
    setSubmittingByKey((prev) => ({ ...prev, [sendingKey]: true }));
    try {
      await onSendPrompt(trimmed);
      if (clearDraft) {
        setDraftForKey(sendingKey, '');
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

  const submitDraft = async () => {
    await triggerPromptSend(draft, true);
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
        if (!isSendBlocked) {
          void submitDraft();
        }
      }
    } else if ((event.metaKey || event.ctrlKey) && !event.shiftKey) {
      event.preventDefault();
      if (!isSendBlocked) {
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

  const permissionSelectorOptions = useMemo<SelectMenuOption<ExecutionPermissionMode>[]>(
    () => [
      {
        value: 'auto',
        label: m.permissions.modes.auto.shortLabel,
        description: m.permissions.modes.auto.description,
        icon: (
          <ShieldCheck
            size={14}
            weight="regular"
            className="text-[var(--ink-secondary)]"
            aria-hidden="true"
          />
        ),
        badge: resolvedPolicy.mode === 'auto' ? m.permissions.defaultTag : undefined
      },
      {
        value: 'ask',
        label: m.permissions.modes.ask.shortLabel,
        description: m.permissions.modes.ask.description,
        icon: (
          <HandPalm
            size={14}
            weight="regular"
            className="text-[var(--tone-amber)]"
            aria-hidden="true"
          />
        ),
        badge: resolvedPolicy.mode === 'ask' ? m.permissions.defaultTag : undefined
      },
      {
        value: 'full_auto',
        label: m.permissions.modes.full_auto.shortLabel,
        description: m.permissions.modes.full_auto.description,
        icon: (
          <Lightning
            size={14}
            weight="fill"
            className="text-[var(--tone-amber)]"
            aria-hidden="true"
          />
        ),
        badge: resolvedPolicy.mode === 'full_auto' ? m.permissions.defaultTag : undefined
      }
    ],
    [m.permissions.defaultTag, m.permissions.modes, resolvedPolicy.mode]
  );

  const permissionLeadingIcon =
    effectivePermissionMode === 'full_auto' ? (
      <Lightning size={13} weight="fill" aria-hidden="true" />
    ) : effectivePermissionMode === 'ask' ? (
      <HandPalm size={13} weight="regular" className="text-[var(--tone-amber)]" aria-hidden="true" />
    ) : (
      <ShieldCheck
        size={13}
        weight="regular"
        className="text-[var(--ink-secondary)]"
        aria-hidden="true"
      />
    );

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
        : 'var(--accent-ink)';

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
          {messages.length > 0 && (() => {
            let latestCompletedAssistantMsgId: string | undefined;
            for (let i = messages.length - 1; i >= 0; i -= 1) {
              const cand = messages[i];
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
                {messages.map((msg) => {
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
                          models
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
                      canFork={canForkAny}
                      canRewind={canRewindAny}
                      isActionBusy={busyMsgActionId === msg.id}
                      defaultExpandThinking={defaultExpandThinking}
                      canRetryError={canRetryError}
                      retryPrompt={retryPrompt}
                      resolvedChoices={resolvedChoicesByMsgId.get(msg.id)}
                      onOpenCitation={stableOnOpenCitation}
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
            <div className="mt-4 flex flex-wrap items-center gap-1.5">
              {orphanResolvedChoices.map((resolved) => (
                <ResolvedChoicePill
                  key={resolved.callId}
                  locale={locale}
                  resolved={resolved}
                />
              ))}
            </div>
          )}

          {pendingChoices.length > 0 && onSubmitChoice && (
            <section className="mt-6 flex flex-col gap-3" aria-label={m.choice.regionLabel}>
              {pendingChoices.map((choice) => (
                <ChoiceCard
                  key={choice.callId}
                  locale={locale}
                  choice={choice}
                  onSubmit={onSubmitChoice}
                />
              ))}
            </section>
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
                const argsOpen = Boolean(argsOpenByCallId[approval.callId]);
                const noteOpen = Boolean(noteOpenByCallId[approval.callId]);
                const isCrossAgent = Boolean(activeAgent && approval.agentId !== activeAgent.agentId);
                const requester =
                  projectAgents.find((a) => a.agentId === approval.agentId)?.displayName ??
                  approval.agentId;
                const cardInfo = summarizeApprovalCard(approval.toolName, approval.args, m);
                const matchedBlockPattern =
                  cardInfo.command !== undefined
                    ? matchesDeniedCommandPattern(
                        cardInfo.command,
                        resolvedPolicy.deniedCommandPatterns
                      )
                    : undefined;
                const isBlockedFromSessionAllow = Boolean(matchedBlockPattern);

                return (
                  <article
                    key={approval.callId}
                    className="overflow-hidden rounded-2xl bg-[var(--surface-elevated)] ring-1 ring-inset ring-[var(--tone-amber-ring)] shadow-[var(--shadow-composer)]"
                  >
                    {/* Header */}
                    <div className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]">
                          {cardInfo.kind === 'shell' ? (
                            <Terminal size={15} weight="regular" aria-hidden="true" />
                          ) : cardInfo.kind === 'file' ? (
                            <FileCode size={15} weight="regular" aria-hidden="true" />
                          ) : (
                            <ShieldWarning size={15} weight="regular" aria-hidden="true" />
                          )}
                        </div>
                        <div className="min-w-0 flex flex-col">
                          <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                            {cardInfo.title}
                          </span>
                          {isCrossAgent && (
                            <span className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
                              <span className="truncate">{m.approval.requestedBy(requester)}</span>
                              <button
                                type="button"
                                onClick={() => onSelectAgent(approval.agentId)}
                                className="shrink-0 font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
                              >
                                {m.approval.switchToAgent}
                              </button>
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        aria-expanded={argsOpen}
                        onClick={() =>
                          setArgsOpenByCallId((prev) => ({
                            ...prev,
                            [approval.callId]: !prev[approval.callId]
                          }))
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                      >
                        {argsOpen ? (
                          <CaretDown size={11} weight="bold" aria-hidden="true" />
                        ) : (
                          <CaretRight size={11} weight="bold" aria-hidden="true" />
                        )}
                        <span>{m.approval.argsToggle}</span>
                      </button>
                    </div>

                    {/* Preview */}
                    {(cardInfo.command || cardInfo.filePath || argsOpen) && (
                      <div className="flex flex-col gap-2 px-4 pb-3">
                        {cardInfo.command && (
                          <div className="max-h-[160px] overflow-auto rounded-xl bg-[var(--surface-code)] px-3.5 py-2.5 font-mono text-[12.5px] text-[var(--ink-primary)]">
                            <pre className="whitespace-pre-wrap break-all">
                              <span className="select-none text-[var(--ink-muted)]">$ </span>
                              {cardInfo.command}
                            </pre>
                            {cardInfo.cwd && (
                              <div className="mt-1 text-[11px] text-[var(--ink-muted)]">
                                cwd: {shortenHomePath(cardInfo.cwd)}
                              </div>
                            )}
                          </div>
                        )}

                        {!cardInfo.command && cardInfo.filePath && (
                          <div className="rounded-xl bg-[var(--surface-code)] px-3.5 py-2 font-mono text-[12px] text-[var(--ink-secondary)]">
                            {cardInfo.filePath}
                          </div>
                        )}

                        {argsOpen && (
                          <pre className="max-h-[200px] overflow-auto rounded-xl bg-[var(--surface-code)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                            {JSON.stringify(approval.args, null, 2)}
                          </pre>
                        )}
                      </div>
                    )}

                    {/* Action Footer */}
                    <div className="flex flex-col gap-2 bg-[var(--surface-rail)]/65 px-4 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onResolveApproval(approval.callId, true, undefined, false)}
                            className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                          >
                            {m.approval.allowOnce}
                          </button>

                          {!isBlockedFromSessionAllow && (
                            <button
                              type="button"
                              onClick={() =>
                                onResolveApproval(approval.callId, true, undefined, true)
                              }
                              className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                            >
                              {m.approval.alwaysAllowSession}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              onResolveApproval(
                                approval.callId,
                                false,
                                feedbackValue.trim() || undefined,
                                false
                              )
                            }
                            className="rounded-lg px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
                          >
                            {m.approval.decline}
                          </button>
                        </div>

                        <button
                          type="button"
                          aria-expanded={noteOpen}
                          onClick={() =>
                            setNoteOpenByCallId((prev) => ({
                              ...prev,
                              [approval.callId]: !prev[approval.callId]
                            }))
                          }
                          className="rounded-md px-2 py-1 text-[12px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                        >
                          {noteOpen ? m.approval.hideNote : m.approval.addNote}
                        </button>
                      </div>

                      {isBlockedFromSessionAllow && (
                        <p className="text-[11.5px] text-[var(--tone-amber)]">
                          {m.approval.blocklistHint}
                        </p>
                      )}

                      {noteOpen && (
                        <input
                          id={feedbackId}
                          type="text"
                          autoFocus
                          aria-label={m.approval.notePlaceholder}
                          placeholder={m.approval.notePlaceholder}
                          value={feedbackValue}
                          onChange={(e) =>
                            setFeedbackByCallId((prev) => ({
                              ...prev,
                              [approval.callId]: e.target.value
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault();
                              onResolveApproval(
                                approval.callId,
                                false,
                                feedbackValue.trim() || undefined,
                                false
                              );
                            }
                          }}
                          className="w-full rounded-lg bg-[var(--surface-elevated)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] ring-1 ring-inset ring-[var(--edge-subtle)] focus:outline-none focus:ring-[var(--accent-focus-ring)]"
                        />
                      )}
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

          <div ref={scrollEndRef} data-chat-scroll-end="true" aria-hidden="true" className="h-px w-full" />
        </div>
        )}
        </div>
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
                  variant="ghost"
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
                        variant="ghost"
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
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                        newChatDraft.isolationMode === 'git_worktree'
                          ? 'bg-[var(--surface-hover)] text-[var(--accent-ink)] font-medium'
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

          {showProjectionHint && !isDraftMode && hasAnyActiveModel && (
            <div
              role="status"
              className="mb-2 flex items-center gap-2 rounded-xl bg-[var(--surface-rail)] px-3 py-1.5 text-[12px] text-[var(--ink-secondary)]"
            >
              <Sparkle
                size={13}
                weight="regular"
                className="shrink-0 text-[var(--accent-ink)]"
                aria-hidden="true"
              />
              <span>{m.composer.projectionHint}</span>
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
              className="relative overflow-hidden rounded-2xl bg-[var(--surface-elevated)] px-4 pt-3.5 pb-2.5 ring-1 ring-inset ring-[var(--edge-whisper)] focus-within:ring-[var(--edge-subtle)] shadow-[var(--shadow-composer)] transition-shadow"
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
                      setDraft('/swarm ');
                      composerRef.current?.focus();
                    }}
                    className="rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    {m.composer.slashSwarmHint}
                  </button>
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
                  pendingChoices.length > 0
                    ? m.composer.choiceBlockedPlaceholder
                    : isAwaitingApproval || activeAgentPendingApprovals.length > 0
                      ? m.approval.composerBlockedPlaceholder
                      : isWorking && activeAgent
                        ? m.composer.workingSteerPlaceholder
                        : isDraftMode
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
                <div className="flex flex-wrap items-center gap-1 min-w-0">
                  <div className="max-w-[230px]">
                    <SelectMenu
                      compact
                      variant="ghost"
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
                          variant="ghost"
                          ariaLabel={m.composer.effortPrefix}
                          value={validEffortValue}
                          options={effortSelectorOptions}
                          onChange={(next) => handleEffortChange(next as ReasoningEffortLevel)}
                        />
                      </div>
                    )}

                  <div className="max-w-[160px]">
                    <SelectMenu
                      compact
                      variant="ghost"
                      tone={effectivePermissionMode === 'full_auto' ? 'amber' : 'default'}
                      leadingIcon={permissionLeadingIcon}
                      ariaLabel={m.permissions.selectorAriaLabel}
                      value={effectivePermissionMode}
                      options={permissionSelectorOptions}
                      onChange={(next) =>
                        handlePermissionModeChange(next as ExecutionPermissionMode)
                      }
                      footerAction={
                        onOpenPermissionSettings
                          ? {
                              label: m.permissions.openPermissionSettings,
                              icon: <SlidersHorizontal size={13} aria-hidden="true" />,
                              onClick: onOpenPermissionSettings
                            }
                          : undefined
                      }
                    />
                  </div>

                  {onToggleSwarmMode && (
                    <button
                      type="button"
                      aria-pressed={Boolean(
                        swarmMode || draft.trimStart().startsWith('/swarm ')
                      )}
                      title={m.composer.swarmTooltip}
                      onClick={onToggleSwarmMode}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                        swarmMode || draft.trimStart().startsWith('/swarm ')
                          ? 'bg-[var(--surface-hover)] font-medium text-[var(--ink-primary)]'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <UsersThree
                        size={13}
                        weight={
                          swarmMode || draft.trimStart().startsWith('/swarm ')
                            ? 'fill'
                            : 'regular'
                        }
                        aria-hidden="true"
                      />
                      <span>{m.composer.swarmToggle}</span>
                      {(swarmMode || draft.trimStart().startsWith('/swarm ')) && (
                        <span
                          aria-hidden="true"
                          className="inline-block h-[5px] w-[5px] rounded-full bg-[var(--tone-emerald)]"
                        />
                      )}
                    </button>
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
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                        activeAgent.isolationMode === 'git_worktree'
                          ? 'bg-[var(--surface-hover)] text-[var(--accent-ink)] font-medium'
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
                    <div className="flex items-center gap-1.5">
                      {draft.trim().length > 0 && !isSendBlocked && (
                        <button
                          type="submit"
                          aria-label={m.composer.steer}
                          title={m.composer.steer}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                        >
                          <ArrowUp size={15} weight="bold" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onAbortRun?.(activeAgent.agentId)}
                        aria-label={m.composer.stop}
                        title={m.composer.stop}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--surface-active)] text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
                      >
                        <Stop size={14} weight="fill" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="submit"
                      disabled={!draft.trim() || isSendBlocked}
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
