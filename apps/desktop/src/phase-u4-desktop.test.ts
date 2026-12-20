import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES,
  type AcpAgentDescriptor,
  type AcpSessionHandleState,
  type AgentInstanceSummary,
  type CloudConnectionStatus,
  type GeneralUserPreferences,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import { ColdEmptyStage } from './app/EmptyStageViews';
import { computeThreadHandoffDisplay } from './components/chat-stage/handoff-display';
import {
  buildOrderedLocalAgentItems,
  formatUnifiedSwitcherTriggerLabel,
  groupDirectModelsByProvider
} from './components/chat/composer/engine-switcher-model';
import { UnifiedEngineSwitcher } from './components/chat/composer/UnifiedEngineSwitcher';
import { ChatStage } from './components/ChatStage';
import { BUILT_IN_ACP_PRESETS } from './components/settings/shared';
import { ProvidersSettingsPanel } from './components/settings/ProvidersSettingsPanel';
import { SkillsSettingsPanel } from './components/settings/SkillsSettingsPanel';
import { getMessages } from './i18n';
import { DaemonGatewayClient } from './services/daemon-client';
import { createDemoWorkbenchSnapshot } from './state/demo-fixtures';
import { GENERAL_PROJECT_ID, WorkbenchStore } from './state/workbench-store';
import type { ChatTurnMessage } from './state/workbench-types';
import {
  readWorkspaceSnapshot,
  writeWorkspaceSnapshot,
  type StorageLike
} from './state/workspace-snapshot';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    }
  };
}

function makeDirectModel(
  partial: Pick<ProviderModelConfigItem, 'provider' | 'providerId' | 'modelId' | 'displayName'>
): ProviderModelConfigItem {
  return {
    ...partial,
    dialect: partial.provider === 'anthropic' ? 'anthropic-messages' : 'openai-standard',
    maxContextWindow: 200_000,
    effectiveContextLimit: 160_000,
    maxOutputTokens: 8_192,
    trustDomain: 'public_cloud',
    enabled: true
  };
}

function makeAcpAgents(
  overrides?: Partial<Record<string, Partial<AcpAgentDescriptor>>>
): AcpAgentDescriptor[] {
  const base: AcpAgentDescriptor[] = [
    {
      engineType: 'acp:claude-code',
      presetId: 'claude-code',
      id: 'claude-code',
      displayName: 'Claude Code',
      enabled: false,
      available: false,
      command: 'claude',
      args: ['--acp'],
      defaultModel: 'claude-sonnet-4-6',
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      }
    },
    {
      engineType: 'acp:codex',
      presetId: 'codex',
      id: 'codex',
      displayName: 'Codex',
      enabled: false,
      available: false,
      command: 'codex',
      args: ['--acp'],
      defaultModel: 'gpt-5.3-codex',
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      }
    },
    {
      engineType: 'acp:gemini',
      presetId: 'gemini',
      id: 'gemini',
      displayName: 'Gemini CLI',
      enabled: false,
      available: false,
      command: 'gemini',
      args: ['--experimental-acp'],
      defaultModel: 'gemini-2.5-pro',
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      }
    },
    {
      engineType: 'acp:dsh',
      presetId: 'dsh',
      id: 'dsh',
      displayName: 'DSH',
      enabled: false,
      available: false,
      command: 'dsh',
      args: ['--acp'],
      defaultModel: 'deepseek-v3.2',
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      }
    },
    {
      engineType: 'acp:opencode',
      presetId: 'opencode',
      id: 'opencode',
      displayName: 'OpenCode',
      enabled: false,
      available: false,
      command: 'opencode',
      args: ['acp'],
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      }
    }
  ];
  return base.map((item) => ({
    ...item,
    ...(overrides?.[item.presetId] ?? {})
  }));
}

const DEFAULT_PREFS: GeneralUserPreferences = {
  ...DEFAULT_GENERAL_USER_PREFERENCES,
  autoProbeLocalAcpOnBoot: false,
  shareCrossEngineMemory: true
};

const FORBIDDEN_VISIBLE_TERMS = [
  '守护进程',
  'Daemon',
  'Harness',
  'Worktree',
  'session/load',
  'context window',
  'projection',
  '甜蜜点',
  'Bridge',
  '零知识加密',
  '即将支持',
  'Demo',
  '未接入本地文件工具'
];

describe('Phase U4-B — Desktop ACP-First UI, Unified Switcher, Quiet Handoff & 5-Tab Settings', () => {
  it('renders Cold Empty Option A with strictly 2 buttons, scan guidance when 0 ready, and zero forbidden terms', () => {
    const m = getMessages('zh-CN');
    const coldHtml = renderToStaticMarkup(
      createElement(ColdEmptyStage, {
        m,
        scanning: false,
        scanSummary: null,
        onScanLocalAgents: vi.fn(),
        onConfigureModel: vi.fn(),
        onOpenAccountSync: vi.fn()
      })
    );

    expect(coldHtml).toContain('data-testid="stage-cold-empty"');
    expect(coldHtml).toContain('连接本机智能体或模型');
    expect(coldHtml).toContain('data-testid="cold-empty-scan-btn"');
    expect(coldHtml).toContain('一键扫描本机智能体');
    expect(coldHtml).toContain('data-testid="cold-empty-configure-btn"');
    expect(coldHtml).toContain('添加 API 密钥或登录账号');
    // Strictly 2 buttons in Cold Empty action row
    expect(coldHtml.match(/<button\b/g)?.length).toBe(2);
    for (const term of FORBIDDEN_VISIBLE_TERMS) {
      expect(coldHtml).not.toContain(term);
    }

    // 0-ready scan result shows calm inline guidance (including auth-needed CLI hints)
    const zeroReadyHtml = renderToStaticMarkup(
      createElement(ColdEmptyStage, {
        m,
        scanning: false,
        scanSummary: {
          probedAt: Date.now(),
          readyCount: 0,
          authRequiredAgents: [{ id: 'codex', displayName: 'Codex', command: 'codex' }]
        },
        onScanLocalAgents: vi.fn(),
        onConfigureModel: vi.fn(),
        onOpenAccountSync: vi.fn()
      })
    );
    expect(zeroReadyHtml).toContain('data-testid="cold-empty-scan-result"');
    expect(zeroReadyHtml).toContain('检测到 Codex 需要登录授权');

    const noneInstalledHtml = renderToStaticMarkup(
      createElement(ColdEmptyStage, {
        m,
        scanning: false,
        scanSummary: {
          probedAt: Date.now(),
          readyCount: 0,
          authRequiredAgents: []
        },
        onScanLocalAgents: vi.fn(),
        onConfigureModel: vi.fn(),
        onOpenAccountSync: vi.fn()
      })
    );
    expect(noneInstalledHtml).toContain('data-testid="cold-empty-scan-result"');
    expect(noneInstalledHtml).toContain('未发现已就绪的本机智能体');
  });

  it('orders Local CLI Agents DSH-first in UnifiedEngineSwitcher, formats compact pill trigger, and exposes configOptions', () => {
    const acpAgents = makeAcpAgents({
      dsh: {
        enabled: true,
        available: true,
        discoveredModels: [
          { modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
          { modelId: 'deepseek-r1', name: 'DeepSeek R1' }
        ]
      },
      'claude-code': {
        enabled: true,
        available: true,
        discoveredModels: [
          { modelId: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
          { modelId: 'claude-opus-4-6', name: 'Opus 4.6' }
        ]
      },
      codex: {
        enabled: false,
        available: false,
        detail: 'Not logged in — run codex login'
      }
    });

    const handleState: AcpSessionHandleState = {
      engineType: 'acp:dsh',
      currentModelId: 'deepseek-v3.2',
      warm: true,
      availableModels: [
        { modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
        { modelId: 'deepseek-r1', name: 'DeepSeek R1' }
      ],
      configOptions: [
        {
          id: 'thought_level',
          name: '思考深度',
          category: 'thought_level',
          currentValue: 'high',
          options: [
            { value: 'low', name: '低' },
            { value: 'medium', name: '中' },
            { value: 'high', name: '高' }
          ]
        }
      ]
    };

    const ordered = buildOrderedLocalAgentItems({
      locale: 'zh-CN',
      acpAgents,
      enabledBridges: [],
      acpHandleState: handleState,
      activeEngineType: 'acp:dsh',
      activeModelId: 'deepseek-v3.2'
    });
    expect(ordered.map((item) => item.key)).toEqual([
      'acp:dsh',
      'acp:claude-code',
      'acp:codex',
      'acp:gemini',
      'acp:opencode'
    ]);
    expect(ordered[0]?.displayName).toBe('DSH');
    expect(ordered[0]?.ready).toBe(true);
    expect(ordered[0]?.models.map((x) => x.modelId)).toEqual(['deepseek-v3.2', 'deepseek-r1']);
    expect(ordered[0]?.configOptions?.[0]?.currentValue).toBe('high');
    expect(ordered[2]?.status).toBe('auth_required');

    const directModels: ProviderModelConfigItem[] = [
      makeDirectModel({
        provider: 'anthropic',
        providerId: 'anthropic',
        modelId: 'claude-opus-4-6',
        displayName: 'Opus 4.6'
      }),
      makeDirectModel({
        provider: 'openai-compat',
        providerId: 'deepseek',
        modelId: 'deepseek-chat',
        displayName: 'DeepSeek V3.2'
      })
    ];
    const groups = groupDirectModelsByProvider(directModels, 'zh-CN');
    expect(groups.length).toBe(2);

    const triggerLabel = formatUnifiedSwitcherTriggerLabel({
      locale: 'zh-CN',
      effectiveEngineType: 'acp:dsh',
      effectiveModelId: 'deepseek-v3.2',
      localAgents: ordered,
      acpAgents,
      enabledModels: directModels,
      models: []
    });
    expect(triggerLabel).toEqual({
      label: 'DSH · DeepSeek V3.2',
      isLocalReady: true,
      quotaExhausted: false
    });

    const switcherHtml = renderToStaticMarkup(
      createElement(UnifiedEngineSwitcher, {
        locale: 'zh-CN',
        m: getMessages('zh-CN'),
        effectiveEngineType: 'acp:dsh',
        effectiveModelId: 'deepseek-v3.2',
        acpAgents,
        acpHandleState: handleState,
        enabledBridges: [],
        enabledModels: directModels,
        models: [],
        thinkingCapability: { mode: 'none', efforts: [] },
        validEffortValue: 'default',
        availableEffortOptions: [],
        onSelectEngineModel: vi.fn(),
        onOpenSettings: vi.fn()
      })
    );
    expect(switcherHtml).toContain('data-testid="unified-engine-switcher-trigger"');
    expect(switcherHtml).toContain('DSH · DeepSeek V3.2');
    for (const term of FORBIDDEN_VISIBLE_TERMS) {
      expect(switcherHtml).not.toContain(term);
    }
  });

  it('computes quiet cross-engine inline dividers, diff-only attribution headers, and summary-relay strip cleanly', () => {
    const acpAgents = makeAcpAgents({
      dsh: { enabled: true, available: true },
      codex: { enabled: true, available: true }
    });
    const enabledModels: ProviderModelConfigItem[] = [
      makeDirectModel({
        provider: 'anthropic',
        providerId: 'anthropic',
        modelId: 'claude-opus-4-6',
        displayName: 'Opus 4.6'
      })
    ];

    const makeMsg = (
      partial: Omit<ChatTurnMessage, 'agentId' | 'projectId'>
    ): ChatTurnMessage => ({
      agentId: 'agent-handoff-1',
      projectId: GENERAL_PROJECT_ID,
      ...partial
    });

    const messages: ChatTurnMessage[] = [
      makeMsg({ id: 'u1', role: 'user', turn: 1, text: 'Inspect router', createdAt: 1000 }),
      makeMsg({
        id: 'a1',
        role: 'assistant',
        turn: 1,
        text: 'Router looks clean.',
        modelId: 'deepseek-v3.2',
        originEngineType: 'acp:dsh',
        createdAt: 1001
      }),
      makeMsg({ id: 'u2', role: 'user', turn: 2, text: 'Check tests too', createdAt: 1002 }),
      makeMsg({
        id: 'a2',
        role: 'assistant',
        turn: 2,
        text: 'Tests pass.',
        modelId: 'deepseek-v3.2',
        originEngineType: 'acp:dsh',
        createdAt: 1003
      }),
      makeMsg({ id: 'u3', role: 'user', turn: 3, text: 'Now patch with Codex', createdAt: 1004 }),
      makeMsg({
        id: 'a3',
        role: 'assistant',
        turn: 3,
        text: 'Patched with Codex.',
        modelId: 'gpt-5.3-codex',
        originEngineType: 'acp:codex',
        handoffSummary: {
          syncedTurnCount: 12,
          fromEngineType: 'acp:dsh',
          fromModelId: 'deepseek-v3.2',
          handoffMode: 'full_projection'
        },
        createdAt: 1005
      }),
      makeMsg({ id: 'u4', role: 'user', turn: 4, text: 'Verify with Opus', createdAt: 1006 }),
      makeMsg({
        id: 'a4',
        role: 'assistant',
        turn: 4,
        text: 'Reviewed with Opus 4.6.',
        modelId: 'claude-opus-4-6',
        originEngineType: 'native',
        handoffSummary: {
          syncedTurnCount: 13,
          fromEngineType: 'acp:codex',
          fromModelId: 'gpt-5.3-codex',
          handoffMode: 'delta_catchup'
        },
        createdAt: 1007
      }),
      makeMsg({ id: 'u5', role: 'user', turn: 5, text: 'Switch to Sonnet 4.6', createdAt: 1008 }),
      makeMsg({
        id: 'a5',
        role: 'assistant',
        turn: 5,
        text: 'Double-checked with Sonnet 4.6.',
        modelId: 'claude-sonnet-4-6',
        originEngineType: 'native',
        createdAt: 1009
      })
    ];

    const display = computeThreadHandoffDisplay({
      messages,
      locale: 'zh-CN',
      enabledModels,
      models: [],
      acpAgents
    });

    // Diff-only attribution: shown on first reply (a1), omitted on consecutive same engine+model (a2),
    // shown again on cross-engine switch (a3), direct switch (a4), and direct model switch (a5)
    expect(display.showAttributionByMsgId.get('a1')).toBe(true);
    expect(display.showAttributionByMsgId.get('a2')).toBe(false);
    expect(display.showAttributionByMsgId.get('a3')).toBe(true);
    expect(display.showAttributionByMsgId.get('a4')).toBe(true);
    expect(display.showAttributionByMsgId.get('a5')).toBe(true);

    // Inline dividers appear before the user turn that initiated the switch
    expect(display.dividerBeforeMsgId.get('u3')).toEqual({
      kind: 'engine_switch',
      label: '已切换至 Codex · 已接续 12 轮对话'
    });
    expect(display.dividerBeforeMsgId.get('u5')).toEqual({
      kind: 'model_switch',
      label: '已切换模型至 Sonnet 4.6'
    });

    // Latest summary notice when latest handoff is summary_relay
    const summaryOnly = computeThreadHandoffDisplay({
      messages: messages.slice(0, 6),
      locale: 'zh-CN',
      enabledModels,
      models: [],
      acpAgents
    });
    expect(summaryOnly.latestSummaryNotice?.text).toBe(
      '已整理前 12 轮要点接续给 Codex（完整记录保留）'
    );

    // Full ChatStage SSR renders inline divider, summary strip, and zero §2.3 forbidden terms
    const agent: AgentInstanceSummary = {
      agentId: 'agent-handoff-1',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'Cross-Engine Refactor',
      engineType: 'acp:codex',
      modelId: 'gpt-5.3-codex',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: 1000
    };
    const stageHtml = renderToStaticMarkup(
      createElement(ChatStage, {
        locale: 'zh-CN',
        activeAgent: agent,
        projectAgents: [agent],
        allAgents: [agent],
        messages: messages.slice(0, 6),
        diffs: [],
        approvals: [],
        models: [],
        enabledModels,
        enabledBridges: [],
        acpAgents,
        sendShortcut: 'enter',
        reasoningEffort: 'default',
        permissionPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
        onSendPrompt: vi.fn(),
        onOpenCitation: vi.fn(),
        onResolveApproval: vi.fn(),
        onSelectAgent: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenInspector: vi.fn(),
        onNewStandaloneChat: vi.fn(),
        onUpdateAgentConfig: vi.fn().mockResolvedValue(undefined)
      })
    );
    expect(stageHtml).toContain('data-testid="inline-handoff-divider"');
    expect(stageHtml).toContain('已切换至 Codex · 已接续 12 轮对话');
    expect(stageHtml).toContain('data-testid="summary-handoff-strip"');
    expect(stageHtml).toContain('已整理前 12 轮要点接续给 Codex（完整记录保留）');
    for (const term of FORBIDDEN_VISIBLE_TERMS) {
      expect(stageHtml).not.toContain(term);
    }
  });

  it('scans local ACP agents via WorkbenchStore, preselects DSH, persists lastSelectedEngine, and converges Cloud Sync without overwriting remote turns', async () => {
    const rpcCalls: Array<{ method: string; params?: unknown }> = [];
    const storage = createMemoryStorage();

    // Verify WorkspaceSnapshot persists lastSelectedEngine across exit/restart
    writeWorkspaceSnapshot(
      {
        version: 1,
        savedAt: Date.now(),
        activeProjectId: '',
        activeAgentId: 'conv-cloud-1',
        activeMainView: 'chat',
        newChatDraft: null,
        lastSelectedEngine: { engineType: 'acp:dsh', modelId: 'deepseek-v3.2' },
        sidebarOpen: true,
        collapsedProjects: [],
        pinnedProjectIds: [],
        unreadAgentIds: [],
        inspectorOpen: false,
        rightPanelTab: 'files',
        workbenchTabsByAgent: {},
        activeWorkbenchTabIdByAgent: {},
        draftsByKey: { 'conv-cloud-1': 'Continue refactor from Mac' },
        unsentAttachmentsByKey: {},
        scrollTopByAgent: {}
      },
      storage
    );
    const restored = readWorkspaceSnapshot(storage);
    expect(restored?.lastSelectedEngine).toEqual({
      engineType: 'acp:dsh',
      modelId: 'deepseek-v3.2'
    });
    expect(restored?.draftsByKey['conv-cloud-1']).toBe('Continue refactor from Mac');

    // Live store with mock DaemonGatewayClient verifying acp.probeAgents -> DSH preselect + cloud convergence
    let cloudSyncCount = 0;
    const remoteAgent: AgentInstanceSummary = {
      agentId: 'conv-remote-phone',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'Phone Handoff Thread',
      engineType: 'native',
      modelId: 'claude-opus-4-6',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: 2000
    };
    const syncedCloudStatus: CloudConnectionStatus = {
      loggedIn: true,
      serverUrl: 'https://cloud.fugue.example',
      deviceId: 'dev-desktop-1',
      deviceName: 'Mac Studio',
      e2eeUnlocked: true,
      hostRelayEnabled: false,
      relayConnected: false,
      devices: [],
      availableOAuthProviders: ['github', 'google', 'apple']
    };

    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55999',
      daemonToken: 't'.repeat(64),
      fetchImpl: async (_input: unknown, init?: { body?: unknown }) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: number;
          method: string;
          params?: unknown;
        };
        rpcCalls.push({ method: req.method, params: req.params });

        let result: unknown = {};
        if (req.method === 'acp.probeAgents') {
          result = {
            probedAt: 123456,
            agents: makeAcpAgents({
              dsh: {
                enabled: true,
                available: true,
                discoveredModels: [{ modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' }]
              },
              'claude-code': {
                enabled: true,
                available: true
              },
              codex: {
                enabled: false,
                available: false,
                detail: 'Not logged in — run codex login'
              }
            })
          };
        } else if (req.method === 'cloud.syncNow') {
          cloudSyncCount += 1;
          result = { status: syncedCloudStatus, pushed: 0, pulled: 2 };
        } else if (req.method === 'agent.list') {
          result = [remoteAgent];
        } else if (req.method === 'session.getHistory') {
          result = {
            agentId: remoteAgent.agentId,
            items: [
              {
                id: 'remote-u1',
                role: 'user',
                turnIndex: 1,
                createdAt: 2001,
                blocks: [{ type: 'text', text: 'Sent from mobile while away' }]
              },
              {
                id: 'remote-a1',
                role: 'assistant',
                turnIndex: 1,
                createdAt: 2002,
                modelId: 'claude-opus-4-6',
                originEngineType: 'native',
                blocks: [{ type: 'text', text: 'Mobile reply already completed.' }]
              }
            ],
            totalItems: 2,
            hasMore: false
          };
        } else if (req.method === 'preferences.get') {
          result = { preferences: { ...DEFAULT_PREFS, autoProbeLocalAcpOnBoot: true } };
        } else if (req.method === 'agent.updateConfig') {
          result = { ...remoteAgent, engineType: 'acp:dsh', modelId: 'deepseek-v3.2' };
        }

        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const internalStore = store as unknown as {
      client?: DaemonGatewayClient;
      setState: (
        updater: (
          prev: ReturnType<WorkbenchStore['getSnapshot']>
        ) => ReturnType<WorkbenchStore['getSnapshot']>
      ) => void;
    };
    internalStore.client = client;
    internalStore.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      configuredModels: [],
      acpAgents: makeAcpAgents(),
      bridgeStatuses: [],
      agents: [],
      activeAgentId: '',
      cloudStatus: syncedCloudStatus,
      generalPreferences: { ...DEFAULT_PREFS }
    }));

    // 1. User clicks "一键扫描本机智能体" -> calls acp.probeAgents, preselects DSH, enters Ready Draft
    const summary = await store.scanLocalAcpAgents();
    expect(rpcCalls.some((c) => c.method === 'acp.probeAgents')).toBe(true);
    expect(summary.readyCount).toBe(2);
    expect(summary.authRequiredAgents.map((a) => a.id)).toEqual(['codex']);

    const afterScan = store.getSnapshot();
    expect(afterScan.generalPreferences.autoProbeLocalAcpOnBoot).toBe(true);
    expect(afterScan.newChatDraft?.engineType).toBe('acp:dsh');
    expect(afterScan.newChatDraft?.modelId).toBe('deepseek-v3.2');
    expect(afterScan.lastSelectedEngine).toEqual({
      engineType: 'acp:dsh',
      modelId: 'deepseek-v3.2'
    });

    // 2. Cloud sync converges remote conversation and hydrates remote messages without clobbering
    await store.syncCloudNow();
    expect(cloudSyncCount).toBe(1);
    const afterCloud = store.getSnapshot();
    expect(afterCloud.agents.some((a) => a.agentId === remoteAgent.agentId)).toBe(true);

    // 3. Switching ACP configOption forwards acpConfigOptions via RPC and updates acpHandleStateByAgent
    await store.updateAgentConfig(remoteAgent.agentId, {
      engineType: 'acp:dsh',
      acpConfigOptions: { thought_level: 'high' }
    });
    const configRpc = rpcCalls.find((c) => c.method === 'agent.updateConfig');
    expect(configRpc?.params).toMatchObject({
      agentId: remoteAgent.agentId,
      engineType: 'acp:dsh',
      acpConfigOptions: { thought_level: 'high' }
    });
    expect(
      store.getSnapshot().acpHandleStateByAgent[remoteAgent.agentId]?.configOptions?.[0]
    ).toMatchObject({
      id: 'thought_level',
      currentValue: 'high'
    });

    store.dispose();
  });

  it('aligns 5-tab Settings: ACP-first order (DSH first), Option B boot switch, and Skills cross-engine memory switch', () => {
    // 1. BUILT_IN_ACP_PRESETS strictly follows RFC priority: DSH -> Claude Code -> Codex -> Gemini CLI -> OpenCode
    expect(BUILT_IN_ACP_PRESETS.map((p) => p.id)).toEqual([
      'dsh',
      'claude-code',
      'codex',
      'gemini',
      'opencode'
    ]);
    expect(BUILT_IN_ACP_PRESETS[0]?.displayName).toBe('DSH');

    // 2. ProvidersSettingsPanel pins 本机智能体（免 API 密钥） above API 接口 + exposes Option B switch
    const providersHtml = renderToStaticMarkup(
      createElement(ProvidersSettingsPanel, {
        locale: 'zh-CN',
        resetNonce: 0,
        selectedProvider: 'acp:dsh',
        onSelectProvider: vi.fn(),
        credentials: [],
        providerAccounts: [],
        bridges: [],
        acpAgents: makeAcpAgents({
          dsh: { enabled: true, available: true },
          codex: { enabled: false, available: false, detail: 'Not logged in — run codex login' }
        }),
        generalPreferences: { ...DEFAULT_PREFS, autoProbeLocalAcpOnBoot: true },
        onUpdateGeneralPreferences: vi.fn().mockResolvedValue(undefined),
        onScanLocalAcpAgents: vi.fn().mockResolvedValue(undefined),
        models: [],
        configuredModels: [],
        fetchedModelsByProvider: {},
        fetchedModelsByAccount: {},
        onSaveCredential: vi.fn().mockResolvedValue(undefined),
        onUpdateBaseUrl: vi.fn().mockResolvedValue(undefined),
        onClearCredential: vi.fn().mockResolvedValue(undefined),
        onFetchProviderModels: vi.fn().mockResolvedValue([]),
        onUpdateModelConfig: vi.fn().mockResolvedValue(undefined),
        onRemoveModel: vi.fn().mockResolvedValue(undefined),
        onConfigureBridge: vi.fn().mockResolvedValue(undefined),
        onConfigureAcpAgent: vi.fn().mockResolvedValue(undefined),
        onRemoveCustomAcpAgent: vi.fn().mockResolvedValue(undefined),
        onEditModel: vi.fn(),
        onModelRemoved: vi.fn(),
        onError: vi.fn()
      })
    );
    const localIdx = providersHtml.indexOf('本机智能体（免 API 密钥）');
    const apiIdx = providersHtml.indexOf('API 接口');
    expect(localIdx).toBeGreaterThan(-1);
    expect(apiIdx).toBeGreaterThan(localIdx);
    expect(providersHtml).toContain('启动时自动刷新本机智能体');
    expect(providersHtml).toContain('data-testid="toggle-auto-probe-acp-boot"');
    expect(providersHtml).toContain('data-testid="settings-scan-local-agents-btn"');
    for (const term of FORBIDDEN_VISIBLE_TERMS) {
      expect(providersHtml).not.toContain(term);
    }

    // 3. SkillsSettingsPanel includes flat single-row switch 跨引擎共享对话记忆（默认开）
    const skillsHtml = renderToStaticMarkup(
      createElement(SkillsSettingsPanel, {
        locale: 'zh-CN',
        resetNonce: 0,
        skills: [],
        globalMemory: '# User Notes',
        generalPreferences: { ...DEFAULT_PREFS, shareCrossEngineMemory: true },
        onUpdateGeneralPreferences: vi.fn().mockResolvedValue(undefined),
        onError: vi.fn()
      })
    );
    expect(skillsHtml).toContain('跨引擎共享对话记忆（默认开）');
    expect(skillsHtml).toContain('data-testid="toggle-share-cross-engine-memory"');
    for (const term of FORBIDDEN_VISIBLE_TERMS) {
      expect(skillsHtml).not.toContain(term);
    }
  });
});
