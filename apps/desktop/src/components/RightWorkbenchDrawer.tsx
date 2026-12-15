import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import {
  ArrowBendUpLeft,
  ArrowClockwise,
  ArrowElbowDownLeft,
  ArrowSquareOut,
  ArrowUp,
  Browser,
  CaretDown,
  CaretRight,
  ChatCircleDots,
  Check,
  CheckCircle,
  CircleNotch,
  Copy,
  FileCode,
  FileText,
  FolderSimple,
  GitBranch,
  MagnifyingGlass,
  Trash,
  WarningCircle,
  X
} from '@phosphor-icons/react';
import type {
  ModelProfile,
  SwarmSessionSnapshot,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitFileStatus,
  WorkspaceReadFileRpcResult,
  WorkspaceRunCommandRpcResult,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import type {
  ChatTurnMessage,
  InspectorCompactionRecord,
  InspectorTurnTelemetry
} from '../state/demo-data';
import {
  SYNTAX_TOKEN_CLASS,
  detectSyntaxLanguage,
  formatSyntaxLanguageLabel,
  tokenizeCodeLines,
  tokenizeSingleLine,
  type SyntaxLanguage
} from '../utils/syntax-highlight';
import { HarnessInspectorDrawer } from './HarnessInspectorDrawer';
import { MarkdownContent, hasRichMarkdownOrMath } from './MarkdownContent';
import { SwarmCockpit } from './SwarmCockpit';

export type RightWorkbenchTabId =
  | 'swarm'
  | 'diff'
  | 'files'
  | 'terminal'
  | 'side-chat'
  | 'preview'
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
  workspaceRoot?: string;
  activeTab: RightWorkbenchTabId;
  onSelectTab: (tab: RightWorkbenchTabId) => void;
  width: number;
  sidebarOpen: boolean;
  onWidthChange: (nextWidth: number) => void;
  onResizingChange?: (resizing: boolean) => void;
  onClose: () => void;

  // Tab 0 (contextual): Swarm Cockpit
  swarmSession?: SwarmSessionSnapshot;
  swarmWorkerMessagesByAgent?: Record<string, ChatTurnMessage[]>;
  onRefreshSwarm?: () => void | Promise<void>;
  onStopSwarm?: () => void | Promise<void>;
  onLoadSwarmWorkerMessages?: (
    workerAgentId: string,
    projectId?: string
  ) => Promise<ChatTurnMessage[]>;

  // Tab 1: Diff
  gitDiff?: WorkspaceGitDiffRpcResult;
  onRefreshDiff: () => void | Promise<void>;

  // Tab 2: Files
  fileTree?: WorkspaceTreeEntry[];
  onLoadFileTree: (subPath?: string) => void | Promise<void>;
  onReadFile: (path: string) => Promise<WorkspaceReadFileRpcResult>;

  // Tab 3: Terminal
  onRunCommand: (command: string) => Promise<WorkspaceRunCommandRpcResult>;

  // Tab 4: Side Chat
  sideChatMessages: readonly RightWorkbenchSideChatTurn[];
  sideChatBusy: boolean;
  onSendSideChat: (prompt: string) => Promise<void>;
  onClearSideChat: () => void;
  onInsertToMain: (text: string) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;

  // Tab 5: Preview (external URL driven by ui.open_url / store)
  externalPreviewUrl?: string;
  onPreviewUrlChange?: (url: string | null) => void;

  // Tab 6: Inspector
  turns: InspectorTurnTelemetry[];
  selectedTurnId?: string;
  compactions: InspectorCompactionRecord[];
  activeModel?: ModelProfile;
  onSelectTurn: (turnId: string) => void;
}

interface TerminalEntry {
  id: string;
  command: string;
  result?: WorkspaceRunCommandRpcResult;
  error?: string;
  running?: boolean;
}

interface OpenFileTabState {
  path: string;
  data?: WorkspaceReadFileRpcResult;
  loading?: boolean;
  error?: string;
}

type DiffDisplayRow =
  | { kind: 'hunk'; text: string }
  | { kind: 'add'; body: string }
  | { kind: 'del'; body: string }
  | { kind: 'context'; body: string };

const DEFAULT_PANEL_WIDTH = 440;
const MIN_PANEL_WIDTH = 340;
const MAX_PANEL_WIDTH = 720;
const MIN_CANVAS_WIDTH = 420;
const SIDEBAR_WIDTH = 256;
const MAX_OPEN_FILE_TABS = 8;

const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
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
  'json',
  'toml',
  'yaml',
  'yml',
  'css',
  'scss',
  'html',
  'xml',
  'sql',
  'vue',
  'svelte'
]);

function shortenHomePath(rawPath: string): string {
  return rawPath.replace(/^\/(?:Users|home)\/[^/]+/, '~');
}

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

function isCodeFileName(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot < 0) {
    return false;
  }
  return CODE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes)) {
    return '';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) {
    return `${Math.max(1, Math.round(durationMs))}ms`;
  }
  const sec = durationMs / 1000;
  return sec >= 10 ? `${Math.round(sec)}s` : `${sec.toFixed(1)}s`;
}

function parseUnifiedDiffDisplay(diffText: string): DiffDisplayRow[] {
  const rows: DiffDisplayRow[] = [];
  const rawLines = diffText.split('\n');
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
      rows.push({ kind: 'hunk', text: line });
    } else if (line.startsWith('+')) {
      rows.push({ kind: 'add', body: line.slice(1) });
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', body: line.slice(1) });
    } else if (line.startsWith(' ')) {
      rows.push({ kind: 'context', body: line.slice(1) });
    } else if (line.length > 0) {
      rows.push({ kind: 'context', body: line });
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

function statusPillMeta(status: WorkspaceGitFileStatus): {
  letter: string;
  className: string;
} {
  switch (status) {
    case 'modified':
      return {
        letter: 'M',
        className: 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
      };
    case 'added':
      return {
        letter: 'A',
        className: 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
      };
    case 'deleted':
      return {
        letter: 'D',
        className: 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
      };
    case 'renamed':
      return {
        letter: 'R',
        className: 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
      };
    case 'untracked':
    default:
      return {
        letter: '?',
        className: 'bg-[var(--surface-field)] text-[var(--ink-muted)]'
      };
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

function normalizePreviewUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let candidate = trimmed;
  if (/^\d{2,5}(\/.*)?$/.test(candidate)) {
    candidate = `http://localhost:${candidate}`;
  } else if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/.*)?$/i.test(candidate)) {
    candidate = `http://${candidate}`;
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

async function openExternalSafeUrl(url: string): Promise<void> {
  if (typeof window === 'undefined') {
    return;
  }
  const inTauri = '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
  if (inTauri) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_external_url', { url });
      return;
    } catch {
      // Fallback to window.open if invoke fails
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function RightWorkbenchDrawer({
  locale,
  agentId,
  isProjectAgent,
  workspaceRoot,
  activeTab,
  onSelectTab,
  width,
  sidebarOpen,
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
  externalPreviewUrl,
  onPreviewUrlChange,
  turns,
  selectedTurnId,
  compactions,
  activeModel,
  onSelectTurn
}: RightWorkbenchDrawerProps) {
  const m = getMessages(locale);

  // Resize drag state
  const [dragging, setDragging] = useState(false);

  // Diff tab state
  const [diffLoading, setDiffLoading] = useState(false);
  const [expandedDiffByPath, setExpandedDiffByPath] = useState<Record<string, boolean>>({});
  const diffAutoLoadedAgentRef = useRef<string | null>(null);

  // Files tab state (open-file tabs persisted per agent, up to 8 tabs)
  const [treeLoading, setTreeLoading] = useState(false);
  const [fileFilter, setFileFilter] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [openFilesByAgent, setOpenFilesByAgent] = useState<Record<string, OpenFileTabState[]>>({});
  const [activeFilePathByAgent, setActiveFilePathByAgent] = useState<Record<string, string | null>>({});
  const [softWrap, setSoftWrap] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const treeAutoLoadedAgentRef = useRef<string | null>(null);

  // Terminal tab state (keyed by agentId so switching agents preserves scrollback)
  const [terminalByAgent, setTerminalByAgent] = useState<Record<string, TerminalEntry[]>>({});
  const [commandInput, setCommandInput] = useState('');
  const [commandRunning, setCommandRunning] = useState(false);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [cmdHistoryIndex, setCmdHistoryIndex] = useState<number>(-1);
  const terminalEndRef = useRef<HTMLDivElement | null>(null);
  const terminalComposingRef = useRef(false);

  // Side Chat tab state
  const [sideInput, setSideInput] = useState('');
  const [sideError, setSideError] = useState<string | null>(null);
  const [openSideThinking, setOpenSideThinking] = useState<Record<string, boolean>>({});
  const sideEndRef = useRef<HTMLDivElement | null>(null);
  const sideComposingRef = useRef(false);

  // Preview tab state (synced with store previewUrlByAgent / ui.open_url)
  const [previewInput, setPreviewInput] = useState(() => externalPreviewUrl ?? '');
  const [previewUrl, setPreviewUrl] = useState<string | null>(() => externalPreviewUrl ?? null);
  const [previewReloadKey, setPreviewReloadKey] = useState(0);

  const openFiles = openFilesByAgent[agentId] ?? [];
  const activeFilePath = activeFilePathByAgent[agentId] ?? null;
  const activeOpenFile = activeFilePath
    ? openFiles.find((item) => item.path === activeFilePath) ?? null
    : null;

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

  // Reset per-agent transient state when switching agent
  useEffect(() => {
    setExpandedDiffByPath({});
    setSideError(null);
    diffAutoLoadedAgentRef.current = null;
    treeAutoLoadedAgentRef.current = null;
    setPreviewInput(externalPreviewUrl ?? '');
    setPreviewUrl(externalPreviewUrl ?? null);
  }, [agentId]);

  // Sync preview URL when ui.open_url / store updates previewUrlByAgent for this agent
  useEffect(() => {
    if (!externalPreviewUrl) {
      return;
    }
    const normalized = normalizePreviewUrl(externalPreviewUrl) ?? externalPreviewUrl;
    setPreviewInput(normalized);
    setPreviewUrl(normalized);
    setPreviewReloadKey((prev) => prev + 1);
  }, [externalPreviewUrl]);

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

  // Lazy load Diff when opening Diff tab
  useEffect(() => {
    if (
      activeTab === 'diff' &&
      isProjectAgent &&
      gitDiff === undefined &&
      diffAutoLoadedAgentRef.current !== agentId
    ) {
      diffAutoLoadedAgentRef.current = agentId;
      void handleRefreshDiff();
    }
  }, [activeTab, isProjectAgent, gitDiff, agentId, handleRefreshDiff]);

  // Lazy load File Tree when opening Files tab
  useEffect(() => {
    if (
      activeTab === 'files' &&
      isProjectAgent &&
      fileTree === undefined &&
      treeAutoLoadedAgentRef.current !== agentId
    ) {
      treeAutoLoadedAgentRef.current = agentId;
      void handleRefreshTree();
    }
  }, [activeTab, isProjectAgent, fileTree, agentId, handleRefreshTree]);

  // Auto-expand first diff file when <= 3 changed files
  useEffect(() => {
    const files = gitDiff?.files ?? [];
    if (files.length > 0 && files.length <= 3) {
      const firstPath = files[0]?.path;
      if (firstPath) {
        setExpandedDiffByPath((prev) =>
          Object.keys(prev).length === 0 ? { [firstPath]: true } : prev
        );
      }
    }
  }, [gitDiff]);

  // Auto-scroll Side Chat & Terminal on new items
  const terminalEntries = terminalByAgent[agentId] ?? [];

  useEffect(() => {
    if (activeTab === 'terminal') {
      terminalEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeTab, terminalEntries.length]);

  useEffect(() => {
    if (activeTab === 'side-chat') {
      sideEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeTab, sideChatMessages.length, sideChatBusy]);

  // Drag resize pointer handlers
  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    setDragging(true);
    onResizingChange?.(true);

    const handleMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX;
      onWidthChange(clampPanelWidth(startWidth + delta));
    };

    const handleEnd = () => {
      setDragging(false);
      onResizingChange?.(false);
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

  // Files tab actions (multi-tab open cache)
  const handleOpenFile = async (relPath: string, forceReload = false) => {
    const existing = openFiles.find((item) => item.path === relPath);
    setActiveFilePathByAgent((prev) => ({
      ...prev,
      [agentId]: relPath
    }));

    if (existing?.data && !forceReload) {
      return;
    }

    setOpenFilesByAgent((prev) => {
      const list = prev[agentId] ?? [];
      const hasEntry = list.some((item) => item.path === relPath);
      const updated: OpenFileTabState[] = hasEntry
        ? list.map((item) =>
            item.path === relPath ? { ...item, loading: true, error: undefined } : item
          )
        : [...list, { path: relPath, loading: true }].slice(-MAX_OPEN_FILE_TABS);
      return { ...prev, [agentId]: updated };
    });

    try {
      const res = await onReadFile(relPath);
      setOpenFilesByAgent((prev) => ({
        ...prev,
        [agentId]: (prev[agentId] ?? []).map((item) =>
          item.path === relPath ? { path: relPath, data: res, loading: false } : item
        )
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setOpenFilesByAgent((prev) => ({
        ...prev,
        [agentId]: (prev[agentId] ?? []).map((item) =>
          item.path === relPath ? { ...item, loading: false, error: message } : item
        )
      }));
    }
  };

  const handleCloseFileTab = (relPath: string) => {
    const remaining = openFiles.filter((item) => item.path !== relPath);
    setOpenFilesByAgent((prev) => ({
      ...prev,
      [agentId]: remaining
    }));
    if (activeFilePath === relPath) {
      const closedIdx = openFiles.findIndex((item) => item.path === relPath);
      const nextFallback =
        remaining[closedIdx] ?? remaining[closedIdx - 1] ?? null;
      setActiveFilePathByAgent((prev) => ({
        ...prev,
        [agentId]: nextFallback ? nextFallback.path : null
      }));
    }
  };

  const handleBreadcrumbDirClick = (dirPath: string) => {
    setActiveFilePathByAgent((prev) => ({
      ...prev,
      [agentId]: null
    }));
    setFileFilter(`${dirPath}/`);
    setExpandedDirs((prev) => ({
      ...prev,
      [dirPath]: true
    }));
  };

  // Terminal tab actions
  const handleTerminalSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const cmd = commandInput.trim();
    if (!cmd || commandRunning) {
      return;
    }
    const entryId = `term-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setCommandInput('');
    setCmdHistory((prev) => [cmd, ...prev.filter((item) => item !== cmd)].slice(0, 50));
    setCmdHistoryIndex(-1);
    setCommandRunning(true);
    setTerminalByAgent((prev) => ({
      ...prev,
      [agentId]: [...(prev[agentId] ?? []), { id: entryId, command: cmd, running: true }]
    }));

    try {
      const res = await onRunCommand(cmd);
      setTerminalByAgent((prev) => ({
        ...prev,
        [agentId]: (prev[agentId] ?? []).map((item) =>
          item.id === entryId ? { ...item, running: false, result: res } : item
        )
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setTerminalByAgent((prev) => ({
        ...prev,
        [agentId]: (prev[agentId] ?? []).map((item) =>
          item.id === entryId ? { ...item, running: false, error: message } : item
        )
      }));
    } finally {
      setCommandRunning(false);
    }
  };

  const handleTerminalKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (terminalComposingRef.current || native.isComposing || native.keyCode === 229) {
      return;
    }
    if (event.key === 'ArrowUp') {
      if (cmdHistory.length === 0) {
        return;
      }
      event.preventDefault();
      const nextIdx = Math.min(cmdHistory.length - 1, cmdHistoryIndex + 1);
      setCmdHistoryIndex(nextIdx);
      setCommandInput(cmdHistory[nextIdx] ?? '');
    } else if (event.key === 'ArrowDown') {
      if (cmdHistoryIndex < 0) {
        return;
      }
      event.preventDefault();
      const nextIdx = cmdHistoryIndex - 1;
      setCmdHistoryIndex(nextIdx);
      setCommandInput(nextIdx >= 0 ? (cmdHistory[nextIdx] ?? '') : '');
    }
  };

  // Side Chat actions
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

  // Preview actions
  const handlePreviewNavigate = (rawUrl: string) => {
    const normalized = normalizePreviewUrl(rawUrl);
    if (!normalized) {
      setPreviewUrl(null);
      onPreviewUrlChange?.(null);
      return;
    }
    setPreviewInput(normalized);
    setPreviewUrl(normalized);
    setPreviewReloadKey((prev) => prev + 1);
    onPreviewUrlChange?.(normalized);
  };

  // Filtered file tree memo
  const filteredTree = useMemo(
    () => filterTreeEntries(fileTree ?? [], fileFilter.trim().toLowerCase()),
    [fileTree, fileFilter]
  );

  // Active opened file syntax highlight memo
  const activeFileLang = useMemo<SyntaxLanguage>(
    () => detectSyntaxLanguage(activeFilePath ?? undefined),
    [activeFilePath]
  );

  const activeFileHighlightedLines = useMemo(() => {
    if (!activeOpenFile?.data || activeOpenFile.data.binary) {
      return [];
    }
    return tokenizeCodeLines(activeOpenFile.data.content, activeFileLang);
  }, [activeOpenFile?.data, activeFileLang]);

  // Diff totals
  const diffCount = gitDiff?.files.length ?? 0;
  const diffTotals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const f of gitDiff?.files ?? []) {
      additions += f.additions;
      deletions += f.deletions;
    }
    return { additions, deletions };
  }, [gitDiff]);

  const hasSwarmSession = Boolean(swarmSession);
  const hasPreviewForStandalone = Boolean(externalPreviewUrl || previewUrl);

  const tabItems: Array<{
    id: RightWorkbenchTabId;
    label: string;
    count?: number;
    liveDot?: boolean;
  }> = [];

  if (hasSwarmSession) {
    tabItems.push({
      id: 'swarm',
      label: isProjectAgent ? m.rightPanel.shortTabs.swarm : m.rightPanel.tabs.swarm,
      liveDot: swarmSession?.status === 'active'
    });
  }

  if (isProjectAgent) {
    tabItems.push(
      { id: 'diff', label: m.rightPanel.shortTabs.diff, count: diffCount > 0 ? diffCount : undefined },
      { id: 'files', label: m.rightPanel.shortTabs.files },
      { id: 'terminal', label: m.rightPanel.shortTabs.terminal },
      { id: 'side-chat', label: m.rightPanel.shortTabs.sideChat },
      { id: 'preview', label: m.rightPanel.shortTabs.preview },
      { id: 'inspector', label: m.rightPanel.shortTabs.inspector }
    );
  } else {
    tabItems.push({ id: 'side-chat', label: m.rightPanel.tabs.sideChat });
    if (hasPreviewForStandalone) {
      tabItems.push({ id: 'preview', label: m.rightPanel.tabs.preview });
    }
    tabItems.push({ id: 'inspector', label: m.rightPanel.tabs.inspector });
  }

  const renderTreeNodes = (nodes: readonly WorkspaceTreeEntry[], depth: number) => {
    const isFiltering = fileFilter.trim().length > 0;
    return (
      <ul className="flex flex-col gap-0.5" role="list">
        {nodes.map((entry) => {
          const padLeft = 8 + depth * 14;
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
                  className="flex h-7 items-center gap-1.5 rounded-md pr-2 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  {isOpen ? (
                    <CaretDown size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  ) : (
                    <CaretRight size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  )}
                  <FolderSimple size={13} weight="regular" className="shrink-0 text-[var(--ink-secondary)]" aria-hidden="true" />
                  <span className="min-w-0 truncate">{entry.name}</span>
                </button>
                {isOpen && entry.children && entry.children.length > 0
                  ? renderTreeNodes(entry.children, depth + 1)
                  : null}
              </li>
            );
          }

          const codeIcon = isCodeFileName(entry.name);
          const treeCopyKey = `tree:${entry.path}`;
          const isCopied = copiedKey === treeCopyKey;
          return (
            <li
              key={entry.path}
              className="group flex h-7 items-center rounded-md pr-1 hover:bg-[var(--surface-hover)] transition-colors"
            >
              <button
                type="button"
                onClick={() => void handleOpenFile(entry.path)}
                style={{ paddingLeft: `${padLeft + 14}px` }}
                className="flex h-full min-w-0 flex-1 items-center justify-between gap-2 pr-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)] cursor-pointer"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {codeIcon ? (
                    <FileCode size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  ) : (
                    <FileText size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  )}
                  <span className="min-w-0 truncate font-mono text-[12px]">{entry.name}</span>
                </span>
                {entry.size !== undefined && (
                  <span className="shrink-0 font-mono text-[10.5px] text-[var(--ink-muted)] group-hover:hidden">
                    {formatBytes(entry.size)}
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label={m.rightPanel.files.copyPath}
                title={isCopied ? m.rightPanel.files.copiedPath : m.rightPanel.files.copyPath}
                onClick={() => copyWithFeedback(treeCopyKey, entry.path)}
                className={`h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] cursor-pointer ${
                  isCopied ? 'inline-flex text-[var(--tone-emerald)]' : 'hidden group-hover:inline-flex'
                }`}
              >
                {isCopied ? (
                  <Check size={11} weight="bold" aria-hidden="true" />
                ) : (
                  <Copy size={11} weight="regular" aria-hidden="true" />
                )}
              </button>
            </li>
          );
        })}
      </ul>
    );
  };

  const activeSegments = activeFilePath ? activeFilePath.split('/') : [];

  return (
    <aside
      aria-label={isProjectAgent ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle}
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-[var(--edge-whisper)] bg-[var(--surface-rail)]"
    >
      {/* Left-Edge Drag Resize Handle */}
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
        className="group absolute inset-y-0 -left-[3px] z-20 flex w-[6px] cursor-col-resize items-stretch justify-center focus:outline-none"
      >
        <span
          aria-hidden="true"
          className={`w-[1.5px] transition-colors ${
            dragging
              ? 'bg-[var(--accent-ink)]'
              : 'bg-transparent group-hover:bg-[var(--edge-subtle)] group-focus-visible:bg-[var(--accent-ink)]'
          }`}
        />
      </div>

      {/* Unified 40px Internal Segmented Tab Bar & Controls */}
      <div
        data-tauri-drag-region
        className="fg-drag-region flex h-[40px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-2.5"
      >
        <div className="fg-no-drag min-w-0 flex-1 overflow-x-auto fg-no-scrollbar">
          <div
            role="tablist"
            aria-label={isProjectAgent ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle}
            className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-field)]/70 p-0.5"
          >
            {tabItems.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onSelectTab(tab.id)}
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[12px] transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--surface-elevated)] font-medium text-[var(--ink-primary)] shadow-2xs'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.liveDot && (
                    <span className="fg-dot-pulse" data-tone="emerald" aria-hidden="true" />
                  )}
                  {tab.count !== undefined && (
                    <span className="rounded bg-[var(--accent-soft)] px-1 py-0 font-mono text-[10.5px] font-medium text-[var(--accent-ink)]">
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="fg-no-drag flex shrink-0 items-center gap-0.5">
          {activeTab === 'diff' && isProjectAgent && (
            <button
              type="button"
              aria-label={m.rightPanel.refresh}
              title={m.rightPanel.refresh}
              disabled={diffLoading}
              onClick={() => void handleRefreshDiff()}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              <ArrowClockwise
                size={14}
                weight="regular"
                className={diffLoading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>
          )}

          {activeTab === 'files' && isProjectAgent && (
            <button
              type="button"
              aria-label={m.rightPanel.refresh}
              title={m.rightPanel.refresh}
              disabled={treeLoading}
              onClick={() => {
                if (activeFilePath) {
                  void handleOpenFile(activeFilePath, true);
                } else {
                  void handleRefreshTree();
                }
              }}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              <ArrowClockwise
                size={14}
                weight="regular"
                className={treeLoading ? 'animate-spin' : ''}
                aria-hidden="true"
              />
            </button>
          )}

          {activeTab === 'terminal' && terminalEntries.length > 0 && (
            <button
              type="button"
              aria-label={m.rightPanel.clear}
              title={m.rightPanel.clear}
              onClick={() =>
                setTerminalByAgent((prev) => ({
                  ...prev,
                  [agentId]: []
                }))
              }
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <Trash size={14} weight="regular" aria-hidden="true" />
            </button>
          )}

          {activeTab === 'side-chat' && sideChatMessages.length > 0 && (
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
            <X size={15} weight="regular" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Tab 0 (Contextual): Swarm Cockpit */}
      {activeTab === 'swarm' && (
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

      {/* Tab 1: Diff (Boilerplate-Stripped, Hairline Cards, Syntax-Highlighted Lines) */}
      {activeTab === 'diff' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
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
            <>
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-3.5 py-2 text-[12px]">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="font-medium text-[var(--ink-secondary)]">
                    {m.rightPanel.diff.filesChanged(gitDiff.files.length)}
                  </span>
                  {gitDiff.branch && (
                    <span className="inline-flex items-center gap-1 rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-muted)]">
                      <GitBranch size={10} weight="regular" aria-hidden="true" />
                      <span className="max-w-[110px] truncate">{gitDiff.branch}</span>
                    </span>
                  )}
                </div>
                <span className="inline-flex shrink-0 items-center gap-2 font-mono text-[11.5px]">
                  <span className="text-[var(--tone-emerald)]">+{diffTotals.additions}</span>
                  <span className="text-[var(--tone-rose)]">-{diffTotals.deletions}</span>
                </span>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-2.5">
                {gitDiff.files.map((file) => {
                  const isOpen = Boolean(expandedDiffByPath[file.path]);
                  const pill = statusPillMeta(file.status);
                  const { dir, base } = splitRelativePath(file.path);
                  const fileLang = detectSyntaxLanguage(file.path);
                  const diffRows = isOpen ? parseUnifiedDiffDisplay(file.diff || '') : [];

                  return (
                    <div
                      key={file.path}
                      className="overflow-hidden rounded-xl bg-[var(--surface-elevated)] ring-1 ring-inset ring-[var(--edge-whisper)]"
                    >
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() =>
                          setExpandedDiffByPath((prev) => ({
                            ...prev,
                            [file.path]: !prev[file.path]
                          }))
                        }
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          {isOpen ? (
                            <CaretDown size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                          ) : (
                            <CaretRight size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                          )}
                          <span
                            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono text-[10px] font-semibold ${pill.className}`}
                          >
                            {pill.letter}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
                            <span className="font-medium text-[var(--ink-primary)]">{base}</span>
                            {dir && (
                              <span className="ml-1.5 text-[11px] text-[var(--ink-muted)]">{dir}</span>
                            )}
                          </span>
                          {file.staged && (
                            <span className="shrink-0 rounded bg-[var(--surface-field)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                              {m.rightPanel.diff.stagedBadge}
                            </span>
                          )}
                        </span>

                        <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11px]">
                          {file.additions > 0 && (
                            <span className="text-[var(--tone-emerald)]">+{file.additions}</span>
                          )}
                          {file.deletions > 0 && (
                            <span className="text-[var(--tone-rose)]">-{file.deletions}</span>
                          )}
                        </span>
                      </button>

                      {isOpen && (
                        <div className="max-h-[380px] overflow-auto border-t border-[var(--edge-whisper)] bg-[var(--surface-code)] py-1.5 font-mono text-[12px] leading-[1.6]">
                          <div className="min-w-max">
                            {diffRows.map((row, idx) => {
                              if (row.kind === 'hunk') {
                                return (
                                  <div
                                    key={idx}
                                    className="my-0.5 bg-[var(--surface-field)]/70 px-3 py-1 text-[11px] text-[var(--ink-muted)]"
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
                                    : 'text-[var(--ink-muted)] opacity-50';
                              return (
                                <div key={idx} className={`flex px-2 ${rowBg}`}>
                                  <span
                                    aria-hidden="true"
                                    className={`inline-block w-4 shrink-0 select-none text-center ${gutterColor}`}
                                  >
                                    {gutterSign}
                                  </span>
                                  <span className="whitespace-pre pr-3">
                                    {renderSyntaxTokens(row.body, fileLang)}
                                  </span>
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
            </>
          )}
        </div>
      )}

      {/* Tab 2: Files (Codex Single-Pane + Open-File Tabs + Breadcrumb + Real Syntax Highlighting) */}
      {activeTab === 'files' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {activeFilePath ? (
            <>
              {/* Row 1: Open-File Tabs Strip */}
              <div
                aria-label={m.rightPanel.files.openTabsLabel}
                className="flex h-[34px] shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-2 fg-no-scrollbar"
              >
                <button
                  type="button"
                  onClick={() =>
                    setActiveFilePathByAgent((prev) => ({
                      ...prev,
                      [agentId]: null
                    }))
                  }
                  className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  <FolderSimple size={13} weight="regular" aria-hidden="true" />
                  <span>{m.rightPanel.files.backToTree}</span>
                </button>

                <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--edge-subtle)]" />

                {openFiles.map((tab) => {
                  const isCurrent = tab.path === activeFilePath;
                  return (
                    <div
                      key={tab.path}
                      className={`group flex shrink-0 items-center gap-1 transition-colors ${
                        isCurrent
                          ? 'mt-[6px] h-[28px] rounded-t-md bg-[var(--surface-code)] px-2.5 text-[var(--ink-primary)] font-medium ring-1 ring-inset ring-[var(--edge-whisper)]'
                          : 'h-[26px] rounded-md px-2 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <button
                        type="button"
                        title={tab.path}
                        onClick={() => void handleOpenFile(tab.path)}
                        className="max-w-[132px] truncate font-mono text-[11.5px] cursor-pointer"
                      >
                        {pathBasename(tab.path)}
                      </button>
                      <button
                        type="button"
                        aria-label={m.rightPanel.files.closeTab}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCloseFileTab(tab.path);
                        }}
                        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        <X size={10} weight="bold" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* Row 2: Breadcrumb & Metadata Toolbar */}
              <div className="flex min-h-[34px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-code)] px-3 py-1">
                <div className="flex min-w-0 items-center gap-1 overflow-hidden font-mono text-[11.5px]">
                  {activeSegments.map((seg, idx) => {
                    const isLast = idx === activeSegments.length - 1;
                    const dirPrefix = activeSegments.slice(0, idx + 1).join('/');
                    return (
                      <span key={`${dirPrefix}-${idx}`} className="flex min-w-0 items-center gap-1">
                        {idx > 0 && (
                          <span aria-hidden="true" className="text-[var(--ink-muted)] opacity-60">
                            /
                          </span>
                        )}
                        {isLast ? (
                          <span
                            title={activeFilePath}
                            className="truncate font-medium text-[var(--ink-primary)]"
                          >
                            {seg}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleBreadcrumbDirClick(dirPrefix)}
                            className="truncate text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline cursor-pointer"
                          >
                            {seg}
                          </button>
                        )}
                      </span>
                    );
                  })}

                  {activeOpenFile?.data && !activeOpenFile.data.binary && (
                    <span className="ml-1.5 shrink-0 rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-sans text-[10.5px] text-[var(--ink-muted)]">
                      {formatSyntaxLanguageLabel(activeFileLang)} ·{' '}
                      {m.rightPanel.files.linesCount(activeOpenFile.data.lineCount)}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={softWrap}
                    title={m.rightPanel.files.wrapLines}
                    onClick={() => setSoftWrap((prev) => !prev)}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                      softWrap
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                        : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <ArrowElbowDownLeft size={11} weight="bold" aria-hidden="true" />
                    <span>{m.rightPanel.files.wrapLines}</span>
                  </button>

                  <button
                    type="button"
                    title={m.rightPanel.files.copyPath}
                    onClick={() => copyWithFeedback('file:path', activeFilePath)}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                  >
                    {copiedKey === 'file:path' ? (
                      <Check size={11} weight="bold" className="text-[var(--tone-emerald)]" aria-hidden="true" />
                    ) : (
                      <Copy size={11} weight="regular" aria-hidden="true" />
                    )}
                    <span>
                      {copiedKey === 'file:path'
                        ? m.rightPanel.files.copiedPath
                        : m.rightPanel.files.copyPath}
                    </span>
                  </button>

                  {activeOpenFile?.data && !activeOpenFile.data.binary && (
                    <button
                      type="button"
                      title={m.rightPanel.files.copyContent}
                      onClick={() =>
                        copyWithFeedback('file:content', activeOpenFile.data?.content ?? '')
                      }
                      className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                    >
                      {copiedKey === 'file:content' ? (
                        <Check size={11} weight="bold" className="text-[var(--tone-emerald)]" aria-hidden="true" />
                      ) : (
                        <Copy size={11} weight="regular" aria-hidden="true" />
                      )}
                      <span>
                        {copiedKey === 'file:content'
                          ? m.rightPanel.files.copiedContent
                          : m.rightPanel.files.copyContent}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {activeOpenFile?.data?.truncated && (
                <div className="shrink-0 bg-[var(--tone-amber-soft)] px-3.5 py-1.5 text-[11.5px] text-[var(--tone-amber)]">
                  {m.rightPanel.files.truncatedNotice}
                </div>
              )}

              {/* Row 3: Real Syntax-Highlighted Code Canvas */}
              {activeOpenFile?.loading ? (
                <div className="flex flex-1 items-center justify-center gap-2 bg-[var(--surface-code)] text-[12.5px] text-[var(--ink-muted)]">
                  <CircleNotch size={15} weight="bold" className="animate-spin text-[var(--accent-ink)]" aria-hidden="true" />
                  <span>{m.rightPanel.files.loading}</span>
                </div>
              ) : activeOpenFile?.error ? (
                <div className="flex flex-1 items-center justify-center bg-[var(--surface-code)] px-5 text-center text-[12.5px] text-[var(--tone-rose)]">
                  {activeOpenFile.error}
                </div>
              ) : activeOpenFile?.data?.binary ? (
                <div className="flex flex-1 items-center justify-center bg-[var(--surface-code)] px-5 text-center text-[12.5px] text-[var(--ink-muted)]">
                  {m.rightPanel.files.binaryFile}
                </div>
              ) : (
                <div className="min-h-0 flex-1 overflow-auto bg-[var(--surface-code)] py-3 font-mono text-[12.5px] leading-[1.65]">
                  <div className={softWrap ? 'w-full px-3' : 'min-w-max px-3'}>
                    {activeFileHighlightedLines.map((tokens, idx) => (
                      <div key={idx} className="flex items-start">
                        <span className="min-w-[40px] shrink-0 select-none pr-4 text-right text-[11.5px] text-[var(--ink-muted)] opacity-60">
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
          ) : (
            <>
              {/* Quick-return open-file tabs when browsing tree */}
              {openFiles.length > 0 && (
                <div
                  aria-label={m.rightPanel.files.openTabsLabel}
                  className="flex h-[32px] shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-2 fg-no-scrollbar"
                >
                  {openFiles.map((tab) => (
                    <div
                      key={tab.path}
                      className="flex h-[24px] shrink-0 items-center gap-1 rounded-md bg-[var(--surface-field)]/70 px-2 text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors"
                    >
                      <button
                        type="button"
                        title={tab.path}
                        onClick={() => void handleOpenFile(tab.path)}
                        className="max-w-[128px] truncate font-mono text-[11px] cursor-pointer"
                      >
                        {pathBasename(tab.path)}
                      </button>
                      <button
                        type="button"
                        aria-label={m.rightPanel.files.closeTab}
                        onClick={() => handleCloseFileTab(tab.path)}
                        className="inline-flex h-3.5 w-3.5 items-center justify-center rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        <X size={9} weight="bold" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="shrink-0 border-b border-[var(--edge-whisper)] px-3 py-2">
                <div className="flex h-7 items-center gap-2 rounded-lg bg-[var(--surface-field)] px-2.5">
                  <MagnifyingGlass size={13} weight="regular" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
                  <input
                    type="text"
                    value={fileFilter}
                    onChange={(e) => setFileFilter(e.target.value)}
                    placeholder={m.rightPanel.files.filterPlaceholder}
                    aria-label={m.rightPanel.files.filterPlaceholder}
                    className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
                  />
                  {fileFilter && (
                    <button
                      type="button"
                      aria-label={m.rightPanel.clear}
                      onClick={() => setFileFilter('')}
                      className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      <X size={11} weight="bold" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
                {treeLoading && !fileTree ? (
                  <div className="flex h-full items-center justify-center gap-2 text-[12.5px] text-[var(--ink-muted)]">
                    <CircleNotch size={15} weight="bold" className="animate-spin text-[var(--accent-ink)]" aria-hidden="true" />
                    <span>{m.rightPanel.files.loading}</span>
                  </div>
                ) : filteredTree.length === 0 ? (
                  <p className="px-3 py-6 text-center text-[12.5px] text-[var(--ink-muted)]">
                    {m.rightPanel.files.emptyTree}
                  </p>
                ) : (
                  renderTreeNodes(filteredTree, 0)
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 3: Terminal */}
      {activeTab === 'terminal' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--edge-whisper)] px-3.5 py-2 text-[11.5px] text-[var(--ink-muted)]">
            <FolderSimple size={13} weight="regular" className="shrink-0" aria-hidden="true" />
            <span className="truncate font-mono" title={workspaceRoot}>
              {workspaceRoot ? shortenHomePath(workspaceRoot) : '.'}
            </span>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--surface-code)] px-3.5 py-3 font-mono text-[12px] leading-relaxed">
            {terminalEntries.length === 0 ? (
              <p className="font-sans text-[12.5px] text-[var(--ink-muted)]">
                {m.rightPanel.terminal.emptyHint}
              </p>
            ) : (
              <div className="flex flex-col gap-4">
                {terminalEntries.map((entry) => {
                  const res = entry.result;
                  return (
                    <div key={entry.id} className="flex flex-col gap-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0 flex-1 break-all font-medium text-[var(--ink-primary)]">
                          <span className="select-none text-[var(--accent-ink)]">$ </span>
                          {entry.command}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5 text-[11px]">
                          {entry.running ? (
                            <CircleNotch
                              size={12}
                              weight="bold"
                              className="animate-spin text-[var(--accent-ink)]"
                              aria-hidden="true"
                            />
                          ) : res ? (
                            <>
                              <span
                                className={`rounded px-1.5 py-0.5 ${
                                  res.timedOut
                                    ? 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
                                    : res.exitCode === 0
                                      ? 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
                                      : 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
                                }`}
                              >
                                {res.exitCode === 0 ? '0' : m.rightPanel.terminal.exitCode(res.exitCode)}
                              </span>
                              <span className="text-[var(--ink-muted)]">
                                {formatDurationMs(res.durationMs)}
                              </span>
                            </>
                          ) : null}
                        </span>
                      </div>

                      {res?.stdout && (
                        <pre className="whitespace-pre-wrap break-words text-[var(--ink-primary)]">
                          {res.stdout}
                        </pre>
                      )}
                      {res?.stderr && (
                        <pre className="whitespace-pre-wrap break-words text-[var(--tone-rose)]">
                          {res.stderr}
                        </pre>
                      )}
                      {res?.timedOut && (
                        <span className="font-sans text-[11.5px] text-[var(--tone-amber)]">
                          {m.rightPanel.terminal.timedOut}
                        </span>
                      )}
                      {entry.error && (
                        <pre className="whitespace-pre-wrap break-words text-[var(--tone-rose)]">
                          {entry.error}
                        </pre>
                      )}
                    </div>
                  );
                })}
                <div ref={terminalEndRef} />
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => void handleTerminalSubmit(e)}
            className="flex shrink-0 items-center gap-2 border-t border-[var(--edge-whisper)] bg-[var(--surface-elevated)] px-3 py-2"
          >
            <span className="select-none font-mono text-[12.5px] font-semibold text-[var(--accent-ink)]">
              $
            </span>
            <input
              type="text"
              value={commandInput}
              disabled={commandRunning}
              onChange={(e) => setCommandInput(e.target.value)}
              onCompositionStart={() => {
                terminalComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                terminalComposingRef.current = false;
              }}
              onKeyDown={handleTerminalKeyDown}
              placeholder={m.rightPanel.terminal.placeholder}
              aria-label={m.rightPanel.terminal.placeholder}
              className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!commandInput.trim() || commandRunning}
              className="inline-flex shrink-0 items-center justify-center rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {commandRunning ? (
                <CircleNotch size={13} weight="bold" className="animate-spin" aria-hidden="true" />
              ) : (
                m.rightPanel.terminal.run
              )}
            </button>
          </form>
        </div>
      )}

      {/* Tab 4: Side Chat */}
      {activeTab === 'side-chat' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="shrink-0 border-b border-[var(--edge-whisper)] bg-[var(--surface-field)]/60 px-3.5 py-2 text-[11.5px] text-[var(--ink-secondary)]">
            {m.rightPanel.sideChat.subtitle}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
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
                            thinkingOpen
                              ? 'rounded-lg bg-[var(--surface-field)]/70 px-2.5 py-1.5'
                              : ''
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
            className="flex shrink-0 items-end gap-2 border-t border-[var(--edge-whisper)] bg-[var(--surface-elevated)] px-3 py-2.5"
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

      {/* Tab 5: Preview */}
      {activeTab === 'preview' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handlePreviewNavigate(previewInput);
            }}
            className="flex shrink-0 items-center gap-1.5 border-b border-[var(--edge-whisper)] px-3 py-2"
          >
            <input
              type="text"
              value={previewInput}
              onChange={(e) => setPreviewInput(e.target.value)}
              placeholder={m.rightPanel.preview.urlPlaceholder}
              aria-label={m.rightPanel.preview.urlPlaceholder}
              className="min-w-0 flex-1 rounded-lg bg-[var(--surface-field)] px-2.5 py-1 font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)]"
            />
            <button
              type="button"
              disabled={!previewUrl}
              aria-label={m.rightPanel.preview.reload}
              title={m.rightPanel.preview.reload}
              onClick={() => setPreviewReloadKey((prev) => prev + 1)}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <ArrowClockwise size={14} weight="regular" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={!previewUrl}
              aria-label={m.rightPanel.preview.openExternal}
              title={m.rightPanel.preview.openExternal}
              onClick={() => {
                if (previewUrl) {
                  void openExternalSafeUrl(previewUrl);
                }
              }}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 transition-colors cursor-pointer"
            >
              <ArrowSquareOut size={14} weight="regular" aria-hidden="true" />
            </button>
          </form>

          {!previewUrl ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <Browser size={24} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
              <div className="flex flex-col gap-1">
                <p className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                  {m.rightPanel.preview.emptyTitle}
                </p>
                <p className="max-w-[280px] text-[12px] leading-relaxed text-[var(--ink-muted)]">
                  {m.rightPanel.preview.emptyHint}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
                {['http://localhost:3000', 'http://localhost:5173', 'http://localhost:8080'].map(
                  (preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handlePreviewNavigate(preset)}
                      className="rounded-lg bg-[var(--surface-field)] px-2.5 py-1 font-mono text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                    >
                      {preset.replace(/^http:\/\//, '')}
                    </button>
                  )
                )}
              </div>
            </div>
          ) : (
            <>
              <iframe
                key={`${previewUrl}-${previewReloadKey}`}
                src={previewUrl}
                title={m.rightPanel.tabs.preview}
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                className="min-h-0 flex-1 w-full border-0 bg-white"
              />
              <div className="shrink-0 border-t border-[var(--edge-whisper)] px-3 py-1.5 text-[11px] text-[var(--ink-muted)]">
                {m.rightPanel.preview.blockedHint}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 6: Inspector */}
      {activeTab === 'inspector' && (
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
  );
}
