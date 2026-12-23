import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type {
  AcpAgentDescriptor,
  AgentInstanceSummary,
  CloudConnectionStatus,
  ProjectWorkspace,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { CommandPalette } from './components/CommandPalette';
import {
  assemblePromptWithChips,
  shouldCollapseLargePaste
} from './components/chat/composer/composer-chips-types';
import { ComposerChipStrip } from './components/chat/composer/ComposerChipStrip';
import { computeScaledDimensions } from './components/chat/composer/image-compress';
import { MidRunQueueBar } from './components/chat-stage/MidRunQueueBar';
import { PeerCollabCard } from './components/chat-stage/PeerCollabCard';
import { UserMessageRow } from './components/chat-stage/UserMessageRow';
import { ConversationSection } from './components/settings/general/ConversationSection';
import {
  StorageCacheSection,
  formatStorageBytes
} from './components/settings/dialog/StorageCacheSection';
import {
  CrossDeviceRelayBar,
  pickActiveRemoteRelayDevice
} from './components/sidebar/CrossDeviceRelayBar';
import { getMessages } from './i18n';
import { defaultCloudConnectionStatus } from './state/helpers/provider-defaults';
import { WorkbenchStore } from './state/workbench-store';
import {
  LAZY_HIGHLIGHT_LINE_THRESHOLD,
  shouldUseChunkedHighlighting,
  sliceIntoLineChunks
} from './utils/chunked-highlight';

const SAMPLE_PROJECT: ProjectWorkspace = {
  projectId: 'proj-qp',
  name: 'FugueQuiet',
  workspaceRoot: '/workspace/FugueQuiet',
  createdAt: 1_000
};

const PEER_AGENT: AgentInstanceSummary = {
  agentId: 'agent-codex',
  projectId: 'proj-qp',
  displayName: '架构评审',
  engineType: 'acp:codex',
  peerCollabCapability: 'bidirectional',
  modelId: 'gpt-5.4',
  isolationMode: 'shared_tree',
  lifecycleState: 'WAITING',
  createdAt: 1_000
};

const ACP_LIST: AcpAgentDescriptor[] = [
  {
    id: 'codex',
    presetId: 'codex',
    engineType: 'acp:codex',
    displayName: 'Codex',
    command: 'codex',
    args: [],
    enabled: true,
    available: true,
    defaultModel: 'gpt-5.4',
    capabilities: {
      supportsInteractiveApproval: true,
      supportsSessionHistory: true,
      supportsMidRunModelSwitch: true,
      supportsTokenUsage: true
    }
  },
  {
    id: 'claude-code',
    presetId: 'claude-code',
    engineType: 'acp:claude-code',
    displayName: 'Claude Code',
    command: 'claude',
    args: [],
    enabled: true,
    available: true,
    defaultModel: 'claude-sonnet-4.5',
    capabilities: {
      supportsInteractiveApproval: true,
      supportsSessionHistory: true,
      supportsMidRunModelSwitch: true,
      supportsTokenUsage: true
    }
  }
];

const DIRECT_MODELS: ProviderModelConfigItem[] = [
  {
    modelId: 'gpt-4.1',
    displayName: 'GPT-4.1',
    provider: 'openai-compat',
    providerId: 'openai',
    dialect: 'openai-standard',
    enabled: true,
    maxContextWindow: 128_000,
    effectiveContextLimit: 120_000,
    maxOutputTokens: 16_384,
    trustDomain: 'public_cloud'
  }
];

describe('Phase 3 Quiet Power + Phase 4 Desktop Optimizations', () => {
  it('renders bidirectional and honest context_only peer chips, file chips, quotes, and large-paste chips', () => {
    const chips = {
      peers: [
        {
          agentId: PEER_AGENT.agentId,
          displayName: PEER_AGENT.displayName,
          engineType: PEER_AGENT.engineType,
          peerCollabCapability: 'bidirectional' as const
        }
      ],
      filePaths: [{ path: 'src/app/router.ts' }],
      quotes: [{ id: 'q-1', text: 'Use single-layer flat cards without nested bordered boxes.' }],
      pastedSnippets: [{ id: 'p-1', text: 'line\n'.repeat(42), lineCount: 43, charCount: 215 }]
    };

    const htmlBi = renderToStaticMarkup(
      createElement(ComposerChipStrip, {
        locale: 'zh-CN',
        chips,
        activeEngineType: 'native',
        onRemovePeer: vi.fn(),
        onRemoveFilePath: vi.fn(),
        onRemoveQuote: vi.fn(),
        onRemovePastedSnippet: vi.fn(),
        onExpandPastedSnippet: vi.fn()
      })
    );
    expect(htmlBi).toContain('@架构评审');
    expect(htmlBi).toContain('data-collab-capability="bidirectional"');
    expect(htmlBi).not.toContain('只读引用');
    expect(htmlBi).toContain('@router.ts');
    expect(htmlBi).toContain('粘贴片段 · 43 行');
    expect(htmlBi).toContain('Use single-layer flat cards');

    // When active engine is context_only (e.g. legacy bridge), chip degrades honestly to Read-only
    const htmlRo = renderToStaticMarkup(
      createElement(ComposerChipStrip, {
        locale: 'zh-CN',
        chips,
        activeEngineType: 'bridge:codex',
        onRemovePeer: vi.fn(),
        onRemoveFilePath: vi.fn(),
        onRemoveQuote: vi.fn(),
        onRemovePastedSnippet: vi.fn(),
        onExpandPastedSnippet: vi.fn()
      })
    );
    expect(htmlRo).toContain('data-collab-capability="context_only"');
    expect(htmlRo).toContain('只读引用');

    // Assembles prompt cleanly with referencedPeerAgentIds
    const assembled = assemblePromptWithChips('请结合评审意见给出方案', chips);
    expect(assembled.referencedPeerAgentIds).toEqual(['agent-codex']);
    expect(assembled.promptText).toContain('> Use single-layer flat cards');
    expect(assembled.promptText).toContain('@src/app/router.ts');
    expect(assembled.promptText).toContain('请结合评审意见给出方案');
  });

  it('enforces large-paste collapsing thresholds (> 30 lines or > 2,400 chars)', () => {
    expect(shouldCollapseLargePaste('a\n'.repeat(29)).collapse).toBe(false);
    expect(shouldCollapseLargePaste('a\n'.repeat(31)).collapse).toBe(true);
    expect(shouldCollapseLargePaste('x'.repeat(2_400)).collapse).toBe(false);
    expect(shouldCollapseLargePaste('x'.repeat(2_401)).collapse).toBe(true);
  });

  it('renders single-layer flat PeerCollabCard and left-aligned incoming peerOrigin attribution', () => {
    const cardHtml = renderToStaticMarkup(
      createElement(PeerCollabCard, {
        locale: 'zh-CN',
        handoff: {
          direction: 'outgoing',
          peerAgentId: 'agent-codex',
          peerDisplayName: '架构评审',
          peerEngineType: 'acp:codex',
          status: 'replied',
          summary: '建议保留单层扁平容器。'
        },
        onJumpToPeerAgent: vi.fn()
      })
    );
    expect(cardHtml).toContain('data-testid="peer-collab-card"');
    expect(cardHtml).toContain('→ 已交办给 架构评审 (Codex)');
    expect(cardHtml).toContain('已回复');
    expect(cardHtml).toContain('查看对话');

    const incomingHtml = renderToStaticMarkup(
      createElement(UserMessageRow, {
        locale: 'zh-CN',
        m: getMessages('zh-CN'),
        msg: {
          id: 'u-peer-1',
          projectId: 'proj-qp',
          agentId: 'agent-codex',
          role: 'user',
          turn: 1,
          text: '请检查 SQLite vacuum 逻辑',
          peerOrigin: {
            senderAgentId: 'agent-dsh',
            senderDisplayName: '后端主程',
            senderEngineType: 'acp:dsh'
          },
          createdAt: Date.now()
        },
        settledClass: '',
        timeLabel: '14:20',
        copied: false,
        canRewind: false,
        isActionBusy: false,
        onCopy: vi.fn(),
        onJumpToPeerAgent: vi.fn(),
        onOpenCitation: vi.fn(),
        onRewindToMessage: vi.fn()
      })
    );
    expect(incomingHtml).toContain('data-testid="peer-origin-message"');
    expect(incomingHtml).toContain('来自 后端主程 (DSH)');
    expect(incomingHtml).not.toContain('data-testid="user-message-bubble"');
  });

  it('caps MidRunQueueBar to 2 visible pills with +N overflow and strictly Steer now + Edit actions', () => {
    const html = renderToStaticMarkup(
      createElement(MidRunQueueBar, {
        locale: 'zh-CN',
        items: [
          { id: 'q1', text: '先补充单元测试', createdAt: 1 },
          { id: 'q2', text: '再检查浅色主题对比度', createdAt: 2 },
          { id: 'q3', text: '最后跑远程验证', createdAt: 3 }
        ],
        onSteerNow: vi.fn(),
        onEditQueued: vi.fn()
      })
    );
    expect(html).toContain('queued-followup-pill-q1');
    expect(html).toContain('queued-followup-pill-q2');
    expect(html).not.toContain('queued-followup-pill-q3');
    expect(html).toContain('+1 条排队');
    expect(html).toContain('立即插话');
    expect(html).toContain('编辑');
  });

  it('renders CrossDeviceRelayBar ONLY when another paired online device has active runs', () => {
    const idleCloud: CloudConnectionStatus = {
      ...defaultCloudConnectionStatus(),
      loggedIn: true,
      deviceId: 'dev-mac',
      e2eeUnlocked: true,
      devices: [
        {
          deviceId: 'dev-mac',
          name: 'MacBook',
          platform: 'macos',
          online: true,
          isHostNode: false,
          activeRunCount: 1,
          engines: [],
          lastSeenAt: Date.now()
        },
        {
          deviceId: 'dev-linux',
          name: 'Studio Linux',
          platform: 'linux',
          online: true,
          isHostNode: true,
          activeRunCount: 0,
          engines: [],
          lastSeenAt: Date.now()
        }
      ]
    };
    expect(pickActiveRemoteRelayDevice(idleCloud)).toBeNull();
    expect(
      renderToStaticMarkup(
        createElement(CrossDeviceRelayBar, {
          locale: 'zh-CN',
          cloudStatus: idleCloud,
          onTakeOverDevice: vi.fn(),
          onDismissDevice: vi.fn()
        })
      )
    ).toBe('');

    const busyCloud: CloudConnectionStatus = {
      ...idleCloud,
      devices: [
        idleCloud.devices[0]!,
        { ...idleCloud.devices[1]!, activeRunCount: 2 }
      ]
    };
    const activeHtml = renderToStaticMarkup(
      createElement(CrossDeviceRelayBar, {
        locale: 'zh-CN',
        cloudStatus: busyCloud,
        onTakeOverDevice: vi.fn(),
        onDismissDevice: vi.fn()
      })
    );
    expect(activeHtml).toContain('data-testid="cross-device-relay-bar"');
    expect(activeHtml).toContain('Studio Linux');
    expect(activeHtml).toContain('接管');
    expect(pickActiveRemoteRelayDevice(busyCloud, ['dev-linux'])).toBeNull();
  });

  it('renders CommandPalette with 20px radius, custom brand SVGs, and Shift+Enter secondary insert buttons', () => {
    const html = renderToStaticMarkup(
      createElement(CommandPalette, {
        open: true,
        locale: 'zh-CN',
        projects: [SAMPLE_PROJECT],
        agents: [PEER_AGENT],
        activeAgent: { ...PEER_AGENT, agentId: 'agent-active', displayName: '当前会话' },
        acpAgents: ACP_LIST,
        enabledModels: DIRECT_MODELS,
        workspaceTree: [{ name: 'README.md', path: 'README.md', type: 'file' }],
        themePreference: 'dark',
        onClose: vi.fn(),
        onSearchMessages: async () => [],
        onSelectAgent: vi.fn(),
        onInsertPeerChip: vi.fn(),
        onSelectProject: vi.fn(),
        onOpenFile: vi.fn(),
        onAttachFileChip: vi.fn(),
        onSwitchModel: vi.fn(),
        onNewChat: vi.fn(),
        onToggleTheme: vi.fn(),
        onCheckUpdates: vi.fn(),
        onToggleArchiveActive: vi.fn(),
        onOpenSkills: vi.fn(),
        onOpenSettings: vi.fn()
      })
    );
    expect(html).toContain('rounded-[20px]');
    expect(html).toContain('data-brand-icon="codex"');
    expect(html).toContain('data-brand-icon="claude-code"');
    expect(html).toContain('palette-secondary-agent:agent-codex');
    expect(html).toContain('palette-secondary-file:README.md');
    expect(html).toContain('⇧⏎');
  });

  it('exposes peer agent collaboration switch in ConversationSection and Storage & Cache panel', () => {
    const convHtml = renderToStaticMarkup(
      createElement(ConversationSection, {
        locale: 'zh-CN',
        resetNonce: 0,
        preferences: {
          customInstructions: '',
          defaultExpandThinking: false,
          desktopNotifications: true,
          allowPeerAgentCollaboration: true
        },
        busyPreferences: false,
        canUpdate: true,
        onPatchPreferences: async () => true
      })
    );
    expect(convHtml).toContain('允许 Agent 之间互相协作');

    const storageHtml = renderToStaticMarkup(
      createElement(StorageCacheSection, {
        locale: 'zh-CN',
        resetNonce: 0,
        onGetStorageStats: async () => ({
          dataDirPath: '~/.fugue',
          dbBytes: 2_048_000,
          walBytes: 128_000,
          freelistBytes: 64_000,
          autoVacuumMode: 'INCREMENTAL' as const,
          artifactsBytes: 1_024_000,
          logsBytes: 256_000,
          totalReclaimableBytes: 1_344_000,
          totalBytes: 3_456_000
        }),
        onClearSafeCaches: async () => ({
          ok: true,
          freedBytes: 1_280_000,
          reclaimedArtifactsCount: 3,
          reclaimedLogFilesCount: 2,
          stats: {
            dataDirPath: '~/.fugue',
            dbBytes: 2_000_000,
            walBytes: 0,
            freelistBytes: 0,
            autoVacuumMode: 'INCREMENTAL' as const,
            artifactsBytes: 0,
            logsBytes: 0,
            totalReclaimableBytes: 0,
            totalBytes: 2_000_000
          }
        }),
        onError: vi.fn()
      })
    );
    expect(storageHtml).toContain('存储与缓存');
    expect(storageHtml).toContain('安全清理缓存');
    expect(formatStorageBytes(1_536)).toBe('1.5 KB');
    expect(formatStorageBytes(2 * 1024 * 1024)).toBe('2.0 MB');
  });

  it('verifies 2048px image downscaling math, >300-line chunking, and WorkbenchStore queue/jump ops', () => {
    expect(computeScaledDimensions(4096, 2048)).toEqual({
      width: 2048,
      height: 1024,
      resized: true
    });
    expect(computeScaledDimensions(1600, 900)).toEqual({
      width: 1600,
      height: 900,
      resized: false
    });

    expect(shouldUseChunkedHighlighting(LAZY_HIGHLIGHT_LINE_THRESHOLD)).toBe(false);
    expect(shouldUseChunkedHighlighting(LAZY_HIGHLIGHT_LINE_THRESHOLD + 1)).toBe(true);
    const chunks = sliceIntoLineChunks(Array.from({ length: 450 }, (_, i) => `line-${i}`), 120);
    expect(chunks.map((c) => c.items.length)).toEqual([120, 120, 120, 90]);

    const store = new WorkbenchStore(undefined, { demoMode: true });
    try {
      const agents = store.getSnapshot().agents;
      const firstId = agents[0]!.agentId;
      const queued = store.enqueueMidRunFollowup(firstId, { text: '顺便检查边界条件' });
      expect(queued).not.toBeNull();
      expect(store.getSnapshot().queuedFollowupsByAgent[firstId]).toHaveLength(1);

      store.editQueuedFollowup(firstId, queued!.id);
      expect(store.getSnapshot().queuedFollowupsByAgent[firstId]).toBeUndefined();
      expect(store.getSnapshot().draftsByKey[`agent:${firstId}`]).toBe('顺便检查边界条件');

      if (agents.length >= 2) {
        store.selectAgent(agents[0]!.agentId);
        store.jumpToPeerAgent(agents[1]!.agentId);
        expect(store.getSnapshot().activeAgentId).toBe(agents[1]!.agentId);
        expect(store.getSnapshot().lastPeerJumpBack?.fromAgentId).toBe(agents[0]!.agentId);
      }
    } finally {
      store.dispose();
    }
  });
});
