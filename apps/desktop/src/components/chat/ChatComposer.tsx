import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type RefObject
} from 'react';
import {
  ArrowRight,
  ArrowUp,
  ArrowUUpLeft,
  FileText,
  FolderSimple,
  GitBranch,
  HandPalm,
  Lightning,
  Microphone,
  Paperclip,
  Robot,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle,
  Stop,
  UsersThree,
  WarningCircle,
  X
} from '@phosphor-icons/react';
import type {
  AgentInstanceSummary,
  ChatFileAttachment,
  ChatImageAttachment,
  ExecutionPermissionMode,
  ExecutionPermissionPolicy,
  ExtractedDocumentFormat,
  ImageAttachmentMimeType,
  ProjectInspectGitRpcResult,
  ProjectWorkspace,
  ReasoningEffortLevel,
  SessionExtractFileAttachmentRpcParams,
  SessionExtractFileAttachmentRpcResult,
  WorkspaceIsolationMode,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { inferFormatFromFileName } from '../../state/store-helpers';
import type { SweetSpotGaugeMetrics } from '../../state/inspector-metrics';
import type {
  NewChatDraftState,
  ResolvedThinkingCapability,
  SendShortcutPreference,
  UpdateAgentConfigPatch
} from '../../state/workbench-store';
import { SelectMenu, type SelectMenuOption } from '../ui/SelectMenu';

export const MAX_IMAGE_ATTACHMENTS = 4;
export const MAX_IMAGE_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_ATTACHMENTS = 6;
export const MAX_FILE_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_TEXT_FILE_EXTRACT_CHARS = 120_000;
export const SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<ImageAttachmentMimeType> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
]);

const BINARY_DOC_EXTENSIONS = new Set(['.pdf', '.docx']);
const TEXT_CODE_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.csv',
  '.tsv',
  '.log',
  '.xml',
  '.html',
  '.htm',
  '.svg',
  '.css',
  '.scss',
  '.less',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.php',
  '.sql',
  '.graphql',
  '.gql',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.ps1',
  '.dockerfile',
  '.makefile',
  '.diff',
  '.patch'
]);

const COMPOSER_FILE_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,.pdf,.docx,.md,.markdown,.txt,.json,.jsonl,.yaml,.yml,.toml,.csv,.tsv,.log,.xml,.html,.htm,.svg,.css,.scss,.js,.jsx,.ts,.tsx,.py,.go,.rs,.java,.kt,.swift,.c,.cpp,.h,.sql,.sh,.diff,.patch';

export type SlashCommandId = 'plan' | 'swarm' | 'compact' | 'learn' | 'clear';

export interface SlashCommandItem {
  id: SlashCommandId;
  command: string;
  description: string;
}

export function filterSlashCommands(
  draft: string,
  locale: EffectiveLocale
): SlashCommandItem[] {
  if (!draft.startsWith('/') || draft.includes(' ') || draft.includes('\n')) {
    return [];
  }
  const isZh = locale === 'zh-CN';
  const catalog: SlashCommandItem[] = [
    {
      id: 'plan',
      command: '/plan',
      description: isZh
        ? '制定分步执行方案并等待你的确认'
        : 'Create a step-by-step plan before editing'
    },
    {
      id: 'swarm',
      command: '/swarm',
      description: isZh
        ? '派生多 Agent 蜂群并行协作完成任务'
        : 'Run parallel multi-agent swarm collaboration'
    },
    {
      id: 'compact',
      command: '/compact',
      description: isZh
        ? '立即压缩当前对话上下文释放窗口空间'
        : 'Compact current conversation context now'
    },
    {
      id: 'learn',
      command: '/learn',
      description: isZh
        ? '将本次经验或约束沉淀为永久记忆规则'
        : 'Distill a permanent rule into MEMORY.md'
    },
    {
      id: 'clear',
      command: '/clear',
      description: isZh ? '开始一段全新对话' : 'Start a fresh conversation'
    }
  ];
  const query = draft.slice(1).toLowerCase();
  if (!query) {
    return catalog;
  }
  return catalog.filter(
    (item) => item.id.startsWith(query) || item.command.slice(1).includes(query)
  );
}

export type UnifiedMentionCandidate =
  | {
      kind: 'agent';
      id: string;
      label: string;
      insertText: string;
      subtitle?: string;
    }
  | {
      kind: 'file';
      id: string;
      entry: FlattenedWorkspaceEntry;
      label: string;
      insertText: string;
      subtitle?: string;
    };

export function classifyAttachmentFile(file: {
  name: string;
  type: string;
  size: number;
}):
  | { ok: true; kind: 'image'; mimeType: ImageAttachmentMimeType }
  | { ok: true; kind: 'text' | 'binary_doc'; format: ExtractedDocumentFormat }
  | { ok: false; reason: 'too_large' | 'unsupported_type' } {
  const mime = file.type.trim().toLowerCase();
  if (SUPPORTED_IMAGE_MIME_TYPES.has(mime as ImageAttachmentMimeType)) {
    if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
      return { ok: false, reason: 'too_large' };
    }
    return { ok: true, kind: 'image', mimeType: mime as ImageAttachmentMimeType };
  }

  const lowerName = file.name.trim().toLowerCase();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';

  if (
    BINARY_DOC_EXTENSIONS.has(ext) ||
    mime === 'application/pdf' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    if (file.size > MAX_FILE_ATTACHMENT_BYTES) {
      return { ok: false, reason: 'too_large' };
    }
    return { ok: true, kind: 'binary_doc', format: inferFormatFromFileName(file.name) };
  }

  const isTextMime =
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/typescript' ||
    mime === 'application/x-yaml';
  const isKnownTextExt = TEXT_CODE_EXTENSIONS.has(ext);
  if (isTextMime || isKnownTextExt) {
    if (file.size > MAX_FILE_ATTACHMENT_BYTES) {
      return { ok: false, reason: 'too_large' };
    }
    return { ok: true, kind: 'text', format: inferFormatFromFileName(file.name) };
  }

  return { ok: false, reason: 'unsupported_type' };
}

function formatAttachmentBytes(sizeBytes?: number): string {
  if (!sizeBytes || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return '';
  }
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }
  if (sizeBytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike | undefined;
  };
}

interface SpeechRecognitionInstanceLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

function resolveSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

const ADD_PROJECT_SENTINEL = '__fugue_add_project__';

export interface FlattenedWorkspaceEntry {
  path: string;
  name: string;
  dir: string;
  type: 'file' | 'directory';
}

export function flattenWorkspaceTreeEntries(
  entries: readonly WorkspaceTreeEntry[] | undefined,
  maxEntries = 1_200
): FlattenedWorkspaceEntry[] {
  if (!entries || entries.length === 0) {
    return [];
  }
  const out: FlattenedWorkspaceEntry[] = [];
  const walk = (nodes: readonly WorkspaceTreeEntry[]): void => {
    for (const node of nodes) {
      if (out.length >= maxEntries) {
        return;
      }
      const cleanPath = node.path.replace(/^[./\\]+/, '').trim();
      if (cleanPath) {
        const lastSlash = cleanPath.lastIndexOf('/');
        const name = lastSlash >= 0 ? cleanPath.slice(lastSlash + 1) : node.name || cleanPath;
        const dir = lastSlash >= 0 ? cleanPath.slice(0, lastSlash) : '';
        out.push({
          path: cleanPath,
          name,
          dir,
          type: node.type
        });
      }
      if (node.children && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(entries);
  return out;
}

function fuzzyMatchScore(target: string, query: string): number {
  if (!query) {
    return 1;
  }
  const t = target.toLowerCase();
  const q = query.toLowerCase();
  if (t === q) {
    return 120;
  }
  if (t.startsWith(q)) {
    return 100 - Math.min(20, t.length - q.length);
  }
  const idx = t.indexOf(q);
  if (idx !== -1) {
    return 80 - Math.min(30, idx);
  }
  // Subsequence fuzzy match
  let qi = 0;
  let consecutive = 0;
  let bonus = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti += 1) {
    if (t[ti] === q[qi]) {
      qi += 1;
      consecutive += 1;
      bonus += consecutive * 2;
    } else {
      consecutive = 0;
    }
  }
  if (qi < q.length) {
    return 0;
  }
  return 20 + Math.min(40, bonus) - Math.min(15, t.length - q.length);
}

export function filterWorkspaceMentionCandidates(
  entries: readonly FlattenedWorkspaceEntry[],
  query: string,
  limit = 12
): FlattenedWorkspaceEntry[] {
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery) {
    return entries.slice(0, limit);
  }
  const scored: Array<{ entry: FlattenedWorkspaceEntry; score: number }> = [];
  for (const entry of entries) {
    const nameScore = fuzzyMatchScore(entry.name, cleanQuery) * 1.4;
    const pathScore = fuzzyMatchScore(entry.path, cleanQuery);
    const best = Math.max(nameScore, pathScore);
    if (best > 0) {
      scored.push({
        entry,
        score: best + (entry.type === 'file' ? 4 : 0)
      });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.entry.path.length - b.entry.path.length);
  return scored.slice(0, limit).map((item) => item.entry);
}

export function buildUnifiedMentionCandidates(params: {
  peerAgents: readonly AgentInstanceSummary[];
  workspaceEntries: readonly FlattenedWorkspaceEntry[];
  query: string;
  activeAgentId?: string | null;
  projects?: readonly ProjectWorkspace[];
  limitPerSection?: number;
}): UnifiedMentionCandidate[] {
  const limit = params.limitPerSection ?? 8;
  const cleanQuery = params.query.trim().toLowerCase();
  const projectMap = new Map((params.projects ?? []).map((p) => [p.projectId, p.name]));
  const out: UnifiedMentionCandidate[] = [];

  // Section 1: Peer Agents (excluding current active agent and archived agents)
  const scoredAgents: Array<{ agent: AgentInstanceSummary; score: number }> = [];
  for (const agent of params.peerAgents) {
    if (agent.agentId === params.activeAgentId || agent.archivedAt !== undefined) {
      continue;
    }
    const nameScore = fuzzyMatchScore(agent.displayName, cleanQuery) * 1.4;
    const idScore = fuzzyMatchScore(agent.agentId, cleanQuery);
    const best = cleanQuery ? Math.max(nameScore, idScore) : 10;
    if (best > 0) {
      scoredAgents.push({ agent, score: best });
    }
  }
  scoredAgents.sort((a, b) => b.score - a.score || a.agent.displayName.localeCompare(b.agent.displayName));
  for (const { agent } of scoredAgents.slice(0, Math.min(6, limit))) {
    out.push({
      kind: 'agent',
      id: `agent:${agent.agentId}`,
      label: agent.displayName,
      insertText: agent.displayName,
      subtitle: projectMap.get(agent.projectId) ?? agent.modelId
    });
  }

  // Section 2: Workspace Files & Folders
  const files = filterWorkspaceMentionCandidates(params.workspaceEntries, cleanQuery, limit);
  for (const entry of files) {
    out.push({
      kind: 'file',
      id: `file:${entry.path}`,
      entry,
      label: entry.name,
      insertText: entry.path,
      subtitle: entry.dir || undefined
    });
  }

  return out;
}

export interface AtMentionContext {
  startIndex: number;
  query: string;
}

export function extractAtMentionContext(
  text: string,
  caretIndex: number
): AtMentionContext | null {
  if (caretIndex <= 0 || caretIndex > text.length) {
    return null;
  }
  const beforeCaret = text.slice(0, caretIndex);
  const atIndex = beforeCaret.lastIndexOf('@');
  if (atIndex === -1) {
    return null;
  }
  // Require start-of-input or whitespace/punctuation before `@` (avoid emails like `foo@bar.com`)
  if (atIndex > 0) {
    const prevChar = beforeCaret[atIndex - 1] ?? '';
    if (!/[\s([{,;:!?]/.test(prevChar)) {
      return null;
    }
  }
  const query = beforeCaret.slice(atIndex + 1);
  if (/[\s\r\n]/.test(query)) {
    return null;
  }
  return { startIndex: atIndex, query };
}

export function applyAtMentionSelection(
  text: string,
  startIndex: number,
  caretIndex: number,
  selectedPath: string
): { nextText: string; nextCaret: number } {
  const trailing = text.slice(caretIndex);
  const needsSpace = trailing.length === 0 || !/^\s/.test(trailing);
  const insertion = needsSpace ? `@${selectedPath} ` : `@${selectedPath}`;
  const nextText = `${text.slice(0, startIndex)}${insertion}${trailing}`;
  return {
    nextText,
    nextCaret: startIndex + insertion.length + (needsSpace ? 0 : 1)
  };
}

export function validateImageFile(file: {
  type: string;
  size: number;
  name?: string;
}):
  | { ok: true; mimeType: ImageAttachmentMimeType }
  | { ok: false; reason: 'unsupported_type' | 'too_large' } {
  const normalizedType = file.type.trim().toLowerCase() as ImageAttachmentMimeType;
  if (!SUPPORTED_IMAGE_MIME_TYPES.has(normalizedType)) {
    return { ok: false, reason: 'unsupported_type' };
  }
  if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
    return { ok: false, reason: 'too_large' };
  }
  return { ok: true, mimeType: normalizedType };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to decode image file.'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Failed to read image file.'));
    };
    reader.readAsDataURL(file);
  });
}

function decodeBase64FromDataUrl(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

export interface ChatComposerProps {
  locale: EffectiveLocale;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraftChange: (next: string) => void;
  attachments: readonly ChatImageAttachment[];
  onAttachmentsChange: (
    next:
      | ChatImageAttachment[]
      | ((prev: ChatImageAttachment[]) => ChatImageAttachment[])
  ) => void;
  fileAttachments?: readonly ChatFileAttachment[];
  onFileAttachmentsChange?: (
    next:
      | ChatFileAttachment[]
      | ((prev: ChatFileAttachment[]) => ChatFileAttachment[])
  ) => void;
  onExtractFileAttachment?: (
    params: SessionExtractFileAttachmentRpcParams
  ) => Promise<SessionExtractFileAttachmentRpcResult | null>;
  onPickNativeAttachments?: () => Promise<boolean> | boolean;
  onCompactSession?: () => void | Promise<void>;
  peerAgents?: readonly AgentInstanceSummary[];
  previousDraft?: string;
  onRestorePreviousDraft?: () => void;
  onDismissPreviousDraft?: () => void;
  activeAgent: AgentInstanceSummary | null;
  newChatDraft: NewChatDraftState | null;
  isDraftMode: boolean;
  isInProject: boolean;
  hasAnyActiveModel: boolean;
  activeModelVisionSupported?: boolean;
  projects: readonly ProjectWorkspace[];
  draftProjectGit?: ProjectInspectGitRpcResult;
  draftProjectGitLoading: boolean;
  workspaceTree?: readonly WorkspaceTreeEntry[];
  onRequestWorkspaceTree?: () => void;
  messagesCount: number;
  sendShortcut: SendShortcutPreference;
  isWorking: boolean;
  isAwaitingApproval: boolean;
  activeAgentPendingApprovalsCount: number;
  pendingChoicesCount: number;
  isSendBlocked: boolean;
  showProjectionHint: boolean;
  /** Optional calm 1-line auto-fading notice after seamless mid-chat engine handoff or remote switch. */
  engineSwitchNotice?: string | null;
  submitError: string | null;
  onSubmitErrorChange: (next: string | null) => void;
  latestGauge?: SweetSpotGaugeMetrics;
  currentSelectorValue: string;
  modelSelectorOptions: readonly SelectMenuOption<string>[];
  thinkingCapability: ResolvedThinkingCapability;
  validEffortValue: ReasoningEffortLevel;
  availableEffortOptions: readonly ReasoningEffortLevel[];
  effortSelectorOptions: readonly SelectMenuOption<ReasoningEffortLevel>[];
  resolvedPolicy: ExecutionPermissionPolicy;
  effectivePermissionMode: ExecutionPermissionMode;
  swarmMode: boolean;
  onToggleSwarmMode?: () => void;
  onSubmit: () => void;
  onAbortRun?: (agentId: string) => void;
  onOpenSettings: () => void;
  onOpenPermissionSettings?: () => void;
  onOpenInspector: () => void;
  onNewStandaloneChat: () => void;
  onModelSelectionChange: (encoded: string) => void;
  onEffortChange: (effort: ReasoningEffortLevel) => void;
  onPermissionModeChange: (mode: ExecutionPermissionMode) => void;
  onUpdateAgentConfig: (agentId: string, patch: UpdateAgentConfigPatch) => Promise<void>;
  onDraftProjectChange?: (projectId: string | null) => void;
  onDraftAddProject?: () => void;
  onDraftBranchChange?: (branch: string | null) => void;
  onDraftIsolationChange?: (mode: WorkspaceIsolationMode) => void;
}

export function ChatComposer({
  locale,
  composerRef,
  draft,
  onDraftChange,
  attachments,
  onAttachmentsChange,
  fileAttachments = [],
  onFileAttachmentsChange,
  onExtractFileAttachment,
  onPickNativeAttachments,
  onCompactSession,
  peerAgents = [],
  previousDraft,
  onRestorePreviousDraft,
  onDismissPreviousDraft,
  activeAgent,
  newChatDraft,
  isDraftMode,
  isInProject,
  hasAnyActiveModel,
  activeModelVisionSupported,
  projects,
  draftProjectGit,
  draftProjectGitLoading,
  workspaceTree,
  onRequestWorkspaceTree,
  messagesCount,
  sendShortcut,
  isWorking,
  isAwaitingApproval,
  activeAgentPendingApprovalsCount,
  pendingChoicesCount,
  isSendBlocked,
  showProjectionHint,
  engineSwitchNotice,
  submitError,
  onSubmitErrorChange,
  latestGauge,
  currentSelectorValue,
  modelSelectorOptions,
  thinkingCapability,
  validEffortValue,
  availableEffortOptions,
  effortSelectorOptions,
  resolvedPolicy,
  effectivePermissionMode,
  swarmMode,
  onToggleSwarmMode,
  onSubmit,
  onAbortRun,
  onOpenSettings,
  onOpenPermissionSettings,
  onOpenInspector,
  onNewStandaloneChat,
  onModelSelectionChange,
  onEffortChange,
  onPermissionModeChange,
  onUpdateAgentConfig,
  onDraftProjectChange,
  onDraftAddProject,
  onDraftBranchChange,
  onDraftIsolationChange
}: ChatComposerProps) {
  const m = getMessages(locale);
  const composerId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [mentionCtx, setMentionCtx] = useState<AtMentionContext | null>(null);
  const [mentionCaret, setMentionCaret] = useState(0);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [slashActiveIdx, setSlashActiveIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const speechRecognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const draftLatestRef = useRef(draft);
  draftLatestRef.current = draft;

  const speechSupported = useMemo(() => resolveSpeechRecognitionCtor() !== null, []);

  useEffect(() => {
    return () => {
      try {
        speechRecognitionRef.current?.stop();
      } catch {
        // Ignore stop errors on unmount.
      }
      speechRecognitionRef.current = null;
    };
  }, []);

  const canUseFileMentions = Boolean(
    isInProject || (isDraftMode && Boolean(newChatDraft?.projectId))
  );
  const hasPeerAgents = useMemo(
    () =>
      peerAgents.some(
        (a) => a.agentId !== activeAgent?.agentId && a.archivedAt === undefined
      ),
    [activeAgent?.agentId, peerAgents]
  );
  const canUseAtMentions = canUseFileMentions || hasPeerAgents;

  const flattenedTree = useMemo(
    () => (canUseFileMentions ? flattenWorkspaceTreeEntries(workspaceTree) : []),
    [canUseFileMentions, workspaceTree]
  );

  const mentionCandidates = useMemo(() => {
    if (!mentionCtx || !canUseAtMentions) {
      return [];
    }
    return buildUnifiedMentionCandidates({
      peerAgents,
      workspaceEntries: flattenedTree,
      query: mentionCtx.query,
      activeAgentId: activeAgent?.agentId,
      projects,
      limitPerSection: 8
    });
  }, [activeAgent?.agentId, canUseAtMentions, flattenedTree, mentionCtx, peerAgents, projects]);

  const showMentionPopover = Boolean(
    canUseAtMentions &&
      mentionCtx &&
      mentionDismissedAt !== mentionCtx.startIndex
  );

  const slashCommands = useMemo(
    () => filterSlashCommands(draft, locale),
    [draft, locale]
  );
  const showSlashPopover = Boolean(
    !showMentionPopover && !slashDismissed && slashCommands.length > 0
  );

  useEffect(() => {
    if (!draft.startsWith('/')) {
      setSlashDismissed(false);
    }
    setSlashActiveIdx(0);
  }, [draft]);

  useEffect(() => {
    if (showMentionPopover && canUseFileMentions && (!workspaceTree || workspaceTree.length === 0)) {
      onRequestWorkspaceTree?.();
    }
  }, [canUseFileMentions, onRequestWorkspaceTree, showMentionPopover, workspaceTree]);

  useEffect(() => {
    setMentionActiveIdx(0);
  }, [mentionCtx?.query, mentionCtx?.startIndex]);

  const syncMentionState = useCallback(
    (nextText: string, caret: number) => {
      if (!canUseAtMentions) {
        setMentionCtx(null);
        return;
      }
      const ctx = extractAtMentionContext(nextText, caret);
      setMentionCtx(ctx);
      setMentionCaret(caret);
      if (!ctx || ctx.startIndex !== mentionDismissedAt) {
        setMentionDismissedAt(null);
      }
    },
    [canUseAtMentions, mentionDismissedAt]
  );

  const handleSelectMention = useCallback(
    (candidate: UnifiedMentionCandidate) => {
      if (!mentionCtx) {
        return;
      }
      const { nextText, nextCaret } = applyAtMentionSelection(
        draft,
        mentionCtx.startIndex,
        mentionCaret,
        candidate.insertText
      );
      onDraftChange(nextText);
      setMentionCtx(null);
      setMentionDismissedAt(null);
      window.requestAnimationFrame(() => {
        const el = composerRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCaret, nextCaret);
        }
      });
    },
    [composerRef, draft, mentionCaret, mentionCtx, onDraftChange]
  );

  const handleSelectSlashCommand = useCallback(
    (cmd: SlashCommandItem) => {
      setSlashDismissed(true);
      onSubmitErrorChange(null);
      if (cmd.id === 'clear') {
        onDraftChange('');
        onNewStandaloneChat();
        return;
      }
      if (cmd.id === 'compact') {
        onDraftChange('');
        void onCompactSession?.();
        return;
      }
      onDraftChange(`${cmd.command} `);
      window.requestAnimationFrame(() => {
        composerRef.current?.focus();
      });
    },
    [composerRef, onCompactSession, onDraftChange, onNewStandaloneChat, onSubmitErrorChange]
  );

  const handleToggleVoiceDictation = useCallback(() => {
    const Ctor = resolveSpeechRecognitionCtor();
    if (!Ctor) {
      return;
    }
    if (isRecordingVoice && speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.stop();
      } catch {
        // Ignore stop errors.
      }
      speechRecognitionRef.current = null;
      setIsRecordingVoice(false);
      return;
    }

    try {
      const recognition = new Ctor();
      recognition.continuous = true;
      recognition.interimResults = false;
      recognition.lang = locale === 'zh-CN' ? 'zh-CN' : 'en-US';
      recognition.onresult = (event) => {
        const chunks: string[] = [];
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          if (result && result.isFinal) {
            const transcript = result[0]?.transcript?.trim();
            if (transcript) {
              chunks.push(transcript);
            }
          }
        }
        if (chunks.length > 0) {
          const spoken = chunks.join(' ');
          const prev = draftLatestRef.current;
          const sep = prev.length > 0 && !/\s$/.test(prev) ? ' ' : '';
          onDraftChange(`${prev}${sep}${spoken}`);
        }
      };
      recognition.onerror = () => {
        speechRecognitionRef.current = null;
        setIsRecordingVoice(false);
      };
      recognition.onend = () => {
        speechRecognitionRef.current = null;
        setIsRecordingVoice(false);
      };
      speechRecognitionRef.current = recognition;
      setIsRecordingVoice(true);
      recognition.start();
    } catch {
      speechRecognitionRef.current = null;
      setIsRecordingVoice(false);
    }
  }, [isRecordingVoice, locale, onDraftChange]);

  const addPickedOrDroppedFiles = useCallback(
    async (files: readonly File[]) => {
      if (files.length === 0) {
        return;
      }

      const acceptedImages: ChatImageAttachment[] = [];
      const acceptedFiles: ChatFileAttachment[] = [];
      let remainingImageSlots = MAX_IMAGE_ATTACHMENTS - attachments.length;
      let remainingFileSlots = MAX_FILE_ATTACHMENTS - fileAttachments.length;
      let errorMsg: string | null = null;

      for (const file of files) {
        const classified = classifyAttachmentFile(file);
        if (!classified.ok) {
          errorMsg =
            classified.reason === 'too_large'
              ? locale === 'zh-CN'
                ? '单个附件超出大小限制（图片 ≤ 8 MB，文档/代码 ≤ 20 MB）。'
                : 'Attachment exceeds size limit (images ≤ 8 MB, documents/code ≤ 20 MB).'
              : locale === 'zh-CN'
                ? `暂不支持该文件格式：${file.name}`
                : `Unsupported attachment format: ${file.name}`;
          continue;
        }

        if (classified.kind === 'image') {
          if (remainingImageSlots <= 0) {
            errorMsg = m.composer.maxAttachmentsHint(MAX_IMAGE_ATTACHMENTS);
            continue;
          }
          try {
            const dataUrl = await readFileAsDataUrl(file);
            const dataBase64 = decodeBase64FromDataUrl(dataUrl);
            if (!dataBase64) {
              continue;
            }
            acceptedImages.push({
              id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
              mimeType: classified.mimeType,
              dataBase64,
              ...(file.name ? { fileName: file.name } : {})
            });
            remainingImageSlots -= 1;
          } catch {
            errorMsg =
              locale === 'zh-CN'
                ? '无法读取粘贴或选择的图片文件。'
                : 'Failed to read image attachment.';
          }
          continue;
        }

        if (!onFileAttachmentsChange) {
          continue;
        }
        if (remainingFileSlots <= 0) {
          errorMsg =
            locale === 'zh-CN'
              ? `单条消息最多附加 ${MAX_FILE_ATTACHMENTS} 个文档/代码文件。`
              : `At most ${MAX_FILE_ATTACHMENTS} file attachments per message.`;
          continue;
        }

        if (classified.kind === 'text') {
          try {
            const rawText = await file.text();
            const truncated = rawText.length > MAX_TEXT_FILE_EXTRACT_CHARS;
            const textContent = truncated
              ? rawText.slice(0, MAX_TEXT_FILE_EXTRACT_CHARS)
              : rawText;
            acceptedFiles.push({
              id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
              fileName: file.name || 'attachment.txt',
              ...(file.type ? { mimeType: file.type } : {}),
              format: classified.format,
              textContent,
              sizeBytes: file.size,
              ...(truncated ? { truncated: true } : {})
            });
            remainingFileSlots -= 1;
          } catch {
            errorMsg =
              locale === 'zh-CN'
                ? `无法读取文本文件：${file.name}`
                : `Failed to read text file: ${file.name}`;
          }
        } else {
          // Binary PDF / DOCX: send base64 to daemon extraction RPC (or fall back cleanly)
          try {
            const dataUrl = await readFileAsDataUrl(file);
            const contentBase64 = decodeBase64FromDataUrl(dataUrl);
            if (onExtractFileAttachment && contentBase64) {
              const extracted = await onExtractFileAttachment({
                fileName: file.name,
                ...(file.type ? { mimeType: file.type } : {}),
                contentBase64
              });
              if (extracted?.attachment) {
                acceptedFiles.push(extracted.attachment);
                remainingFileSlots -= 1;
                continue;
              }
            }
            acceptedFiles.push({
              id: `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
              fileName: file.name,
              ...(file.type ? { mimeType: file.type } : {}),
              format: classified.format,
              textContent: `[${file.name}] (${classified.format.toUpperCase()}, ${formatAttachmentBytes(file.size)})`,
              sizeBytes: file.size
            });
            remainingFileSlots -= 1;
          } catch {
            errorMsg =
              locale === 'zh-CN'
                ? `提取文档内容失败：${file.name}`
                : `Failed to extract document: ${file.name}`;
          }
        }
      }

      if (acceptedImages.length > 0) {
        onAttachmentsChange((prev) => [...prev, ...acceptedImages].slice(0, MAX_IMAGE_ATTACHMENTS));
      }
      if (acceptedFiles.length > 0 && onFileAttachmentsChange) {
        onFileAttachmentsChange((prev) =>
          [...prev, ...acceptedFiles].slice(0, MAX_FILE_ATTACHMENTS)
        );
      }
      if (errorMsg) {
        onSubmitErrorChange(errorMsg);
      } else if (acceptedImages.length > 0 || acceptedFiles.length > 0) {
        onSubmitErrorChange(null);
      }
    },
    [
      attachments.length,
      fileAttachments.length,
      locale,
      m.composer,
      onAttachmentsChange,
      onExtractFileAttachment,
      onFileAttachmentsChange,
      onSubmitErrorChange
    ]
  );

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboardData = event.clipboardData;
    if (!clipboardData) {
      return;
    }
    const pastedFiles: File[] = [];
    if (clipboardData.items && clipboardData.items.length > 0) {
      for (const item of Array.from(clipboardData.items)) {
        if (item.kind === 'file') {
          const file = item.getAsFile();
          if (file) {
            pastedFiles.push(file);
          }
        }
      }
    } else if (clipboardData.files && clipboardData.files.length > 0) {
      for (const file of Array.from(clipboardData.files)) {
        pastedFiles.push(file);
      }
    }
    if (pastedFiles.length === 0) {
      return;
    }
    const plainText = clipboardData.getData('text/plain');
    if (!plainText) {
      event.preventDefault();
    }
    void addPickedOrDroppedFiles(pastedFiles);
  };

  const handleDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (Array.from(event.dataTransfer?.types ?? []).includes('Files')) {
      event.preventDefault();
      if (!isDraggingImage) {
        setIsDraggingImage(true);
      }
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLFormElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return;
    }
    setIsDraggingImage(false);
  };

  const handleDrop = (event: DragEvent<HTMLFormElement>) => {
    setIsDraggingImage(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) {
      return;
    }
    event.preventDefault();
    void addPickedOrDroppedFiles(files);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (isComposingRef.current || native.isComposing || native.keyCode === 229) {
      return;
    }

    if (showSlashPopover) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashActiveIdx((prev) => (prev + 1) % slashCommands.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashActiveIdx((prev) => (prev - 1 + slashCommands.length) % slashCommands.length);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashDismissed(true);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && slashCommands.length > 0) {
        event.preventDefault();
        const chosen = slashCommands[slashActiveIdx] ?? slashCommands[0];
        if (chosen) {
          handleSelectSlashCommand(chosen);
        }
        return;
      }
    }

    if (showMentionPopover) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (mentionCandidates.length > 0) {
          setMentionActiveIdx((prev) => (prev + 1) % mentionCandidates.length);
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (mentionCandidates.length > 0) {
          setMentionActiveIdx(
            (prev) => (prev - 1 + mentionCandidates.length) % mentionCandidates.length
          );
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (mentionCtx) {
          setMentionDismissedAt(mentionCtx.startIndex);
        }
        setMentionCtx(null);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && mentionCandidates.length > 0) {
        event.preventDefault();
        const chosen = mentionCandidates[mentionActiveIdx] ?? mentionCandidates[0];
        if (chosen) {
          handleSelectMention(chosen);
        }
        return;
      }
    }

    if (event.key !== 'Enter') {
      return;
    }
    if (sendShortcut === 'enter') {
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        if (!isSendBlocked) {
          onSubmit();
        }
      }
    } else if ((event.metaKey || event.ctrlKey) && !event.shiftKey) {
      event.preventDefault();
      if (!isSendBlocked) {
        onSubmit();
      }
    }
  };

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

  const fillPct = latestGauge ? Math.min(100, Math.round(latestGauge.fillPercent)) : 0;
  const horizonColor =
    latestGauge?.status === 'compacting'
      ? 'var(--tone-rose)'
      : latestGauge?.status === 'approaching'
        ? 'var(--tone-amber)'
        : 'var(--accent-ink)';

  const canSendPayload =
    draft.trim().length > 0 || attachments.length > 0 || fileAttachments.length > 0;
  const hasAnyAttachment = attachments.length > 0 || fileAttachments.length > 0;
  const isAttachmentLimitReached =
    attachments.length >= MAX_IMAGE_ATTACHMENTS &&
    fileAttachments.length >= MAX_FILE_ATTACHMENTS;
  const showVisionWarning =
    attachments.length > 0 && activeModelVisionSupported === false;

  return (
    <div className="shrink-0 px-6 pt-2 pb-5">
      <div className="mx-auto max-w-[740px]">
        {/* Rewind Draft Recovery Strip (P1-09) */}
        {!isDraftMode && previousDraft && previousDraft.trim().length > 0 && (
          <div
            role="status"
            data-testid="rewind-draft-recovery"
            className="mb-2 flex items-center justify-between gap-2 px-1 text-[12px] text-[var(--ink-muted)]"
          >
            <div className="flex min-w-0 items-center gap-2">
              <ArrowUUpLeft size={12.5} weight="regular" className="shrink-0" aria-hidden="true" />
              <span className="truncate">
                {locale === 'zh-CN'
                  ? '已暂存之前的未发送草稿'
                  : 'Previous unsent draft saved'}
              </span>
              {onRestorePreviousDraft && (
                <button
                  type="button"
                  onClick={onRestorePreviousDraft}
                  className="shrink-0 font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
                >
                  {m.composer.restorePreviousDraft}
                </button>
              )}
            </div>
            {onDismissPreviousDraft && (
              <button
                type="button"
                aria-label={m.composer.dismissPreviousDraft}
                onClick={onDismissPreviousDraft}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                <X size={11} weight="bold" aria-hidden="true" />
              </button>
            )}
          </div>
        )}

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

        {engineSwitchNotice && hasAnyActiveModel && (
          <div
            role="status"
            aria-live="polite"
            data-testid="engine-handoff-strip"
            className="mb-2 flex items-center gap-2 px-1 text-[11.5px] text-[var(--ink-secondary)] transition-opacity"
          >
            <span
              aria-hidden="true"
              className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tone-emerald)]"
            />
            <span className="truncate">{engineSwitchNotice}</span>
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
          <div className="relative">
            {/* / Visual Slash Command Popover */}
            {showSlashPopover && (
              <div
                role="listbox"
                data-testid="slash-command-popover"
                aria-label={m.composer.quickCommandsLabel}
                className="fg-popover-menu absolute bottom-[calc(100%+8px)] left-0 z-30 w-[320px] p-1.5 ring-1 ring-inset ring-[var(--edge-subtle)]"
              >
                {slashCommands.map((cmd, idx) => {
                  const isActive = idx === slashActiveIdx;
                  return (
                    <button
                      key={cmd.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setSlashActiveIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectSlashCommand(cmd);
                      }}
                      className={`flex h-[34px] w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                          : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <span className="shrink-0 font-mono text-[12.5px] font-semibold text-[var(--ink-primary)]">
                        {cmd.command}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-muted)]">
                        {cmd.description}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* @ Unified Mention Popover: Peer Agents + Workspace Files */}
            {showMentionPopover && (
              <div
                role="listbox"
                data-testid="at-file-popover"
                aria-label={
                  locale === 'zh-CN' ? '提及协作 Agent 或工作区文件' : 'Mention agent or workspace file'
                }
                className="fg-popover-menu absolute bottom-[calc(100%+8px)] left-0 z-30 flex max-h-[260px] w-[340px] flex-col overflow-hidden ring-1 ring-inset ring-[var(--edge-subtle)]"
              >
                <div className="flex-1 overflow-y-auto p-1">
                  {mentionCandidates.length === 0 ? (
                    <div className="px-2.5 py-3 text-center text-[12px] text-[var(--ink-muted)]">
                      {m.composer.fileMentionEmpty}
                    </div>
                  ) : (
                    (() => {
                      const agentItems = mentionCandidates.filter((c) => c.kind === 'agent');
                      const fileItems = mentionCandidates.filter((c) => c.kind === 'file');
                      const renderOption = (candidate: UnifiedMentionCandidate, idx: number) => {
                        const isActive = idx === mentionActiveIdx;
                        return (
                          <button
                            key={candidate.id}
                            type="button"
                            role="option"
                            aria-selected={isActive}
                            onMouseEnter={() => setMentionActiveIdx(idx)}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleSelectMention(candidate);
                            }}
                            className={`flex h-[34px] w-full items-center gap-2 rounded-[7px] px-2 text-left transition-colors cursor-pointer ${
                              isActive
                                ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                                : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                            }`}
                          >
                            {candidate.kind === 'agent' ? (
                              <Robot
                                size={14}
                                weight="regular"
                                className="shrink-0 text-[var(--accent-ink)]"
                                aria-hidden="true"
                              />
                            ) : candidate.entry.type === 'directory' ? (
                              <FolderSimple
                                size={14}
                                weight="regular"
                                className="shrink-0 text-[var(--ink-muted)]"
                                aria-hidden="true"
                              />
                            ) : (
                              <FileText
                                size={14}
                                weight="regular"
                                className="shrink-0 text-[var(--ink-muted)]"
                                aria-hidden="true"
                              />
                            )}
                            <span className="shrink-0 text-[12.5px] font-medium text-[var(--ink-primary)]">
                              {candidate.kind === 'agent' ? `@${candidate.label}` : candidate.label}
                            </span>
                            {candidate.subtitle && (
                              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--ink-muted)]">
                                {candidate.subtitle}
                              </span>
                            )}
                          </button>
                        );
                      };

                      return (
                        <>
                          {agentItems.length > 0 && (
                            <div>
                              <div className="px-2 pt-1 pb-0.5 text-[10.5px] font-medium text-[var(--ink-muted)] select-none">
                                {locale === 'zh-CN' ? '协作 Agent' : 'Peer Agents'}
                              </div>
                              {agentItems.map((item, i) => renderOption(item, i))}
                            </div>
                          )}
                          {agentItems.length > 0 && fileItems.length > 0 && (
                            <div className="my-1 h-px bg-[var(--edge-whisper)]" />
                          )}
                          {fileItems.length > 0 && (
                            <div>
                              <div className="px-2 pt-1 pb-0.5 text-[10.5px] font-medium text-[var(--ink-muted)] select-none">
                                {locale === 'zh-CN' ? '工作区文件' : 'Workspace Files'}
                              </div>
                              {fileItems.map((item, i) =>
                                renderOption(item, agentItems.length + i)
                              )}
                            </div>
                          )}
                        </>
                      );
                    })()
                  )}
                </div>
                <div className="border-t border-[var(--edge-whisper)] px-2.5 py-1 text-[10.5px] text-[var(--ink-muted)] select-none">
                  {locale === 'zh-CN'
                    ? '↑↓ 选择 · Enter / Tab 插入 · Esc 关闭'
                    : '↑↓ Select · Enter / Tab Insert · Esc Close'}
                </div>
              </div>
            )}

            <form
              onSubmit={handleSubmit}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`relative overflow-hidden rounded-2xl bg-[var(--surface-elevated)] pb-2.5 ring-1 ring-inset shadow-[var(--shadow-composer)] transition-shadow ${
                isDraggingImage
                  ? 'ring-[var(--accent-focus-ring)]'
                  : 'ring-[var(--edge-whisper)] focus-within:ring-[var(--edge-subtle)]'
              }`}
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

              {/* Mixed Image Thumbnail & Document/Code Attachment Strip (ZERO outer box) */}
              {hasAnyAttachment && (
                <div
                  data-testid="composer-image-strip"
                  className="flex flex-wrap gap-2 px-3.5 pt-3 pb-1"
                >
                  {attachments.map((att, index) => {
                    const key = att.id ?? `${att.fileName ?? 'img'}-${index}`;
                    const dataUrl = `data:${att.mimeType};base64,${att.dataBase64}`;
                    return (
                      <div
                        key={key}
                        className="group relative h-12 w-12 overflow-hidden rounded-lg bg-[var(--surface-field)] ring-1 ring-inset ring-[var(--edge-whisper)]"
                      >
                        <img
                          src={dataUrl}
                          alt={att.fileName ?? `Image ${index + 1}`}
                          className="h-full w-full object-cover"
                        />
                        <button
                          type="button"
                          aria-label={m.composer.removeAttachment}
                          title={m.composer.removeAttachment}
                          onClick={() =>
                            onAttachmentsChange((prev) =>
                              prev.filter((_, idx) => idx !== index)
                            )
                          }
                          className="absolute top-0.5 right-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--ink-primary)] text-[var(--surface-canvas)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                        >
                          <X size={10} weight="bold" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}

                  {fileAttachments.map((fileAtt, index) => (
                    <div
                      key={fileAtt.id}
                      data-testid="composer-file-chip"
                      title={fileAtt.fileName}
                      className="group relative flex h-12 max-w-[200px] items-center gap-2 rounded-lg bg-[var(--surface-field)] px-2.5 pr-6 ring-1 ring-inset ring-[var(--edge-whisper)]"
                    >
                      <FileText
                        size={15}
                        weight="regular"
                        className="shrink-0 text-[var(--ink-secondary)]"
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex flex-col">
                        <span className="truncate text-[12px] font-medium text-[var(--ink-primary)]">
                          {fileAtt.fileName}
                        </span>
                        <span className="truncate font-mono text-[10.5px] uppercase text-[var(--ink-muted)]">
                          {fileAtt.format}
                          {fileAtt.sizeBytes ? ` · ${formatAttachmentBytes(fileAtt.sizeBytes)}` : ''}
                        </span>
                      </div>
                      {onFileAttachmentsChange && (
                        <button
                          type="button"
                          aria-label={m.composer.removeAttachment}
                          title={m.composer.removeAttachment}
                          onClick={() =>
                            onFileAttachmentsChange((prev) =>
                              prev.filter((_, idx) => idx !== index)
                            )
                          }
                          className="absolute top-1 right-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--ink-primary)] text-[var(--surface-canvas)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                        >
                          <X size={10} weight="bold" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {showVisionWarning && (
                <p
                  role="status"
                  className="px-3.5 pb-1 text-[11.5px] text-[var(--tone-amber)]"
                >
                  {m.composer.visionUnsupportedHint}
                </p>
              )}

              <div className={hasAnyAttachment ? 'px-4 pt-1' : 'px-4 pt-3.5'}>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={COMPOSER_FILE_ACCEPT}
                  multiple
                  tabIndex={-1}
                  aria-hidden="true"
                  className="hidden"
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (picked.length > 0) {
                      void addPickedOrDroppedFiles(picked);
                    }
                  }}
                />

                <label htmlFor={composerId} className="sr-only">
                  {m.composer.placeholderEnter}
                </label>
                <textarea
                  ref={composerRef}
                  id={composerId}
                  rows={1}
                  value={draft}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    const caret = e.target.selectionStart ?? nextVal.length;
                    onDraftChange(nextVal);
                    syncMentionState(nextVal, caret);
                    if (submitError) {
                      onSubmitErrorChange(null);
                    }
                  }}
                  onClick={(e) => {
                    const el = e.currentTarget;
                    syncMentionState(el.value, el.selectionStart ?? el.value.length);
                  }}
                  onKeyUp={(e) => {
                    if (
                      e.key === 'ArrowLeft' ||
                      e.key === 'ArrowRight' ||
                      e.key === 'Home' ||
                      e.key === 'End'
                    ) {
                      const el = e.currentTarget;
                      syncMentionState(el.value, el.selectionStart ?? el.value.length);
                    }
                  }}
                  onPaste={handlePaste}
                  onCompositionStart={() => {
                    isComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    isComposingRef.current = false;
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={
                    pendingChoicesCount > 0
                      ? m.composer.choiceBlockedPlaceholder
                      : isAwaitingApproval || activeAgentPendingApprovalsCount > 0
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
                    <button
                      type="button"
                      disabled={isAttachmentLimitReached}
                      aria-label={
                        locale === 'zh-CN' ? '附加图片或文件' : 'Attach images or files'
                      }
                      title={
                        isAttachmentLimitReached
                          ? m.composer.maxAttachmentsHint(MAX_IMAGE_ATTACHMENTS)
                          : locale === 'zh-CN'
                            ? '附加图片、代码、Markdown、PDF 或 DOCX'
                            : 'Attach images, code, Markdown, PDF, or DOCX'
                      }
                      onClick={() => {
                        if (onPickNativeAttachments) {
                          void Promise.resolve(onPickNativeAttachments()).then((handled) => {
                            if (!handled) {
                              fileInputRef.current?.click();
                            }
                          });
                        } else {
                          fileInputRef.current?.click();
                        }
                      }}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      <Paperclip size={15} weight="regular" aria-hidden="true" />
                    </button>

                    {speechSupported && (
                      <button
                        type="button"
                        data-testid="voice-dictation-btn"
                        aria-pressed={isRecordingVoice}
                        aria-label={
                          isRecordingVoice
                            ? locale === 'zh-CN'
                              ? '停止语音听写'
                              : 'Stop voice dictation'
                            : locale === 'zh-CN'
                              ? '语音听写输入'
                              : 'Voice dictation'
                        }
                        title={
                          isRecordingVoice
                            ? locale === 'zh-CN'
                              ? '停止语音听写'
                              : 'Stop voice dictation'
                            : locale === 'zh-CN'
                              ? '语音听写输入'
                              : 'Voice dictation'
                        }
                        onClick={handleToggleVoiceDictation}
                        className={`relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer ${
                          isRecordingVoice
                            ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
                            : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <Microphone
                          size={15}
                          weight={isRecordingVoice ? 'fill' : 'regular'}
                          aria-hidden="true"
                        />
                        {isRecordingVoice && (
                          <span
                            aria-hidden="true"
                            className="absolute top-1 right-1 h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--tone-rose)]"
                          />
                        )}
                      </button>
                    )}

                    <div className="max-w-[230px]">
                      <SelectMenu
                        compact
                        variant="ghost"
                        ariaLabel={m.composer.modelAndEffort}
                        value={currentSelectorValue}
                        options={modelSelectorOptions as SelectMenuOption<string>[]}
                        onChange={onModelSelectionChange}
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
                            options={effortSelectorOptions as SelectMenuOption<ReasoningEffortLevel>[]}
                            onChange={(next) => onEffortChange(next as ReasoningEffortLevel)}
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
                          onPermissionModeChange(next as ExecutionPermissionMode)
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

                    {!isDraftMode && activeAgent && isInProject && messagesCount === 0 && (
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
                        {canSendPayload && !isSendBlocked && (
                          <button
                            type="submit"
                            data-testid="composer-submit-btn"
                            aria-label={
                              pendingChoicesCount > 0 ? m.composer.send : m.composer.steer
                            }
                            title={
                              pendingChoicesCount > 0 ? m.composer.send : m.composer.steer
                            }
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
                        data-testid="composer-submit-btn"
                        disabled={!canSendPayload || isSendBlocked}
                        aria-label={
                          isAwaitingApproval || activeAgentPendingApprovalsCount > 0
                            ? m.composer.steer
                            : m.composer.send
                        }
                        title={
                          isAwaitingApproval || activeAgentPendingApprovalsCount > 0
                            ? m.composer.steer
                            : m.composer.send
                        }
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        <ArrowUp size={15} weight="bold" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
