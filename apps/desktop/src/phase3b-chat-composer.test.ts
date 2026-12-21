import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  type AgentInstanceSummary,
  type AgentPlanSnapshot,
  type PersistedToolStep,
  type ProjectWorkspace,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import {
  ChatStage,
  computeVirtualMessageRange,
  resolveStageViewState,
  type ChatStageProps
} from './components/ChatStage';
import { MarkdownContent, parseMarkdownBlocks } from './components/MarkdownContent';
import {
  ApprovalCardsList,
  deriveApprovalDirectoryScope,
  invokeApprovalDecision
} from './components/chat/ApprovalChoiceCards';
import { filterSlashCommands } from './components/chat/ChatComposer';
import { PermissionModeSelector } from './components/chat/composer/PermissionModeSelector';
import { getMessages } from './i18n';
import { computeSweetSpotGauge } from './state/inspector-metrics';
import {
  MAX_COLLAPSED_TOOL_OUTPUT_LINES,
  ThinkingBlock,
  ToolTimelineBlock,
  truncateToolOutput
} from './components/chat/ToolStepTimeline';
import type { ChatTurnMessage, PendingToolApproval } from './state/workbench-types';

const SAMPLE_PROJECT: ProjectWorkspace = {
  projectId: 'proj-p3b',
  name: 'FugueCore',
  workspaceRoot: '/workspace/FugueCore',
  createdAt: 1_000
};

const SAMPLE_MODEL: ProviderModelConfigItem = {
  modelId: 'deepseek-flash',
  displayName: 'DeepSeek Flash',
  provider: 'openai-compat',
  providerId: 'deepseek',
  dialect: 'deepseek-reasoning',
  enabled: true,
  maxContextWindow: 1_048_576,
  effectiveContextLimit: 512_000,
  maxOutputTokens: 65_536,
  trustDomain: 'public_cloud'
};

function makeAgent(overrides?: Partial<AgentInstanceSummary>): AgentInstanceSummary {
  return {
    agentId: 'ag-p3b',
    projectId: SAMPLE_PROJECT.projectId,
    displayName: 'Builder',
    engineType: 'native',
    modelId: SAMPLE_MODEL.modelId,
    isolationMode: 'shared_tree',
    lifecycleState: 'WAITING',
    createdAt: 1_001,
    ...overrides
  };
}

function makeBaseStageProps(overrides?: Partial<ChatStageProps>): ChatStageProps {
  const noop = () => {};
  const agent = makeAgent();
  return {
    locale: 'zh-CN',
    activeAgent: agent,
    projects: [SAMPLE_PROJECT],
    allAgents: [agent],
    projectAgents: [agent],
    enabledModels: [SAMPLE_MODEL],
    enabledBridges: [],
    models: [],
    sendShortcut: 'enter',
    reasoningEffort: 'default',
    permissionPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
    messages: [],
    diffs: [],
    approvals: [],
    onSendPrompt: noop,
    onOpenCitation: noop,
    onResolveApproval: noop,
    onSelectAgent: noop,
    onOpenSettings: noop,
    onOpenInspector: noop,
    onNewStandaloneChat: noop,
    onUpdateAgentConfig: async () => {},
    ...overrides
  };
}

function buildConversationMessages(count: number): ChatTurnMessage[] {
  const out: ChatTurnMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    const isUser = i % 2 === 0;
    out.push({
      id: `msg-${i}`,
      projectId: SAMPLE_PROJECT.projectId,
      agentId: 'ag-p3b',
      role: isUser ? 'user' : 'assistant',
      turn: Math.floor(i / 2) + 1,
      text: isUser ? `User turn #${i}` : `Assistant detailed reply #${i} with markdown summary.`,
      createdAt: 10_000 + i * 1_000
    });
  }
  return out;
}

describe('Phase 3B Chat Stage, Virtualization, Folding, Composer & Directory Approvals', () => {
  it('enforces the strict 3-state stage machine and virtualizes 250-message threads', () => {
    expect(
      resolveStageViewState({ hasAnyActiveModel: false, messagesCount: 0, isDraftMode: true })
    ).toBe('cold-empty');
    expect(
      resolveStageViewState({ hasAnyActiveModel: true, messagesCount: 0, isDraftMode: true })
    ).toBe('ready-draft');
    expect(
      resolveStageViewState({ hasAnyActiveModel: true, messagesCount: 4, isDraftMode: false })
    ).toBe('active-thread');

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // State 1 · Cold Empty: <= 2 CTAs, centered 40px mark, no composer textarea, no wizard wall
      const coldHtml = renderToStaticMarkup(
        createElement(
          ChatStage,
          makeBaseStageProps({
            activeAgent: null,
            newChatDraft: {
              projectId: null,
              baseBranch: null,
              engineType: 'native',
              modelId: '',
              reasoningEffort: 'default',
              isolationMode: 'shared_tree'
            },
            enabledModels: [],
            enabledBridges: [],
            acpAgents: [],
            messages: []
          })
        )
      );
      expect(coldHtml).toContain('data-testid="cold-empty-stage"');
      expect(coldHtml).toContain('连接本机智能体或模型');
      expect(coldHtml).toContain('一键扫描本机智能体');
      expect(coldHtml).toContain('添加 API 密钥或登录账号');
      const coldButtons = coldHtml.match(/<button\b/g) ?? [];
      expect(coldButtons.length).toBeLessThanOrEqual(2);
      expect(coldHtml).not.toContain('<textarea');

      // State 2 · Ready Draft: <= 3 soft suggestion pills + single-line project chip when bound
      const draftHtml = renderToStaticMarkup(
        createElement(
          ChatStage,
          makeBaseStageProps({
            activeAgent: null,
            newChatDraft: {
              projectId: SAMPLE_PROJECT.projectId,
              baseBranch: 'feat/phase-3b',
              engineType: 'native',
              modelId: SAMPLE_MODEL.modelId,
              reasoningEffort: 'default',
              isolationMode: 'shared_tree'
            },
            draftProjectGit: {
              projectId: SAMPLE_PROJECT.projectId,
              isGitRepo: true,
              currentBranch: 'feat/phase-3b',
              branches: ['main', 'feat/phase-3b'],
              worktreeSupported: true
            },
            messages: []
          })
        )
      );
      expect(draftHtml).toContain('data-testid="ready-draft-stage"');
      expect(draftHtml).toContain('有什么可以帮你？');
      expect(draftHtml).toContain('data-testid="stage-project-chip"');
      expect(draftHtml).toContain('FugueCore');
      expect(draftHtml).toContain('feat/phase-3b');
      const suggestionPills = draftHtml.match(/data-testid="draft-suggestion-pill"/g) ?? [];
      expect(suggestionPills.length).toBeGreaterThan(0);
      expect(suggestionPills.length).toBeLessThanOrEqual(3);

      // State 3 · Active Thread with 250 messages: virtualized DOM mounts << 250 rows
      const msgs250 = buildConversationMessages(250);
      const longHtml = renderToStaticMarkup(
        createElement(
          ChatStage,
          makeBaseStageProps({
            messages: msgs250
          })
        )
      );
      expect(longHtml).toContain('data-testid="virtual-message-list"');
      expect(longHtml).toContain('data-virtual-total="250"');
      const mountedRows = longHtml.match(/data-message-row-id="/g) ?? [];
      expect(mountedRows.length).toBeGreaterThan(0);
      expect(mountedRows.length).toBeLessThan(40);
      expect(longHtml).toContain('data-virtual-spacer="top"');
      expect(longHtml).toContain('data-message-row-id="msg-249"');
      expect(longHtml).not.toContain('data-message-row-id="msg-0"');
      // Long chat (>= 8 messages) mounts conditional right-edge hover TurnMinimap
      expect(longHtml).toContain('data-testid="turn-minimap-zone"');

      // Short chat (< 8 messages) hides TurnMinimap completely
      const shortHtml = renderToStaticMarkup(
        createElement(
          ChatStage,
          makeBaseStageProps({
            messages: buildConversationMessages(4)
          })
        )
      );
      expect(shortHtml).not.toContain('data-testid="turn-minimap-zone"');

      // PlanActionBar renders flat numbered steps + Confirm & Build / Revise buttons
      const plan: AgentPlanSnapshot = {
        agentId: 'ag-p3b',
        title: 'Refactor Stage',
        awaitingApproval: true,
        updatedAt: 200,
        steps: [
          { id: 's1', title: 'Split modules', status: 'completed' },
          { id: 's2', title: 'Add virtualization', status: 'pending' }
        ]
      };
      const planHtml = renderToStaticMarkup(
        createElement(
          ChatStage,
          makeBaseStageProps({
            executionMode: 'plan',
            messages: buildConversationMessages(2),
            activePlan: plan
          })
        )
      );
      expect(planHtml).toContain('data-testid="plan-action-bar"');
      expect(planHtml).toContain('确认方案并开始执行（切至 Build）');
      expect(planHtml).toContain('补充修改意见');
    } finally {
      consoleErrorSpy.mockRestore();
    }

    // Pure virtual range binary search sanity across scroll positions
    const heights = Array.from({ length: 250 }, () => 140);
    const midRange = computeVirtualMessageRange({
      heights,
      scrollTop: 14_000,
      viewportHeight: 700,
      overscan: 4,
      anchorBottom: false
    });
    expect(midRange.startIndex).toBeGreaterThan(80);
    expect(midRange.endIndex).toBeLessThan(120);
    expect(midRange.topPadding).toBeGreaterThan(0);
    expect(midRange.bottomPadding).toBeGreaterThan(0);
  });

  it('folds completed ThinkingBlock, collapses consecutive non-failed tools, auto-expands failed tools, and truncates >12-line outputs', () => {
    // 1. Completed ThinkingBlock auto-collapses into "已思考 X 秒"
    const collapsedThinkHtml = renderToStaticMarkup(
      createElement(ThinkingBlock, {
        thinking: 'Step 1: analyze architecture\nStep 2: verify constraints',
        hasText: true,
        streaming: false,
        durationMs: 4_200,
        locale: 'zh-CN'
      })
    );
    expect(collapsedThinkHtml).toContain('data-thinking-collapsed="true"');
    expect(collapsedThinkHtml).toContain('aria-expanded="false"');
    expect(collapsedThinkHtml).toContain('已思考 4 秒');
    expect(collapsedThinkHtml).not.toContain('Step 1: analyze architecture');

    // Actively streaming ThinkingBlock shows lightweight 2-line preview
    const liveThinkHtml = renderToStaticMarkup(
      createElement(ThinkingBlock, {
        thinking: 'Line 1 reasoning\nLine 2 reasoning\nLine 3 hidden in preview',
        hasText: false,
        streaming: true,
        isActivelyThinking: true,
        locale: 'zh-CN'
      })
    );
    expect(liveThinkHtml).toContain('data-testid="thinking-live-preview"');
    expect(liveThinkHtml).toContain('Line 1 reasoning');

    // 2. Consecutive >= 2 non-failed tools auto-collapse into a single-line summary
    const okSteps: PersistedToolStep[] = [
      {
        callId: 'c-read-1',
        toolName: 'read_file',
        args: { path: 'src/a.ts' },
        status: 'completed',
        ok: true,
        startedAt: 100,
        finishedAt: 140
      },
      {
        callId: 'c-read-2',
        toolName: 'read_file',
        args: { path: 'src/b.ts' },
        status: 'completed',
        ok: true,
        startedAt: 150,
        finishedAt: 190
      },
      {
        callId: 'c-edit-1',
        toolName: 'edit_file',
        args: { path: 'src/a.ts' },
        status: 'completed',
        ok: true,
        startedAt: 200,
        finishedAt: 250
      }
    ];
    const collapsedToolsHtml = renderToStaticMarkup(
      createElement(ToolTimelineBlock, {
        steps: okSteps,
        locale: 'zh-CN',
        streaming: false
      })
    );
    expect(collapsedToolsHtml).toContain('data-tool-group-collapsed="true"');
    expect(collapsedToolsHtml).toContain('已完成 3 项操作');
    expect(collapsedToolsHtml).not.toContain('data-testid="tool-step-row"');

    // 3. Any failed tool auto-expands with root cause + >12-line output truncated with expand toggle
    const twentyLines = Array.from({ length: 20 }, (_, i) =>
      i === 2 ? 'Error: command exited with code 1' : `output line ${i + 1}`
    ).join('\n');
    const truncated = truncateToolOutput(twentyLines, MAX_COLLAPSED_TOOL_OUTPUT_LINES);
    expect(truncated.truncated).toBe(true);
    expect(truncated.hiddenLines).toBe(8);
    expect(truncated.totalLines).toBe(20);

    const failedSteps: PersistedToolStep[] = [
      ...okSteps.slice(0, 2),
      {
        callId: 'c-fail-1',
        toolName: 'run_shell',
        args: { command: 'pnpm test' },
        status: 'failed',
        ok: false,
        outputPreview: twentyLines,
        startedAt: 300,
        finishedAt: 420
      }
    ];
    const mixedToolsHtml = renderToStaticMarkup(
      createElement(ToolTimelineBlock, {
        steps: failedSteps,
        locale: 'zh-CN',
        streaming: false
      })
    );
    // First 2 non-failed steps stay collapsed, while the failed step auto-expands
    expect(mixedToolsHtml).toContain('data-tool-group-collapsed="true"');
    expect(mixedToolsHtml).toContain('data-tool-group-status="failed"');
    expect(mixedToolsHtml).toContain('data-testid="tool-failure-reason"');
    expect(mixedToolsHtml).toContain('Error: command exited with code 1');
    expect(mixedToolsHtml).toContain('data-output-truncated="true"');
    expect(mixedToolsHtml).toContain('data-testid="tool-output-expand-btn"');
    expect(mixedToolsHtml).toContain('output line 12');
    expect(mixedToolsHtml).not.toContain('output line 20');
  });

  it('enforces Composer Kill List (Plan/Build pill, no default Swarm button) and keeps textarea editable during streaming & approvals', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Default composer: Plan/Build pill present, standalone Swarm button absent
      const defaultHtml = renderToStaticMarkup(
        createElement(
          ChatStage,
          makeBaseStageProps({
            executionMode: 'build',
            labsSwarmEnabled: false,
            swarmMode: false,
            onToggleSwarmMode: () => {}
          })
        )
      );
      expect(defaultHtml).toContain('data-testid="composer-execution-mode-toggle"');
      expect(defaultHtml).toContain('Build 执行');
      expect(defaultHtml).not.toContain('data-testid="composer-swarm-toggle"');
      expect(defaultHtml).not.toContain('>蜂群<');

      // /swarm slash command still works cleanly even when bottom toggle is hidden
      expect(filterSlashCommands('/sw', 'zh-CN').some((cmd) => cmd.id === 'swarm')).toBe(true);

      // Labs enabled surfaces Swarm button on demand
      const labsHtml = renderToStaticMarkup(
        createElement(
          ChatStage,
          makeBaseStageProps({
            labsSwarmEnabled: true,
            swarmMode: false,
            onToggleSwarmMode: () => {}
          })
        )
      );
      expect(labsHtml).toContain('data-testid="composer-swarm-toggle"');

      // Active streaming (WORKING): textarea is NEVER disabled; submit shows 插话纠偏 tooltip
      const streamingHtml = renderToStaticMarkup(
        createElement(
          ChatStage,
          makeBaseStageProps({
            activeAgent: makeAgent({ lifecycleState: 'WORKING' }),
            persistedDraftsByKey: { 'agent:ag-p3b': '改用更简洁的方案' },
            messages: buildConversationMessages(2)
          })
        )
      );
      const streamingTextarea = streamingHtml.match(/<textarea[^>]*>/);
      expect(streamingTextarea).not.toBeNull();
      expect(streamingTextarea?.[0]).not.toMatch(/\sdisabled(?:=|\s|>)/);
      expect(streamingHtml).toContain('title="插话纠偏"');

      // Pending approval (AWAITING_APPROVAL): textarea stays editable & submittable
      const approval: PendingToolApproval = {
        callId: 'call-1',
        projectId: SAMPLE_PROJECT.projectId,
        agentId: 'ag-p3b',
        runId: 'run-1',
        toolName: 'edit_file',
        args: { path: '/workspace/FugueCore/src/index.ts' },
        status: 'pending',
        requestedAt: 5_000
      };
      const approvalHtml = renderToStaticMarkup(
        createElement(
          ChatStage,
          makeBaseStageProps({
            activeAgent: makeAgent({ lifecycleState: 'AWAITING_APPROVAL' }),
            approvals: [approval],
            persistedDraftsByKey: { 'agent:ag-p3b': '先不要修改 index.ts' }
          })
        )
      );
      const approvalTextarea = approvalHtml.match(/<textarea[^>]*>/);
      expect(approvalTextarea).not.toBeNull();
      expect(approvalTextarea?.[0]).not.toMatch(/\sdisabled(?:=|\s|>)/);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('renders the 3-button Directory Approval Card and dispatches allowDirectoryScope into onResolveApproval', () => {
    const approval: PendingToolApproval = {
      callId: 'call-dir-1',
      projectId: SAMPLE_PROJECT.projectId,
      agentId: 'ag-p3b',
      runId: 'run-dir-1',
      toolName: 'edit_file',
      args: { filePath: '/workspace/FugueCore/src/components/App.tsx' },
      status: 'pending',
      requestedAt: 6_000
    };

    const derivedFromFile = deriveApprovalDirectoryScope(approval, [SAMPLE_PROJECT]);
    expect(derivedFromFile).toBe('/workspace/FugueCore/src/components');

    const shellApproval: PendingToolApproval = {
      ...approval,
      callId: 'call-dir-2',
      toolName: 'run_shell',
      args: { command: 'pnpm test', cwd: '/workspace/FugueCore/packages/core' }
    };
    expect(deriveApprovalDirectoryScope(shellApproval, [SAMPLE_PROJECT])).toBe(
      '/workspace/FugueCore/packages/core'
    );

    const fallbackApproval: PendingToolApproval = {
      ...approval,
      callId: 'call-dir-3',
      projectId: 'unknown-proj',
      toolName: 'run_shell',
      args: { command: 'ls' }
    };
    expect(
      deriveApprovalDirectoryScope(fallbackApproval, [SAMPLE_PROJECT], '/workspace/FallbackDir')
    ).toBe('/workspace/FallbackDir');

    const cardHtml = renderToStaticMarkup(
      createElement(ApprovalCardsList, {
        locale: 'zh-CN',
        approvals: [approval],
        activeAgent: makeAgent(),
        allAgents: [makeAgent()],
        projects: [SAMPLE_PROJECT],
        resolvedPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
        onSelectAgent: () => {},
        onResolveApproval: () => {}
      })
    );
    expect(cardHtml).toContain('允许一次');
    expect(cardHtml).toContain('本次会话放行该目录');
    expect(cardHtml).toContain('拒绝');
    expect(cardHtml).toContain('data-approval-scope="directory"');
    expect(cardHtml).toContain('data-directory-scope="/workspace/FugueCore/src/components"');

    // Verify 5th-arg allowDirectoryScope dispatch for allow_directory, allow_once, and decline
    const onResolve = vi.fn();
    invokeApprovalDecision('allow_directory', {
      key: 'proj-p3b:ag-p3b:run-dir-1:call-dir-1',
      resolvedDirectoryScope: derivedFromFile,
      onResolveApproval: onResolve
    });
    expect(onResolve).toHaveBeenLastCalledWith(
      'proj-p3b:ag-p3b:run-dir-1:call-dir-1',
      true,
      undefined,
      false,
      '/workspace/FugueCore/src/components'
    );

    invokeApprovalDecision('allow_once', {
      key: 'proj-p3b:ag-p3b:run-dir-1:call-dir-1',
      resolvedDirectoryScope: derivedFromFile,
      onResolveApproval: onResolve
    });
    expect(onResolve).toHaveBeenLastCalledWith(
      'proj-p3b:ag-p3b:run-dir-1:call-dir-1',
      true,
      undefined,
      false
    );

    invokeApprovalDecision('decline', {
      key: 'proj-p3b:ag-p3b:run-dir-1:call-dir-1',
      resolvedDirectoryScope: derivedFromFile,
      feedback: '改用只读命令',
      onResolveApproval: onResolve
    });
    expect(onResolve).toHaveBeenLastCalledWith(
      'proj-p3b:ag-p3b:run-dir-1:call-dir-1',
      false,
      '改用只读命令',
      false
    );
  });

  it('renders cached MarkdownContent with syntax highlighting, KaTeX math, citations, and legacy parseMarkdownBlocks compatibility', () => {
    const md = [
      '## Summary',
      '',
      'Result: $\\alpha + \\beta = 1$ with reference [[cite:doc-1#L10-L15]].',
      '',
      '```ts',
      'export const answer = 42;',
      '```'
    ].join('\n');

    const html = renderToStaticMarkup(
      createElement(MarkdownContent, {
        text: md,
        onOpenCitation: () => {}
      })
    );
    expect(html).toContain('class="md-h2"');
    expect(html).toContain('class="katex"');
    expect(html).toContain('cite-badge');
    expect(html).toContain('data-syntax-lang="typescript"');
    expect(html).toContain('var(--syn-keyword)');

    const legacyBlocks = parseMarkdownBlocks(md);
    expect(legacyBlocks.some((b) => b.type === 'code' && b.lang === 'ts')).toBe(true);
  });

  it('restores per-conversation permission mode quick switcher and insets the 2px context progress bar inside the rounded composer edge', () => {
    const onUpdateAgentConfig = vi.fn().mockResolvedValue(undefined);
    const onChangePermissionMode = vi.fn();

    // 1. Active thread reflects per-agent permissionMode ('ask' -> 每次确认) & insets 2px top gauge bar
    const askHtml = renderToStaticMarkup(
      createElement(
        ChatStage,
        makeBaseStageProps({
          activeAgent: makeAgent({ permissionMode: 'ask' }),
          latestGauge: computeSweetSpotGauge(6_400, { triggerThreshold: 200_000 }),
          onUpdateAgentConfig
        })
      )
    );
    expect(askHtml).toContain('data-testid="composer-permission-mode-selector"');
    expect(askHtml).toContain('data-permission-mode="ask"');
    expect(askHtml).toContain('每次确认');
    expect(askHtml).toContain('data-testid="composer-context-horizon-bar"');
    expect(askHtml).toContain('inset-x-6 top-0 h-[2px] overflow-hidden rounded-full');
    expect(askHtml).not.toContain('inset-x-0 top-0 h-[2px]');

    // 2. Draft mode reflects newChatDraft.permissionMode ('full_auto' -> 完全放行 / Full Auto)
    const draftFullAutoZh = renderToStaticMarkup(
      createElement(
        ChatStage,
        makeBaseStageProps({
          activeAgent: null,
          newChatDraft: {
            projectId: SAMPLE_PROJECT.projectId,
            baseBranch: 'main',
            engineType: 'native',
            modelId: SAMPLE_MODEL.modelId,
            reasoningEffort: 'default',
            permissionMode: 'full_auto',
            isolationMode: 'shared_tree'
          },
          messages: [],
          onChangePermissionMode
        })
      )
    );
    expect(draftFullAutoZh).toContain('data-permission-mode="full_auto"');
    expect(draftFullAutoZh).toContain('完全放行');

    const draftAutoEn = renderToStaticMarkup(
      createElement(
        ChatStage,
        makeBaseStageProps({
          locale: 'en',
          activeAgent: makeAgent({ permissionMode: 'auto' })
        })
      )
    );
    expect(draftAutoEn).toContain('data-permission-mode="auto"');
    expect(draftAutoEn).toContain('Smart Auto');

    // 3. Direct invocation of PermissionModeSelector SelectMenu.onChange dispatches mode switch
    const tree = PermissionModeSelector({
      locale: 'zh-CN',
      m: getMessages('zh-CN'),
      value: 'auto',
      defaultPolicyMode: 'auto',
      onChange: onChangePermissionMode
    });
    const selectEl = tree.props.children as { props: { onChange: (mode: 'auto' | 'ask' | 'full_auto') => void; options: Array<{ value: string; label: string }> } };
    expect(selectEl.props.options.map((o) => `${o.value}:${o.label}`)).toEqual([
      'auto:智能自动',
      'ask:每次确认',
      'full_auto:完全放行'
    ]);
    selectEl.props.onChange('full_auto');
    expect(onChangePermissionMode).toHaveBeenCalledWith('full_auto');
  });
});
