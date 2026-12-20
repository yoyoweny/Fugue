import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  createEventEnvelope,
  type AcpAgentDescriptor,
  type AgentInstanceSummary,
  type ProjectWorkspace,
  type WorkspaceRevertDiffHunkInput,
  type WorkspaceRevertDiffHunkRpcResult
} from '@fugue/protocol';
import { DaemonGatewayClient } from './services/daemon-client';
import { createEmptyWorkbenchDataset, type ChatTurnMessage, type WorkbenchDataset } from './state/demo-data';
import {
  DIFF_UNDO_TOAST_DURATION_MS,
  WorkbenchStore,
  deriveAcpAgentHealth,
  deriveAcpHealthMap,
  useActiveAgentState,
  useAgentMessages,
  useWorkbenchSelector
} from './state/workbench-store';

interface CapturedRpcCall {
  method: string;
  params: Record<string, unknown> | undefined;
}

function createTwoAgentDataset(): WorkbenchDataset {
  const base = createEmptyWorkbenchDataset();
  const project: ProjectWorkspace = {
    projectId: 'proj-phase3a',
    name: 'Phase 3A Workspace',
    workspaceRoot: '/workspace/phase3a',
    createdAt: 1_700_000_000_000
  };
  const fgAgent: AgentInstanceSummary = {
    agentId: 'agent-fg',
    projectId: project.projectId,
    displayName: 'Foreground Architect',
    engineType: 'native',
    modelId: 'gpt-4.1',
    isolationMode: 'shared_tree',
    lifecycleState: 'WAITING',
    createdAt: 1_700_000_000_100
  };
  const bgAgent: AgentInstanceSummary = {
    agentId: 'agent-bg',
    projectId: project.projectId,
    displayName: 'Background Worker',
    engineType: 'native',
    modelId: 'gpt-4.1',
    isolationMode: 'git_worktree',
    lifecycleState: 'WORKING',
    createdAt: 1_700_000_000_200
  };
  const fgMsg1: ChatTurnMessage = {
    id: 'msg-fg-1',
    projectId: project.projectId,
    agentId: fgAgent.agentId,
    runId: 'run-fg-0',
    role: 'user',
    kind: 'chat',
    turn: 1,
    text: 'Keep foreground reference stable',
    createdAt: 1_700_000_001_000
  };
  const fgMsg2: ChatTurnMessage = {
    id: 'msg-fg-2',
    projectId: project.projectId,
    agentId: fgAgent.agentId,
    runId: 'run-fg-0',
    role: 'assistant',
    kind: 'chat',
    turn: 1,
    text: 'Foreground bucket initialized.',
    streaming: false,
    createdAt: 1_700_000_002_000
  };
  const bgMsg1: ChatTurnMessage = {
    id: 'msg-bg-1',
    projectId: project.projectId,
    agentId: bgAgent.agentId,
    runId: 'run-bg-1',
    role: 'user',
    kind: 'chat',
    turn: 1,
    text: 'Inspect diff in background',
    createdAt: 1_700_000_003_000
  };

  return {
    ...base,
    projects: [project],
    agents: [fgAgent, bgAgent],
    messages: [fgMsg1, fgMsg2, bgMsg1]
  };
}

function attachMockLiveClient(
  store: WorkbenchStore,
  handler: (method: string, params: Record<string, unknown> | undefined) => unknown
): CapturedRpcCall[] {
  const calls: CapturedRpcCall[] = [];
  const client = new DaemonGatewayClient({
    baseUrl: 'http://127.0.0.1:4199',
    daemonToken: 'test-token-phase3a',
    fetchImpl: async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/events')) {
        const stream = new ReadableStream<Uint8Array>({
          start() {
            // Keep SSE open cleanly until `store.dispose()` aborts/cancels it.
          },
          cancel() {
            // Clean teardown on dispose.
          }
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' }
        });
      }

      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const parsed = JSON.parse(rawBody) as {
        id: number;
        method: string;
        params?: Record<string, unknown>;
      };
      calls.push({ method: parsed.method, params: parsed.params });
      const result = handler(parsed.method, parsed.params);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });

  const internalStore = store as unknown as {
    client?: DaemonGatewayClient;
    setState: (
      updater: (
        prev: ReturnType<WorkbenchStore['getSnapshot']>
      ) => ReturnType<WorkbenchStore['getSnapshot']>
    ) => void;
  };
  internalStore.client = client;
  internalStore.setState((prev) => ({ ...prev, connectionMode: 'live' }));
  return calls;
}

describe('Phase 3A WorkbenchStore slices & capabilities', () => {
  it('isolates per-agent message buckets (messagesByAgentId) with strict === foreground stability during background streaming', () => {
    const store = new WorkbenchStore(createTwoAgentDataset());
    try {
      store.selectAgent('agent-fg');
      const before = store.getSnapshot();
      expect(before.activeAgentId).toBe('agent-fg');
      expect(before.messagesByAgent).toBe(before.messagesByAgentId);

      const fgBucketBefore = before.messagesByAgentId['agent-fg'];
      const bgBucketBefore = before.messagesByAgentId['agent-bg'];
      expect(fgBucketBefore).toHaveLength(2);
      expect(bgBucketBefore).toHaveLength(1);

      // Stream background worker thinking + text deltas and flush
      store.ingestEnvelope(
        createEventEnvelope({
          projectId: 'proj-phase3a',
          agentId: 'agent-bg',
          runId: 'run-bg-1',
          seq: 11,
          timestamp: 1_700_000_010_000,
          payload: {
            type: 'message.delta',
            turn: 1,
            channel: 'thinking',
            delta: 'Checking files...'
          }
        })
      );
      store.ingestEnvelope(
        createEventEnvelope({
          projectId: 'proj-phase3a',
          agentId: 'agent-bg',
          runId: 'run-bg-1',
          seq: 12,
          timestamp: 1_700_000_010_050,
          payload: {
            type: 'message.delta',
            turn: 1,
            channel: 'text',
            delta: 'Background patch '
          }
        })
      );
      store.flushStreamDeltas();

      const afterFirstFlush = store.getSnapshot();
      expect(afterFirstFlush.messagesByAgent).toBe(afterFirstFlush.messagesByAgentId);
      // Foreground array reference MUST stay strictly === identical!
      expect(afterFirstFlush.messagesByAgentId['agent-fg']).toBe(fgBucketBefore);
      expect(afterFirstFlush.messagesByAgent['agent-fg']).toBe(fgBucketBefore);
      // Background bucket updated with coalesced streaming message
      const bgAfterFirst = afterFirstFlush.messagesByAgentId['agent-bg'];
      expect(bgAfterFirst).not.toBe(bgBucketBefore);
      expect(bgAfterFirst).toHaveLength(2);
      expect(bgAfterFirst?.[1]?.thinking).toBe('Checking files...');
      expect(bgAfterFirst?.[1]?.text).toBe('Background patch ');

      // Second background flush must STILL preserve foreground array reference equality
      store.ingestEnvelope(
        createEventEnvelope({
          projectId: 'proj-phase3a',
          agentId: 'agent-bg',
          runId: 'run-bg-1',
          seq: 13,
          timestamp: 1_700_000_010_100,
          payload: {
            type: 'message.delta',
            turn: 1,
            channel: 'text',
            delta: 'completed.'
          }
        })
      );
      store.flushStreamDeltas();

      const afterSecondFlush = store.getSnapshot();
      expect(afterSecondFlush.messagesByAgentId['agent-fg']).toBe(fgBucketBefore);
      expect(afterSecondFlush.messagesByAgentId['agent-bg']?.[1]?.text).toBe(
        'Background patch completed.'
      );
    } finally {
      store.dispose();
    }
  });

  it('threads Plan -> Build executionMode from setAgentExecutionMode and per-call overrides into session.send RPC', async () => {
    const store = new WorkbenchStore(createTwoAgentDataset());
    try {
      const calls = attachMockLiveClient(store, (method) => {
        if (method === 'session.send') {
          return { accepted: true, runId: 'srv-run-1' };
        }
        return {};
      });

      // Default mode is 'build'
      expect(store.getAgentExecutionMode('agent-fg')).toBe('build');

      // Switch to 'plan' and send prompt
      store.setAgentExecutionMode('agent-fg', 'plan');
      expect(store.getAgentExecutionMode('agent-fg')).toBe('plan');
      expect(store.getSnapshot().executionModeByAgent['agent-fg']).toBe('plan');

      await store.sendPrompt('Draft a safe refactoring plan', { agentId: 'agent-fg' });
      const planCall = calls.find((c) => c.method === 'session.send');
      expect(planCall?.params?.executionMode).toBe('plan');
      expect(planCall?.params?.agentId).toBe('agent-fg');

      // Finish run cleanly before switching to 'build'
      store.ingestEnvelope(
        createEventEnvelope({
          projectId: 'proj-phase3a',
          agentId: 'agent-fg',
          runId: 'srv-run-1',
          seq: 20,
          timestamp: Date.now(),
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
          }
        })
      );

      store.setAgentExecutionMode('agent-fg', 'build');
      expect(store.getAgentExecutionMode('agent-fg')).toBe('build');

      await store.sendPrompt('Execute the refactor', { agentId: 'agent-fg' });
      const sendCalls = calls.filter((c) => c.method === 'session.send');
      expect(sendCalls).toHaveLength(2);
      expect(sendCalls[1]?.params?.executionMode).toBe('build');

      // Per-call override does not overwrite persisted agent mode
      await store.sendPrompt('Double-check plan only', {
        agentId: 'agent-fg',
        executionMode: 'plan'
      });
      const sendCallsAfterOverride = calls.filter((c) => c.method === 'session.send');
      expect(sendCallsAfterOverride[2]?.params?.executionMode).toBe('plan');
      expect(store.getAgentExecutionMode('agent-fg')).toBe('build');

      // Approving a plan transitions Plan -> Build and sends executionMode: 'build'
      store.setAgentExecutionMode('agent-fg', 'plan');
      await store.approveAgentPlan('agent-fg');
      expect(store.getAgentExecutionMode('agent-fg')).toBe('build');
      const sendCallsAfterApprove = calls.filter((c) => c.method === 'session.send');
      expect(sendCallsAfterApprove[3]?.params?.executionMode).toBe('build');
    } finally {
      store.dispose();
    }
  });

  it('forwards allowDirectoryScope to session.approveTool RPC while preserving backward-compatible signature', async () => {
    const store = new WorkbenchStore(createTwoAgentDataset());
    try {
      const calls = attachMockLiveClient(store, (method) => {
        if (method === 'session.approveTool') {
          return { ok: true };
        }
        return {};
      });

      store.ingestEnvelope(
        createEventEnvelope({
          projectId: 'proj-phase3a',
          agentId: 'agent-fg',
          runId: 'run-approve-1',
          seq: 31,
          timestamp: 1_700_000_020_000,
          payload: {
            type: 'tool.approval_required',
            callId: 'call-dir-scope-1',
            toolName: 'write_file',
            args: { path: 'apps/desktop/src/App.tsx' }
          }
        })
      );

      expect(store.getSnapshot().approvals).toHaveLength(1);
      expect(store.getSnapshot().approvals[0]?.status).toBe('pending');

      await store.resolveToolApproval(
        'call-dir-scope-1',
        true,
        'Allow edits in desktop source tree',
        false,
        'apps/desktop/src'
      );

      const approveCall = calls.find((c) => c.method === 'session.approveTool');
      expect(approveCall?.params).toEqual({
        projectId: 'proj-phase3a',
        agentId: 'agent-fg',
        runId: 'run-approve-1',
        callId: 'call-dir-scope-1',
        approved: true,
        feedback: 'Allow edits in desktop source tree',
        allowDirectoryScope: 'apps/desktop/src'
      });

      const resolved = store.getSnapshot().approvals.find((a) => a.callId === 'call-dir-scope-1');
      expect(resolved?.status).toBe('approved');
      expect(resolved?.allowDirectoryScope).toBe('apps/desktop/src');
    } finally {
      store.dispose();
    }
  });

  it('reverts a diff hunk via workspace.revertDiffHunk, sets a 4s diffUndoToast, supports undoLastDiffRevert, and auto-dismisses after 4s', async () => {
    vi.useFakeTimers();
    const store = new WorkbenchStore(createTwoAgentDataset(), { workspaceDiffDebounceMs: 0 });
    try {
      let gitDiffCalls = 0;
      const calls = attachMockLiveClient(store, (method, params) => {
        if (method === 'workspace.revertDiffHunk') {
          if (params?.hunk) {
            const res: WorkspaceRevertDiffHunkRpcResult = {
              ok: true,
              filePath: String(params.filePath ?? 'src/index.ts'),
              undoToken: 'undo-tok-42',
              undoText: 'const version = 2;\n'
            };
            return res;
          }
          const undoRes: WorkspaceRevertDiffHunkRpcResult = {
            ok: true,
            filePath: String(params?.filePath ?? 'src/index.ts')
          };
          return undoRes;
        }
        if (method === 'workspace.gitDiff') {
          gitDiffCalls += 1;
          return { isGitRepo: true, branch: 'main', files: [] };
        }
        return {};
      });

      const hunk: WorkspaceRevertDiffHunkInput = {
        header: '@@ -1,2 +1,2 @@',
        oldStart: 1,
        oldCount: 2,
        newStart: 1,
        newCount: 2,
        lines: ['-const version = 1;', '+const version = 2;', ' export default version;']
      };

      const revertRes = await store.revertDiffHunk({
        projectId: 'proj-phase3a',
        agentId: 'agent-fg',
        filePath: 'src/index.ts',
        hunk
      });

      expect(revertRes.ok).toBe(true);
      expect(calls[0]?.method).toBe('workspace.revertDiffHunk');
      expect(calls[0]?.params).toEqual({
        projectId: 'proj-phase3a',
        agentId: 'agent-fg',
        filePath: 'src/index.ts',
        hunk
      });
      expect(gitDiffCalls).toBe(1);

      const toast = store.getSnapshot().diffUndoToast;
      expect(toast).not.toBeNull();
      expect(toast?.filePath).toBe('src/index.ts');
      expect(toast?.undoToken).toBe('undo-tok-42');
      expect(toast?.undoText).toBe('const version = 2;\n');
      expect((toast?.expiresAt ?? 0) - (toast?.createdAt ?? 0)).toBe(DIFF_UNDO_TOAST_DURATION_MS);

      // Undo restores via undoToken & restoreText and clears the toast
      const undoRes = await store.undoLastDiffRevert();
      expect(undoRes?.ok).toBe(true);
      const revertCalls = calls.filter((c) => c.method === 'workspace.revertDiffHunk');
      expect(revertCalls).toHaveLength(2);
      expect(revertCalls[1]?.params).toEqual({
        projectId: 'proj-phase3a',
        agentId: 'agent-fg',
        filePath: 'src/index.ts',
        undoToken: 'undo-tok-42',
        restoreText: 'const version = 2;\n'
      });
      expect(store.getSnapshot().diffUndoToast).toBeNull();
      expect(gitDiffCalls).toBe(2);

      // Verify 4-second auto-dismiss timer
      await store.revertDiffHunk({
        projectId: 'proj-phase3a',
        agentId: 'agent-fg',
        filePath: 'src/index.ts',
        hunk
      });
      expect(store.getSnapshot().diffUndoToast).not.toBeNull();
      vi.advanceTimersByTime(DIFF_UNDO_TOAST_DURATION_MS - 1);
      expect(store.getSnapshot().diffUndoToast).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(store.getSnapshot().diffUndoToast).toBeNull();

      // Verify explicit manual dismissDiffUndoToast
      await store.revertDiffHunk({
        projectId: 'proj-phase3a',
        agentId: 'agent-fg',
        filePath: 'src/index.ts',
        hunk
      });
      expect(store.getSnapshot().diffUndoToast).not.toBeNull();
      store.dismissDiffUndoToast();
      expect(store.getSnapshot().diffUndoToast).toBeNull();
    } finally {
      store.dispose();
      vi.useRealTimers();
    }
  });

  it('supports fine-grained React 19 selectors (useWorkbenchSelector, useAgentMessages, useActiveAgentState)', () => {
    const store = new WorkbenchStore(createTwoAgentDataset());
    try {
      store.setAgentExecutionMode('agent-fg', 'plan');

      function SelectorProbe() {
        const activeState = useActiveAgentState(store);
        const fgMessages = useAgentMessages(store, 'agent-fg');
        const emptyMessages = useAgentMessages(store, 'agent-missing');
        const projectCount = useWorkbenchSelector(store, (s) => s.projects.length);
        return createElement(
          'div',
          null,
          `agent=${activeState.activeAgentId};mode=${activeState.executionMode};fg=${fgMessages.length};empty=${emptyMessages.length};projects=${projectCount}`
        );
      }

      const initialMarkup = renderToStaticMarkup(createElement(SelectorProbe));
      expect(initialMarkup).toContain('agent=agent-fg;mode=plan;fg=2;empty=0;projects=1');

      // Store subscription triggers on updates and unsubscribes cleanly
      let notifications = 0;
      const unsubscribe = store.subscribe(() => {
        notifications += 1;
      });
      store.setAgentExecutionMode('agent-fg', 'build');
      expect(notifications).toBe(1);

      const updatedMarkup = renderToStaticMarkup(createElement(SelectorProbe));
      expect(updatedMarkup).toContain('agent=agent-fg;mode=build;fg=2;empty=0;projects=1');

      unsubscribe();
      store.setAgentExecutionMode('agent-fg', 'plan');
      expect(notifications).toBe(1);
    } finally {
      store.dispose();
    }
  });

  it('derives structured ACP preset health statuses for available, missing_binary, auth_required, disabled, and error', () => {
    const caps = {
      supportsInteractiveApproval: true,
      supportsSessionHistory: true,
      supportsMidRunModelSwitch: true,
      supportsTokenUsage: true
    };
    const descriptors: AcpAgentDescriptor[] = [
      {
        id: 'claude-code',
        presetId: 'claude-code',
        engineType: 'acp:claude-code',
        displayName: 'Claude Code',
        enabled: true,
        available: true,
        command: 'claude',
        args: ['--acp'],
        detail: 'Claude Code v1.2 ready',
        capabilities: caps
      },
      {
        id: 'codex',
        presetId: 'codex',
        engineType: 'acp:codex',
        displayName: 'Codex',
        enabled: true,
        available: false,
        command: 'codex',
        args: ['--acp'],
        detail: 'spawn codex ENOENT: command not found',
        capabilities: caps
      },
      {
        id: 'gemini',
        presetId: 'gemini',
        engineType: 'acp:gemini',
        displayName: 'Gemini CLI',
        enabled: true,
        available: false,
        command: 'gemini',
        args: ['--experimental-acp'],
        detail: 'HTTP 401 unauthorized: please login to continue',
        capabilities: caps
      },
      {
        id: 'dsh',
        presetId: 'dsh',
        engineType: 'acp:dsh',
        displayName: 'DeepSeek Harness',
        enabled: false,
        available: false,
        command: 'dsh',
        args: ['--profile', 'acp'],
        capabilities: caps
      },
      {
        id: 'opencode',
        presetId: 'opencode',
        engineType: 'acp:opencode',
        displayName: 'OpenCode',
        enabled: true,
        available: false,
        command: 'opencode',
        args: ['acp'],
        detail: 'ACP stdio handshake timed out after 5000ms',
        capabilities: caps
      }
    ];

    expect(deriveAcpAgentHealth(descriptors[0]!)).toMatchObject({
      id: 'claude-code',
      status: 'available',
      ready: true
    });
    expect(deriveAcpAgentHealth(descriptors[1]!)).toMatchObject({
      id: 'codex',
      status: 'missing_binary',
      ready: false
    });
    expect(deriveAcpAgentHealth(descriptors[1]!).guidance).toContain('codex');

    expect(deriveAcpAgentHealth(descriptors[2]!)).toMatchObject({
      id: 'gemini',
      status: 'auth_required',
      ready: false
    });
    expect(deriveAcpAgentHealth(descriptors[2]!).guidance).toContain('gemini auth');

    expect(deriveAcpAgentHealth(descriptors[3]!)).toMatchObject({
      id: 'dsh',
      status: 'disabled',
      ready: false
    });
    expect(deriveAcpAgentHealth(descriptors[3]!).guidance).toBeTruthy();

    expect(deriveAcpAgentHealth(descriptors[4]!)).toMatchObject({
      id: 'opencode',
      status: 'error',
      ready: false
    });

    const healthMap = deriveAcpHealthMap(descriptors);
    expect(Object.keys(healthMap)).toEqual(['claude-code', 'codex', 'gemini', 'dsh', 'opencode']);

    // Verify WorkbenchStore automatically recomputes acpHealthById and resolves by id or engineType
    const store = new WorkbenchStore(undefined, { demoMode: false });
    try {
      expect(store.getSnapshot().projects).toHaveLength(0);
      expect(store.getSnapshot().messages).toHaveLength(0);
      expect(store.getSnapshot().messagesByAgentId).toEqual({});

      const internalStore = store as unknown as {
        setState: (
          updater: (
            prev: ReturnType<WorkbenchStore['getSnapshot']>
          ) => ReturnType<WorkbenchStore['getSnapshot']>
        ) => void;
      };
      internalStore.setState((prev) => ({ ...prev, acpAgents: descriptors }));

      expect(store.getSnapshot().acpHealthById['claude-code']?.status).toBe('available');
      expect(store.getAcpAgentHealth('codex')?.status).toBe('missing_binary');
      expect(store.getAcpAgentHealth('acp:gemini')?.status).toBe('auth_required');
      expect(store.getAcpAgentHealth('acp:dsh')?.status).toBe('disabled');
      expect(store.getAcpAgentHealth('opencode')?.status).toBe('error');
    } finally {
      store.dispose();
    }
  });
});
