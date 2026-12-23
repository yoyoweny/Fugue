import type {
  ChatImageAttachment,
  ModelProfile,
  SwarmSessionSnapshot,
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceReadFileRpcResult,
  WorkspaceRevertDiffHunkInput,
  WorkspaceRevertDiffHunkRpcResult,
  WorkspaceRunCommandRpcResult,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type {
  ChatTurnMessage,
  InspectorCompactionRecord,
  InspectorTurnTelemetry,
  OpenWorkbenchTabSpec,
  WorkbenchPaneTab
} from '../../state/demo-data';
import type { DiffUndoToastState } from '../../state/slices/types';

export type RightWorkbenchTabId =
  | 'swarm'
  | 'diff'
  | 'files'
  | 'terminal'
  | 'side-chat'
  | 'preview'
  | 'artifact'
  | 'inspector';

export type PrimaryWorkbenchTabKind = 'diff' | 'files' | 'terminal' | 'browser';
export type DynamicWorkbenchTabKind = 'artifact' | 'swarm' | 'inspector' | 'subchat';

export interface RightWorkbenchSideChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  thinking?: string;
  modelId?: string;
  createdAt: number;
}

export interface BrowserAnnotationPayload {
  url: string;
  note: string;
  rect: { x: number; y: number; width: number; height: number };
  image: ChatImageAttachment;
  formattedText: string;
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
        | 'kind'
        | 'title'
        | 'filePath'
        | 'scrollLine'
        | 'url'
        | 'ptySessionId'
        | 'artifactLang'
        | 'artifactCode'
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

  // Phase 3C Block-Level Diff Revert & Undo Toast + Browser Annotation + Labs Gating
  diffUndoToast?: DiffUndoToastState | null;
  onRevertDiffHunk?: (
    filePath: string,
    hunk: WorkspaceRevertDiffHunkInput
  ) => Promise<WorkspaceRevertDiffHunkRpcResult>;
  onUndoLastDiffRevert?: () => Promise<WorkspaceRevertDiffHunkRpcResult | null>;
  onDismissDiffUndoToast?: () => void;
  onAttachBrowserAnnotation?: (payload: BrowserAnnotationPayload) => void;
  developerDiagnosticsEnabled?: boolean;
  labsSwarmEnabled?: boolean;

  // Files
  fileTree?: WorkspaceTreeEntry[];
  onLoadFileTree: (subPath?: string) => void | Promise<void>;
  onReadFile: (path: string) => Promise<WorkspaceReadFileRpcResult>;
  onSendFilePathToChat?: (relPath: string, isDir?: boolean) => void;

  // Terminal fallback runner (for web preview outside desktop shell)
  onRunCommand: (command: string) => Promise<WorkspaceRunCommandRpcResult>;

  // Sub-Chat
  sideChatMessages: readonly RightWorkbenchSideChatTurn[];
  sideChatBusy: boolean;
  onSendSideChat: (prompt: string) => Promise<void>;
  onClearSideChat: () => void;
  onInsertToMain: (text: string) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;

  // Run Details
  turns: InspectorTurnTelemetry[];
  selectedTurnId?: string;
  compactions: InspectorCompactionRecord[];
  activeModel?: ModelProfile;
  onSelectTurn: (turnId: string) => void;
}

export interface CachedFileEntry {
  data?: WorkspaceReadFileRpcResult;
  loading?: boolean;
  error?: string;
}

export interface DiffInlineReviewComment {
  id: string;
  filePath: string;
  lineNumber: number | null;
  lineKind: 'add' | 'del' | 'context';
  lineText: string;
  comment: string;
}

export interface DiffCommentTarget {
  key: string;
  filePath: string;
  lineNumber: number | null;
  lineKind: 'add' | 'del' | 'context';
  lineText: string;
}
