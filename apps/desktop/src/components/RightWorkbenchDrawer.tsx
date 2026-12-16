import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import {
  ArrowBendUpLeft,
  ArrowClockwise,
  ArrowElbowDownLeft,
  ArrowUp,
  CaretDown,
  CaretRight,
  ChatCircleDots,
  Check,
  CheckCircle,
  CircleNotch,
  Code,
  Copy,
  DotsThree,
  Eye,
  FileCode,
  FileText,
  FolderSimple,
  Gauge,
  GitBranch,
  GitDiff,
  Globe,
  MagnifyingGlass,
  Plus,
  SidebarSimple,
  Sparkle,
  Terminal,
  Trash,
  UsersThree,
  WarningCircle,
  X
} from '@phosphor-icons/react';
import type {
  ModelProfile,
  SwarmSessionSnapshot,
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitFileStatus,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceReadFileRpcResult,
  WorkspaceRunCommandRpcResult,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import { isWindowsDesktopShell } from '../services/desktop-bridge';
import { browserTabClose, ptyKill } from '../services/native-workbench-client';
import type {
  ChatTurnMessage,
  InspectorCompactionRecord,
  InspectorTurnTelemetry,
  OpenWorkbenchTabSpec,
  WorkbenchPaneTab,
  WorkbenchPaneTabKind
} from '../state/demo-data';
import {
  SYNTAX_TOKEN_CLASS,
  detectSyntaxLanguage,
  tokenizeCodeLines,
  tokenizeSingleLine,
  type SyntaxLanguage
} from '../utils/syntax-highlight';
import { ArtifactPreviewPane } from './ArtifactPreviewPane';
import { BrowserPane, extractBrowserTabTitle, normalizeBrowserUrl } from './BrowserPane';
import { HarnessInspectorDrawer } from './HarnessInspectorDrawer';
import { MarkdownContent, hasRichMarkdownOrMath } from './MarkdownContent';
import { SwarmCockpit } from './SwarmCockpit';
import { TerminalPane } from './TerminalPane';

export type RightWorkbenchTabId =
  | 'swarm'
  | 'diff'
  | 'files'
  | 'terminal'
  | 'side-chat'
  | 'preview'
  | 'artifact'
  | 'inspector';

export interface RightWorkbenchSideChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  thinking?: string;
  modelId?: string;
  createdAt: number;
}

export interface RightWorkbenchDrawerProps {
  locale: EffectiveLocale;
  agentId: string;
  isProjectAgent: boolean;
  projectName?: string;
  workspaceRoot?: string;
  tabs: readonly WorkbenchPaneTab[];
  activeTabId: string;
  onSelectTabId: (tabId: string) => void;
  onOpenTab: (spec: OpenWorkbenchTabSpec) => WorkbenchPaneTab;
  onCloseTab: (tabId: string) => void;
  onUpdateTab: (
    tabId: string,
    patch: Partial<
      Pick<
        WorkbenchPaneTab,
        'kind' | 'title' | 'filePath' | 'scrollLine' | 'url' | 'ptySessionId' | 'artifactLang' | 'artifactCode'
      >
    >
  ) => void;
  width: number;
  sidebarOpen: boolean;
  occluded?: boolean;
  onPreviewWidthChange?: (nextWidth: number) => void;
  onWidthChange: (nextWidth: number) => void;
  onResizingChange?: (resizing: boolean) => void;
  onClose: () => void;

  // Swarm Cockpit
  swarmSession?: SwarmSessionSnapshot;
  swarmWorkerMessagesByAgent?: Record<string, ChatTurnMessage[]>;
  onRefreshSwarm?: () => void | Promise<void>;
  onStopSwarm?: () => void | Promise<void>;
  onLoadSwarmWorkerMessages?: (
    workerAgentId: string,
    projectId?: string
  ) => Promise<ChatTurnMessage[]>;

  // Diff & Interactive Git
  gitDiff?: WorkspaceGitDiffRpcResult;
  onRefreshDiff: () => void | Promise<void>;
  onDiscardGitFile?: (filePath: string) => Promise<void>;
  onCommitGitChanges?: (
    message: string,
    paths?: string[]
  ) => Promise<WorkspaceGitCommitRpcResult | void>;
  onGenerateCommitMessage?: (
    paths?: string[]
  ) => Promise<WorkspaceGitGenerateCommitMessageRpcResult | string | void>;
  onSendDiffCommentsToAgent?: (formattedPrompt: string) => void | Promise<void>;
  onRequestArtifactTweak?: (formattedPrompt: string) => void | Promise<void>;

  // Files
  fileTree?: WorkspaceTreeEntry[];
  onLoadFileTree: (subPath?: string) => void | Promise<void>;
  onReadFile: (path: string) => Promise<WorkspaceReadFileRpcResult>;

  // Terminal fallback runner (for web preview outside Tauri)
  onRunCommand: (command: string) => Promise<WorkspaceRunCommandRpcResult>;

  // Sub-Chat
  sideChatMessages: readonly RightWorkbenchSideChatTurn[];
  sideChatBusy: boolean;
  onSendSideChat: (prompt: string) => Promise<void>;
  onClearSideChat: () => void;
  onInsertToMain: (text: string) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;

  // Inspector
  turns: InspectorTurnTelemetry[];
  selectedTurnId?: string;
  compactions: InspectorCompactionRecord[];
  activeModel?: ModelProfile;
  onSelectTurn: (turnId: string) => void;
}

interface CachedFileEntry {
  data?: WorkspaceReadFileRpcResult;
  loading?: boolean;
  error?: string;
}

type DiffDisplayRow =
  | { kind: 'hunk'; text: string }
  | { kind: 'add'; body: string; oldLine: null; newLine: number | null }
  | { kind: 'del'; body: string; oldLine: number | null; newLine: null }
  | { kind: 'context'; body: string; oldLine: number | null; newLine: number | null };

interface DiffInlineReviewComment {
  id: string;
  filePath: string;
  lineNumber: number | null;
  lineKind: 'add' | 'del' | 'context';
  lineText: string;
  comment: string;
}

const DEFAULT_PANEL_WIDTH = 520;
const MIN_PANEL_WIDTH = 360;
const MAX_PANEL_WIDTH = 860;
const MIN_CANVAS_WIDTH = 420;
const SIDEBAR_WIDTH = 256;

const FILE_EXTENSIONS_NOT_TLDS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'md',
  'mdx',
  'markdown',
  'json',
  'yaml',
  'yml',
  'toml',
  'rs',
  'py',
  'go',
  'java',
  'kt',
  'swift',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'cs',
  'rb',
  'php',
  'sh',
  'zsh',
  'bash',
  'css',
  'scss',
  'less',
  'html',
  'xml',
  'svg',
  'sql',
  'txt',
  'env',
  'lock',
  'log',
  'vue',
  'svelte'
]);

function pathBasename(rawPath: string): string {
  const normalized = rawPath.replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function splitRelativePath(relPath: string): { dir: string; base: string } {
  const idx = relPath.lastIndexOf('/');
  if (idx < 0) {
    return { dir: '', base: relPath };
  }
  return {
    dir: relPath.slice(0, idx),
    base: relPath.slice(idx + 1)
  };
}

function isMarkdownFile(filePath: string | undefined): boolean {
  if (!filePath) {
    return false;
  }
  const lower = filePath.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.markdown');
}

function fileIconColorClass(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.startsWith('.')) {
    return 'text-[var(--tone-rose)]';
  }
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot + 1) : '';
  switch (ext) {
    case 'md':
    case 'mdx':
    case 'markdown':
      return 'text-[var(--tone-emerald)]';
    case 'ts':
    case 'tsx':
    case 'go':
      return 'text-[var(--syn-fn)]';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
    case 'json':
    case 'yaml':
    case 'yml':
    case 'toml':
      return 'text-[var(--tone-amber)]';
    case 'rs':
    case 'swift':
    case 'rb':
      return 'text-[var(--syn-number)]';
    case 'py':
    case 'sh':
    case 'zsh':
    case 'bash':
      return 'text-[var(--syn-type)]';
    case 'css':
    case 'scss':
    case 'less':
    case 'vue':
    case 'svelte':
      return 'text-[var(--syn-keyword)]';
    default:
      return 'text-[var(--ink-muted)]';
  }
}

function renderFileGlyph(fileName: string, size = 13) {
  const color = fileIconColorClass(fileName);
  const lower = fileName.toLowerCase();
  const isDoc =
    lower.endsWith('.md') ||
    lower.endsWith('.mdx') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.log');
  if (isDoc) {
    return <FileText size={size} weight="regular" className={`shrink-0 ${color}`} aria-hidden="true" />;
  }
  return <FileCode size={size} weight="regular" className={`shrink-0 ${color}`} aria-hidden="true" />;
}

function looksLikeUrlQuery(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return false;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return true;
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/.*)?$/i.test(trimmed)) {
    return true;
  }
  if (/^\d{2,5}(\/.*)?$/.test(trimmed)) {
    return true;
  }
  if (/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:[:/].*)?$/.test(trimmed)) {
    const hostPart = trimmed.split(/[/:]/)[0] ?? '';
    const lastSeg = hostPart.split('.').pop()?.toLowerCase() ?? '';
    if (FILE_EXTENSIONS_NOT_TLDS.has(lastSeg)) {
      return false;
    }
    return lastSeg.length >= 2;
  }
  return false;
}

function parseUnifiedDiffDisplay(diffText: string): DiffDisplayRow[] {
  const rows: DiffDisplayRow[] = [];
  const rawLines = diffText.split('\n');
  let oldLine: number | null = null;
  let newLine: number | null = null;

  for (const line of rawLines) {
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode ') ||
      line.startsWith('deleted file mode ') ||
      line.startsWith('old mode ') ||
      line.startsWith('new mode ') ||
      line.startsWith('similarity index ') ||
      line.startsWith('rename from ') ||
      line.startsWith('rename to ')
    ) {
      continue;
    }
    if (line.startsWith('@@')) {
      const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunkMatch) {
        oldLine = Number.parseInt(hunkMatch[1] ?? '1', 10);
        newLine = Number.parseInt(hunkMatch[2] ?? '1', 10);
      }
      rows.push({ kind: 'hunk', text: line });
    } else if (line.startsWith('+')) {
      rows.push({ kind: 'add', body: line.slice(1), oldLine: null, newLine });
      if (newLine !== null) {
        newLine += 1;
      }
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', body: line.slice(1), oldLine, newLine: null });
      if (oldLine !== null) {
        oldLine += 1;
      }
    } else if (line.startsWith(' ')) {
      rows.push({ kind: 'context', body: line.slice(1), oldLine, newLine });
      if (oldLine !== null) {
        oldLine += 1;
      }
      if (newLine !== null) {
        newLine += 1;
      }
    } else if (line.length > 0 && !line.startsWith('\\ No newline')) {
      rows.push({ kind: 'context', body: line, oldLine, newLine });
    }
  }
  return rows;
}

function renderSyntaxTokens(line: string, lang: SyntaxLanguage) {
  const tokens = tokenizeSingleLine(line, lang);
  if (tokens.length === 0) {
    return ' ';
  }
  return tokens.map((tok, idx) => (
    <span key={idx} className={SYNTAX_TOKEN_CLASS[tok.type]}>
      {tok.text}
    </span>
  ));
}

function statusLetterMeta(status: WorkspaceGitFileStatus): { letter: string; colorClass: string } {
  switch (status) {
    case 'modified':
      return { letter: 'M', colorClass: 'text-[var(--tone-amber)]' };
    case 'added':
      return { letter: 'A', colorClass: 'text-[var(--tone-emerald)]' };
    case 'deleted':
      return { letter: 'D', colorClass: 'text-[var(--tone-rose)]' };
    case 'renamed':
      return { letter: 'R', colorClass: 'text-[var(--accent-ink)]' };
    case 'untracked':
    default:
      return { letter: 'U', colorClass: 'text-[var(--tone-emerald)]' };
  }
}

function filterTreeEntries(
  entries: readonly WorkspaceTreeEntry[],
  queryLower: string
): WorkspaceTreeEntry[] {
  if (!queryLower) {
    return [...entries];
  }
  const out: WorkspaceTreeEntry[] = [];
  for (const entry of entries) {
    const nameMatches =
      entry.name.toLowerCase().includes(queryLower) ||
      entry.path.toLowerCase().includes(queryLower);
    if (entry.type === 'directory') {
      const filteredChildren = entry.children
        ? filterTreeEntries(entry.children, queryLower)
        : [];
      if (nameMatches || filteredChildren.length > 0) {
        out.push({
          ...entry,
          children: nameMatches && filteredChildren.length === 0 ? entry.children : filteredChildren
        });
      }
    } else if (nameMatches) {
      out.push(entry);
    }
  }
  return out;
}

function flattenWorkspaceFiles(
  entries: readonly WorkspaceTreeEntry[],
  out: Array<{ name: string; path: string }> = []
): Array<{ name: string; path: string }> {
  for (const entry of entries) {
    if (entry.type === 'directory') {
      if (entry.children) {
        flattenWorkspaceFiles(entry.children, out);
      }
    } else {
      out.push({ name: entry.name, path: entry.path });
    }
  }
  return out;
}

function makePtySessionId(agentId: string): string {
  return `pty-${agentId.slice(0, 12)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function RightWorkbenchDrawer({
  locale,
  agentId,
  isProjectAgent,
  projectName,
  workspaceRoot,
  tabs,
  activeTabId,
  onSelectTabId,
  onOpenTab,
  onCloseTab,
  onUpdateTab,
  width,
  sidebarOpen,
  occluded = false,
  onPreviewWidthChange,
  onWidthChange,
  onResizingChange,
  onClose,
  swarmSession,
  swarmWorkerMessagesByAgent,
  onRefreshSwarm,
  onStopSwarm,
  onLoadSwarmWorkerMessages,
  gitDiff,
  onRefreshDiff,
  onDiscardGitFile,
  onCommitGitChanges,
  onGenerateCommitMessage,
  onSendDiffCommentsToAgent,
  onRequestArtifactTweak,
  fileTree,
  onLoadFileTree,
  onReadFile,
  onRunCommand,
  sideChatMessages,
  sideChatBusy,
  onSendSideChat,
  onClearSideChat,
  onInsertToMain,
  onOpenCitation,
  turns,
  selectedTurnId,
  compactions,
  activeModel,
  onSelectTurn
}: RightWorkbenchDrawerProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  // Resize drag state & 170ms drawer slide browser-snapshot hold
  const [dragging, setDragging] = useState(false);
  const [drawerAnimating, setDrawerAnimating] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setDrawerAnimating(false), 185);
    return () => window.clearTimeout(timer);
  }, []);

  // New Tab Launcher state
  const [omniboxQuery, setOmniboxQuery] = useState('');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  // Files tab state
  const [treeLoading, setTreeLoading] = useState(false);
  const [fileFilter, setFileFilter] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [filesTreeUserPref, setFilesTreeUserPref] = useState<boolean | null>(null);
  const [changedSectionOpen, setChangedSectionOpen] = useState(true);
  const [allFilesSectionOpen, setAllFilesSectionOpen] = useState(true);
  const [fileCache, setFileCache] = useState<Record<string, CachedFileEntry>>({});
  const [markdownSourceModeByPath, setMarkdownSourceModeByPath] = useState<Record<string, boolean>>({});
  const [softWrap, setSoftWrap] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const treeAutoLoadedAgentRef = useRef<string | null>(null);

  // Diff tab & Interactive Git state
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffTreeUserPref, setDiffTreeUserPref] = useState<boolean | null>(null);
  const [activeDiffJumpPath, setActiveDiffJumpPath] = useState<string | null>(null);
  const [expandedLargeDiffs, setExpandedLargeDiffs] = useState<Record<string, boolean>>({});
  const [commitMessage, setCommitMessage] = useState('');
  const [generatingCommitMsg, setGeneratingCommitMsg] = useState(false);
  const [committingGit, setCommittingGit] = useState(false);
  const [gitFeedback, setGitFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const [discardingPath, setDiscardingPath] = useState<string | null>(null);
  const [reviewComments, setReviewComments] = useState<DiffInlineReviewComment[]>([]);
  const [commentTarget, setCommentTarget] = useState<{
    key: string;
    filePath: string;
    lineNumber: number | null;
    lineKind: 'add' | 'del' | 'context';
    lineText: string;
  } | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const diffSectionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const diffAutoLoadedAgentRef = useRef<string | null>(null);
  const fileCodeScrollRef = useRef<HTMLDivElement | null>(null);
  const fileScrollTimerRef = useRef<number | null>(null);
  const restoredScrollTabKeyRef = useRef<string | null>(null);

  // Sub-Chat state
  const [sideInput, setSideInput] = useState('');
  const [sideError, setSideError] = useState<string | null>(null);
  const [openSideThinking, setOpenSideThinking] = useState<Record<string, boolean>>({});
  const sideEndRef = useRef<HTMLDivElement | null>(null);
  const sideComposingRef = useRef(false);
  const activeTabElRef = useRef<HTMLDivElement | null>(null);

  const activeTab: WorkbenchPaneTab | undefined =
    tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const activeKind: WorkbenchPaneTabKind = activeTab?.kind ?? 'new-tab';

  useEffect(() => {
    activeTabElRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTab?.id, tabs.length]);

  const activeFilePath = activeTab?.kind === 'files' ? (activeTab.filePath ?? null) : null;
  const activeFileCacheKey = activeFilePath ? `${agentId}::${activeFilePath}` : null;
  const activeFileEntry = activeFileCacheKey ? fileCache[activeFileCacheKey] : undefined;

  // Auto-collapse side trees when narrow unless user explicitly toggled or viewing empty "Open file"
  const filesTreeOpen =
    filesTreeUserPref !== null ? filesTreeUserPref : !activeFilePath || width >= 520;
  const diffTreeOpen = diffTreeUserPref !== null ? diffTreeUserPref : width >= 520;

  // Clamp width smoothly respecting viewport + chat minimum width
  const clampPanelWidth = useCallback(
    (candidate: number): number => {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const availableMax = Math.max(
        MIN_PANEL_WIDTH,
        Math.min(MAX_PANEL_WIDTH, vw - (sidebarOpen ? SIDEBAR_WIDTH : 0) - MIN_CANVAS_WIDTH)
      );
      return Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(availableMax, candidate)));
    },
    [sidebarOpen]
  );

  // Reset per-agent transient refs when switching agents
  useEffect(() => {
    setSideError(null);
    setOmniboxQuery('');
    setMoreMenuOpen(false);
    setCommitMessage('');
    setGitFeedback(null);
    setConfirmDiscardPath(null);
    setCommentTarget(null);
    setCommentDraft('');
    setReviewComments([]);
    diffAutoLoadedAgentRef.current = null;
    treeAutoLoadedAgentRef.current = null;
  }, [agentId]);

  // Restore saved file scroll line once file content finishes loading
  useEffect(() => {
    if (
      activeTab?.kind !== 'files' ||
      !activeFilePath ||
      !activeFileEntry?.data ||
      activeFileEntry.loading ||
      !activeTab.scrollLine ||
      activeTab.scrollLine <= 1
    ) {
      return;
    }
    const key = `${activeTab.id}::${activeFilePath}::${activeTab.scrollLine}`;
    if (restoredScrollTabKeyRef.current === key) {
      return;
    }
    restoredScrollTabKeyRef.current = key;
    const scroller = fileCodeScrollRef.current;
    if (scroller) {
      scroller.scrollTop = Math.max(0, Math.round((activeTab.scrollLine - 1) * 20.6));
    }
  }, [activeTab?.id, activeTab?.kind, activeTab?.scrollLine, activeFilePath, activeFileEntry?.data, activeFileEntry?.loading]);

  useEffect(() => {
    return () => {
      if (fileScrollTimerRef.current !== null) {
        window.clearTimeout(fileScrollTimerRef.current);
      }
    };
  }, []);

  const handleGenerateCommitMessageClick = async () => {
    if (!onGenerateCommitMessage || generatingCommitMsg) {
      return;
    }
    setGeneratingCommitMsg(true);
    setGitFeedback(null);
    try {
      const res = await onGenerateCommitMessage();
      const text =
        typeof res === 'string'
          ? res.trim()
          : res && typeof res.message === 'string'
            ? res.message.trim()
            : '';
      if (text) {
        setCommitMessage(text);
      }
    } catch (err) {
      setGitFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setGeneratingCommitMsg(false);
    }
  };

  const handleCommitGitClick = async () => {
    const trimmed = commitMessage.trim();
    if (!onCommitGitChanges || !trimmed || committingGit) {
      return;
    }
    setCommittingGit(true);
    setGitFeedback(null);
    try {
      const res = await onCommitGitChanges(trimmed);
      setCommitMessage('');
      const hashNote = res?.commitHash ? ` (${res.commitHash.slice(0, 7)})` : '';
      setGitFeedback({
        tone: 'ok',
        text: zh ? `已提交更改${hashNote}` : `Committed changes${hashNote}`
      });
      await Promise.resolve(onRefreshDiff());
    } catch (err) {
      setGitFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setCommittingGit(false);
    }
  };

  const handleDiscardFileConfirm = async (filePath: string) => {
    if (!onDiscardGitFile || discardingPath) {
      return;
    }
    setDiscardingPath(filePath);
    setGitFeedback(null);
    try {
      await onDiscardGitFile(filePath);
      setConfirmDiscardPath(null);
      setReviewComments((prev) => prev.filter((item) => item.filePath !== filePath));
      await Promise.resolve(onRefreshDiff());
    } catch (err) {
      setGitFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setDiscardingPath(null);
    }
  };

  const handleSaveInlineComment = () => {
    if (!commentTarget) {
      return;
    }
    const text = commentDraft.trim();
    if (!text) {
      return;
    }
    const item: DiffInlineReviewComment = {
      id: `rc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      filePath: commentTarget.filePath,
      lineNumber: commentTarget.lineNumber,
      lineKind: commentTarget.lineKind,
      lineText: commentTarget.lineText,
      comment: text
    };
    setReviewComments((prev) => [...prev, item]);
    setCommentTarget(null);
    setCommentDraft('');
  };

  const handleSendAllCommentsToAgent = () => {
    if (reviewComments.length === 0) {
      return;
    }
    const header = zh
      ? `请根据以下 ${reviewComments.length} 条 Diff 代码审阅批注进行修改：\n`
      : `Please address the following ${reviewComments.length} inline Diff review comment(s):\n`;
    const body = reviewComments
      .map((item, idx) => {
        const loc = item.lineNumber !== null ? `${item.filePath}:${item.lineNumber}` : item.filePath;
        const snippet = item.lineText.trim() ? `\n  \`${item.lineText.trim().slice(0, 140)}\`` : '';
        return `${idx + 1}. **${loc}** — ${item.comment}${snippet}`;
      })
      .join('\n');
    const prompt = `${header}\n${body}`;
    if (onSendDiffCommentsToAgent) {
      void Promise.resolve(onSendDiffCommentsToAgent(prompt)).catch(() => undefined);
    } else {
      onInsertToMain(prompt);
    }
    setReviewComments([]);
    setCommentTarget(null);
    setCommentDraft('');
  };

  // Close `…` more menu on outside click / Escape
  useEffect(() => {
    if (!moreMenuOpen) {
      return;
    }
    const handlePointer = (ev: MouseEvent) => {
      if (ev.target instanceof Node && moreMenuRef.current?.contains(ev.target)) {
        return;
      }
      setMoreMenuOpen(false);
    };
    const handleKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointer, true);
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('mousedown', handlePointer, true);
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      onResizingChange?.(false);
    };
  }, [onResizingChange]);

  const copyWithFeedback = useCallback((key: string, text: string) => {
    if (!text || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedKey(key);
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedKey(null);
        }, 1600);
      })
      .catch(() => undefined);
  }, []);

  const handleRefreshDiff = useCallback(async () => {
    setDiffLoading(true);
    try {
      await onRefreshDiff();
    } finally {
      setDiffLoading(false);
    }
  }, [onRefreshDiff]);

  const handleRefreshTree = useCallback(async () => {
    setTreeLoading(true);
    try {
      await onLoadFileTree();
    } finally {
      setTreeLoading(false);
    }
  }, [onLoadFileTree]);

  const loadFileIntoCache = useCallback(
    async (relPath: string, forceReload = false) => {
      const cacheKey = `${agentId}::${relPath}`;
      const existing = fileCache[cacheKey];
      if (!forceReload && (existing?.data || existing?.loading)) {
        return;
      }
      setFileCache((prev) => ({
        ...prev,
        [cacheKey]: { ...prev[cacheKey], loading: true, error: undefined }
      }));
      try {
        const res = await onReadFile(relPath);
        setFileCache((prev) => ({
          ...prev,
          [cacheKey]: { data: res, loading: false }
        }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setFileCache((prev) => ({
          ...prev,
          [cacheKey]: { loading: false, error: message }
        }));
      }
    },
    [agentId, fileCache, onReadFile]
  );

  // Lazy load file contents whenever active 'files' tab has a filePath
  useEffect(() => {
    if (activeKind === 'files' && activeFilePath && isProjectAgent) {
      void loadFileIntoCache(activeFilePath);
    }
  }, [activeKind, activeFilePath, isProjectAgent, loadFileIntoCache]);

  // Lazy load Diff when viewing Diff or Files (for the "已更改的文件" tree section)
  useEffect(() => {
    if (
      (activeKind === 'diff' || activeKind === 'files') &&
      isProjectAgent &&
      gitDiff === undefined &&
      diffAutoLoadedAgentRef.current !== agentId
    ) {
      diffAutoLoadedAgentRef.current = agentId;
      void handleRefreshDiff();
    }
  }, [activeKind, isProjectAgent, gitDiff, agentId, handleRefreshDiff]);

  // Lazy load File Tree when viewing Files or searching in New Tab omnibox
  useEffect(() => {
    if (
      (activeKind === 'files' || (activeKind === 'new-tab' && omniboxQuery.trim().length > 0)) &&
      isProjectAgent &&
      fileTree === undefined &&
      treeAutoLoadedAgentRef.current !== agentId
    ) {
      treeAutoLoadedAgentRef.current = agentId;
      void handleRefreshTree();
    }
  }, [activeKind, omniboxQuery, isProjectAgent, fileTree, agentId, handleRefreshTree]);

  // Ensure every open 'terminal' tab has a stable ptySessionId
  useEffect(() => {
    for (const tab of tabs) {
      if (tab.kind === 'terminal' && !tab.ptySessionId) {
        onUpdateTab(tab.id, {
          ptySessionId: makePtySessionId(agentId),
          title: tab.title || projectName || m.rightPanel.tabs.terminal
        });
      }
    }
  }, [tabs, agentId, projectName, m.rightPanel.tabs.terminal, onUpdateTab]);

  // Auto-scroll Sub-Chat on new items
  useEffect(() => {
    if (activeKind === 'subchat') {
      sideEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeKind, sideChatMessages.length, sideChatBusy]);

  // True 120 FPS live-following splitter resize: locks pointer capture across WebContentsView,
  // mutates `--right-panel-width` directly on `.fg-shell-grid` in RAF (0 React renders / 0 localStorage
  // writes during drag), syncs live BrowserPane bounds in the same frame, and commits once on pointerup.
  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const handleEl = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      handleEl.setPointerCapture(pointerId);
    } catch {
      // Synthetic pointer events in tests may not support pointer capture.
    }

    const shellEl =
      handleEl.closest<HTMLElement>('.fg-shell-grid') ??
      document.querySelector<HTMLElement>('.fg-shell-grid');
    if (shellEl) {
      shellEl.dataset.resizing = 'true';
    }

    const startX = event.clientX;
    const startWidth = width;
    let latestWidth = startWidth;
    let pendingWidth = startWidth;
    let rafId = 0;

    setDragging(true);
    window.dispatchEvent(new CustomEvent('fugue:workbench-resize-start'));

    const applyLiveWidth = (nextW: number) => {
      if (shellEl) {
        shellEl.style.setProperty('--right-panel-width', `${nextW}px`);
      }
      onPreviewWidthChange?.(nextW);
      window.dispatchEvent(
        new CustomEvent('fugue:workbench-width-live', { detail: { width: nextW } })
      );
    };

    const flushLive = () => {
      rafId = 0;
      if (pendingWidth !== latestWidth) {
        latestWidth = pendingWidth;
        applyLiveWidth(latestWidth);
      }
    };

    const handleMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX;
      pendingWidth = clampPanelWidth(startWidth + delta);
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(flushLive);
      }
    };

    const handleEnd = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (pendingWidth !== latestWidth) {
        latestWidth = pendingWidth;
        applyLiveWidth(latestWidth);
      }
      if (shellEl) {
        shellEl.dataset.resizing = 'false';
      }
      try {
        handleEl.releasePointerCapture(pointerId);
      } catch {
        // Ignore if capture was already released.
      }
      setDragging(false);
      window.dispatchEvent(
        new CustomEvent('fugue:workbench-resize-end', { detail: { width: latestWidth } })
      );
      onWidthChange(latestWidth);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      window.removeEventListener('pointercancel', handleEnd);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    window.addEventListener('pointercancel', handleEnd);
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onWidthChange(clampPanelWidth(width + 16));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onWidthChange(clampPanelWidth(width - 16));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onWidthChange(clampPanelWidth(DEFAULT_PANEL_WIDTH));
    }
  };

  // Tab lifecycle helpers
  const handleCloseDynamicTab = (tab: WorkbenchPaneTab) => {
    if (tab.kind === 'browser') {
      void browserTabClose(tab.id).catch(() => undefined);
    } else if (tab.kind === 'terminal' && tab.ptySessionId) {
      void ptyKill(tab.ptySessionId).catch(() => undefined);
    }
    onCloseTab(tab.id);
  };

  const morphOrOpenTab = (
    spec: OpenWorkbenchTabSpec
  ) => {
    if (activeTab && activeTab.kind === 'new-tab') {
      onUpdateTab(activeTab.id, {
        kind: spec.kind,
        title: spec.title,
        filePath: spec.filePath,
        url: spec.url,
        ptySessionId:
          spec.kind === 'terminal'
            ? (spec.ptySessionId ?? makePtySessionId(agentId))
            : spec.ptySessionId
      });
      return;
    }
    onOpenTab({
      ...spec,
      ptySessionId:
        spec.kind === 'terminal'
          ? (spec.ptySessionId ?? makePtySessionId(agentId))
          : spec.ptySessionId
    });
  };

  const handleOpenFileFromTree = (relPath: string) => {
    const base = pathBasename(relPath);
    if (activeTab && activeTab.kind === 'files') {
      onUpdateTab(activeTab.id, { filePath: relPath, title: base });
    } else {
      onOpenTab({ kind: 'files', filePath: relPath, title: base });
    }
    void loadFileIntoCache(relPath);
  };

  // Sub-Chat actions
  const submitSideChat = async () => {
    const trimmed = sideInput.trim();
    if (!trimmed || sideChatBusy) {
      return;
    }
    setSideInput('');
    setSideError(null);
    try {
      await onSendSideChat(trimmed);
    } catch (err) {
      setSideError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSideKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (sideComposingRef.current || native.isComposing || native.keyCode === 229) {
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      void submitSideChat();
    }
  };

  // Memos
  const filteredTree = useMemo(
    () => filterTreeEntries(fileTree ?? [], fileFilter.trim().toLowerCase()),
    [fileTree, fileFilter]
  );

  const flatFiles = useMemo(() => flattenWorkspaceFiles(fileTree ?? []), [fileTree]);

  const omniboxTrimmed = omniboxQuery.trim();
  const omniboxIsUrl = looksLikeUrlQuery(omniboxTrimmed);
  const omniboxNormalizedUrl = useMemo(
    () => (omniboxIsUrl ? normalizeBrowserUrl(omniboxTrimmed) : null),
    [omniboxIsUrl, omniboxTrimmed]
  );
  const omniboxFileMatches = useMemo(() => {
    if (!omniboxTrimmed || omniboxIsUrl || !isProjectAgent) {
      return [];
    }
    const q = omniboxTrimmed.toLowerCase();
    return flatFiles
      .filter(
        (entry) =>
          entry.name.toLowerCase().includes(q) || entry.path.toLowerCase().includes(q)
      )
      .slice(0, 7);
  }, [omniboxTrimmed, omniboxIsUrl, isProjectAgent, flatFiles]);

  const activeFileLang = useMemo<SyntaxLanguage>(
    () => detectSyntaxLanguage(activeFilePath ?? undefined),
    [activeFilePath]
  );

  const activeFileHighlightedLines = useMemo(() => {
    if (!activeFileEntry?.data || activeFileEntry.data.binary) {
      return [];
    }
    return tokenizeCodeLines(activeFileEntry.data.content, activeFileLang);
  }, [activeFileEntry?.data, activeFileLang]);

  const diffTotals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const f of gitDiff?.files ?? []) {
      additions += f.additions;
      deletions += f.deletions;
    }
    return { additions, deletions };
  }, [gitDiff]);

  const terminalTabs = useMemo(
    () => tabs.filter((t) => t.kind === 'terminal'),
    [tabs]
  );
  const browserTabs = useMemo(
    () => tabs.filter((t) => t.kind === 'browser'),
    [tabs]
  );

  const formatTabTitle = (tab: WorkbenchPaneTab): string => {
    switch (tab.kind) {
      case 'new-tab':
        return m.rightPanel.tabs.newTab;
      case 'files':
        return tab.filePath ? pathBasename(tab.filePath) : m.rightPanel.tabs.files;
      case 'terminal':
        return tab.title || projectName || m.rightPanel.tabs.terminal;
      case 'diff':
        return m.rightPanel.tabs.diff;
      case 'browser':
        return tab.title || (tab.url ? extractBrowserTabTitle(tab.url) : m.rightPanel.tabs.browser);
      case 'artifact':
        return tab.title || (zh ? '预览画布' : 'Artifact');
      case 'subchat':
        return m.rightPanel.tabs.sideChat;
      case 'swarm':
        return m.rightPanel.tabs.swarm;
      case 'inspector':
        return m.rightPanel.tabs.inspector;
    }
  };

  const renderTabIcon = (tab: WorkbenchPaneTab) => {
    switch (tab.kind) {
      case 'new-tab':
        return <Plus size={12} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />;
      case 'files':
        return tab.filePath
          ? renderFileGlyph(pathBasename(tab.filePath), 13)
          : <FileText size={13} weight="regular" className="shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />;
      case 'terminal':
        return <Terminal size={13} weight="regular" className="shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />;
      case 'diff':
        return <GitDiff size={13} weight="regular" className="shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />;
      case 'browser':
        return <Globe size={13} weight="regular" className="shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />;
      case 'artifact':
        return <Sparkle size={13} weight="regular" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />;
      case 'subchat':
        return <ChatCircleDots size={13} weight="regular" className="shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />;
      case 'swarm':
        return (
          <span className="inline-flex shrink-0 items-center gap-1">
            <UsersThree size={13} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />
            {swarmSession?.status === 'active' && (
              <span className="fg-dot-pulse" data-tone="emerald" aria-hidden="true" />
            )}
          </span>
        );
      case 'inspector':
        return <Gauge size={13} weight="regular" className="shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />;
    }
  };

  const renderTreeNodes = (nodes: readonly WorkspaceTreeEntry[], depth: number) => {
    const isFiltering = fileFilter.trim().length > 0;
    return (
      <ul className="flex flex-col gap-0.5" role="list">
        {nodes.map((entry) => {
          const padLeft = 8 + depth * 12;
          if (entry.type === 'directory') {
            const isOpen = isFiltering || Boolean(expandedDirs[entry.path]);
            return (
              <li key={entry.path} className="flex flex-col">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() =>
                    setExpandedDirs((prev) => ({
                      ...prev,
                      [entry.path]: !prev[entry.path]
                    }))
                  }
                  style={{ paddingLeft: `${padLeft}px` }}
                  className="flex h-7 items-center gap-1.5 rounded-md pr-2 text-left text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  {isOpen ? (
                    <CaretDown size={10} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  ) : (
                    <CaretRight size={10} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  )}
                  <FolderSimple size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  <span className="min-w-0 truncate">{entry.name}</span>
                </button>
                {isOpen && entry.children && entry.children.length > 0
                  ? renderTreeNodes(entry.children, depth + 1)
                  : null}
              </li>
            );
          }

          const isSelected = activeFilePath === entry.path;
          return (
            <li key={entry.path}>
              <button
                type="button"
                onClick={() => handleOpenFileFromTree(entry.path)}
                style={{ paddingLeft: `${padLeft + 12}px` }}
                className={`flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[12px] transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {renderFileGlyph(entry.name, 13)}
                <span className="min-w-0 truncate">{entry.name}</span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  };

  const handleOmniboxSubmit = () => {
    if (omniboxNormalizedUrl) {
      morphOrOpenTab({
        kind: 'browser',
        url: omniboxNormalizedUrl,
        title: extractBrowserTabTitle(omniboxNormalizedUrl)
      });
      setOmniboxQuery('');
      return;
    }
    const firstFile = omniboxFileMatches[0];
    if (firstFile) {
      morphOrOpenTab({
        kind: 'files',
        filePath: firstFile.path,
        title: firstFile.name
      });
      setOmniboxQuery('');
    }
  };

  const activeIsMarkdown = isMarkdownFile(activeFilePath ?? undefined);
  const showMarkdownSource = activeFilePath
    ? Boolean(markdownSourceModeByPath[activeFilePath])
    : false;
  const activeBreadcrumbParts = activeFilePath ? activeFilePath.split('/') : [];

  const launcherTiles: Array<{
    kind: WorkbenchPaneTabKind;
    label: string;
    icon: ReturnType<typeof renderFileGlyph>;
    action: () => void;
  }> = isProjectAgent
    ? [
        {
          kind: 'files',
          label: m.rightPanel.tabs.files,
          icon: <FileText size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => morphOrOpenTab({ kind: 'files', title: m.rightPanel.tabs.files })
        },
        {
          kind: 'terminal',
          label: m.rightPanel.tabs.terminal,
          icon: <Terminal size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () =>
            morphOrOpenTab({
              kind: 'terminal',
              title: projectName || m.rightPanel.tabs.terminal,
              ptySessionId: makePtySessionId(agentId)
            })
        },
        {
          kind: 'diff',
          label: m.rightPanel.tabs.diff,
          icon: <GitDiff size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => morphOrOpenTab({ kind: 'diff', title: m.rightPanel.tabs.diff })
        },
        {
          kind: 'browser',
          label: m.rightPanel.tabs.browser,
          icon: <Globe size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => morphOrOpenTab({ kind: 'browser', title: m.rightPanel.tabs.browser })
        }
      ]
    : [
        {
          kind: 'subchat',
          label: m.rightPanel.tabs.sideChat,
          icon: <ChatCircleDots size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => morphOrOpenTab({ kind: 'subchat', title: m.rightPanel.tabs.sideChat })
        },
        {
          kind: 'browser',
          label: m.rightPanel.tabs.browser,
          icon: <Globe size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => morphOrOpenTab({ kind: 'browser', title: m.rightPanel.tabs.browser })
        },
        {
          kind: 'inspector',
          label: m.rightPanel.tabs.inspector,
          icon: <Gauge size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => morphOrOpenTab({ kind: 'inspector', title: m.rightPanel.tabs.inspector })
        },
        {
          kind: 'swarm',
          label: m.rightPanel.tabs.swarm,
          icon: <UsersThree size={16} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />,
          action: () => morphOrOpenTab({ kind: 'swarm', title: m.rightPanel.tabs.swarm })
        }
      ];

  return (
    <>
      {/* Overlay scrim rendered ONLY below 1120px viewport width (P2-21 responsive overlay drawer) */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fg-workbench-overlay-backdrop"
      />
      <aside
        aria-label={isProjectAgent ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle}
        className="fg-panel-reveal fg-workbench-contain fg-right-workbench relative flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-[var(--edge-whisper)] bg-[var(--surface-workbench)]"
      >
      {/* True Live-Following Left-Edge Drag Resize Handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={m.rightPanel.resizeHandleLabel}
        aria-valuemin={MIN_PANEL_WIDTH}
        aria-valuemax={MAX_PANEL_WIDTH}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        onPointerDown={handleResizePointerDown}
        onKeyDown={handleResizeKeyDown}
        onDoubleClick={() => onWidthChange(clampPanelWidth(DEFAULT_PANEL_WIDTH))}
        className="group absolute inset-y-0 -left-[4px] z-20 flex w-[8px] cursor-col-resize items-stretch justify-center focus:outline-none"
      >
        <span
          aria-hidden="true"
          className={`w-[2px] transition-colors ${
            dragging
              ? 'bg-[var(--accent-ink)]'
              : 'bg-transparent group-hover:bg-[var(--edge-subtle)] group-focus-visible:bg-[var(--accent-ink)]'
          }`}
        />
      </div>

      {/* Codex 40px Dynamic Closable Multi-Tab Bar (reserves 120px right clearance on Windows frameless titlebar) */}
      <div
        className={`fg-drag-region flex h-[40px] shrink-0 items-center justify-between gap-1 border-b border-[var(--edge-whisper)] pl-2 ${
          isWindowsDesktopShell() ? 'pr-[120px]' : 'pr-2'
        }`}
      >
        <div
          role="tablist"
          aria-label={isProjectAgent ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle}
          className="fg-no-drag flex min-w-0 flex-1 items-center gap-1 overflow-x-auto fg-no-scrollbar"
        >
          {tabs.map((tab) => {
            const isSelected = tab.id === activeTab?.id;
            const title = formatTabTitle(tab);
            return (
              <div
                key={tab.id}
                ref={isSelected ? activeTabElRef : undefined}
                className={`group inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded-lg pl-2.5 pr-1 text-[12.5px] transition-colors ${
                  isSelected
                    ? 'max-w-[172px] bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'max-w-[152px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  title={tab.filePath ?? tab.url ?? title}
                  onClick={() => onSelectTabId(tab.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 cursor-pointer"
                >
                  {renderTabIcon(tab)}
                  <span className="truncate">{title}</span>
                </button>
                <button
                  type="button"
                  aria-label={m.rightPanel.launcher.closeTab}
                  title={m.rightPanel.launcher.closeTab}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseDynamicTab(tab);
                  }}
                  className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-opacity cursor-pointer ${
                    isSelected ? 'opacity-70 hover:opacity-100' : 'opacity-0 group-hover:opacity-80 hover:opacity-100'
                  }`}
                >
                  <X size={10} weight="bold" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="fg-no-drag flex shrink-0 items-center gap-0.5 pl-1">
          <button
            type="button"
            aria-label={m.rightPanel.launcher.newTabButton}
            title={m.rightPanel.launcher.newTabButton}
            onClick={() => onOpenTab({ kind: 'new-tab', title: m.rightPanel.tabs.newTab })}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <Plus size={14} weight="regular" aria-hidden="true" />
          </button>
          {activeKind === 'subchat' && sideChatMessages.length > 0 && (
            <button
              type="button"
              aria-label={m.rightPanel.clear}
              title={m.rightPanel.clear}
              onClick={onClearSideChat}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <Trash size={14} weight="regular" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            aria-label={m.rightPanel.closePanel}
            title={m.rightPanel.closePanel}
            onClick={onClose}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <SidebarSimple size={15} weight="regular" className="-scale-x-100" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* Tab Body: New Tab Launcher (Codex Screenshots 1 & 6)                   */}
      {/* ===================================================================== */}
      {activeKind === 'new-tab' && (
        <div className="fg-scroll-contain flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-[15vh] pb-10">
          <div className="mx-auto w-full max-w-[440px]">
            {/* Pill Omnibox */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleOmniboxSubmit();
              }}
              className="flex h-[40px] items-center gap-2.5 rounded-full bg-[var(--surface-field)] px-4 focus-within:ring-1 focus-within:ring-[var(--edge-subtle)]"
            >
              <MagnifyingGlass
                size={15}
                weight="regular"
                className="shrink-0 text-[var(--ink-muted)]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={omniboxQuery}
                onChange={(e) => setOmniboxQuery(e.target.value)}
                placeholder={m.rightPanel.launcher.omniboxPlaceholder}
                aria-label={m.rightPanel.launcher.omniboxPlaceholder}
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
              />
              {omniboxQuery && (
                <button
                  type="button"
                  aria-label={m.rightPanel.clear}
                  onClick={() => setOmniboxQuery('')}
                  className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <X size={12} weight="bold" aria-hidden="true" />
                </button>
              )}
            </form>

            {/* Instant Omnibox Matches (Borderless Flat List) */}
            {omniboxTrimmed.length > 0 && (
              <div className="mt-2 flex flex-col gap-0.5 border-b border-[var(--edge-whisper)] pb-3">
                {omniboxNormalizedUrl ? (
                  <button
                    type="button"
                    onClick={handleOmniboxSubmit}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <Globe size={14} weight="regular" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />
                    <span className="min-w-0 truncate">
                      {m.rightPanel.launcher.openUrlHint(omniboxNormalizedUrl)}
                    </span>
                  </button>
                ) : omniboxFileMatches.length > 0 ? (
                  omniboxFileMatches.map((entry) => {
                    const { dir, base } = splitRelativePath(entry.path);
                    return (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => {
                          morphOrOpenTab({
                            kind: 'files',
                            filePath: entry.path,
                            title: base
                          });
                          setOmniboxQuery('');
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {renderFileGlyph(base, 13)}
                          <span className="truncate font-medium text-[var(--ink-primary)]">{base}</span>
                        </span>
                        {dir && (
                          <span className="truncate font-mono text-[11px] text-[var(--ink-muted)]">
                            {dir}
                          </span>
                        )}
                      </button>
                    );
                  })
                ) : (
                  <p className="px-3 py-2 text-[12px] text-[var(--ink-muted)]">
                    {m.rightPanel.launcher.noFileMatches}
                  </p>
                )}
              </div>
            )}

            {/* Open Heading + `…` More Panels Popover */}
            <div className="relative mt-6 flex items-center justify-between text-[12px] text-[var(--ink-muted)]">
              <span>{m.rightPanel.launcher.openHeading}</span>
              <div ref={moreMenuRef} className="relative">
                <button
                  type="button"
                  aria-expanded={moreMenuOpen}
                  aria-label={m.rightPanel.launcher.moreActions}
                  title={m.rightPanel.launcher.moreActions}
                  onClick={() => setMoreMenuOpen((prev) => !prev)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  <DotsThree size={16} weight="bold" aria-hidden="true" />
                </button>

                {moreMenuOpen && (
                  <div
                    role="menu"
                    className="fg-popover-menu absolute right-0 top-7 z-30 flex w-[176px] flex-col gap-0.5 p-1.5"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        morphOrOpenTab({ kind: 'subchat', title: m.rightPanel.tabs.sideChat });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                    >
                      <ChatCircleDots size={14} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />
                      <span>{m.rightPanel.tabs.sideChat}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        morphOrOpenTab({ kind: 'swarm', title: m.rightPanel.tabs.swarm });
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <UsersThree size={14} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />
                        <span>{m.rightPanel.tabs.swarm}</span>
                      </span>
                      {swarmSession?.status === 'active' && (
                        <span className="fg-dot-pulse" data-tone="emerald" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        morphOrOpenTab({ kind: 'inspector', title: m.rightPanel.tabs.inspector });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                    >
                      <Gauge size={14} weight="regular" className="text-[var(--ink-secondary)]" aria-hidden="true" />
                      <span>{m.rightPanel.tabs.inspector}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* 4 Borderless Soft-Tonal Tiles */}
            <div className="mt-2.5 grid grid-cols-4 gap-2.5">
              {launcherTiles.map((tile) => (
                <button
                  key={tile.kind}
                  type="button"
                  onClick={tile.action}
                  className="flex h-[84px] flex-col justify-between rounded-xl bg-[var(--surface-elevated)] p-3.5 text-left hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                >
                  <span>{tile.icon}</span>
                  <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
                    {tile.label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* Tab Body: Files (Codex Screenshots 2 & 3 — MD Preview + Right Tree)   */}
      {/* ===================================================================== */}
      {activeKind === 'files' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Files Sub-Header */}
          <div className="flex h-[40px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-3">
            {/* Pill Breadcrumb */}
            <div className="inline-flex min-w-0 max-w-[65%] items-center gap-1 overflow-hidden rounded-full bg-[var(--surface-field)] px-3 py-1 text-[12px]">
              <span className="shrink-0 text-[var(--ink-muted)]">
                {projectName || '/'}
              </span>
              {activeBreadcrumbParts.map((seg, idx) => (
                <span key={`${seg}-${idx}`} className="flex min-w-0 items-center gap-1">
                  <span aria-hidden="true" className="text-[var(--ink-muted)] opacity-55">
                    /
                  </span>
                  <span
                    className={
                      idx === activeBreadcrumbParts.length - 1
                        ? 'truncate font-medium text-[var(--ink-primary)]'
                        : 'truncate text-[var(--ink-muted)]'
                    }
                  >
                    {seg}
                  </span>
                </span>
              ))}
            </div>

            {/* Right Controls */}
            <div className="flex shrink-0 items-center gap-1">
              {activeFilePath && activeIsMarkdown && (
                <button
                  type="button"
                  onClick={() =>
                    setMarkdownSourceModeByPath((prev) => ({
                      ...prev,
                      [activeFilePath]: !prev[activeFilePath]
                    }))
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                >
                  {showMarkdownSource ? (
                    <>
                      <Eye size={12} weight="regular" aria-hidden="true" />
                      <span>{m.rightPanel.files.viewPreview}</span>
                    </>
                  ) : (
                    <>
                      <Code size={12} weight="regular" aria-hidden="true" />
                      <span>{m.rightPanel.files.viewSource}</span>
                    </>
                  )}
                </button>
              )}

              {activeFilePath && (!activeIsMarkdown || showMarkdownSource) && (
                <>
                  <button
                    type="button"
                    aria-pressed={softWrap}
                    aria-label={m.rightPanel.files.wrapLines}
                    title={m.rightPanel.files.wrapLines}
                    onClick={() => setSoftWrap((prev) => !prev)}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer ${
                      softWrap
                        ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                        : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <ArrowElbowDownLeft size={13} weight="bold" aria-hidden="true" />
                  </button>

                  {activeFileEntry?.data && !activeFileEntry.data.binary && (
                    <button
                      type="button"
                      aria-label={m.rightPanel.files.copyContent}
                      title={
                        copiedKey === `file:${activeFilePath}`
                          ? m.rightPanel.files.copiedContent
                          : m.rightPanel.files.copyContent
                      }
                      onClick={() =>
                        copyWithFeedback(
                          `file:${activeFilePath}`,
                          activeFileEntry.data?.content ?? ''
                        )
                      }
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                    >
                      {copiedKey === `file:${activeFilePath}` ? (
                        <Check size={13} weight="bold" className="text-[var(--tone-emerald)]" aria-hidden="true" />
                      ) : (
                        <Copy size={13} weight="regular" aria-hidden="true" />
                      )}
                    </button>
                  )}
                </>
              )}

              <button
                type="button"
                aria-label={m.rightPanel.refresh}
                title={m.rightPanel.refresh}
                disabled={treeLoading}
                onClick={() => {
                  if (activeFilePath) {
                    void loadFileIntoCache(activeFilePath, true);
                  }
                  void handleRefreshTree();
                }}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                <ArrowClockwise
                  size={13}
                  weight="regular"
                  className={treeLoading ? 'animate-spin' : ''}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                aria-pressed={filesTreeOpen}
                aria-label={m.rightPanel.files.toggleTree}
                title={m.rightPanel.files.toggleTree}
                onClick={() => setFilesTreeUserPref(!filesTreeOpen)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer ${
                  filesTreeOpen
                    ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <SidebarSimple size={14} weight="regular" className="-scale-x-100" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* 2-Pane Split: Main Viewer + Right Collapsible Tree */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Main Viewer */}
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
              {!activeFilePath ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                  <FileText size={24} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
                  <p className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                    {m.rightPanel.files.emptyOpenFileTitle}
                  </p>
                  <p className="max-w-[260px] text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    {m.rightPanel.files.emptyOpenFileHint}
                  </p>
                </div>
              ) : activeFileEntry?.loading ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-[var(--ink-muted)]">
                  <CircleNotch size={15} weight="bold" className="animate-spin text-[var(--accent-ink)]" aria-hidden="true" />
                  <span>{m.rightPanel.files.loading}</span>
                </div>
              ) : activeFileEntry?.error ? (
                <div className="flex flex-1 items-center justify-center px-5 text-center text-[12.5px] text-[var(--tone-rose)]">
                  {activeFileEntry.error}
                </div>
              ) : activeFileEntry?.data?.binary ? (
                <div className="flex flex-1 items-center justify-center px-5 text-center text-[12.5px] text-[var(--ink-muted)]">
                  {m.rightPanel.files.binaryFile}
                </div>
              ) : (
                <>
                  {activeFileEntry?.data?.truncated && (
                    <div className="shrink-0 bg-[var(--tone-amber-soft)] px-3.5 py-1.5 text-[11.5px] text-[var(--tone-amber)]">
                      {m.rightPanel.files.truncatedNotice}
                    </div>
                  )}

                  {activeIsMarkdown && !showMarkdownSource ? (
                    <div className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-6 py-5">
                      <div className="max-w-[700px]">
                        <MarkdownContent
                          text={activeFileEntry?.data?.content ?? ''}
                          onOpenCitation={onOpenCitation}
                          copyLabel={m.common.copy}
                          copiedLabel={m.common.copied}
                        />
                      </div>
                    </div>
                  ) : (
                    <div
                      ref={fileCodeScrollRef}
                      onScroll={(e) => {
                        const target = e.currentTarget;
                        if (!activeTab || activeTab.kind !== 'files') return;
                        if (fileScrollTimerRef.current !== null) {
                          window.clearTimeout(fileScrollTimerRef.current);
                        }
                        const approxLine = Math.max(1, Math.floor(target.scrollTop / 20.6) + 1);
                        const tabIdForSave = activeTab.id;
                        fileScrollTimerRef.current = window.setTimeout(() => {
                          fileScrollTimerRef.current = null;
                          onUpdateTab(tabIdForSave, { scrollLine: approxLine });
                        }, 400);
                      }}
                      className="fg-scroll-contain min-h-0 flex-1 overflow-auto bg-[var(--surface-code)] py-3 font-mono text-[12.5px] leading-[1.65]"
                    >
                      <div className={softWrap ? 'w-full px-3' : 'min-w-max px-3'}>
                        {activeFileHighlightedLines.map((tokens, idx) => (
                          <div key={idx} className="flex items-start">
                            <span className="min-w-[40px] shrink-0 select-none pr-4 text-right text-[11.5px] tabular-nums text-[var(--ink-muted)] opacity-60">
                              {idx + 1}
                            </span>
                            <span
                              className={
                                softWrap
                                  ? 'min-w-0 flex-1 whitespace-pre-wrap break-words'
                                  : 'whitespace-pre pr-4'
                              }
                            >
                              {tokens.length === 0
                                ? ' '
                                : tokens.map((tok, tIdx) => (
                                    <span key={tIdx} className={SYNTAX_TOKEN_CLASS[tok.type]}>
                                      {tok.text}
                                    </span>
                                  ))}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Right Collapsible 220px File Tree (Codex Screenshots 2 & 3) */}
            {filesTreeOpen && (
              <div className="flex w-[220px] shrink-0 flex-col overflow-hidden border-l border-[var(--edge-whisper)] bg-[var(--surface-workbench)]">
                <div className="shrink-0 px-2.5 py-2">
                  <div className="flex h-7 items-center gap-1.5 rounded-full bg-[var(--surface-field)] px-2.5">
                    <MagnifyingGlass size={12} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                    <input
                      type="text"
                      value={fileFilter}
                      onChange={(e) => setFileFilter(e.target.value)}
                      placeholder={m.rightPanel.files.filterPlaceholder}
                      aria-label={m.rightPanel.files.filterPlaceholder}
                      className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
                    />
                    {fileFilter && (
                      <button
                        type="button"
                        aria-label={m.rightPanel.clear}
                        onClick={() => setFileFilter('')}
                        className="inline-flex h-4 w-4 items-center justify-center text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        <X size={10} weight="bold" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 flex flex-col gap-3">
                  {/* Section 1: Changed Files */}
                  {gitDiff && gitDiff.files.length > 0 && (
                    <div>
                      <button
                        type="button"
                        aria-expanded={changedSectionOpen}
                        onClick={() => setChangedSectionOpen((prev) => !prev)}
                        className="flex w-full items-center gap-1 px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        {changedSectionOpen ? (
                          <CaretDown size={10} weight="bold" aria-hidden="true" />
                        ) : (
                          <CaretRight size={10} weight="bold" aria-hidden="true" />
                        )}
                        <span>{m.rightPanel.files.changedFilesSection}</span>
                        <span className="ml-auto font-mono text-[10.5px] tabular-nums">
                          {gitDiff.files.length}
                        </span>
                      </button>

                      {changedSectionOpen && (
                        <ul className="mt-0.5 flex flex-col gap-0.5" role="list">
                          {gitDiff.files.map((file) => {
                            const status = statusLetterMeta(file.status);
                            const isSelected = activeFilePath === file.path;
                            return (
                              <li key={file.path}>
                                <button
                                  type="button"
                                  title={file.path}
                                  onClick={() => handleOpenFileFromTree(file.path)}
                                  className={`flex h-7 w-full items-center justify-between gap-1.5 rounded-md px-2 text-left text-[12px] transition-colors cursor-pointer ${
                                    isSelected
                                      ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                                  }`}
                                >
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    {renderFileGlyph(pathBasename(file.path), 13)}
                                    <span className="truncate">{pathBasename(file.path)}</span>
                                  </span>
                                  <span className={`shrink-0 font-mono text-[10.5px] font-semibold ${status.colorClass}`}>
                                    {status.letter}
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}

                  {/* Section 2: All Files */}
                  <div>
                    <button
                      type="button"
                      aria-expanded={allFilesSectionOpen}
                      onClick={() => setAllFilesSectionOpen((prev) => !prev)}
                      className="flex w-full items-center gap-1 px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      {allFilesSectionOpen ? (
                        <CaretDown size={10} weight="bold" aria-hidden="true" />
                      ) : (
                        <CaretRight size={10} weight="bold" aria-hidden="true" />
                      )}
                      <span>{m.rightPanel.files.allFilesSection}</span>
                    </button>

                    {allFilesSectionOpen && (
                      <div className="mt-0.5">
                        {treeLoading && !fileTree ? (
                          <div className="flex items-center justify-center gap-1.5 py-6 text-[12px] text-[var(--ink-muted)]">
                            <CircleNotch size={13} weight="bold" className="animate-spin" aria-hidden="true" />
                            <span>{m.rightPanel.files.loading}</span>
                          </div>
                        ) : filteredTree.length === 0 ? (
                          <p className="px-2 py-4 text-center text-[11.5px] text-[var(--ink-muted)]">
                            {m.rightPanel.files.emptyTree}
                          </p>
                        ) : (
                          renderTreeNodes(filteredTree, 0)
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* Tab Body: Persistent Mounted PTY Terminal Panes (Codex Screenshot 4)  */}
      {/* ===================================================================== */}
      {terminalTabs.map((tab) => {
        const isCurrent = tab.id === activeTab?.id;
        return (
          <div
            key={tab.id}
            className={isCurrent ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}
          >
            <TerminalPane
              locale={locale}
              sessionId={tab.ptySessionId ?? `pty-${tab.id}`}
              cwd={workspaceRoot ?? '.'}
              active={isCurrent}
              isResizing={dragging}
              onRunFallbackCommand={onRunCommand}
            />
          </div>
        );
      })}

      {/* ===================================================================== */}
      {/* Tab Body: Persistent Mounted Native Browser Panes                     */}
      {/* ===================================================================== */}
      {browserTabs.map((tab) => {
        const isCurrent = tab.id === activeTab?.id;
        return (
          <div
            key={tab.id}
            className={isCurrent ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}
          >
            <BrowserPane
              locale={locale}
              tabId={tab.id}
              url={tab.url}
              active={isCurrent}
              occluded={Boolean(occluded || moreMenuOpen || drawerAnimating)}
              resizing={dragging}
              onUrlChange={(nextUrl, nextTitle) => {
                onUpdateTab(tab.id, {
                  url: nextUrl,
                  title: nextTitle ?? extractBrowserTabTitle(nextUrl)
                });
              }}
            />
          </div>
        );
      })}

      {/* ===================================================================== */}
      {/* Tab Body: Live Sandboxed Artifact Preview (HTML / SVG / Mermaid)      */}
      {/* ===================================================================== */}
      {activeKind === 'artifact' && activeTab && (
        <ArtifactPreviewPane
          locale={locale}
          title={activeTab.title || (zh ? '预览画布' : 'Artifact')}
          lang={activeTab.artifactLang ?? 'html'}
          code={activeTab.artifactCode ?? ''}
          onRequestTweak={(instruction) => {
            const langLabel = activeTab.artifactLang ?? 'html';
            const formatted = zh
              ? `请基于当前预览画布「${activeTab.title || langLabel}」（${langLabel.toUpperCase()}）进行修改：${instruction}`
              : `Please revise the current "${activeTab.title || langLabel}" (${langLabel.toUpperCase()}) artifact: ${instruction}`;
            if (onRequestArtifactTweak) {
              void Promise.resolve(onRequestArtifactTweak(formatted)).catch(() => undefined);
            } else {
              onInsertToMain(formatted);
            }
          }}
        />
      )}

      {/* ===================================================================== */}
      {/* Tab Body: Diff (Codex Screenshot 5 — Flat Line-Numbered Diff + Tree)  */}
      {/* ===================================================================== */}
      {activeKind === 'diff' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Diff Sub-Header */}
          <div className="flex h-[40px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-3">
            <div className="inline-flex min-w-0 items-center gap-2 rounded-full bg-[var(--surface-field)] px-3 py-1 text-[12px]">
              <span className="text-[var(--ink-muted)]">{m.rightPanel.diff.branchLabel}</span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] tabular-nums">
                <span className="text-[var(--tone-emerald)]">+{diffTotals.additions}</span>
                <span className="text-[var(--tone-rose)]">-{diffTotals.deletions}</span>
              </span>
              {gitDiff?.branch && (
                <span className="inline-flex items-center gap-1 font-mono text-[11.5px] text-[var(--ink-primary)]">
                  <GitBranch size={11} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
                  <span className="max-w-[120px] truncate">{gitDiff.branch}</span>
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label={m.rightPanel.refresh}
                title={m.rightPanel.refresh}
                disabled={diffLoading}
                onClick={() => void handleRefreshDiff()}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition-colors cursor-pointer"
              >
                <ArrowClockwise
                  size={13}
                  weight="regular"
                  className={diffLoading ? 'animate-spin' : ''}
                  aria-hidden="true"
                />
              </button>

              <button
                type="button"
                aria-pressed={diffTreeOpen}
                aria-label={m.rightPanel.diff.toggleFilesPane}
                title={m.rightPanel.diff.toggleFilesPane}
                onClick={() => setDiffTreeUserPref(!diffTreeOpen)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer ${
                  diffTreeOpen
                    ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <SidebarSimple size={14} weight="regular" className="-scale-x-100" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Flat Interactive Git Commit Bar (Zero Nested Cards) */}
          {gitDiff?.isGitRepo &&
            gitDiff.files.length > 0 &&
            (onCommitGitChanges || onGenerateCommitMessage) && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleCommitGitClick();
                }}
                data-testid="diff-git-commit-bar"
                className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3 py-2"
              >
                <input
                  type="text"
                  value={commitMessage}
                  disabled={committingGit}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  placeholder={zh ? '输入 Git 提交说明…' : 'Commit message…'}
                  aria-label={zh ? 'Git 提交说明' : 'Git commit message'}
                  className="h-7 min-w-[140px] flex-1 rounded-lg bg-[var(--surface-field)] px-2.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)] disabled:opacity-50"
                />
                {onGenerateCommitMessage && (
                  <button
                    type="button"
                    disabled={generatingCommitMsg || committingGit}
                    onClick={() => void handleGenerateCommitMessageClick()}
                    data-testid="diff-generate-commit-msg-btn"
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                  >
                    <Sparkle
                      size={12.5}
                      weight="regular"
                      className={generatingCommitMsg ? 'animate-pulse text-[var(--accent-ink)]' : ''}
                      aria-hidden="true"
                    />
                    <span>
                      {generatingCommitMsg
                        ? zh
                          ? '生成中…'
                          : 'Generating…'
                        : zh
                          ? 'AI 生成说明'
                          : 'AI Message'}
                    </span>
                  </button>
                )}
                {onCommitGitChanges && (
                  <button
                    type="submit"
                    disabled={!commitMessage.trim() || committingGit}
                    data-testid="diff-commit-btn"
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <span>
                      {committingGit ? (zh ? '提交中…' : 'Committing…') : zh ? '提交' : 'Commit'}
                    </span>
                  </button>
                )}
              </form>
            )}

          {gitFeedback && (
            <div
              role={gitFeedback.tone === 'err' ? 'alert' : 'status'}
              className={`flex shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-3 py-1.5 text-[11.5px] ${
                gitFeedback.tone === 'err'
                  ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
                  : 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
              }`}
            >
              <span className="truncate">{gitFeedback.text}</span>
              <button
                type="button"
                aria-label={m.common.close}
                onClick={() => setGitFeedback(null)}
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-75 hover:opacity-100 cursor-pointer"
              >
                <X size={10} weight="bold" aria-hidden="true" />
              </button>
            </div>
          )}

          {diffLoading && !gitDiff ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-[var(--ink-muted)]">
              <CircleNotch size={15} weight="bold" className="animate-spin text-[var(--accent-ink)]" aria-hidden="true" />
              <span>{m.rightPanel.files.loading}</span>
            </div>
          ) : gitDiff && !gitDiff.isGitRepo ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <GitBranch size={22} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
              <p className="text-[13px] text-[var(--ink-secondary)]">{m.rightPanel.diff.notGitRepo}</p>
            </div>
          ) : !gitDiff || gitDiff.files.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <CheckCircle size={22} weight="regular" className="text-[var(--tone-emerald)]" aria-hidden="true" />
              <p className="text-[13px] text-[var(--ink-secondary)]">{m.rightPanel.diff.cleanTree}</p>
              <button
                type="button"
                onClick={() => void handleRefreshDiff()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
              >
                <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                <span>{m.rightPanel.refresh}</span>
              </button>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* Flat Full-Bleed Line-Numbered Diff Stream (Zero Nested Cards!) */}
              <div className="fg-scroll-contain min-w-0 flex-1 overflow-y-auto divide-y divide-[var(--edge-whisper)]">
                {gitDiff.files.map((file) => {
                  const { dir, base } = splitRelativePath(file.path);
                  const fileLang = detectSyntaxLanguage(file.path);
                  const diffRows = parseUnifiedDiffDisplay(file.diff || '');
                  const status = statusLetterMeta(file.status);
                  const isLargeDiff = diffRows.length > 250;
                  const isDiffExpanded = !isLargeDiff || Boolean(expandedLargeDiffs[file.path]);

                  return (
                    <div
                      key={file.path}
                      ref={(el) => {
                        diffSectionRefs.current[file.path] = el;
                      }}
                      className="fg-diff-file-section flex flex-col"
                    >
                      {/* Flat File Header Strip */}
                      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-workbench)] px-3.5 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className={`shrink-0 font-mono text-[11px] font-semibold ${status.colorClass}`}>
                            {status.letter}
                          </span>
                          <span className="min-w-0 truncate font-mono text-[12px]">
                            <span className="font-medium text-[var(--ink-primary)]">{base}</span>
                            {dir && (
                              <span className="ml-1.5 text-[11px] text-[var(--ink-muted)]">{dir}</span>
                            )}
                          </span>
                        </div>
                        <div className="inline-flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                          {isLargeDiff && isDiffExpanded && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedLargeDiffs((prev) => ({ ...prev, [file.path]: false }))
                              }
                              className="rounded px-1.5 py-0.5 font-sans text-[11px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                            >
                              {m.rightPanel.diff.collapsePatch}
                            </button>
                          )}
                          {onDiscardGitFile &&
                            (confirmDiscardPath === file.path ? (
                              <span className="inline-flex items-center gap-1 font-sans">
                                <button
                                  type="button"
                                  disabled={discardingPath === file.path}
                                  onClick={() => void handleDiscardFileConfirm(file.path)}
                                  className="rounded bg-[var(--tone-rose-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-45 cursor-pointer"
                                >
                                  {zh ? '确认撤销?' : 'Discard?'}
                                </button>
                                <button
                                  type="button"
                                  disabled={discardingPath === file.path}
                                  aria-label={m.common.cancel}
                                  onClick={() => setConfirmDiscardPath(null)}
                                  className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                                >
                                  <X size={10} weight="bold" aria-hidden="true" />
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDiscardPath(file.path)}
                                className="rounded px-1.5 py-0.5 font-sans text-[11px] text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
                              >
                                {zh ? '撤销更改' : 'Discard'}
                              </button>
                            ))}
                          <span className="inline-flex items-center gap-1.5">
                            {file.additions > 0 && (
                              <span className="text-[var(--tone-emerald)]">+{file.additions}</span>
                            )}
                            {file.deletions > 0 && (
                              <span className="text-[var(--tone-rose)]">-{file.deletions}</span>
                            )}
                          </span>
                        </div>
                      </div>

                      {/* Full-Bleed Line-Numbered Syntax-Highlighted Unified Diff (default-collapsed >250 lines) */}
                      {!isDiffExpanded ? (
                        <div className="flex items-center justify-between gap-3 bg-[var(--surface-code)] px-4 py-3 text-[12px]">
                          <span className="text-[var(--ink-muted)] tabular-nums">
                            {m.rightPanel.diff.expandFullPatch(diffRows.length)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedLargeDiffs((prev) => ({ ...prev, [file.path]: true }))
                            }
                            className="rounded-md bg-[var(--surface-field)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                          >
                            {m.rightPanel.diff.expandFullPatch(diffRows.length)}
                          </button>
                        </div>
                      ) : (
                        <div className="overflow-x-auto bg-[var(--surface-code)] py-1.5 font-mono text-[12px] leading-[1.6]">
                          <div className="min-w-max">
                            {diffRows.map((row, idx) => {
                              if (row.kind === 'hunk') {
                                return (
                                  <div
                                    key={idx}
                                    className="my-0.5 bg-[var(--surface-field)] px-3 py-1 text-[11px] text-[var(--ink-muted)]"
                                  >
                                    {row.text}
                                  </div>
                                );
                              }
                              const rowBg =
                                row.kind === 'add'
                                  ? 'bg-[var(--tone-emerald-soft)]'
                                  : row.kind === 'del'
                                    ? 'bg-[var(--tone-rose-soft)]'
                                    : '';
                              const gutterSign =
                                row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ';
                              const gutterColor =
                                row.kind === 'add'
                                  ? 'text-[var(--tone-emerald)]'
                                  : row.kind === 'del'
                                    ? 'text-[var(--tone-rose)]'
                                    : 'text-[var(--ink-muted)] opacity-45';
                              const displayLineNo = row.newLine ?? row.oldLine;
                              const rowKey = `${file.path}::${idx}`;
                              const isCommentingRow = commentTarget?.key === rowKey;
                              const rowComments = reviewComments.filter(
                                (item) =>
                                  item.filePath === file.path &&
                                  item.lineNumber === displayLineNo &&
                                  item.lineKind === row.kind
                              );
                              return (
                                <div key={idx} className="flex flex-col">
                                  <div className={`group/diffline flex items-center px-2 ${rowBg}`}>
                                    <button
                                      type="button"
                                      aria-label={zh ? '添加行内批注' : 'Add inline review comment'}
                                      title={zh ? '添加行内批注' : 'Add inline review comment'}
                                      onClick={() => {
                                        if (isCommentingRow) {
                                          setCommentTarget(null);
                                          setCommentDraft('');
                                        } else {
                                          setCommentTarget({
                                            key: rowKey,
                                            filePath: file.path,
                                            lineNumber: displayLineNo,
                                            lineKind: row.kind,
                                            lineText: row.body
                                          });
                                          setCommentDraft('');
                                        }
                                      }}
                                      className={`mr-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-[var(--accent)] text-[var(--accent-contrast)] transition-opacity cursor-pointer ${
                                        isCommentingRow
                                          ? 'opacity-100'
                                          : 'opacity-0 group-hover/diffline:opacity-100 focus-visible:opacity-100'
                                      }`}
                                    >
                                      <Plus size={10} weight="bold" aria-hidden="true" />
                                    </button>
                                    <span
                                      aria-hidden="true"
                                      className="inline-block w-8 shrink-0 select-none pr-2 text-right text-[11px] tabular-nums text-[var(--ink-muted)] opacity-55"
                                    >
                                      {displayLineNo ?? ''}
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className={`inline-block w-4 shrink-0 select-none text-center ${gutterColor}`}
                                    >
                                      {gutterSign}
                                    </span>
                                    <span className="whitespace-pre pr-4">
                                      {renderSyntaxTokens(row.body, fileLang)}
                                    </span>
                                  </div>

                                  {rowComments.map((rc) => (
                                    <div
                                      key={rc.id}
                                      className="flex items-center justify-between gap-2 bg-[var(--accent-soft)] px-3 py-1.5 font-sans text-[12px] text-[var(--ink-primary)]"
                                    >
                                      <span className="min-w-0 flex-1 truncate">
                                        <span className="mr-1.5 font-mono text-[11px] text-[var(--accent-ink)]">
                                          L{rc.lineNumber ?? '?'}
                                        </span>
                                        {rc.comment}
                                      </span>
                                      <button
                                        type="button"
                                        aria-label={m.common.delete}
                                        onClick={() =>
                                          setReviewComments((prev) =>
                                            prev.filter((item) => item.id !== rc.id)
                                          )
                                        }
                                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                                      >
                                        <X size={10} weight="bold" aria-hidden="true" />
                                      </button>
                                    </div>
                                  ))}

                                  {isCommentingRow && (
                                    <div className="flex items-center gap-2 border-y border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3 py-2 font-sans">
                                      <input
                                        type="text"
                                        autoFocus
                                        value={commentDraft}
                                        onChange={(e) => setCommentDraft(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                            e.preventDefault();
                                            handleSaveInlineComment();
                                          } else if (e.key === 'Escape') {
                                            e.preventDefault();
                                            setCommentTarget(null);
                                            setCommentDraft('');
                                          }
                                        }}
                                        placeholder={
                                          zh
                                            ? `对第 ${displayLineNo ?? '?'} 行添加批注…`
                                            : `Comment on line ${displayLineNo ?? '?'}…`
                                        }
                                        className="h-7 min-w-0 flex-1 rounded-lg bg-[var(--surface-field)] px-2.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)]"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setCommentTarget(null);
                                          setCommentDraft('');
                                        }}
                                        className="rounded-md px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                                      >
                                        {m.common.cancel}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={!commentDraft.trim()}
                                        onClick={handleSaveInlineComment}
                                        className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 cursor-pointer"
                                      >
                                        {zh ? '添加' : 'Add'}
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Right Collapsible 220px Changed Files List */}
              {diffTreeOpen && (
                <div className="flex w-[220px] shrink-0 flex-col overflow-hidden border-l border-[var(--edge-whisper)] bg-[var(--surface-workbench)]">
                  <div className="flex shrink-0 items-center justify-between px-3 py-2 text-[11px] font-medium text-[var(--ink-muted)]">
                    <span>{m.rightPanel.diff.changedFilesTitle}</span>
                    <span className="font-mono text-[10.5px] tabular-nums">{gitDiff.files.length}</span>
                  </div>
                  <ul className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 flex flex-col gap-0.5" role="list">
                    {gitDiff.files.map((file) => {
                      const status = statusLetterMeta(file.status);
                      const isActive = activeDiffJumpPath === file.path;
                      return (
                        <li key={file.path}>
                          <button
                            type="button"
                            title={file.path}
                            onClick={() => {
                              setActiveDiffJumpPath(file.path);
                              diffSectionRefs.current[file.path]?.scrollIntoView({
                                behavior: 'smooth',
                                block: 'start'
                              });
                            }}
                            className={`flex h-7 w-full items-center justify-between gap-1.5 rounded-md px-2 text-left text-[12px] transition-colors cursor-pointer ${
                              isActive
                                ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                                : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              {renderFileGlyph(pathBasename(file.path), 13)}
                              <span className="truncate">{pathBasename(file.path)}</span>
                            </span>
                            <span className={`shrink-0 font-mono text-[10.5px] font-semibold ${status.colorClass}`}>
                              {status.letter}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Sticky Bottom Batch Review Comments Bar */}
          {reviewComments.length > 0 && (
            <div
              data-testid="diff-review-batch-bar"
              className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3.5 py-2"
            >
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {zh
                  ? `已收集 ${reviewComments.length} 条行内审阅批注`
                  : `${reviewComments.length} inline review comment${reviewComments.length === 1 ? '' : 's'} ready`}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReviewComments([])}
                  className="rounded-md px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  {zh ? '清空' : 'Clear'}
                </button>
                <button
                  type="button"
                  onClick={handleSendAllCommentsToAgent}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                >
                  <ArrowBendUpLeft size={13} weight="regular" aria-hidden="true" />
                  <span>
                    {zh
                      ? `发送 ${reviewComments.length} 条批注给 Agent`
                      : `Send ${reviewComments.length} Comment${reviewComments.length === 1 ? '' : 's'} to Agent`}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* Tab Body: Sub-Chat (`子对话`, ZERO permanent top tip bar!)             */}
      {/* ===================================================================== */}
      {activeKind === 'subchat' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="fg-scroll-contain min-h-0 flex-1 overflow-y-auto px-4 py-4">
            {sideChatMessages.length === 0 && !sideChatBusy ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
                <ChatCircleDots size={22} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
                <p className="max-w-[280px] text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
                  {m.rightPanel.sideChat.emptyHint}
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {sideChatMessages.map((msg) => {
                  if (msg.role === 'user') {
                    return (
                      <div key={msg.id} className="flex justify-end">
                        <div className="max-w-[88%] rounded-xl rounded-br-sm bg-[var(--surface-user)] px-3 py-2 text-[13px] leading-relaxed text-[var(--ink-primary)]">
                          {hasRichMarkdownOrMath(msg.text) ? (
                            <MarkdownContent
                              compact
                              text={msg.text}
                              onOpenCitation={onOpenCitation}
                              copyLabel={m.common.copy}
                              copiedLabel={m.common.copied}
                            />
                          ) : (
                            <span className="whitespace-pre-wrap break-words">{msg.text}</span>
                          )}
                        </div>
                      </div>
                    );
                  }
                  const thinkingOpen = Boolean(openSideThinking[msg.id]);
                  return (
                    <article key={msg.id} className="flex flex-col gap-1.5">
                      {msg.thinking && (
                        <div
                          className={
                            thinkingOpen ? 'rounded-lg bg-[var(--surface-field)] px-2.5 py-1.5' : ''
                          }
                        >
                          <button
                            type="button"
                            aria-expanded={thinkingOpen}
                            onClick={() =>
                              setOpenSideThinking((prev) => ({
                                ...prev,
                                [msg.id]: !prev[msg.id]
                              }))
                            }
                            className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink-secondary)] cursor-pointer"
                          >
                            {thinkingOpen ? (
                              <CaretDown size={10} weight="bold" aria-hidden="true" />
                            ) : (
                              <CaretRight size={10} weight="bold" aria-hidden="true" />
                            )}
                            <span>{m.chat.thinkingSummary(msg.thinking.length)}</span>
                          </button>
                          {thinkingOpen && (
                            <pre className="mt-1 max-h-[160px] overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                              {msg.thinking}
                            </pre>
                          )}
                        </div>
                      )}

                      <div className="text-[13px]">
                        <MarkdownContent
                          text={msg.text}
                          onOpenCitation={onOpenCitation}
                          copyLabel={m.common.copy}
                          copiedLabel={m.common.copied}
                        />
                      </div>

                      <div className="mt-1 flex items-center justify-end">
                        <button
                          type="button"
                          onClick={() => onInsertToMain(msg.text)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-selection)] transition-colors cursor-pointer"
                        >
                          <ArrowBendUpLeft size={13} weight="regular" aria-hidden="true" />
                          <span>{m.rightPanel.sideChat.insertToMain}</span>
                        </button>
                      </div>
                    </article>
                  );
                })}

                {sideChatBusy && (
                  <div className="flex items-center gap-2 text-[12.5px] text-[var(--ink-secondary)]">
                    <span className="fg-dot-pulse" aria-hidden="true" />
                    <span>{m.rightPanel.sideChat.thinking}</span>
                  </div>
                )}

                {sideError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2 text-[12px] text-[var(--tone-rose)]"
                  >
                    <WarningCircle size={14} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{sideError}</span>
                  </div>
                )}

                <div ref={sideEndRef} />
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitSideChat();
            }}
            className="flex shrink-0 items-end gap-2 border-t border-[var(--edge-whisper)] bg-[var(--surface-elevated)] px-3.5 py-2.5"
          >
            <textarea
              rows={2}
              value={sideInput}
              disabled={sideChatBusy}
              onChange={(e) => setSideInput(e.target.value)}
              onCompositionStart={() => {
                sideComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                sideComposingRef.current = false;
              }}
              onKeyDown={handleSideKeyDown}
              placeholder={m.rightPanel.sideChat.placeholder}
              aria-label={m.rightPanel.sideChat.placeholder}
              className="max-h-[110px] min-h-[38px] flex-1 resize-none bg-transparent text-[13px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!sideInput.trim() || sideChatBusy}
              aria-label={m.rightPanel.sideChat.send}
              title={m.rightPanel.sideChat.send}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ArrowUp size={14} weight="bold" aria-hidden="true" />
            </button>
          </form>
        </div>
      )}

      {/* ===================================================================== */}
      {/* Tab Body: Swarm Cockpit                                               */}
      {/* ===================================================================== */}
      {activeKind === 'swarm' && (
        <SwarmCockpit
          locale={locale}
          swarmSession={swarmSession}
          workerMessagesByAgent={swarmWorkerMessagesByAgent ?? {}}
          onRefreshSwarm={onRefreshSwarm ?? (() => undefined)}
          onStopSwarm={onStopSwarm ?? (() => undefined)}
          onLoadWorkerMessages={onLoadSwarmWorkerMessages ?? (async () => [])}
          onOpenCitation={onOpenCitation}
        />
      )}

      {/* ===================================================================== */}
      {/* Tab Body: Embedded Inspector                                          */}
      {/* ===================================================================== */}
      {activeKind === 'inspector' && (
        <HarnessInspectorDrawer
          embedded
          locale={locale}
          turns={turns}
          selectedTurnId={selectedTurnId}
          compactions={compactions}
          activeModel={activeModel}
          onSelectTurn={onSelectTurn}
          onClose={onClose}
        />
      )}
      </aside>
    </>
  );
}
