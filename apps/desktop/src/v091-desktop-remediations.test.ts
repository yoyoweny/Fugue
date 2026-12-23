import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  type AgentInstanceSummary,
  type CloudDeviceSummary
} from '@fugue/protocol';
import { ApprovalCardsList, invokeApprovalDecision } from './components/chat/ApprovalChoiceCards';
import { summarizeApprovalCard } from './components/chat/approvals/approval-helpers';
import {
  assemblePromptWithChips,
  EMPTY_COMPOSER_CHIPS,
  formatFenceAwareBlockquote,
  type ComposerChipState
} from './components/chat/composer/composer-chips-types';
import { ComposerChipStrip } from './components/chat/composer/ComposerChipStrip';
import {
  classifyAttachmentFile,
  MAX_IMAGE_ATTACHMENT_BYTES,
  MAX_RAW_IMAGE_INGEST_BYTES,
  validateImageFile
} from './components/chat/composer/constants';
import { compressBase64ImageAttachment } from './components/chat/composer/image-compress';
import {
  buildUnifiedMentionCandidates,
  flattenWorkspaceTreeEntries
} from './components/chat/composer/mentions';
import { MessageBubbleRow } from './components/chat-stage/MessageBubbleRow';
import { MidRunQueueBar } from './components/chat-stage/MidRunQueueBar';
import { PeerCollabCard } from './components/chat-stage/PeerCollabCard';
import { UserMessageRow } from './components/chat-stage/UserMessageRow';
import { ThreadRow } from './components/sidebar/ThreadRow';
import { FileExplorerPane } from './components/workbench/FileExplorerPane';
import { pathBasename, splitRelativePath } from './components/workbench/workbench-utils';
import { getMessages } from './i18n';
import { STORAGE_KEYS } from './state/helpers/preferences-storage';
import { dispatchPromptViaRemoteHost } from './state/slices/cloud-remote-relay';
import { buildTurnVersionKey } from './state/slices/quiet-power-ops';
import { handleRunAndTurnEnvelope } from './state/slices/stream-run-handlers';
import { GENERAL_PROJECT_ID, WorkbenchStore } from './state/workbench-store';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    }
  };
}

describe('v0.9.1 Desktop Remediations: Peer UX, Approvals, Relay, Palette, Retry, Queue, Media & Windows Paths', () => {
  it('renders right-aligned UserMessageRow peer chips, suppresses peer-only duplicate bubble, and handles read-only/missing peers', () => {
    const peerActive: AgentInstanceSummary = {
      agentId: 'peer-codex',
      projectId: 'proj-1',
      displayName: '架构评审',
      engineType: 'acp:codex',
      peerCollabCapability: 'bidirectional',
      modelId: 'gpt-5.3-codex',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: 100
    };

    // 1. Peer-only send with auto-duplicated "@架构评审" or empty prose suppresses text bubble
    const peerOnlyHtml = renderToStaticMarkup(
      createElement(UserMessageRow, {
        locale: 'zh-CN',
        m: getMessages('zh-CN'),
        activeAgentEngineType: 'native',
        allAgents: [peerActive],
        msg: {
          id: 'u-1',
          projectId: 'proj-1',
          agentId: 'ag-lead',
          role: 'user',
          turn: 1,
          text: '',
          referencedPeers: [
            { agentId: 'peer-codex', displayName: '架构评审', engineType: 'acp:codex', projectId: 'proj-1' }
          ],
          createdAt: 1_700_000_000_000
        },
        settledClass: '',
        timeLabel: '12:00',
        copied: false,
        canRewind: false,
        isActionBusy: false,
        onCopy: vi.fn(),
        onJumpToPeerAgent: vi.fn(),
        onOpenCitation: vi.fn(),
        onRewindToMessage: vi.fn()
      })
    );
    expect(peerOnlyHtml).toContain('data-testid="user-msg-referenced-peers"');
    expect(peerOnlyHtml).toContain('@架构评审');
    expect(peerOnlyHtml).toContain('<button');
    expect(peerOnlyHtml).not.toContain('data-testid="user-message-bubble"');

    // 2. Missing/deleted peer degrades cleanly to non-clickable opacity-65 span; context_only shows 只读
    const degradedHtml = renderToStaticMarkup(
      createElement(UserMessageRow, {
        locale: 'zh-CN',
        m: getMessages('zh-CN'),
        activeAgentEngineType: 'bridge:codex',
        allAgents: [],
        msg: {
          id: 'u-2',
          projectId: 'proj-1',
          agentId: 'ag-lead',
          role: 'user',
          turn: 2,
          text: '请总结进展',
          referencedPeers: [
            { agentId: 'deleted-peer', displayName: '旧线程', engineType: 'native' }
          ],
          createdAt: 1_700_000_000_000
        },
        settledClass: '',
        timeLabel: '12:01',
        copied: false,
        canRewind: false,
        isActionBusy: false,
        onCopy: vi.fn(),
        onJumpToPeerAgent: vi.fn(),
        onOpenCitation: vi.fn(),
        onRewindToMessage: vi.fn()
      })
    );
    expect(degradedHtml).toContain('opacity-65');
    expect(degradedHtml).toContain('只读');
    expect(degradedHtml).toContain('data-testid="user-message-bubble"');
    expect(degradedHtml).toContain('请总结进展');
  });

  it('recognizes both native read_peer_context and MCP fugue_read_peer_context in PeerCollabCard and disables archived ThreadRow drag', () => {
    const readCardHtml = renderToStaticMarkup(
      createElement(PeerCollabCard, {
        locale: 'zh-CN',
        handoff: {
          direction: 'outgoing',
          peerAgentId: 'peer-1',
          peerDisplayName: '后端主程',
          peerEngineType: 'native',
          status: 'replied',
          summary: '上下文摘要内容'
        },
        toolStep: {
          callId: 'c1',
          toolName: 'read_peer_context',
          args: { targetAgentId: 'peer-1' },
          status: 'completed',
          ok: true,
          startedAt: 10,
          finishedAt: 20
        }
      })
    );
    expect(readCardHtml).toContain('→ 已读取 后端主程');
    expect(readCardHtml).toContain('已注入只读摘要');

    const archivedAgent: AgentInstanceSummary = {
      agentId: 'ag-archived',
      projectId: 'proj-1',
      displayName: 'Archived Thread',
      engineType: 'native',
      modelId: 'gpt-4.1',
      isolationMode: 'shared_tree',
      archivedAt: 1_700_000_000_000,
      lifecycleState: 'WAITING',
      createdAt: 1_699_000_000_000
    };
    const rowHtml = renderToStaticMarkup(
      createElement(ThreadRow, {
        agent: archivedAgent,
        locale: 'en',
        m: getMessages('en'),
        isActive: false,
        isRenaming: false,
        renameDraft: '',
        isConfirmingDelete: false,
        deletingAgentId: null,
        isMenuOpen: false,
        isPinned: false,
        isUnread: false,
        needsApproval: false,
        confirmActionsRef: { current: null },
        onSelect: vi.fn(),
        onRenameDraftChange: vi.fn(),
        onCommitRename: vi.fn(),
        onCancelRename: vi.fn(),
        onConfirmDelete: vi.fn(),
        onCancelDelete: vi.fn(),
        onOpenContextMenu: vi.fn(),
        onCloseContextMenu: vi.fn()
      })
    );
    expect(rowHtml).toContain('data-draggable-peer="false"');
    expect(rowHtml).toContain('draggable="false"');
  });

  it('renders clean Cross-Project Peer Approval Card without raw tool names/JSON/directory scope and passes rememberForSession=true', () => {
    const mZh = getMessages('zh-CN');
    const summary = summarizeApprovalCard(
      'fugue_send_peer_message',
      {
        sourceProjectName: 'Frontend',
        targetProjectName: 'Backend',
        targetAgentId: 'ag-be',
        targetAgentName: '后端主程',
        targetEngineType: 'acp:claude-code',
        message: '请确认 API 字段变更是否向后兼容'
      },
      mZh,
      'zh-CN'
    );
    expect(summary.kind).toBe('peer');
    expect(summary.title).toBe('跨项目协作委托');
    expect(summary.peerMessage).toContain('API 字段变更');

    const html = renderToStaticMarkup(
      createElement(ApprovalCardsList, {
        locale: 'zh-CN',
        approvals: [
          {
            callId: 'peer-call-1',
            projectId: 'proj-fe',
            agentId: 'ag-fe',
            runId: 'run-1',
            toolName: 'send_peer_message',
            args: {
              sourceProjectName: 'Frontend',
              targetProjectName: 'Backend',
              targetAgentId: 'ag-be',
              targetAgentName: '后端主程',
              targetEngineType: 'acp:claude-code',
              message: '请确认 API 字段变更是否向后兼容'
            },
            requestedAt: 100,
            status: 'pending'
          }
        ],
        activeAgent: {
          agentId: 'ag-fe',
          projectId: 'proj-fe',
          displayName: '前端主程',
          engineType: 'native',
          modelId: 'gpt-4.1',
          isolationMode: 'shared_tree',
          lifecycleState: 'AWAITING_APPROVAL',
          createdAt: 10
        },
        resolvedPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
        onSelectAgent: vi.fn(),
        onResolveApproval: vi.fn()
      })
    );
    expect(html).toContain('跨项目协作委托');
    expect(html).toContain('Frontend');
    expect(html).toContain('Backend');
    expect(html).toContain('后端主程');
    expect(html).toContain('本次会话允许');
    expect(html).toContain('data-approval-scope="session"');
    expect(html).not.toContain('send_peer_message');
    expect(html).not.toContain('本次会话放行该目录');

    const onResolveApproval = vi.fn();
    invokeApprovalDecision('allow_session', {
      key: 'k1',
      resolvedDirectoryScope: '/tmp/ws',
      onResolveApproval
    });
    expect(onResolveApproval).toHaveBeenCalledWith('k1', true, undefined, true);
  });

  it('forwards full prompt options over Remote Host Relay and syncs real reply from remote session.getHistory', async () => {
    const store = new WorkbenchStore();
    const internal = store as unknown as {
      ctx: Parameters<typeof dispatchPromptViaRemoteHost>[0];
      client: unknown;
      setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
    };
    const agent = store.getSnapshot().agents[0]!;
    const proxyCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
    internal.client = {
      proxyRemoteRpc: vi.fn(async (req: { method: string; params?: Record<string, unknown> }) => {
        proxyCalls.push({ method: req.method, params: req.params });
        if (req.method === 'agent.createStandaloneChat') {
          return { result: { agentId: 'remote-ag-42' } };
        }
        if (req.method === 'session.send') {
          return { result: { accepted: true, runId: 'remote-run-99' } };
        }
        if (req.method === 'session.getHistory') {
          return {
            result: {
              messages: [
                {
                  id: 'rem-u1',
                  projectId: GENERAL_PROJECT_ID,
                  agentId: 'remote-ag-42',
                  runId: 'remote-run-99',
                  role: 'user',
                  turn: 1,
                  text: 'Run remote diagnostics',
                  createdAt: 100
                },
                {
                  id: 'rem-a1',
                  projectId: GENERAL_PROJECT_ID,
                  agentId: 'remote-ag-42',
                  runId: 'remote-run-99',
                  role: 'assistant',
                  turn: 1,
                  modelId: 'gpt-5.3-codex',
                  originEngineType: 'acp:codex',
                  text: 'Real remote diagnostics completed: 0 errors.',
                  createdAt: 150
                }
              ]
            }
          };
        }
        return { result: {} };
      })
    };
    internal.setState((prev) => ({ ...prev, connectionMode: 'live' }));

    await dispatchPromptViaRemoteHost(internal.ctx, {
      target: {
        deviceId: 'dev-studio',
        deviceName: 'Mac Studio',
        engineType: 'acp:codex',
        modelId: 'gpt-5.3-codex',
        displayName: 'Codex'
      },
      localProjectId: agent.projectId,
      localAgentId: agent.agentId,
      prompt: 'Run remote diagnostics',
      runId: 'local-run-1',
      nextTurn: 1,
      clientMessageId: 'user-msg-1',
      reasoningEffort: 'high',
      executionMode: 'plan',
      permissionMode: 'full_auto',
      swarmMode: true,
      referencedPeerAgentIds: ['peer-9'],
      fileAttachments: [{ id: 'f1', fileName: 'log.txt', format: 'text', textContent: 'ERR 1' }]
    });

    const sendCall = proxyCalls.find((c) => c.method === 'session.send');
    expect(sendCall?.params?.reasoningEffort).toBe('high');
    expect(sendCall?.params?.executionMode).toBe('plan');
    expect(sendCall?.params?.permissionMode).toBe('full_auto');
    expect(sendCall?.params?.swarmMode).toBe(true);
    expect(sendCall?.params?.referencedPeerAgentIds).toEqual(['peer-9']);
    expect(sendCall?.params?.fileAttachments).toHaveLength(1);

    const msgs = store.getSnapshot().messages.filter((m) => m.agentId === agent.agentId);
    expect(msgs.some((m) => m.text.includes('Real remote diagnostics completed: 0 errors.'))).toBe(true);
    store.dispose();
  });

  it('supports Command Palette Shift+Enter chip insert from ReadyIdleStage/collab, Take Over relay, and hoisted unsent chips', async () => {
    const store = new WorkbenchStore();
    const internal = store as unknown as {
      setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
    };

    // 1. Insert chip while on ReadyIdleStage (no activeAgentId, no draft) + collab view -> auto opens draft & switches to chat!
    internal.setState((prev) => ({
      ...prev,
      activeAgentId: '',
      newChatDraft: null,
      activeMainView: 'collab',
      activeTab: 'collab'
    }));
    store.insertComposerChip('', { peerAgentId: 'peer-1' });
    const afterChip = store.getSnapshot();
    expect(afterChip.activeMainView).toBe('chat');
    expect(afterChip.newChatDraft).not.toBeNull();
    expect(afterChip.pendingComposerInsert?.mode).toBe('chip');
    expect(afterChip.pendingComposerInsert?.peerAgentId).toBe('peer-1');

    // 2. Hoisted unsent chips persist in WorkbenchState
    const chips: ComposerChipState = {
      ...EMPTY_COMPOSER_CHIPS,
      filePaths: [{ path: 'src/app.ts' }]
    };
    store.setComposerChips('draft:standalone', chips);
    expect(store.getSnapshot().unsentChipsByKey['draft:standalone']?.filePaths).toEqual([
      { path: 'src/app.ts' }
    ]);

    // 3. Cross-Device Relay "Take over" binds remoteTargetByKey & dismisses relay banner
    const remoteDevice: CloudDeviceSummary = {
      deviceId: 'dev-office',
      name: 'Office Mac',
      platform: 'macos',
      online: true,
      isHostNode: true,
      activeRunCount: 2,
      lastSeenAt: Date.now(),
      engines: [
        { engineType: 'acp:codex', displayName: 'Codex', modelId: 'gpt-5.3-codex', available: true }
      ]
    };
    internal.setState((prev) => ({
      ...prev,
      cloudStatus: { ...prev.cloudStatus, loggedIn: true, devices: [remoteDevice] }
    }));
    const taken = await store.takeOverRemoteDevice(remoteDevice);
    expect(taken).toBe(true);
    expect(store.getSnapshot().remoteTargetByKey['draft:standalone']?.deviceId).toBe('dev-office');
    expect(store.getSnapshot().dismissedRelayDeviceIds).toContain('dev-office');
    store.dispose();
  });

  it('persists turnVersionsByKey across reload, handles retry failure/abort recovery, preserves native reasoningEffort, and restores full queued follow-up payload on edit', async () => {
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    const memStorage = createMemoryStorage();
    (globalThis as { localStorage?: Storage }).localStorage = memStorage;

    try {
      const store = new WorkbenchStore();
      const agent = store.getSnapshot().agents[0]!;
      const internal = store as unknown as {
        setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      };
      internal.setState((prev) => ({
        ...prev,
        messages: [
          ...prev.messages.filter((m) => m.agentId !== agent.agentId),
          {
            id: 'u-retry-1',
            projectId: agent.projectId,
            agentId: agent.agentId,
            role: 'user',
            turn: 1,
            text: 'Explain Raft consensus',
            referencedPeers: [{ agentId: 'peer-x', displayName: 'PeerX', engineType: 'native' }],
            createdAt: 100
          },
          {
            id: 'a-retry-1',
            projectId: agent.projectId,
            agentId: agent.agentId,
            role: 'assistant',
            turn: 1,
            modelId: 'gpt-4.1',
            originEngineType: 'native',
            text: 'Version 1 original reply about Raft.',
            createdAt: 150
          }
        ]
      }));

      // 1. Trigger retry -> stores version snapshot in localStorage
      await store.retryTurnWithEngine(agent.agentId, 'a-retry-1', 'acp:codex', 'gpt-5.3-codex');
      const vKey = buildTurnVersionKey(agent.agentId, 1);
      expect(memStorage.getItem(STORAGE_KEYS.turnVersionsByKey)).toContain('Version 1 original reply');

      // 2. Simulate failure before output -> assistant placeholder with retryFailedTarget & recovery bar!
      store.ingestEnvelope({
        seq: 10,
        timestamp: Date.now(),
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId: 'run-fail-retry',
        payload: {
          type: 'run.finished',
          status: 'failed',
          error: 'Quota exceeded',
          totalUsage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
        }
      });
      const failedMsg = store
        .getSnapshot()
        .messages.filter((m) => m.agentId === agent.agentId)
        .find((m) => m.errorDetail === 'Quota exceeded');
      expect(failedMsg?.role).toBe('assistant');
      expect(failedMsg?.retryFailedTarget?.engineType).toBe('acp:codex');

      const failedHtml = renderToStaticMarkup(
        createElement(MessageBubbleRow, {
          msg: failedMsg!,
          locale: 'zh-CN',
          assistantModelLabel: 'Codex',
          assistantEngineType: 'acp:codex',
          isLatestAssistant: true,
          isActivelyThinking: false,
          canFork: false,
          canRewind: false,
          isActionBusy: false,
          defaultExpandThinking: false,
          canRetryError: false,
          versionGroup: store.getSnapshot().turnVersionsByKey[vKey],
          versionKey: vKey,
          onOpenCitation: vi.fn(),
          onOpenSettings: vi.fn(),
          onRetryError: vi.fn(),
          onRetryWithEngine: vi.fn(),
          onSelectTurnVersion: vi.fn(),
          onForkFromMessage: vi.fn(),
          onRewindToMessage: vi.fn()
        })
      );
      expect(failedHtml).toContain('data-testid="retry-failed-recovery-bar"');
      expect(failedHtml).toContain('回到原回复 (1/2)');
      expect(failedHtml).toContain('data-testid="turn-version-switcher"');

      // 3. Reload into a fresh WorkbenchStore -> turnVersionsByKey restored from localStorage!
      const reloadedStore = new WorkbenchStore();
      expect(reloadedStore.getSnapshot().turnVersionsByKey[vKey]?.versions[0]?.text).toBe(
        'Version 1 original reply about Raft.'
      );
      reloadedStore.dispose();

      // 4. Simulate user abort with 0 output during retry -> smoothly restores Version 1 + retry-cancel-note!
      await store.retryTurnWithEngine(agent.agentId, failedMsg!.id, 'native', 'gpt-4.1', 'openai');
      store.ingestEnvelope({
        seq: 11,
        timestamp: Date.now(),
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId: 'run-abort-retry',
        payload: {
          type: 'run.finished',
          status: 'aborted',
          totalUsage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
        }
      });
      const restoredMsg = store
        .getSnapshot()
        .messages.filter((m) => m.agentId === agent.agentId && m.role === 'assistant')
        .pop();
      expect(restoredMsg?.text).toBe('Version 1 original reply about Raft.');
      expect(restoredMsg?.retryCancelNote).toBe(true);

      // 5. Preserve native reasoningEffort across transient ACP engine switch
      await store.updateAgentConfig(agent.agentId, {
        engineType: 'native',
        modelId: 'gpt-4.1',
        reasoningEffort: 'high'
      });
      await store.updateAgentConfig(agent.agentId, {
        engineType: 'acp:codex',
        modelId: 'gpt-5.3-codex'
      });
      await store.updateAgentConfig(agent.agentId, {
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      expect(store.getSnapshot().reasoningEffortByAgent[agent.agentId]).toBe('high');

      // 6. editQueuedFollowup restores fileAttachments + referencedPeerAgentIds, and MidRunQueueBar shows paused state
      const queued = store.enqueueMidRunFollowup(agent.agentId, {
        text: 'Queued with files and peer',
        fileAttachments: [{ id: 'f-q1', fileName: 'notes.md', format: 'markdown', textContent: 'hi' }],
        referencedPeerAgentIds: ['peer-x']
      });
      expect(queued).not.toBeNull();
      const pausedBarHtml = renderToStaticMarkup(
        createElement(MidRunQueueBar, {
          locale: 'zh-CN',
          items: [queued!],
          isWorking: false,
          onSteerNow: vi.fn(),
          onEditQueued: vi.fn()
        })
      );
      expect(pausedBarHtml).toContain('已暂停排队');
      expect(pausedBarHtml).toContain('立即发送');

      store.editQueuedFollowup(agent.agentId, queued!.id);
      const pendingInsert = store.getSnapshot().pendingComposerInsert;
      expect(pendingInsert?.fileAttachments).toHaveLength(1);
      expect(pendingInsert?.referencedPeerAgentIds).toEqual(['peer-x']);
      store.dispose();
    } finally {
      (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
    }
  });

  it('handles 20 MiB raw image intake, base64 native compression helper, fence-aware quoting, mention metadata, and Windows backslash paths', async () => {
    // 1. Pre-compression intake allows up to 20 MiB PNG while post-compression validateImageFile keeps 8 MiB limit
    expect(
      classifyAttachmentFile({ name: 'big.png', type: 'image/png', size: 12 * 1024 * 1024 })
    ).toEqual({ ok: true, kind: 'image', mimeType: 'image/png' });
    expect(
      classifyAttachmentFile({ name: 'huge.png', type: 'image/png', size: MAX_RAW_IMAGE_INGEST_BYTES + 1 })
    ).toEqual({ ok: false, reason: 'too_large' });
    expect(
      validateImageFile({ type: 'image/png', size: MAX_IMAGE_ATTACHMENT_BYTES + 1 })
    ).toEqual({ ok: false, reason: 'too_large' });

    const compressed = await compressBase64ImageAttachment('AAAA', 'image/png', 'shot.png');
    expect(compressed?.dataBase64).toBe('AAAA');
    expect(compressed?.mimeType).toBe('image/png');

    // 2. Fence-aware blockquote closes unbalanced fences safely & peer-only assemble omits redundant @text
    const quoted = formatFenceAwareBlockquote('Intro\n```ts\nconst x = 1;');
    expect(quoted).toBe('> Intro\n> ```ts\n> const x = 1;\n> ```');

    const peerOnlyAssembled = assemblePromptWithChips('', {
      ...EMPTY_COMPOSER_CHIPS,
      peers: [{ agentId: 'p1', displayName: 'PeerOne', engineType: 'native' }]
    });
    expect(peerOnlyAssembled.promptText).toBe('');
    expect(peerOnlyAssembled.referencedPeerAgentIds).toEqual(['p1']);

    // 3. Mention candidates carry real agentId & engineType and normalize Windows backslashes
    const flatEntries = flattenWorkspaceTreeEntries([
      { name: 'App.tsx', path: 'src\\components\\App.tsx', type: 'file' }
    ]);
    expect(flatEntries[0]?.path).toBe('src/components/App.tsx');
    expect(flatEntries[0]?.dir).toBe('src/components');

    const mentionItems = buildUnifiedMentionCandidates({
      peerAgents: [
        {
          agentId: 'peer-2',
          projectId: 'proj-1',
          displayName: 'Reviewer',
          engineType: 'acp:claude-code',
          modelId: 'claude-sonnet-4-6',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 10
        }
      ],
      workspaceEntries: flatEntries,
      query: 'rev'
    });
    expect(mentionItems[0]?.kind).toBe('agent');
    if (mentionItems[0]?.kind === 'agent') {
      expect(mentionItems[0].agentId).toBe('peer-2');
      expect(mentionItems[0].engineType).toBe('acp:claude-code');
    }

    // 4. Windows backslash path normalization across workbench utils, ComposerChipStrip & FileExplorerPane
    expect(pathBasename('src\\app\\Router.tsx')).toBe('Router.tsx');
    expect(splitRelativePath('src\\app\\Router.tsx')).toEqual({ dir: 'src/app', base: 'Router.tsx' });
    const chipHtml = renderToStaticMarkup(
      createElement(ComposerChipStrip, {
        locale: 'en',
        activeEngineType: 'native',
        chips: { ...EMPTY_COMPOSER_CHIPS, filePaths: [{ path: 'src\\app\\Router.tsx' }] },
        onRemovePeer: vi.fn(),
        onRemoveFilePath: vi.fn(),
        onRemoveQuote: vi.fn(),
        onRemovePastedSnippet: vi.fn(),
        onExpandPastedSnippet: vi.fn()
      })
    );
    expect(chipHtml).toContain('@Router.tsx');

    const explorerHtml = renderToStaticMarkup(
      createElement(FileExplorerPane, {
        locale: 'en',
        projectName: 'Demo',
        width: 600,
        activeFilePath: 'src\\app\\Router.tsx',
        treeLoading: false,
        copiedKey: null,
        onCopyWithFeedback: vi.fn(),
        onReloadFile: vi.fn(),
        onRefreshTree: vi.fn(),
        onOpenFileFromTree: vi.fn(),
        onSaveScrollLine: vi.fn(),
        onOpenCitation: vi.fn()
      })
    );
    expect(explorerHtml).toContain('>src<');
    expect(explorerHtml).toContain('>app<');
    expect(explorerHtml).toContain('>Router.tsx<');
  });

  it('wires draft providerId to createStandaloneChat/createAgent, polls multi-turn remote tool runs until idle, and guards hasPendingSteer on run.finished', async () => {
    const store = new WorkbenchStore();
    const internal = store as unknown as {
      ctx: Parameters<typeof dispatchPromptViaRemoteHost>[0];
      client?: unknown;
      setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
    };

    // 1. Draft submit forwards providerId to BOTH createStandaloneChat and createAgent
    const createdCalls: Array<{ kind: string; params: Record<string, unknown> }> = [];
    const hydrateSpy = vi.fn(async () => undefined);
    internal.client = {
      createStandaloneChat: vi.fn(async (params: Record<string, unknown>) => {
        createdCalls.push({ kind: 'standalone', params });
        return {
          agentId: 'ag-standalone-p1',
          projectId: GENERAL_PROJECT_ID,
          displayName: String(params.displayName ?? 'Chat'),
          engineType: 'native',
          modelId: String(params.modelId ?? 'gpt-4.1'),
          providerId: typeof params.providerId === 'string' ? params.providerId : undefined,
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: Date.now()
        };
      }),
      createAgent: vi.fn(async (params: Record<string, unknown>) => {
        createdCalls.push({ kind: 'project', params });
        return {
          agentId: 'ag-proj-p1',
          projectId: String(params.projectId ?? 'proj-1'),
          displayName: String(params.displayName ?? 'Chat'),
          engineType: 'native',
          modelId: String(params.modelId ?? 'gpt-4.1'),
          providerId: typeof params.providerId === 'string' ? params.providerId : undefined,
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: Date.now()
        };
      }),
      sendPrompt: vi.fn(async () => ({
        projectId: GENERAL_PROJECT_ID,
        agentId: 'ag-standalone-p1',
        runId: 'run-p1',
        accepted: true
      }))
    };

    const origSendPrompt = internal.ctx.sendPrompt;
    const origConnect = internal.ctx.connectProjectStream;
    const origHydrate = internal.ctx.hydrateAgentHistory;
    internal.ctx.sendPrompt = vi.fn(async () => undefined);
    internal.ctx.connectProjectStream = vi.fn();
    internal.ctx.hydrateAgentHistory = hydrateSpy;

    internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      projectGitById: {
        'proj-1': { projectId: 'proj-1', isGitRepo: false, branches: [] }
      },
      newChatDraft: {
        projectId: '',
        baseBranch: '',
        isolationMode: 'shared_tree',
        engineType: 'native',
        modelId: 'gpt-4.1',
        providerId: 'custom-proxy',
        reasoningEffort: 'default'
      }
    }));
    await store.submitDraftPrompt('Hello standalone proxy');

    internal.setState((prev) => ({
      ...prev,
      newChatDraft: {
        projectId: 'proj-1',
        baseBranch: '',
        isolationMode: 'shared_tree',
        engineType: 'native',
        modelId: 'gpt-4.1',
        providerId: 'openrouter',
        reasoningEffort: 'default'
      }
    }));
    await store.submitDraftPrompt('Hello project proxy');

    expect(createdCalls[0]?.kind).toBe('standalone');
    expect(createdCalls[0]?.params.providerId).toBe('custom-proxy');
    expect(createdCalls[1]?.kind).toBe('project');
    expect(createdCalls[1]?.params.providerId).toBe('openrouter');

    // 2. Remote host relay continues polling across intermediate tool-call turns until remote agent leaves WORKING
    const agent = store.getSnapshot().agents[0]!;
    let pollCount = 0;
    const seenStreamingStates: boolean[] = [];
    internal.client = {
      proxyRemoteRpc: vi.fn(async (req: { method: string }) => {
        if (req.method === 'agent.createStandaloneChat') {
          return { result: { agentId: 'remote-multi-1' } };
        }
        if (req.method === 'session.send') {
          return { result: { runId: 'remote-run-multi', accepted: true } };
        }
        if (req.method === 'session.getHistory') {
          pollCount += 1;
          if (pollCount === 1) {
            return {
              result: {
                isRunning: true,
                agentLifecycleState: 'WORKING',
                messages: [
                  {
                    id: 'u-1',
                    projectId: GENERAL_PROJECT_ID,
                    agentId: 'remote-multi-1',
                    runId: 'remote-run-multi',
                    role: 'user',
                    turn: 1,
                    text: 'Inspect repo and summarize',
                    createdAt: 100
                  },
                  {
                    id: 'a-tool-1',
                    projectId: GENERAL_PROJECT_ID,
                    agentId: 'remote-multi-1',
                    runId: 'remote-run-multi',
                    role: 'assistant',
                    turn: 1,
                    text: '',
                    toolSteps: [
                      { callId: 'tc-1', toolName: 'read_file', args: {}, status: 'running', startedAt: 110 }
                    ],
                    createdAt: 110
                  }
                ]
              }
            };
          }
          if (pollCount === 2) {
            const currentRemote = store
              .getSnapshot()
              .messages.filter((m) => m.id.startsWith('remote-remote-run-multi-'));
            seenStreamingStates.push(currentRemote.some((m) => m.streaming === true));
            return {
              result: {
                isRunning: true,
                agentLifecycleState: 'WORKING',
                messages: [
                  {
                    id: 'u-1',
                    projectId: GENERAL_PROJECT_ID,
                    agentId: 'remote-multi-1',
                    runId: 'remote-run-multi',
                    role: 'user',
                    turn: 1,
                    text: 'Inspect repo and summarize',
                    createdAt: 100
                  },
                  {
                    id: 'a-tool-1',
                    projectId: GENERAL_PROJECT_ID,
                    agentId: 'remote-multi-1',
                    runId: 'remote-run-multi',
                    role: 'assistant',
                    turn: 1,
                    text: '',
                    toolSteps: [
                      { callId: 'tc-1', toolName: 'read_file', args: {}, status: 'completed', ok: true, startedAt: 110, finishedAt: 120 }
                    ],
                    createdAt: 110
                  }
                ]
              }
            };
          }
          return {
            result: {
              isRunning: false,
              agentLifecycleState: 'WAITING',
              messages: [
                {
                  id: 'u-1',
                  projectId: GENERAL_PROJECT_ID,
                  agentId: 'remote-multi-1',
                  runId: 'remote-run-multi',
                  role: 'user',
                  turn: 1,
                  text: 'Inspect repo and summarize',
                  createdAt: 100
                },
                {
                  id: 'a-final',
                  projectId: GENERAL_PROJECT_ID,
                  agentId: 'remote-multi-1',
                  runId: 'remote-run-multi',
                  role: 'assistant',
                  turn: 1,
                  text: 'Final multi-turn remote answer after tool call.',
                  toolSteps: [
                    { callId: 'tc-1', toolName: 'read_file', args: {}, status: 'completed', ok: true, startedAt: 110, finishedAt: 120 }
                  ],
                  createdAt: 150
                }
              ]
            }
          };
        }
        return { result: {} };
      })
    };

    await dispatchPromptViaRemoteHost(internal.ctx, {
      target: {
        deviceId: 'dev-studio',
        deviceName: 'Mac Studio',
        engineType: 'acp:codex',
        modelId: 'gpt-5.3-codex',
        displayName: 'Codex'
      },
      localProjectId: agent.projectId,
      localAgentId: agent.agentId,
      prompt: 'Inspect repo and summarize',
      runId: 'local-multi-run',
      nextTurn: 1,
      pollIntervalMs: 5
    });

    expect(pollCount).toBe(3);
    expect(seenStreamingStates).toEqual([true]);
    const remoteMsgs = store
      .getSnapshot()
      .messages.filter((m) => m.id.startsWith('remote-remote-run-multi-'));
    expect(remoteMsgs).toHaveLength(1);
    expect(remoteMsgs[0]?.text).toBe('Final multi-turn remote answer after tool call.');
    expect(remoteMsgs[0]?.streaming).toBe(false);

    // 3. Desktop stream-run-handlers keeps agent WORKING & skips hydrateAgentHistory when run.finished has hasPendingSteer=true
    hydrateSpy.mockClear();
    internal.setState((prev) => ({
      ...prev,
      agents: prev.agents.map((a) =>
        a.agentId === agent.agentId ? { ...a, lifecycleState: 'WORKING' } : a
      )
    }));
    handleRunAndTurnEnvelope(
      internal.ctx,
      {
        seq: 99,
        timestamp: Date.now(),
        projectId: agent.projectId,
        agentId: agent.agentId,
        runId: 'run-steer-1',
        payload: {
          type: 'run.finished',
          status: 'completed',
          hasPendingSteer: true,
          totalUsage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
        }
      },
      0
    );
    expect(store.getSnapshot().agents.find((a) => a.agentId === agent.agentId)?.lifecycleState).toBe('WORKING');
    expect(hydrateSpy).not.toHaveBeenCalled();

    internal.ctx.sendPrompt = origSendPrompt;
    internal.ctx.connectProjectStream = origConnect;
    internal.ctx.hydrateAgentHistory = origHydrate;
    store.dispose();
  });
});
