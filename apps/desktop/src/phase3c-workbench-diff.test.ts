import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DiffHunkStateMachine, parseUnifiedDiff } from '@fugue/client-core';
import type {
  SwarmSessionSnapshot,
  WorkspaceGitDiffRpcResult,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import { ArtifactPreviewPane } from './components/ArtifactPreviewPane';
import { buildOfflineMermaidPreviewHtml } from './components/artifact/mermaid-preview-html';
import { buildArtifactSrcDoc } from './components/artifact/sandbox-html';
import {
  RightWorkbenchDrawer,
  type RightWorkbenchDrawerProps
} from './components/RightWorkbenchDrawer';
import { DiffInlineCommentBar } from './components/workbench/DiffInlineCommentBar';
import { DiffReviewPane } from './components/workbench/DiffReviewPane';
import { FileExplorerPane } from './components/workbench/FileExplorerPane';
import type { DiffInlineReviewComment } from './components/workbench/types';
import {
  buildDiffHunkRevertInput,
  formatDiffInlineCommentsPrompt,
  resolveVisibleDynamicTabKinds
} from './components/workbench/workbench-utils';
import type { WorkbenchPaneTab } from './state/demo-data';
import { DIFF_UNDO_TOAST_DURATION_MS, type DiffUndoToastState } from './state/slices/types';

const SAMPLE_MULTI_HUNK_DIFF = [
  'diff --git a/src/router.ts b/src/router.ts',
  '--- a/src/router.ts',
  '+++ b/src/router.ts',
  '@@ -1,4 +1,5 @@',
  ' import { serve } from "./server";',
  '+import { logRequest } from "./logger";',
  ' ',
  ' export function bootRouter() {',
  '   return serve({ port: 8080 });',
  '@@ -18,4 +19,5 @@',
  ' export function healthHandler() {',
  '-  return { status: "idle" };',
  '+  logRequest("/health");',
  '+  return { status: "ok" };',
  ' }'
].join('\n');

const SAMPLE_SECOND_FILE_DIFF = [
  'diff --git a/src/config.ts b/src/config.ts',
  '--- a/src/config.ts',
  '+++ b/src/config.ts',
  '@@ -3,3 +3,3 @@',
  ' export const DEFAULT_ENDPOINT = {',
  '-  host: "198.51.100.10",',
  '+  host: "198.51.100.42",',
  '   port: 443'
].join('\n');

const SAMPLE_GIT_DIFF: WorkspaceGitDiffRpcResult = {
  isGitRepo: true,
  branch: 'feat/phase3c-workbench',
  files: [
    {
      path: 'src/router.ts',
      status: 'modified',
      staged: false,
      additions: 3,
      deletions: 1,
      diff: SAMPLE_MULTI_HUNK_DIFF
    },
    {
      path: 'src/config.ts',
      status: 'modified',
      staged: false,
      additions: 1,
      deletions: 1,
      diff: SAMPLE_SECOND_FILE_DIFF
    }
  ]
};

const SAMPLE_FILE_TREE: WorkspaceTreeEntry[] = [
  {
    name: 'src',
    path: 'src',
    type: 'directory',
    children: [
      { name: 'router.ts', path: 'src/router.ts', type: 'file' },
      { name: 'config.ts', path: 'src/config.ts', type: 'file' }
    ]
  },
  { name: 'README.md', path: 'README.md', type: 'file' }
];

const SAMPLE_SWARM_SESSION: SwarmSessionSnapshot = {
  swarmId: 'swarm-p3c-1',
  groupId: 'grp-p3c-1',
  projectId: 'proj-p3c',
  coordinatorAgentId: 'agent-p3c',
  title: 'Phase 3C Verification',
  goal: 'Verify Phase 3C workbench refactor',
  status: 'active',
  maxWorkers: 3,
  workers: [],
  boardMessages: [],
  createdAt: 1_000,
  updatedAt: 2_000
};

const noop = () => {};
const asyncNoop = async () => {};

function buildBaseDrawerProps(
  overrides: Partial<RightWorkbenchDrawerProps> = {}
): RightWorkbenchDrawerProps {
  const defaultTabs: WorkbenchPaneTab[] = [
    { id: 'tab-diff', kind: 'diff', title: '变更', createdAt: 100 }
  ];
  return {
    locale: 'zh-CN',
    agentId: 'agent-p3c',
    isProjectAgent: true,
    projectName: 'FugueDemo',
    workspaceRoot: '/workspace/FugueDemo',
    tabs: defaultTabs,
    activeTabId: 'tab-diff',
    onSelectTabId: noop,
    onOpenTab: (spec) => ({
      id: `opened-${spec.kind}`,
      kind: spec.kind,
      title: spec.title ?? spec.kind,
      filePath: spec.filePath,
      scrollLine: spec.scrollLine,
      url: spec.url,
      createdAt: 500
    }),
    onCloseTab: noop,
    onUpdateTab: noop,
    width: 560,
    sidebarOpen: true,
    onWidthChange: noop,
    onClose: noop,
    gitDiff: SAMPLE_GIT_DIFF,
    onRefreshDiff: asyncNoop,
    fileTree: SAMPLE_FILE_TREE,
    onLoadFileTree: asyncNoop,
    onReadFile: async (path) => ({ path, content: '', lineCount: 0, binary: false, truncated: false }),
    onRunCommand: async () => ({
      cwd: '/workspace/FugueDemo',
      exitCode: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
      durationMs: 10
    }),
    sideChatMessages: [],
    sideChatBusy: false,
    onSendSideChat: asyncNoop,
    onClearSideChat: noop,
    onInsertToMain: noop,
    onOpenCitation: noop,
    turns: [],
    compactions: [],
    onSelectTurn: noop,
    ...overrides
  };
}

describe('Phase 3C RightWorkbenchDrawer 4-Primary-Tab & Dynamic Conditional Navigation', () => {
  it('renders strictly 4 primary tabs (变更, 文件, 终端, 浏览器) by default and zero dynamic placeholders', () => {
    const html = renderToStaticMarkup(createElement(RightWorkbenchDrawer, buildBaseDrawerProps()));

    expect(html).toContain('data-testid="workbench-primary-tabs"');
    const primaryMatches = html.match(/data-tab-kind="(diff|files|terminal|browser)"/g) ?? [];
    expect(primaryMatches).toHaveLength(4);
    expect(html).toContain('变更');
    expect(html).toContain('文件');
    expect(html).toContain('终端');
    expect(html).toContain('浏览器');
    expect(html).toContain('data-testid="workbench-diff-badge"');
    expect(html).toContain('+4');
    expect(html).toContain('-2');

    // Dynamic conditional tabs must NOT appear as empty placeholders by default
    expect(html).not.toContain('data-testid="workbench-dynamic-tabs"');
    expect(html).not.toContain('data-tab-kind="artifact"');
    expect(html).not.toContain('data-tab-kind="swarm"');
    expect(html).not.toContain('data-tab-kind="inspector"');
    expect(html).not.toContain('data-tab-kind="subchat"');

    // Zero forbidden engineering jargon in visible copy
    expect(html).not.toMatch(/守护进程|Daemon|Harness|遥测|甜蜜点|Sweet Spot|Worktree|MCP 服务器|零知识加密/);
  });

  it('renders dynamic conditional tabs (Artifact, 蜂群, 运行详情) ONLY when present or labs-enabled', () => {
    const artifactTab: WorkbenchPaneTab = {
      id: 'tab-art',
      kind: 'artifact',
      title: 'Flow Diagram',
      artifactLang: 'mermaid',
      artifactCode: 'graph TD\n  A[Start] --> B[End]',
      createdAt: 200
    };
    const baseTabs: WorkbenchPaneTab[] = [
      { id: 'tab-diff', kind: 'diff', title: '变更', createdAt: 100 },
      artifactTab
    ];

    expect(
      resolveVisibleDynamicTabKinds(baseTabs, {
        labsSwarmEnabled: false,
        hasSwarmSession: false,
        developerDiagnosticsEnabled: false
      })
    ).toEqual(['artifact']);

    expect(
      resolveVisibleDynamicTabKinds(baseTabs, {
        labsSwarmEnabled: true,
        hasSwarmSession: false,
        developerDiagnosticsEnabled: true
      })
    ).toEqual(['artifact', 'swarm', 'inspector']);

    const html = renderToStaticMarkup(
      createElement(
        RightWorkbenchDrawer,
        buildBaseDrawerProps({
          tabs: baseTabs,
          activeTabId: 'tab-diff',
          swarmSession: SAMPLE_SWARM_SESSION,
          labsSwarmEnabled: false,
          developerDiagnosticsEnabled: true
        })
      )
    );

    expect(html).toContain('data-testid="workbench-dynamic-tabs"');
    expect(html).toContain('data-tab-kind="artifact"');
    expect(html).toContain('data-tab-kind="swarm"');
    expect(html).toContain('data-tab-kind="inspector"');
    expect(html).toContain('画布预览');
    expect(html).toContain('蜂群');
    expect(html).toContain('运行详情');
  });

  it('disables project-only tabs for standalone agents while keeping Browser active, and renders sub-tabs only when >1 instances exist', () => {
    const browserTabs: WorkbenchPaneTab[] = [
      { id: 'tab-b1', kind: 'browser', title: '198.51.100.10', url: 'http://198.51.100.10:3000', createdAt: 1 },
      { id: 'tab-b2', kind: 'browser', title: '198.51.100.20', url: 'http://198.51.100.20:5173', createdAt: 2 }
    ];

    const html = renderToStaticMarkup(
      createElement(
        RightWorkbenchDrawer,
        buildBaseDrawerProps({
          locale: 'en',
          isProjectAgent: false,
          tabs: browserTabs,
          activeTabId: 'tab-b1',
          gitDiff: undefined
        })
      )
    );

    expect(html).toContain('data-testid="workbench-primary-tabs"');
    expect(html).toContain('data-testid="workbench-subtabs"');
    expect(html).toContain('198.51.100.10');
    expect(html).toContain('198.51.100.20');
    expect(html).toMatch(/data-tab-kind="diff"[^>]*disabled/);
    expect(html).toMatch(/data-tab-kind="files"[^>]*disabled/);
    expect(html).toMatch(/data-tab-kind="terminal"[^>]*disabled/);
    expect(html).not.toMatch(/data-tab-kind="browser"[^>]*disabled/);
  });
});

describe('Phase 3C Block-Level Diff Review, Hunk Keep/Revert, 4s Undo Toast & Inline Comments', () => {
  it('parses unified diff via @fugue/client-core and renders multiple DiffHunkCards with Keep/Revert actions', () => {
    const parsedFiles = parseUnifiedDiff(SAMPLE_MULTI_HUNK_DIFF, 'src/router.ts');
    expect(parsedFiles).toHaveLength(1);
    expect(parsedFiles[0]?.hunks).toHaveLength(2);

    const html = renderToStaticMarkup(
      createElement(DiffReviewPane, {
        locale: 'zh-CN',
        agentId: 'agent-p3c',
        width: 560,
        gitDiff: SAMPLE_GIT_DIFF,
        diffLoading: false,
        onRefreshDiff: asyncNoop,
        onInsertToMain: noop
      })
    );

    const hunkCards = html.match(/data-testid="diff-hunk-card"/g) ?? [];
    expect(hunkCards).toHaveLength(3); // 2 hunks in router.ts + 1 hunk in config.ts
    expect(html).toContain('data-testid="diff-file-selector"');
    expect(html).toContain('data-action="keep-all-hunks"');
    expect(html).toContain('data-action="revert-all-hunks"');
    expect(html).toContain('data-action="keep-hunk"');
    expect(html).toContain('data-action="revert-hunk"');
    expect(html).toContain('data-action="add-diff-comment"');
    expect(html).toContain('全部保留');
    expect(html).toContain('全部回滚');
    expect(html).toContain('保留');
    expect(html).toContain('回滚');
  });

  it('builds valid WorkspaceRevertDiffHunkInput, drives DiffHunkStateMachine transitions, and renders 4s undo toast', () => {
    const [parsedFile] = parseUnifiedDiff(SAMPLE_MULTI_HUNK_DIFF, 'src/router.ts');
    expect(parsedFile).toBeDefined();
    const firstHunk = parsedFile!.hunks[0]!;

    const rpcInput = buildDiffHunkRevertInput(firstHunk);
    expect(rpcInput).toEqual({
      header: '@@ -1,4 +1,5 @@',
      oldStart: 1,
      oldCount: 4,
      newStart: 1,
      newCount: 5,
      lines: [
        ' import { serve } from "./server";',
        '+import { logRequest } from "./logger";',
        ' ',
        ' export function bootRouter() {',
        '   return serve({ port: 8080 });'
      ]
    });

    const machine = new DiffHunkStateMachine(parsedFile!);
    const afterKeep = machine.keepHunk(firstHunk.id);
    expect(afterKeep.keptCount).toBe(1);
    expect(afterKeep.decisions[firstHunk.id]).toBe('kept');

    const secondHunk = parsedFile!.hunks[1]!;
    const { result, snapshot } = machine.revertHunk(secondHunk.id);
    expect(result.ok).toBe(true);
    expect(snapshot.revertedCount).toBe(1);
    expect(snapshot.allResolved).toBe(true);

    const toast: DiffUndoToastState = {
      projectId: 'proj-p3c',
      agentId: 'agent-p3c',
      filePath: 'src/router.ts',
      undoToken: 'undo-tok-1',
      createdAt: 10_000,
      expiresAt: 10_000 + DIFF_UNDO_TOAST_DURATION_MS
    };
    expect(toast.expiresAt - toast.createdAt).toBe(4_000);

    const html = renderToStaticMarkup(
      createElement(DiffReviewPane, {
        locale: 'zh-CN',
        agentId: 'agent-p3c',
        width: 560,
        gitDiff: SAMPLE_GIT_DIFF,
        diffLoading: false,
        diffUndoToast: toast,
        onRefreshDiff: asyncNoop,
        onInsertToMain: noop
      })
    );

    expect(html).toContain('data-testid="diff-undo-toast"');
    expect(html).toContain('data-action="undo-diff-revert"');
    expect(html).toContain('已回滚 router.ts');
    expect(html).toContain('撤销');
  });

  it('formats multi-file inline review comments into structured Agent prompt and renders DiffInlineCommentBar', () => {
    const comments: DiffInlineReviewComment[] = [
      {
        id: 'c1',
        filePath: 'src/router.ts',
        lineNumber: 2,
        lineKind: 'add',
        lineText: 'import { logRequest } from "./logger";',
        comment: 'Use structured logger helper instead of default import'
      },
      {
        id: 'c2',
        filePath: 'src/config.ts',
        lineNumber: 4,
        lineKind: 'add',
        lineText: '  host: "198.51.100.42",',
        comment: 'Read endpoint host from environment variable'
      },
      {
        id: 'c3',
        filePath: 'src/router.ts',
        lineNumber: 20,
        lineKind: 'add',
        lineText: '  logRequest("/health");',
        comment: 'Skip logging health checks in hot path'
      }
    ];

    const zhPrompt = formatDiffInlineCommentsPrompt(comments, 'zh-CN');
    expect(zhPrompt).toContain('3 条代码变更批注');
    expect(zhPrompt).toContain('1. [src/router.ts:2] Use structured logger helper');
    expect(zhPrompt).toContain('2. [src/router.ts:20] Skip logging health checks');
    expect(zhPrompt).toContain('3. [src/config.ts:4] Read endpoint host from environment variable');

    const enPrompt = formatDiffInlineCommentsPrompt(comments, 'en');
    expect(enPrompt).toContain('3 inline diff review comments');
    expect(enPrompt).toContain('[src/config.ts:4]');
    expect(formatDiffInlineCommentsPrompt([], 'zh-CN')).toBe('');

    const barHtml = renderToStaticMarkup(
      createElement(DiffInlineCommentBar, {
        locale: 'zh-CN',
        comments,
        onRemoveComment: noop,
        onClearAll: noop,
        onSendToAgent: noop
      })
    );

    expect(barHtml).toContain('data-testid="diff-inline-comment-bar"');
    expect(barHtml).toContain('data-batch-count="3"');
    expect(barHtml).toContain('data-action="send-diff-comments"');
    expect(barHtml).toContain('发送批注让 Agent 修复');
    expect(barHtml).toContain('router.ts:2');
    expect(barHtml).toContain('config.ts:4');
  });
});

describe('Phase 3C FileExplorerPane Line Highlight & ArtifactPreviewPane Decomposition', () => {
  it('highlights the target scrollLine in FileExplorerPane for terminal path:line jumps', () => {
    const sampleCode = [
      'export function calculateTotal(items: number[]) {',
      '  let total = 0;',
      '  for (const item of items) {',
      '    total += item;',
      '  }',
      '  return total;',
      '}'
    ].join('\n');

    const html = renderToStaticMarkup(
      createElement(FileExplorerPane, {
        locale: 'zh-CN',
        projectName: 'FugueDemo',
        width: 580,
        activeTabId: 'tab-file-1',
        activeFilePath: 'src/math.ts',
        scrollLine: 4,
        activeFileEntry: {
          data: {
            path: 'src/math.ts',
            content: sampleCode,
            lineCount: 7,
            binary: false,
            truncated: false
          }
        },
        fileTree: SAMPLE_FILE_TREE,
        gitDiff: SAMPLE_GIT_DIFF,
        treeLoading: false,
        copiedKey: null,
        onCopyWithFeedback: noop,
        onReloadFile: noop,
        onRefreshTree: noop,
        onOpenFileFromTree: noop,
        onSaveScrollLine: noop,
        onOpenCitation: noop
      })
    );

    expect(html).toContain('data-testid="file-explorer-pane"');
    expect(html).toContain('data-testid="file-code-viewer"');
    expect(html).toContain('data-highlighted-line="4"');
    expect(html).toContain('data-line-number="4" data-line-highlighted="true"');
    expect(html).not.toContain('data-line-number="2" data-line-highlighted="true"');
  });

  it('renders ArtifactPreviewPane cleanly across Mermaid, HTML, and syntax-highlighted Code views', () => {
    const mermaidSrc = 'graph LR\n  A[Client] --> B[Gateway]\n  B --> C[Engine]';
    const mermaidDoc = buildOfflineMermaidPreviewHtml(mermaidSrc, true);
    expect(mermaidDoc).toContain('renderFlowchart');
    expect(mermaidDoc).toContain('renderSequence');
    expect(mermaidDoc).not.toContain('https://cdn');

    const htmlFragmentDoc = buildArtifactSrcDoc('html', '<main><h1>Preview</h1></main>', false);
    expect(htmlFragmentDoc).toContain('<!DOCTYPE html>');
    expect(htmlFragmentDoc).toContain('<h1>Preview</h1>');

    const previewMarkup = renderToStaticMarkup(
      createElement(ArtifactPreviewPane, {
        locale: 'zh-CN',
        title: 'System Flow',
        lang: 'mermaid',
        code: mermaidSrc,
        onRequestTweak: noop
      })
    );
    expect(previewMarkup).toContain('data-testid="artifact-preview-pane"');
    expect(previewMarkup).toContain('sandbox="allow-scripts"');
    expect(previewMarkup).toContain('Mermaid');
    expect(previewMarkup).toContain('data-testid="artifact-tweak-bar"');

    const codeMarkup = renderToStaticMarkup(
      createElement(ArtifactPreviewPane, {
        locale: 'en',
        title: 'Landing Hero',
        lang: 'html',
        code: '<section class="hero">\n  <h1>Hello Fugue</h1>\n</section>',
        initialViewMode: 'code'
      })
    );
    expect(codeMarkup).toContain('data-testid="artifact-code-view"');
    expect(codeMarkup).toContain('Hello Fugue');
    expect(codeMarkup).not.toContain('<iframe');
  });
});
