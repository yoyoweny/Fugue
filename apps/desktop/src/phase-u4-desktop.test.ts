import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as React from 'react';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { isGenericEngineModelAlias } from '@fugue/client-core';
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
import { DaemonErrorView } from './app/DaemonErrorView';
import { shallowEqualObject, useShellChromeSlice } from './app/selectors';
import { computeThreadHandoffDisplay } from './components/chat-stage/handoff-display';
import { buildGroupedModelSelectorOptions } from './components/chat-stage/model-selector-helpers';
import { StageOverlays } from './components/chat-stage/StageOverlays';
import { ProjectSettingsDialog } from './components/ProjectSettingsDialog';
import {
  buildOrderedLocalAgentItems,
  formatCompactModelLabel,
  formatUnifiedSwitcherTriggerLabel,
  groupDirectModelsByProvider
} from './components/chat/composer/engine-switcher-model';
import { EngineSwitcherRightPane } from './components/chat/composer/EngineSwitcherRightPane';
import { UnifiedEngineSwitcher } from './components/chat/composer/UnifiedEngineSwitcher';
import { ApprovalCardsList } from './components/chat/ApprovalChoiceCards';
import { DevicesSection } from './components/account-sync/DevicesSection';
import { ChatStage } from './components/ChatStage';
import { CitationDialog } from './components/CitationDialog';
import { EmbeddingConfigSection } from './components/knowledge/EmbeddingConfigSection';
import { AcpEngineDetail } from './components/settings/providers/AcpEngineDetail';
import { getActionableAcpHint } from './components/settings/providers/acp-health';
import { mergeProviderModelsList } from './components/settings/providers/model-helpers';
import { ProvidersSettingsPanel } from './components/settings/ProvidersSettingsPanel';
import { ProjectTreeSection } from './components/sidebar/ProjectTreeSection';
import { SwarmCockpit } from './components/SwarmCockpit';
import { DiffReviewPane } from './components/workbench/DiffReviewPane';
import { FileExplorerPane } from './components/workbench/FileExplorerPane';
import { FileTreeSidebar } from './components/workbench/FileTreeSidebar';
import { WorkbenchSubChatPane } from './components/workbench/WorkbenchSubChatPane';
import { VaultStatusBanner } from './components/settings/providers/VaultStatusBanner';
import { SettingsDialog } from './components/SettingsDialog';
import { BUILT_IN_ACP_PRESETS } from './components/settings/shared';
import { SkillsSettingsPanel } from './components/settings/SkillsSettingsPanel';
import { formatAccessTier, formatTrustDomainOption, getMessages } from './i18n';
import { DaemonGatewayClient } from './services/daemon-client';
import { buildSseRequestSpec } from './services/daemon/sse-parser';
import { createDemoWorkbenchSnapshot } from './state/demo-fixtures';
import { defaultAcpAgentDescriptors } from './state/helpers/provider-defaults';
import {
  groupMessagesByAgent,
  persistedItemsToChatMessages,
  reconcileMessagesByAgent
} from './state/helpers/message-hydration';
import {
  mergeReasoningEffortsFromAgents,
  omitRecordKey,
  ownRecordGet,
  setOwnRecordValue,
  withOwnRecordValue
} from './state/helpers/preferences-storage';
import { useActiveAgentState, useAgentMessages } from './state/selectors';
import {
  convergeStandaloneAgentsAfterCloudSync,
  mergeOptimisticAcpConfigOptions,
  runPostBootstrapConvergence
} from './state/slices/acp-scan-ops';
import { dispatchPromptViaRemoteHost } from './state/slices/cloud-remote-relay';
import { connectProjectStream } from './state/slices/live-sync-slice';
import { deriveAcpAgentHealth, deriveAcpHealthMap } from './state/slices/acp-slice';
import { applyStreamBatches } from './state/slices/stream-events-slice';
import { resolveRestoredSessionTarget } from './state/snapshot/reconcile';
import {
  normalizeNumberMap,
  normalizeStringMap,
  sanitizeDraftState,
  sanitizeUnsentAttachmentsMap,
  sanitizeWorkbenchTabsMap
} from './state/snapshot/sanitizers';
import { GENERAL_PROJECT_ID, WorkbenchStore } from './state/workbench-store';
import { deriveWorkbenchTabTitle } from './state/workbench-tabs-state';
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
  'Sweet Spot',
  'Bridge',
  'PBKDF2',
  'Fallback',
  '回退',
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

    // P1-2: Mismatched acpHandleState.engineType MUST NEVER bleed models/configOptions onto another agent
    const crossEngineOrdered = buildOrderedLocalAgentItems({
      locale: 'zh-CN',
      acpAgents,
      enabledBridges: [],
      acpHandleState: { ...handleState, engineType: 'acp:claude-code' },
      activeEngineType: 'acp:dsh',
      activeModelId: 'deepseek-v3.2'
    });
    expect(crossEngineOrdered[0]?.key).toBe('acp:dsh');
    expect(crossEngineOrdered[0]?.configOptions).toEqual([]);
    expect(crossEngineOrdered[1]?.key).toBe('acp:claude-code');
    expect(crossEngineOrdered[1]?.configOptions).toEqual([]);

    // P1-2: EngineSwitcherRightPane isolates activeAcpConfigOptions to active engine only
    const claudePreview = {
      ...crossEngineOrdered[1]!,
      configOptions: handleState.configOptions!
    };
    const rightPaneHtml = renderToStaticMarkup(
      createElement(EngineSwitcherRightPane, {
        paneRef: { current: null },
        locale: 'zh-CN',
        m: getMessages('zh-CN'),
        hoveredKey: 'acp:claude-code',
        effectiveEngineType: 'acp:dsh',
        effectiveModelId: 'deepseek-v3.2',
        previewLocalAgent: claudePreview,
        activeAcpConfigOptions: { thought_level: 'low' },
        directGroups: groups,
        remoteItems: [],
        thinkingCapability: { mode: 'none', efforts: [] },
        validEffortValue: 'default',
        availableEffortOptions: [],
        onKeyDown: vi.fn(),
        onSelectEngineModel: vi.fn(),
        onSelectAcpConfigOption: vi.fn(),
        onOpenSettings: vi.fn(),
        onClose: vi.fn()
      })
    );
    // For hovered acp:claude-code while active is acp:dsh (not selected yet), thought_level options stay hidden until a concrete model is selected on that engine
    expect(rightPaneHtml).not.toContain('data-testid="switcher-config-thought_level-high"');
    const selectedClaudePaneHtml = renderToStaticMarkup(
      createElement(EngineSwitcherRightPane, {
        paneRef: { current: null },
        locale: 'zh-CN',
        m: getMessages('zh-CN'),
        hoveredKey: 'acp:claude-code',
        effectiveEngineType: 'acp:claude-code',
        effectiveModelId: 'claude-sonnet-4-6',
        previewLocalAgent: claudePreview,
        activeAcpConfigOptions: { thought_level: 'high' },
        directGroups: groups,
        remoteItems: [],
        thinkingCapability: { mode: 'none', efforts: [] },
        validEffortValue: 'default',
        availableEffortOptions: [],
        onKeyDown: vi.fn(),
        onSelectEngineModel: vi.fn(),
        onSelectAcpConfigOption: vi.fn(),
        onOpenSettings: vi.fn(),
        onClose: vi.fn()
      })
    );
    expect(selectedClaudePaneHtml).toContain(
      'data-testid="switcher-config-thought_level-high" aria-pressed="true"'
    );
    expect(selectedClaudePaneHtml).toContain(
      'data-testid="switcher-config-thought_level-low" aria-pressed="false"'
    );

    // P1-4: Real defaultAcpAgentDescriptors uses 'DSH' (never 'DeepSeek Harness')
    const realDefaults = defaultAcpAgentDescriptors();
    expect(realDefaults.find((a) => a.presetId === 'dsh')?.displayName).toBe('DSH');
    expect(JSON.stringify(realDefaults)).not.toContain('DeepSeek Harness');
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
      kind: 'chat',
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
    // P0-6: Real kind:'chat' messages MUST render diff-only assistant-attribution-header (a1 + a3 = 2 headers, omitting a2!)
    const attributionHeaders = stageHtml.match(/data-testid="assistant-attribution-header"/g) ?? [];
    expect(attributionHeaders.length).toBe(2);
    expect(stageHtml).toContain('DSH · deepseek-v3.2');
    expect(stageHtml).toContain('Codex · GPT-5.3 Codex');
    // P2: English handoff copy uses "Synced N turns"
    expect(getMessages('en').composer.handoffSwitchedEngine('Codex', 12)).toBe(
      'Switched to Codex · Synced 12 turns'
    );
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

    let failNextConfigUpdate = false;
    let standaloneAgentList: AgentInstanceSummary[] = [remoteAgent];
    const client = new DaemonGatewayClient({
      baseUrl: 'http://127.0.0.1:55999',
      daemonToken: 't'.repeat(64),
      fetchImpl: async (_input: unknown, init?: { body?: unknown }) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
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
                discoveredModels: [{ modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' }],
                discoveredConfigOptions: [
                  {
                    id: 'thought_level',
                    name: '思考深度',
                    category: 'thought_level',
                    currentValue: 'medium',
                    options: [
                      { value: 'low', name: '低' },
                      { value: 'medium', name: '中' },
                      { value: 'high', name: '高' }
                    ]
                  }
                ]
              },
              'claude-code': {
                enabled: true,
                available: true,
                discoveredModels: [{ modelId: 'claude-sonnet-4-6', name: 'Sonnet 4.6' }]
              },
              codex: {
                enabled: false,
                available: false,
                detail: 'Not logged in — run codex login'
              }
            })
          };
        } else if (req.method === 'acp.configureAgent') {
          const params = req.params ?? {};
          const id = String(params.id ?? 'codex');
          result = {
            agent: {
              ...makeAcpAgents().find((a) => a.id === id)!,
              enabled: Boolean(params.enabled),
              available: Boolean(params.enabled),
              detail: params.enabled ? 'Ready' : 'Disabled by user.'
            }
          };
        } else if (req.method === 'cloud.syncNow') {
          cloudSyncCount += 1;
          result = { status: syncedCloudStatus, pushed: 0, pulled: 2 };
        } else if (req.method === 'agent.list') {
          result = standaloneAgentList;
        } else if (req.method === 'session.getHistory') {
          // Real SessionGetHistoryRpcResult shape (PersistedChatItem[] — P1-6: proves genuine remote message hydration!)
          result = {
            projectId: GENERAL_PROJECT_ID,
            agentId: remoteAgent.agentId,
            latestSeq: 2,
            messages: [
              {
                id: 'remote-u1',
                projectId: GENERAL_PROJECT_ID,
                agentId: remoteAgent.agentId,
                runId: 'run-remote-1',
                role: 'user',
                kind: 'chat',
                turn: 1,
                createdAt: 2001,
                text: 'Sent from mobile while away'
              },
              {
                id: 'remote-a1',
                projectId: GENERAL_PROJECT_ID,
                agentId: remoteAgent.agentId,
                runId: 'run-remote-1',
                role: 'assistant',
                kind: 'chat',
                turn: 1,
                createdAt: 2002,
                modelId: 'claude-opus-4-6',
                originEngineType: 'native',
                text: 'Mobile reply already completed.'
              }
            ],
            inspectorTurns: [],
            pendingApprovals: []
          };
        } else if (req.method === 'preferences.get') {
          result = { preferences: { ...DEFAULT_PREFS, autoProbeLocalAcpOnBoot: true } };
        } else if (req.method === 'agent.updateConfig') {
          if (failNextConfigUpdate) {
            failNextConfigUpdate = false;
            return new Response(
              JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'RPC failed' } }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          result = {
            ...remoteAgent,
            engineType: (req.params?.engineType as AgentInstanceSummary['engineType']) ?? 'acp:dsh',
            modelId: String(req.params?.modelId ?? 'deepseek-v3.2')
          };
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

    // 2. Cloud sync converges remote conversation and genuinely hydrates remote messages
    internalStore.setState((prev) => ({ ...prev, activeAgentId: remoteAgent.agentId }));
    await store.syncCloudNow();
    expect(cloudSyncCount).toBe(1);
    const afterCloud = store.getSnapshot();
    expect(afterCloud.agents.some((a) => a.agentId === remoteAgent.agentId)).toBe(true);
    expect(
      afterCloud.messages.some(
        (m) => m.text === 'Mobile reply already completed.' && m.originEngineType === 'native'
      )
    ).toBe(true);

    // 3. P1-2: Switching ACP configOption forwards acpConfigOptions via RPC, preserves discovered choices, and rolls back on RPC error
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
    const dshOpt = store.getSnapshot().acpHandleStateByAgent[remoteAgent.agentId]?.configOptions?.[0];
    expect(dshOpt).toMatchObject({ id: 'thought_level', currentValue: 'high' });
    expect(dshOpt?.options.map((o) => o.value)).toEqual(['low', 'medium', 'high']);

    failNextConfigUpdate = true;
    await expect(
      store.updateAgentConfig(remoteAgent.agentId, {
        engineType: 'acp:claude-code',
        modelId: 'claude-sonnet-4-6'
      })
    ).rejects.toThrow('RPC failed');
    // Rolled back cleanly to acp:dsh!
    expect(store.getSnapshot().agents.find((a) => a.agentId === remoteAgent.agentId)?.engineType).toBe(
      'acp:dsh'
    );

    // 4. P1-3: Settings re-scan preserves user's already-selected ready engine (claude-code), AND configureAcpAgent syncs acpHealthById
    internalStore.setState((prev) => ({
      ...prev,
      lastSelectedEngine: { engineType: 'acp:claude-code', modelId: 'claude-sonnet-4-6' }
    }));
    await store.scanLocalAcpAgents();
    expect(store.getSnapshot().lastSelectedEngine?.engineType).toBe('acp:claude-code');

    await store.configureAcpAgent({ id: 'codex', presetId: 'codex', enabled: true, probeNow: true });
    expect(store.getSnapshot().acpHealthById['codex']?.status).toBe('available');

    // 5. P1-5: Remote deletion fallback updates activeProjectId cleanly
    standaloneAgentList = [];
    await store.syncCloudNow();
    expect(store.getSnapshot().activeAgentId).toBe('');
    expect(store.getSnapshot().activeProjectId).toBe('');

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

    // 3. SkillsSettingsPanel includes flat single-row switch 跨引擎共享对话记忆 + solid disabled 保存记忆
    const skillsHtml = renderToStaticMarkup(
      createElement(SkillsSettingsPanel, {
        locale: 'zh-CN',
        resetNonce: 0,
        skills: [],
        globalMemory: '# User Notes',
        generalPreferences: { ...DEFAULT_PREFS, shareCrossEngineMemory: true },
        onUpdateGeneralPreferences: vi.fn().mockResolvedValue(undefined),
        onUpdateMemory: vi.fn().mockResolvedValue(undefined),
        onError: vi.fn()
      })
    );
    expect(skillsHtml).toContain('跨引擎共享对话记忆');
    expect(skillsHtml).not.toContain('跨引擎共享对话记忆（默认开）');
    expect(skillsHtml).toContain('data-testid="toggle-share-cross-engine-memory"');
    expect(skillsHtml).toContain('disabled:bg-[var(--surface-field)]');
    expect(skillsHtml).toContain('disabled:opacity-100');
    for (const term of FORBIDDEN_VISIBLE_TERMS) {
      expect(skillsHtml).not.toContain(term);
    }

    // 4. P1-3: AcpEngineDetail binds enabled strictly to descriptor.enabled (never shows Switch when enabled=false + auth_required)
    const disabledAuthHtml = renderToStaticMarkup(
      createElement(AcpEngineDetail, {
        locale: 'zh-CN',
        engineKey: 'acp:codex',
        preset: BUILT_IN_ACP_PRESETS.find((p) => p.id === 'codex'),
        descriptor: makeAcpAgents({
          codex: { enabled: false, available: false, detail: 'Not logged in — run codex login' }
        }).find((a) => a.id === 'codex'),
        health: {
          id: 'codex',
          presetId: 'codex',
          engineType: 'acp:codex',
          displayName: 'Codex',
          command: 'codex',
          status: 'auth_required',
          ready: false,
          detail: 'Not logged in — run codex login',
          quotaExhausted: false
        },
        enabledNativeModels: [],
        nameValue: 'Codex',
        commandValue: 'codex',
        argsValue: '--acp',
        modelValue: '',
        fallbackValue: '',
        advancedOpen: false,
        busy: false,
        removing: false,
        canConfigure: true,
        canRemove: false,
        onChangeName: vi.fn(),
        onChangeCommand: vi.fn(),
        onChangeArgs: vi.fn(),
        onChangeModel: vi.fn(),
        onChangeFallback: vi.fn(),
        onToggleAdvanced: vi.fn(),
        onConfigure: vi.fn().mockResolvedValue(undefined),
        onRemoveCustom: vi.fn().mockResolvedValue(undefined)
      })
    );
    expect(disabledAuthHtml).toContain('检测并启用');
    expect(disabledAuthHtml).not.toContain('已在工作台中启用');

    // Enabled AcpEngineDetail aligns label left and [重新检测][Switch] right
    const enabledDshHtml = renderToStaticMarkup(
      createElement(AcpEngineDetail, {
        locale: 'zh-CN',
        engineKey: 'acp:dsh',
        preset: BUILT_IN_ACP_PRESETS.find((p) => p.id === 'dsh'),
        descriptor: makeAcpAgents({ dsh: { enabled: true, available: true } }).find((a) => a.id === 'dsh'),
        health: {
          id: 'dsh',
          presetId: 'dsh',
          engineType: 'acp:dsh',
          displayName: 'DSH',
          command: 'dsh',
          status: 'available',
          ready: true,
          detail: 'DSH ready',
          quotaExhausted: false
        },
        enabledNativeModels: [],
        nameValue: 'DSH',
        commandValue: 'dsh',
        argsValue: '--profile acp',
        modelValue: 'deepseek-v3.2',
        fallbackValue: '',
        advancedOpen: false,
        busy: false,
        removing: false,
        canConfigure: true,
        canRemove: false,
        onChangeName: vi.fn(),
        onChangeCommand: vi.fn(),
        onChangeArgs: vi.fn(),
        onChangeModel: vi.fn(),
        onChangeFallback: vi.fn(),
        onToggleAdvanced: vi.fn(),
        onConfigure: vi.fn().mockResolvedValue(undefined),
        onRemoveCustom: vi.fn().mockResolvedValue(undefined)
      })
    );
    expect(enabledDshHtml).toContain('重新检测');
    expect(enabledDshHtml).toContain('已在工作台中启用');
    expect(enabledDshHtml).toContain('role="switch"');
    expect(enabledDshHtml).toContain('data-testid="acp-available-models-section"');

    // 5. Full SettingsDialog renders strictly 5 canonical tabs + P1-4 EmbeddingConfigSection uses natural copy
    const dialogHtml = renderToStaticMarkup(
      createElement(SettingsDialog, {
        open: true,
        initialSection: 'models',
        locale: 'zh-CN',
        themePreference: 'light',
        localePreference: 'zh-CN',
        sendShortcut: 'enter',
        credentials: [],
        bridges: [],
        acpAgents: makeAcpAgents({ dsh: { enabled: true, available: true } }),
        configuredModels: [],
        fetchedModelsByProvider: {},
        generalPreferences: DEFAULT_PREFS,
        collections: [],
        documents: [],
        onClose: vi.fn(),
        onChangeTheme: vi.fn(),
        onChangeLocale: vi.fn(),
        onChangeSendShortcut: vi.fn(),
        onSaveCredential: vi.fn().mockResolvedValue(undefined),
        onClearCredential: vi.fn().mockResolvedValue(undefined),
        onFetchProviderModels: vi.fn().mockResolvedValue({ models: [] }),
        onUpdateModelConfig: vi.fn().mockResolvedValue(undefined),
        onConfigureBridge: vi.fn().mockResolvedValue({} as never),
        onConfigureAcpAgent: vi.fn().mockResolvedValue(undefined),
        onUpdateGeneralPreferences: vi.fn().mockResolvedValue(undefined),
        onInspectDocument: vi.fn()
      })
    );
    const tabMatches = dialogHtml.match(/data-settings-tab="[^"]+"/g) ?? [];
    expect(tabMatches).toHaveLength(5);

    const embedZhHtml = renderToStaticMarkup(
      createElement(EmbeddingConfigSection, { locale: 'zh-CN' })
    );
    const embedEnHtml = renderToStaticMarkup(
      createElement(EmbeddingConfigSection, { locale: 'en' })
    );
    expect(embedZhHtml).not.toContain('本地哈希回退');
    expect(embedEnHtml).not.toContain('Local Hash Fallback');
  });

  it('R2 P1-2 + P1-3 + P1-5 + P1-6 + P2-1: filters generic engine aliases, attaches originEngineType on tool-first live streams, preserves draft acpConfigOptions, uses preset authHints, and passes full forbidden-term sweep', () => {
    // 1. P1-2: Generic engine model aliases never leak as fake model options or attribution suffixes
    for (const bad of ['dsh', 'codex', 'claude-code', 'codex-default', 'acp:dsh', 'bridge:codex']) {
      expect(isGenericEngineModelAlias('acp:dsh', bad)).toBe(true);
    }
    expect(isGenericEngineModelAlias('acp:dsh', 'deepseek-v3.2')).toBe(false);

    const acpWithAlias = makeAcpAgents({
      dsh: { enabled: true, available: true, defaultModel: 'dsh', discoveredModels: [{ modelId: 'acp:dsh', name: 'acp:dsh' }] },
      codex: { enabled: true, available: true, defaultModel: 'codex-default', discoveredModels: [] }
    });
    const ordered = buildOrderedLocalAgentItems({
      locale: 'zh-CN',
      acpAgents: acpWithAlias,
      enabledBridges: [],
      activeEngineType: 'acp:codex',
      activeModelId: 'codex-default'
    });
    expect(ordered.find((a) => a.key === 'acp:dsh')?.models).toEqual([]);
    expect(ordered.find((a) => a.key === 'acp:codex')?.models).toEqual([]);
    const triggerCodex = formatUnifiedSwitcherTriggerLabel({
      locale: 'zh-CN',
      effectiveEngineType: 'acp:codex',
      effectiveModelId: 'codex-default',
      localAgents: ordered,
      acpAgents: acpWithAlias,
      enabledModels: [],
      models: []
    });
    expect(triggerCodex.label).toBe('Codex');

    const handoffAliasDisplay = computeThreadHandoffDisplay({
      messages: [
        {
          id: 'u-alias',
          projectId: GENERAL_PROJECT_ID,
          agentId: 'ag-alias',
          role: 'user',
          kind: 'chat',
          turn: 1,
          text: 'hi',
          createdAt: 1000
        },
        {
          id: 'a-alias',
          projectId: GENERAL_PROJECT_ID,
          agentId: 'ag-alias',
          role: 'assistant',
          kind: 'chat',
          turn: 1,
          text: 'hello',
          originEngineType: 'acp:codex',
          modelId: 'codex-default',
          createdAt: 1001
        }
      ],
      locale: 'zh-CN',
      enabledModels: [],
      models: [],
      acpAgents: acpWithAlias
    });
    expect(handoffAliasDisplay.attributionLabelByMsgId.get('a-alias')).toBe('Codex');

    // 2. P1-3: sanitizeDraftState preserves acpConfigOptions across restart
    const sanitizedDraft = sanitizeDraftState({
      projectId: null,
      baseBranch: null,
      isolationMode: 'shared_tree',
      engineType: 'acp:dsh',
      modelId: 'deepseek-v3.2',
      reasoningEffort: 'high',
      acpConfigOptions: { thought_level: 'high', mode: 'plan' }
    });
    expect(sanitizedDraft?.acpConfigOptions).toEqual({ thought_level: 'high', mode: 'plan' });

    // 3. P1-5: Tool-first live streaming turn on acp:dsh injects originEngineType immediately (no false native divider!)
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    const internal = store as unknown as {
      setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      ingestEnvelope: (env: unknown) => void;
    };
    const dshAgent: AgentInstanceSummary = {
      agentId: 'ag-stream-dsh',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'DSH Tool First',
      engineType: 'acp:dsh',
      modelId: 'deepseek-v3.2',
      isolationMode: 'shared_tree',
      lifecycleState: 'WORKING',
      createdAt: 1000
    };
    internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      agents: [dshAgent],
      activeAgentId: dshAgent.agentId,
      messages: [
        {
          id: 'u-prev',
          projectId: GENERAL_PROJECT_ID,
          agentId: dshAgent.agentId,
          role: 'user',
          kind: 'chat',
          turn: 1,
          text: 'turn 1',
          createdAt: 1000
        },
        {
          id: 'a-prev',
          projectId: GENERAL_PROJECT_ID,
          agentId: dshAgent.agentId,
          role: 'assistant',
          kind: 'chat',
          turn: 1,
          text: 'done 1',
          originEngineType: 'acp:dsh',
          modelId: 'deepseek-v3.2',
          createdAt: 1001
        },
        {
          id: 'u-live-2',
          projectId: GENERAL_PROJECT_ID,
          agentId: dshAgent.agentId,
          role: 'user',
          kind: 'chat',
          turn: 2,
          text: 'run tool first',
          createdAt: 2000
        }
      ]
    }));
    internal.ingestEnvelope({
      seq: 1,
      timestamp: 2001,
      projectId: GENERAL_PROJECT_ID,
      agentId: dshAgent.agentId,
      runId: 'run-tool-first',
      payload: { type: 'tool.started', callId: 'c1', toolName: 'read_file', args: { path: 'a.ts' } }
    });
    const streamMsg = store.getSnapshot().messages.find((m) => m.runId === 'run-tool-first');
    expect(streamMsg?.originEngineType).toBe('acp:dsh');
    const liveHandoff = computeThreadHandoffDisplay({
      messages: store.getSnapshot().messages,
      locale: 'zh-CN',
      activeAgentEngineType: 'acp:dsh',
      activeAgentModelId: 'deepseek-v3.2',
      enabledModels: [],
      models: [],
      acpAgents: acpWithAlias
    });
    expect(liveHandoff.dividerBeforeMsgId.size).toBe(0);
    store.dispose();

    // 4. P2-1: Preset authHints (`gemini auth`, `opencode auth login`) used in AcpEngineDetail, acp-health & acp-slice
    const geminiDesc = makeAcpAgents({
      gemini: { enabled: true, available: false, detail: '401 unauthorized' }
    }).find((a) => a.id === 'gemini')!;
    const opencodeDesc = makeAcpAgents({
      opencode: { enabled: true, available: false, detail: '401 unauthorized' }
    }).find((a) => a.id === 'opencode')!;
    expect(deriveAcpAgentHealth(geminiDesc).guidance).toContain('gemini auth');
    expect(deriveAcpAgentHealth(opencodeDesc).guidance).toContain('opencode auth login');
    expect(getActionableAcpHint(deriveAcpAgentHealth(geminiDesc), 'zh-CN')).toContain('gemini auth');
    expect(getActionableAcpHint(deriveAcpAgentHealth(opencodeDesc), 'en')).toContain('opencode auth login');

    // 5. P1-6: Full §2.3 forbidden-term sweep across ProjectSettingsDialog, DaemonErrorView, StageOverlays
    const mZh = getMessages('zh-CN');
    const mEn = getMessages('en');
    const surfaces = [
      renderToStaticMarkup(
        createElement(DaemonErrorView, {
          locale: 'zh-CN',
          m: mZh,
          connectionNote: 'Local daemon failed to start',
          restarting: false,
          onRestart: vi.fn()
        })
      ),
      renderToStaticMarkup(
        createElement(StageOverlays, {
          locale: 'zh-CN',
          m: mZh,
          rewindConfirmMsgId: 'm-1',
          onCancelRewind: vi.fn(),
          onConfirmRewind: vi.fn(),
          lightboxImage: null,
          onCloseLightbox: vi.fn()
        })
      ),
      renderToStaticMarkup(
        createElement(ProjectSettingsDialog, {
          locale: 'en',
          project: { projectId: 'p1', name: 'WorkspaceOne', workspaceRoot: '/ws', createdAt: 1, lastEventSeq: 0 },
          collections: [],
          documents: [],
          onClose: vi.fn(),
          onInspectDocument: vi.fn(),
          onRenameProject: vi.fn().mockResolvedValue(undefined),
          onDeleteProject: vi.fn().mockResolvedValue(undefined)
        })
      )
    ];
    for (const html of surfaces) {
      for (const term of FORBIDDEN_VISIBLE_TERMS) {
        if (term === 'Demo' && html.includes('DemoProj')) continue;
        expect(html).not.toContain(term);
      }
    }
    expect(surfaces[1]).toContain('撤回到此消息');
    expect(mEn.daemon.daemonErrorTitle).not.toContain('Daemon');
  });

  it('R3 P1-3/P1-4/P1-5/P1-6 + P2-1/P2-2: filters legacy bridge aliases, renders preset authHints in EngineSwitcherRightPane, guards same-engine hydrateAgentHistory race, upgrades stub options cleanly, preserves/clears draft acpConfigOptions, and eliminates remaining daemon/sweet-spot copy', async () => {
    // 1. P1-4: Legacy enabledBridges filter generic aliases (`codex-default`, `opencode/default`)
    const legacyFiltered = buildOrderedLocalAgentItems({
      locale: 'en',
      acpAgents: [],
      acpHealthById: {},
      enabledBridges: [
        { engineType: 'bridge:codex', enabled: true, available: true, model: 'codex-default' },
        { engineType: 'bridge:opencode', enabled: true, available: true, model: 'opencode/default' }
      ],
      activeEngineType: 'native',
      activeModelId: 'gpt-4.1'
    });
    const legacyCodex = legacyFiltered.find((item) => item.key === 'bridge:codex');
    const legacyOpencode = legacyFiltered.find((item) => item.key === 'bridge:opencode');
    expect(legacyCodex?.models).toEqual([]);
    expect(legacyCodex?.defaultModel).toBeUndefined();
    expect(legacyOpencode?.models).toEqual([]);
    expect(legacyOpencode?.defaultModel).toBeUndefined();

    // 2. P1-3: EngineSwitcherRightPane renders preset authHint (`gemini auth`, `opencode auth login`)
    const mEn = getMessages('en');
    const mZh = getMessages('zh-CN');
    const geminiHtml = renderToStaticMarkup(
      createElement(EngineSwitcherRightPane, {
        paneRef: { current: null },
        locale: 'en',
        m: mEn,
        hoveredKey: 'acp:gemini',
        effectiveEngineType: 'native',
        effectiveModelId: 'gpt-4.1',
        previewLocalAgent: {
          key: 'acp:gemini',
          id: 'gemini',
          displayName: 'Gemini CLI',
          command: 'gemini',
          status: 'auth_required',
          ready: false,
          quotaExhausted: false,
          models: [],
          configOptions: []
        },
        directGroups: [],
        remoteItems: [],
        thinkingCapability: { mode: 'none', efforts: [] },
        validEffortValue: 'default',
        availableEffortOptions: ['default'],
        onKeyDown: vi.fn(),
        onSelectEngineModel: vi.fn(),
        onOpenSettings: vi.fn(),
        onClose: vi.fn()
      })
    );
    expect(geminiHtml).toContain('gemini auth');
    expect(geminiHtml).not.toContain('gemini login');

    const opencodeHtml = renderToStaticMarkup(
      createElement(EngineSwitcherRightPane, {
        paneRef: { current: null },
        locale: 'zh-CN',
        m: mZh,
        hoveredKey: 'acp:opencode',
        effectiveEngineType: 'native',
        effectiveModelId: 'gpt-4.1',
        previewLocalAgent: {
          key: 'acp:opencode',
          id: 'opencode',
          displayName: 'OpenCode',
          command: 'opencode',
          status: 'auth_required',
          ready: false,
          quotaExhausted: false,
          models: [],
          configOptions: []
        },
        directGroups: [],
        remoteItems: [],
        thinkingCapability: { mode: 'none', efforts: [] },
        validEffortValue: 'default',
        availableEffortOptions: ['default'],
        onKeyDown: vi.fn(),
        onSelectEngineModel: vi.fn(),
        onOpenSettings: vi.fn(),
        onClose: vi.fn()
      })
    );
    expect(opencodeHtml).toContain('opencode auth login');
    expect(opencodeHtml).not.toContain('opencode login');

    // 3. P1-5: Same-engine in-flight `hydrateAgentHistory` does NOT overwrite newer optimistic `acpConfigOptions`
    let resolveHistory!: (value: {
      projectId: string;
      agentId: string;
      latestSeq: number;
      messages: [];
      inspectorTurns: [];
      pendingApprovals: [];
      acpHandleState: AcpSessionHandleState;
    }) => void;
    const historyPromise = new Promise<{
      projectId: string;
      agentId: string;
      latestSeq: number;
      messages: [];
      inspectorTurns: [];
      pendingApprovals: [];
      acpHandleState: AcpSessionHandleState;
    }>((r) => {
      resolveHistory = r;
    });
    const racedAgent: AgentInstanceSummary = {
      agentId: 'ag-race-r3',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'Codex Thread',
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: 100
    };
    const fakeClient = {
      getSessionHistory: vi.fn(() => historyPromise),
      updateAgentConfig: vi.fn(async () => racedAgent)
    } as unknown as DaemonGatewayClient;
    const store = new WorkbenchStore();
    const internal = store as unknown as {
      client: DaemonGatewayClient | null;
      ctx: { hydrateAgentHistory: (projectId: string, agentId: string) => Promise<void> };
      setState: (
        updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>
      ) => void;
    };
    internal.client = fakeClient;
    internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      agents: [racedAgent],
      activeAgentId: racedAgent.agentId,
      acpAgents: makeAcpAgents({
        codex: {
          enabled: true,
          available: true,
          discoveredConfigOptions: [
            {
              id: 'reasoning',
              name: 'Reasoning Effort',
              category: 'thought_level',
              description: 'Depth',
              currentValue: 'low',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'high', name: 'High' }
              ]
            }
          ]
        }
      })
    }));
    const inFlightHydrate = internal.ctx.hydrateAgentHistory(GENERAL_PROJECT_ID, racedAgent.agentId);
    await store.updateAgentConfig(racedAgent.agentId, { acpConfigOptions: { reasoning: 'high' } });
    resolveHistory({
      projectId: GENERAL_PROJECT_ID,
      agentId: racedAgent.agentId,
      latestSeq: 1,
      messages: [],
      inspectorTurns: [],
      pendingApprovals: [],
      acpHandleState: {
        engineType: 'acp:codex',
        warm: true,
        configOptions: [
          {
            id: 'reasoning',
            name: 'Reasoning Effort',
            currentValue: 'low',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      }
    });
    await inFlightHydrate;
    const finalReasoning = store
      .getSnapshot()
      .acpHandleStateByAgent[racedAgent.agentId]?.configOptions?.find((o) => o.id === 'reasoning');
    expect(finalReasoning?.currentValue).toBe('high');

    // 4. P2-2: mergeOptimisticAcpConfigOptions upgrading a 1-item stub preserves discovered name/category/description
    const upgradedHandles = mergeOptimisticAcpConfigOptions({
      prevHandles: {
        'ag-stub': {
          engineType: 'acp:codex',
          warm: false,
          configOptions: [
            { id: 'reasoning', name: 'reasoning', currentValue: 'low', options: [{ value: 'low', name: 'low' }] }
          ]
        }
      },
      acpAgents: store.getSnapshot().acpAgents,
      agentId: 'ag-stub',
      engineType: 'acp:codex',
      patchOptions: { reasoning: 'high' }
    });
    const upgraded = upgradedHandles['ag-stub']?.configOptions?.find((o) => o.id === 'reasoning');
    expect(upgraded?.name).toBe('Reasoning Effort');
    expect(upgraded?.category).toBe('thought_level');
    expect(upgraded?.description).toBe('Depth');
    expect(upgraded?.currentValue).toBe('high');
    expect(upgraded?.options).toHaveLength(2);

    // 5. P2-1: scanLocalAcpAgents preserves draft acpConfigOptions on same engine and clears on engine switch
    internal.setState((prev) => ({
      ...prev,
      connectionMode: 'demo',
      activeAgentId: '',
      activeMainView: 'chat',
      acpAgents: makeAcpAgents({ codex: { enabled: true, available: true } }),
      lastSelectedEngine: { engineType: 'acp:codex', modelId: 'gpt-5-codex' },
      newChatDraft: {
        projectId: null,
        baseBranch: null,
        isolationMode: 'shared_tree',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex',
        reasoningEffort: 'default',
        acpConfigOptions: { reasoning: 'high' }
      }
    }));
    await store.scanLocalAcpAgents({ persistAutoProbe: false });
    expect(store.getSnapshot().newChatDraft?.engineType).toBe('acp:codex');
    expect(store.getSnapshot().newChatDraft?.acpConfigOptions).toEqual({ reasoning: 'high' });

    internal.setState((prev) => ({
      ...prev,
      acpAgents: makeAcpAgents({ 'claude-code': { enabled: true, available: true }, codex: { enabled: false, available: false } }),
      lastSelectedEngine: { engineType: 'acp:claude-code', modelId: 'claude-sonnet-4-6' }
    }));
    await store.scanLocalAcpAgents({ persistAutoProbe: false });
    expect(store.getSnapshot().newChatDraft?.engineType).toBe('acp:claude-code');
    expect(store.getSnapshot().newChatDraft?.acpConfigOptions).toBeUndefined();
    store.dispose();

    // 6. P1-6: Case-insensitive user-facing copy sweep across live-sync-slice, providers-fetch-models, rpc-transport, sse-stream
    const srcRoot = dirname(fileURLToPath(import.meta.url));
    const auditedFiles = [
      'state/slices/live-sync-slice.ts',
      'state/slices/providers-fetch-models.ts',
      'services/daemon/rpc-transport.ts',
      'services/daemon/sse-stream.ts'
    ];
    for (const rel of auditedFiles) {
      const src = readFileSync(resolve(srcRoot, rel), 'utf8');
      const userFacingStrings = [
        ...src.matchAll(/(?:statusBanner:\s*|throw new Error\(|throw await buildDaemonHttpError\([^,]+,\s*|throw new DaemonRpcError\([^,]+,\s*|reason:\s*)([`'"])([\s\S]*?)\1/g)
      ].map((match) => match[2] ?? '');
      for (const literal of userFacingStrings) {
        expect(literal, `${rel}: "${literal}"`).not.toMatch(/daemon|sweet[- ]?spot/i);
      }
    }
    const sseSrc = readFileSync(resolve(srcRoot, 'services/daemon/sse-stream.ts'), 'utf8');
    expect(sseSrc).not.toMatch(/Daemon SSE|from daemon/i);
    const rpcSrc = readFileSync(resolve(srcRoot, 'services/daemon/rpc-transport.ts'), 'utf8');
    expect(rpcSrc).not.toMatch(/Daemon RPC|from daemon/i);
  });

  it('R4 P1-3/P1-5/P1-6 + P2-2/P2-4: guards hydrateAgentHistory started during in-flight updateAgentConfig RPC, runs live probeAcpAgents preserving draft permission/swarm modes, merges kind=chat zero-text assistant bubbles, narrows AUTH_REQUIRED_REGEX, and sweeps remaining engineering jargon', async () => {
    // 1. P1-3: hydrateAgentHistory started WHILE updateAgentConfig RPC is in flight does NOT overwrite optimistic acpConfigOptions
    let resolveUpdate!: (agent: AgentInstanceSummary) => void;
    const updatePromiseRpc = new Promise<AgentInstanceSummary>((r) => {
      resolveUpdate = r;
    });
    let resolveMidHydrate!: (value: {
      projectId: string;
      agentId: string;
      latestSeq: number;
      messages: [];
      inspectorTurns: [];
      pendingApprovals: [];
      acpHandleState: AcpSessionHandleState;
    }) => void;
    const midHydrateRpc = new Promise<{
      projectId: string;
      agentId: string;
      latestSeq: number;
      messages: [];
      inspectorTurns: [];
      pendingApprovals: [];
      acpHandleState: AcpSessionHandleState;
    }>((r) => {
      resolveMidHydrate = r;
    });
    const inFlightAgent: AgentInstanceSummary = {
      agentId: 'ag-inflight-r4',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'Inflight Codex',
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: 200
    };
    const probeAcpAgentsMock = vi.fn(async () => ({
      agents: makeAcpAgents({ codex: { enabled: true, available: true } }),
      probedAt: 12_345
    }));
    const liveClient = {
      getSessionHistory: vi.fn(() => midHydrateRpc),
      updateAgentConfig: vi.fn(() => updatePromiseRpc),
      probeAcpAgents: probeAcpAgentsMock
    } as unknown as DaemonGatewayClient;
    const store = new WorkbenchStore();
    const internal = store as unknown as {
      client: DaemonGatewayClient | null;
      ctx: { hydrateAgentHistory: (projectId: string, agentId: string) => Promise<void> };
      setState: (
        updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>
      ) => void;
    };
    internal.client = liveClient;
    internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      agents: [inFlightAgent],
      activeAgentId: inFlightAgent.agentId,
      acpAgents: makeAcpAgents({
        codex: {
          enabled: true,
          available: true,
          discoveredConfigOptions: [
            {
              id: 'reasoning',
              name: 'Reasoning Effort',
              currentValue: 'low',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'high', name: 'High' }
              ]
            }
          ]
        }
      })
    }));
    // Start updateAgentConfig (RPC now in flight), THEN start hydrateAgentHistory during the RPC window!
    const updateCall = store.updateAgentConfig(inFlightAgent.agentId, {
      acpConfigOptions: { reasoning: 'high' }
    });
    const hydrateDuringRpc = internal.ctx.hydrateAgentHistory(GENERAL_PROJECT_ID, inFlightAgent.agentId);
    resolveUpdate(inFlightAgent);
    await updateCall;
    resolveMidHydrate({
      projectId: GENERAL_PROJECT_ID,
      agentId: inFlightAgent.agentId,
      latestSeq: 2,
      messages: [],
      inspectorTurns: [],
      pendingApprovals: [],
      acpHandleState: {
        engineType: 'acp:codex',
        warm: true,
        configOptions: [
          {
            id: 'reasoning',
            name: 'Reasoning Effort',
            currentValue: 'low',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      }
    });
    await hydrateDuringRpc;
    expect(
      store
        .getSnapshot()
        .acpHandleStateByAgent[inFlightAgent.agentId]?.configOptions?.find((o) => o.id === 'reasoning')
        ?.currentValue
    ).toBe('high');

    // 2. P1-10 + P2-4: Live `scanLocalAcpAgents` calls real `probeAcpAgents` RPC & preserves draft permissionMode/swarmMode
    internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      activeAgentId: '',
      activeMainView: 'chat',
      newChatDraft: {
        projectId: null,
        baseBranch: null,
        isolationMode: 'shared_tree',
        engineType: 'native',
        modelId: 'gpt-4.1',
        reasoningEffort: 'default',
        permissionMode: 'auto',
        swarmMode: true
      }
    }));
    await store.scanLocalAcpAgents({ persistAutoProbe: false });
    expect(probeAcpAgentsMock).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().newChatDraft?.engineType).toBe('acp:codex');
    expect(store.getSnapshot().newChatDraft?.permissionMode).toBe('auto');
    expect(store.getSnapshot().newChatDraft?.swarmMode).toBe(true);
    store.dispose();

    // 3. P1-5: persistedItemsToChatMessages merges consecutive kind='chat' zero-text assistant turns
    const hydrated = persistedItemsToChatMessages([
      {
        id: 'a-step-1',
        projectId: GENERAL_PROJECT_ID,
        agentId: 'ag-merge',
        runId: 'run-merge-1',
        role: 'assistant',
        kind: 'chat',
        turn: 1,
        text: '',
        thinking: 'Checking files',
        toolSteps: [{ callId: 'tc-1', toolName: 'read_file', args: { path: 'a.ts' }, status: 'completed', ok: true, startedAt: 1 }],
        handoffSummary: { syncedTurnCount: 2, fromEngineType: 'acp:codex', handoffMode: 'delta_catchup' },
        createdAt: 100
      },
      {
        id: 'a-step-2',
        projectId: GENERAL_PROJECT_ID,
        agentId: 'ag-merge',
        runId: 'run-merge-1',
        role: 'assistant',
        kind: 'chat',
        turn: 1,
        text: 'Final merged answer',
        createdAt: 101
      }
    ]);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]?.text).toBe('Final merged answer');
    expect(hydrated[0]?.toolSteps).toHaveLength(1);
    expect(hydrated[0]?.handoffSummary?.handoffMode).toBe('delta_catchup');
    expect(hydrated[0]?.lastMessageId).toBe('a-step-2');

    // 4. P2-2: Narrowed AUTH_REQUIRED_REGEX does not misclassify disabled agents with benign paths/auth status
    const disabledBenignPath = makeAcpAgents({
      codex: { enabled: false, available: false, detail: 'Configured at /opt/auth/bin/codex' }
    }).find((a) => a.id === 'codex')!;
    expect(deriveAcpAgentHealth(disabledBenignPath).status).toBe('disabled');
    const disabledAuthed = makeAcpAgents({
      codex: { enabled: false, available: false, detail: 'Authenticated as alice@example.com' }
    }).find((a) => a.id === 'codex')!;
    expect(deriveAcpAgentHealth(disabledAuthed).status).toBe('disabled');

    // 5. P1-6: Expanded §2.3 forbidden-term sweep across DaemonErrorView & runtime/slice files
    const mZh = getMessages('zh-CN');
    const errHtml = renderToStaticMarkup(
      createElement(DaemonErrorView, {
        locale: 'zh-CN',
        m: mZh,
        connectionNote: '守护进程 daemon bridge worktree fallback error',
        restarting: false,
        onRestart: vi.fn()
      })
    );
    expect(errHtml).not.toMatch(/守护进程|daemon|bridge|worktree|fallback/i);

    const srcRoot = dirname(fileURLToPath(import.meta.url));
    const bridgeCoreSrc = readFileSync(resolve(srcRoot, 'services/desktop-bridge/bridge-core.ts'), 'utf8');
    expect(bridgeCoreSrc).not.toContain('Desktop IPC bridge');
    const providersSliceSrc = readFileSync(resolve(srcRoot, 'state/slices/providers-slice.ts'), 'utf8');
    expect(providersSliceSrc).not.toContain('in demo state.');
    const acpSliceSrc = readFileSync(resolve(srcRoot, 'state/slices/acp-slice.ts'), 'utf8');
    expect(acpSliceSrc).not.toContain('Opt-in ${params.engineType}');
    expect(acpSliceSrc).not.toContain('Enabled ${updated.engineType}');
    const bridgeHelpersSrc = readFileSync(
      resolve(srcRoot, '../../../packages/orchestrator/src/session/bridge-helpers.ts'),
      'utf8'
    );
    expect(bridgeHelpersSrc).toContain('detail.slice(prefix.length)');
    const reconstructorSrc = readFileSync(
      resolve(srcRoot, '../../../packages/orchestrator/src/legacy-migration/reconstructor.ts'),
      'utf8'
    );
    expect(reconstructorSrc).not.toContain('Automatic fallback from');
  });

  it('R5 P1-1/P1-2/P1-5 + P2-2/P2-4: renders clean EmbeddingConfigSection default auto status, strips [BRIDGE_FALLBACK:...] on failed bridge stream, honors explicit ACP healthStatus & semver 0.401.0, preserves minimal/xhigh draft effort, and removes Demo Mode strings', () => {
    // 1. P1-2: EmbeddingConfigSection rendered with real default `auto` embeddingStatus.detail has zero `projection`/`fallback`
    const embedHtml = renderToStaticMarkup(
      createElement(EmbeddingConfigSection, {
        locale: 'en',
        embeddingConfig: { mode: 'auto' },
        embeddingStatus: {
          activeMode: 'hash',
          modelId: 'hash-v1',
          dimensions: 256,
          configured: true,
          detail:
            'Auto mode using local offline vectors (configure OpenAI-compatible or Gemini for neural embeddings).'
        },
        providerAccounts: [],
        onUpdateEmbeddingConfig: vi.fn().mockResolvedValue(undefined)
      })
    );
    expect(embedHtml.toLowerCase()).not.toContain('projection');
    expect(embedHtml.toLowerCase()).not.toContain('fallback');

    // 2. P1-2: stream-run-handlers defensively strips `[BRIDGE_FALLBACK:...]` from failed bridge `run.finished`
    const store = new WorkbenchStore();
    const internal = store as unknown as {
      setState: (
        updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>
      ) => void;
      ingestEnvelope: (envelope: unknown) => void;
    };
    const brAgent: AgentInstanceSummary = {
      agentId: 'ag-br-r5',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'Codex',
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex',
      isolationMode: 'shared_tree',
      lifecycleState: 'WORKING',
      createdAt: 100
    };
    internal.setState((prev) => ({
      ...prev,
      agents: [brAgent],
      activeAgentId: brAgent.agentId
    }));
    internal.ingestEnvelope({
      seq: 1,
      timestamp: 500,
      projectId: GENERAL_PROJECT_ID,
      agentId: brAgent.agentId,
      runId: 'run-br-fail-r5',
      payload: {
        type: 'run.finished',
        status: 'failed',
        totalUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        error: '[BRIDGE_FALLBACK:quota_exhausted] Codex CLI weekly limit reached'
      }
    });
    const errMsg = store.getSnapshot().messages.find((m) => m.kind === 'error');
    expect(errMsg?.text).toBe('Codex CLI weekly limit reached');
    expect(errMsg?.text).not.toMatch(/BRIDGE_FALLBACK|bridge/i);
    expect(store.getSnapshot().statusBanner).not.toMatch(/BRIDGE_FALLBACK|bridge/i);
    store.dispose();

    // 3. P1-1: `deriveAcpAgentHealth` honors explicit `healthStatus`, catches `requires authentication`, and ignores semver `0.401.0`
    const explicitAuth = makeAcpAgents({
      codex: { enabled: true, available: false, healthStatus: 'auth_required', detail: 'Custom message' }
    }).find((a) => a.id === 'codex')!;
    expect(deriveAcpAgentHealth(explicitAuth).status).toBe('auth_required');

    const explicitMissing = makeAcpAgents({
      codex: { enabled: false, available: false, healthStatus: 'missing_binary', detail: '' }
    }).find((a) => a.id === 'codex')!;
    expect(deriveAcpAgentHealth(explicitMissing).status).toBe('missing_binary');

    const fallbackRequiresAuth = makeAcpAgents({
      codex: { enabled: true, available: false, detail: 'Codex requires authentication: please log in' }
    }).find((a) => a.id === 'codex')!;
    expect(deriveAcpAgentHealth(fallbackRequiresAuth).status).toBe('auth_required');

    const semverNotAuth = makeAcpAgents({
      codex: { enabled: true, available: false, detail: 'codex 0.401.0 exited unexpectedly' }
    }).find((a) => a.id === 'codex')!;
    expect(deriveAcpAgentHealth(semverNotAuth).status).toBe('error');

    // 4. P2-2: `sanitizeDraftState` preserves `minimal` and `xhigh` reasoningEffort
    expect(
      sanitizeDraftState({ engineType: 'native', modelId: 'gpt-5', reasoningEffort: 'minimal' })?.reasoningEffort
    ).toBe('minimal');
    expect(
      sanitizeDraftState({ engineType: 'native', modelId: 'gpt-5', reasoningEffort: 'xhigh' })?.reasoningEffort
    ).toBe('xhigh');

    // 5. P2-4 + P1-2: Source sweep verifies zero `Demo Mode` / `OpenCode bridge` / `Codex bridge timed out`
    const srcRoot = dirname(fileURLToPath(import.meta.url));
    expect(readFileSync(resolve(srcRoot, 'state/slices/projects-workspace-ops.ts'), 'utf8')).not.toContain('Demo Mode');
    expect(readFileSync(resolve(srcRoot, 'state/slices/ui-search-and-context.ts'), 'utf8')).not.toContain('Demo Mode');
    expect(readFileSync(resolve(srcRoot, '../../../packages/bridges/src/codex/bridge.ts'), 'utf8')).not.toContain('Codex bridge timed out');
    expect(readFileSync(resolve(srcRoot, '../../../packages/bridges/src/opencode/bridge.ts'), 'utf8')).not.toContain('OpenCode bridge');
  });

  it('R6 P2-1/P2-2/P2-6: strips [BRIDGE_FALLBACK:...] in OS notifications & hydrated history, syncs reasoningEffortByAgent from updateAgentConfig response, and preserves same-turn multi-bubble full_projection summary notice', async () => {
    // 1. P2-1: persistedItemsToChatMessages strips `[BRIDGE_FALLBACK:...]` from historical error cards
    const hydrated = persistedItemsToChatMessages([
      {
        id: 'hist-err-1',
        projectId: GENERAL_PROJECT_ID,
        agentId: 'ag-r6-err',
        runId: 'run-r6-err',
        role: 'system',
        kind: 'error',
        turn: 1,
        text: '[BRIDGE_FALLBACK:rate_limited] Claude CLI hit usage cap',
        errorDetail: '[BRIDGE_FALLBACK:rate_limited] Claude CLI hit usage cap',
        createdAt: 1_000
      }
    ]);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]?.text).toBe('Claude CLI hit usage cap');
    expect(hydrated[0]?.errorDetail).toBe('Claude CLI hit usage cap');
    expect(hydrated[0]?.text).not.toContain('BRIDGE_FALLBACK');

    // 2. P2-1: stream-run-handlers strips `[BRIDGE_FALLBACK:...]` from background OS notification body
    const notifications: Array<{ title: string; body: string }> = [];
    const store = new WorkbenchStore();
    const internal = store as unknown as {
      setState: (
        updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>
      ) => void;
      ingestEnvelope: (envelope: unknown) => void;
      ctx: { notifyInBackground: (title: string, body: string) => void };
      client: { updateAgentConfig: (params: Record<string, unknown>) => Promise<AgentInstanceSummary> } | null;
    };
    internal.ctx.notifyInBackground = (title: string, body: string) => {
      notifications.push({ title, body });
    };
    const r6Agent: AgentInstanceSummary = {
      agentId: 'ag-r6-live',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'R6 Agent',
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex',
      isolationMode: 'shared_tree',
      lifecycleState: 'WORKING',
      createdAt: 100
    };
    internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      agents: [r6Agent],
      activeAgentId: r6Agent.agentId
    }));
    const tStart = Date.now() + 1_000;
    // Trigger run.started followed by run.finished > LONG_RUN_NOTIFICATION_THRESHOLD_MS later
    internal.ingestEnvelope({
      seq: 1,
      timestamp: tStart,
      projectId: GENERAL_PROJECT_ID,
      agentId: r6Agent.agentId,
      runId: 'run-r6-long',
      payload: { type: 'run.started', modelId: 'gpt-5-codex', workspaceRoot: '/tmp/ws' }
    });
    internal.ingestEnvelope({
      seq: 2,
      timestamp: tStart + 60_000,
      projectId: GENERAL_PROJECT_ID,
      agentId: r6Agent.agentId,
      runId: 'run-r6-long',
      payload: {
        type: 'run.finished',
        status: 'failed',
        totalUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        error: '[BRIDGE_FALLBACK:quota_exhausted] Codex CLI quota reached'
      }
    });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.body).toBe('Codex CLI quota reached');
    expect(notifications[0]?.body).not.toContain('BRIDGE_FALLBACK');

    // 3. P2-2: updateAgentConfig refreshes `reasoningEffortByAgent[agentId]` from server-returned `updated.reasoningEffort`
    internal.client = {
      updateAgentConfig: vi.fn().mockResolvedValue({
        ...r6Agent,
        lifecycleState: 'WAITING',
        reasoningEffort: 'xhigh'
      })
    };
    await store.updateAgentConfig(r6Agent.agentId, { displayName: 'R6 Renamed' });
    expect(store.getSnapshot().reasoningEffortByAgent[r6Agent.agentId]).toBe('xhigh');
    store.dispose();

    // 4. P2-6 + R7 P1-3: computeThreadHandoffDisplay preserves `latestSummaryNotice` across same-user-turn multi-step Native tool bubbles (even when `turn` increments from 2 -> 3!)
    const baseMsg = (partial: Partial<ChatTurnMessage>): ChatTurnMessage => ({
      id: 'm',
      projectId: GENERAL_PROJECT_ID,
      agentId: 'ag-h',
      runId: 'r1',
      role: 'assistant',
      turn: 1,
      text: 'ok',
      streaming: false,
      createdAt: 100,
      ...partial
    });
    const sameTurnDisplay = computeThreadHandoffDisplay({
      locale: 'en',
      activeAgentEngineType: 'native',
      activeAgentModelId: 'gpt-4.1',
      enabledModels: [],
      models: [],
      messages: [
        baseMsg({ id: 'u1', role: 'user', turn: 1, text: 'q1' }),
        baseMsg({ id: 'a1', role: 'assistant', turn: 1, originEngineType: 'acp:codex', modelId: 'gpt-5-codex', text: 'ans1' }),
        baseMsg({ id: 'u2', role: 'user', turn: 2, text: 'q2' }),
        baseMsg({
          id: 'a2-tool',
          role: 'assistant',
          turn: 2,
          originEngineType: 'native',
          modelId: 'gpt-4.1',
          handoffSummary: { syncedTurnCount: 1, fromEngineType: 'acp:codex', handoffMode: 'full_projection' },
          text: 'Calling tool...'
        }),
        baseMsg({
          id: 'a2-final',
          role: 'assistant',
          turn: 3, // Native turn-loop increments `turn` for Step 2 within the SAME user turn!
          originEngineType: 'native',
          modelId: 'gpt-4.1',
          text: 'Final answer in same user turn'
        })
      ]
    });
    expect(sameTurnDisplay.latestSummaryNotice).not.toBeNull();
    expect(sameTurnDisplay.latestSummaryNotice?.id).toBe('a2-tool');

    // Once Turn 3 (new user turn) settles without full_projection, the stale notice clears
    const nextTurnDisplay = computeThreadHandoffDisplay({
      locale: 'en',
      activeAgentEngineType: 'native',
      activeAgentModelId: 'gpt-4.1',
      enabledModels: [],
      models: [],
      messages: [
        baseMsg({ id: 'u1', role: 'user', turn: 1, text: 'q1' }),
        baseMsg({ id: 'a1', role: 'assistant', turn: 1, originEngineType: 'acp:codex', modelId: 'gpt-5-codex', text: 'ans1' }),
        baseMsg({ id: 'u2', role: 'user', turn: 2, text: 'q2' }),
        baseMsg({
          id: 'a2-tool',
          role: 'assistant',
          turn: 2,
          originEngineType: 'native',
          modelId: 'gpt-4.1',
          handoffSummary: { syncedTurnCount: 1, fromEngineType: 'acp:codex', handoffMode: 'full_projection' },
          text: 'Calling tool...'
        }),
        baseMsg({ id: 'a2-final', role: 'assistant', turn: 3, originEngineType: 'native', modelId: 'gpt-4.1', text: 'Final' }),
        baseMsg({ id: 'u3', role: 'user', turn: 4, text: 'q3' }),
        baseMsg({ id: 'a3', role: 'assistant', turn: 4, originEngineType: 'native', modelId: 'gpt-4.1', text: 'Turn 3 settled' })
      ]
    });
    expect(nextTurnDisplay.latestSummaryNotice).toBeNull();

    // 5. R7 P2-4: Settings manual scan passes `{ persistAutoProbe: false }` and never silently re-enables Option B
    const srcRoot = dirname(fileURLToPath(import.meta.url));
    const settingsHostSrc = readFileSync(resolve(srcRoot, 'app/SettingsDialogHost.tsx'), 'utf8');
    expect(settingsHostSrc).toContain('scanLocalAcpAgents({ persistAutoProbe: false })');
    const optBStore = new WorkbenchStore();
    const optBInternal = optBStore as unknown as {
      setState: (
        updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>
      ) => void;
      client: { probeAcpAgents: ReturnType<typeof vi.fn> } | null;
    };
    const probeSpy = vi.fn().mockResolvedValue({ agents: makeAcpAgents(), probedAt: Date.now() });
    optBInternal.client = { probeAcpAgents: probeSpy };
    optBInternal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      generalPreferences: { ...prev.generalPreferences, autoProbeLocalAcpOnBoot: false }
    }));
    await optBStore.scanLocalAcpAgents({ persistAutoProbe: false });
    expect(probeSpy).toHaveBeenCalledWith(expect.objectContaining({ persistAutoProbe: false }));
    expect(optBStore.getSnapshot().generalPreferences.autoProbeLocalAcpOnBoot).toBe(false);
    optBStore.dispose();

    // 6. R8 P2-2: Failed `updateAgentConfig` rollback restores ONLY `[agentId]`'s reasoningEffort without clobbering concurrent edits to another agent
    const rbStore = new WorkbenchStore();
    const rbInternal = rbStore as unknown as {
      setState: (
        updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>
      ) => void;
      client: { updateAgentConfig: ReturnType<typeof vi.fn> } | null;
    };
    const agentA: AgentInstanceSummary = {
      agentId: 'ag-rb-a',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'Agent A',
      engineType: 'native',
      modelId: 'gpt-5',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: 100
    };
    const agentB: AgentInstanceSummary = {
      agentId: 'ag-rb-b',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'Agent B',
      engineType: 'native',
      modelId: 'gpt-5',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: 101
    };
    let rejectAgentA!: (err: Error) => void;
    rbInternal.client = {
      updateAgentConfig: vi.fn((params: { agentId: string; reasoningEffort?: string }) => {
        if (params.agentId === agentA.agentId) {
          return new Promise<AgentInstanceSummary>((_resolve, reject) => {
            rejectAgentA = reject;
          });
        }
        return Promise.resolve({ ...agentB, reasoningEffort: 'xhigh' as const });
      })
    };
    rbInternal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      agents: [agentA, agentB],
      activeAgentId: agentA.agentId,
      reasoningEffortByAgent: { [agentA.agentId]: 'low', [agentB.agentId]: 'medium' }
    }));
    const pendingFailA = rbStore.updateAgentConfig(agentA.agentId, { reasoningEffort: 'high' });
    await rbStore.updateAgentConfig(agentB.agentId, { reasoningEffort: 'xhigh' });
    expect(rbStore.getSnapshot().reasoningEffortByAgent[agentB.agentId]).toBe('xhigh');
    rejectAgentA(new Error('network blip'));
    await expect(pendingFailA).rejects.toThrow('network blip');
    expect(rbStore.getSnapshot().reasoningEffortByAgent[agentA.agentId]).toBe('low');
    expect(rbStore.getSnapshot().reasoningEffortByAgent[agentB.agentId]).toBe('xhigh');
    rbStore.dispose();

    // 7. R9 P2-2 & P2-3: `removeCustomAcpAgent` filters using server-returned canonical `res.id`,
    // and failed `updateAgentConfig` rollback does NOT clobber newer `lastSelectedEngine` switched elsewhere
    const r9Store = new WorkbenchStore();
    const r9Internal = r9Store as unknown as {
      setState: (
        updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>
      ) => void;
      client: {
        removeCustomAcpAgent: ReturnType<typeof vi.fn>;
        updateAgentConfig: ReturnType<typeof vi.fn>;
      } | null;
    };
    const customDesc: AcpAgentDescriptor = {
      id: 'my-tool',
      presetId: 'custom',
      engineType: 'acp:custom:my-tool',
      displayName: 'My Tool',
      enabled: true,
      available: true,
      command: 'my-tool',
      args: [],
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: false,
        supportsTokenUsage: true
      }
    };
    let rejectEngineSwitch!: (err: Error) => void;
    r9Internal.client = {
      removeCustomAcpAgent: vi.fn().mockResolvedValue({ ok: true, id: 'my-tool' }),
      updateAgentConfig: vi.fn((params: { agentId: string; engineType?: string; modelId?: string }) => {
        if (params.agentId === agentA.agentId) {
          return new Promise<AgentInstanceSummary>((_resolve, reject) => {
            rejectEngineSwitch = reject;
          });
        }
        return Promise.resolve({
          ...agentB,
          engineType: (params.engineType ?? agentB.engineType) as AgentInstanceSummary['engineType'],
          modelId: params.modelId ?? agentB.modelId
        });
      })
    };
    r9Internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpAgents: [...makeAcpAgents(), customDesc],
      agents: [agentA, agentB],
      activeAgentId: agentA.agentId,
      lastSelectedEngine: { engineType: 'native', modelId: 'gpt-5' }
    }));
    const removedCustom = await r9Store.removeCustomAcpAgent('acp:custom:my-tool');
    expect(removedCustom).toBe(true);
    expect(r9Store.getSnapshot().acpAgents.some((a) => a.id === 'my-tool')).toBe(false);

    const failingSwitchA = r9Store.updateAgentConfig(agentA.agentId, {
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex'
    });
    await r9Store.updateAgentConfig(agentB.agentId, {
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet-4-5'
    });
    expect(r9Store.getSnapshot().lastSelectedEngine).toEqual({
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet-4-5'
    });
    rejectEngineSwitch(new Error('switch failed'));
    await expect(failingSwitchA).rejects.toThrow('switch failed');
    // Newer Agent B switch MUST be preserved (not overwritten back to native/gpt-5!)
    expect(r9Store.getSnapshot().lastSelectedEngine).toEqual({
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet-4-5'
    });

    // 8. R11 P1-4: Non-live preview `removeCustomAcpAgent` mirrors `sanitizeAcpCustomId` normalization and returns `false` for built-in presets or missing IDs
    for (const aliasId of ['MY-TOOL', 'acp:custom:MY-TOOL', 'my-tool---']) {
      r9Internal.setState((prev) => ({
        ...prev,
        connectionMode: 'demo',
        acpAgents: [...makeAcpAgents(), customDesc]
      }));
      expect(await r9Store.removeCustomAcpAgent(aliasId)).toBe(true);
      expect(r9Store.getSnapshot().acpAgents.some((a) => a.id === 'my-tool')).toBe(false);
    }
    expect(await r9Store.removeCustomAcpAgent('dsh')).toBe(false);
    expect(await r9Store.removeCustomAcpAgent('ghost-agent')).toBe(false);
    expect(r9Store.getSnapshot().acpAgents.some((a) => a.id === 'dsh')).toBe(true);
    r9Store.dispose();

    // 9. R11 P2-2: REAL rendered `<UnifiedEngineSwitcher>` click test (trigger -> open popover -> click `switcher-engine-native`)
    type ElementProps = Record<string, unknown> & { children?: ReactNode };
    const findByTestId = (node: ReactNode, testId: string): ReactElement<ElementProps> | undefined => {
      if (!node || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
        return undefined;
      }
      if (Array.isArray(node)) {
        for (const child of node) {
          const hit = findByTestId(child, testId);
          if (hit) return hit;
        }
        return undefined;
      }
      if (isValidElement<ElementProps>(node)) {
        if (node.props['data-testid'] === testId) return node;
        return findByTestId(node.props.children, testId);
      }
      return undefined;
    };

    const mountSwitcher = (props: Parameters<typeof UnifiedEngineSwitcher>[0]) => {
      const internals = (
        React as unknown as {
          __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: { H: unknown };
        }
      ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
      expect(internals).toBeDefined();
      const states: unknown[] = [];
      const refs: Array<{ current: unknown }> = [];
      const memos: Array<{ value: unknown; deps: readonly unknown[] | undefined }> = [];
      const renderTree = (): ReactNode => {
        let stateIdx = 0;
        let refIdx = 0;
        let memoIdx = 0;
        let idIdx = 0;
        const prevH = internals!.H;
        internals!.H = {
          useState: (initial: unknown) => {
            const idx = stateIdx++;
            if (!(idx in states)) {
              states[idx] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
            }
            const setState = (next: unknown) => {
              states[idx] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(states[idx]) : next;
            };
            return [states[idx], setState];
          },
          useRef: (initial: unknown) => {
            const idx = refIdx++;
            if (!(idx in refs)) refs[idx] = { current: initial };
            return refs[idx];
          },
          useId: () => `:test-id-${idIdx++}:`,
          useMemo: (factory: () => unknown, deps: readonly unknown[] | undefined) => {
            const idx = memoIdx++;
            const prev = memos[idx];
            const sameDeps =
              prev &&
              deps &&
              prev.deps &&
              deps.length === prev.deps.length &&
              deps.every((d, i) => Object.is(d, prev.deps![i]));
            if (sameDeps) return prev.value;
            const value = factory();
            memos[idx] = { value, deps };
            return value;
          },
          useEffect: () => {}
        };
        try {
          return UnifiedEngineSwitcher(props);
        } finally {
          internals!.H = prevH;
        }
      };
      return { renderTree };
    };

    const directModels: ProviderModelConfigItem[] = [
      {
        modelId: 'gpt-5',
        displayName: 'GPT-5',
        provider: 'openai-compat',
        providerId: 'openai',
        dialect: 'openai-standard',
        enabled: true,
        maxContextWindow: 200_000,
        effectiveContextLimit: 128_000,
        maxOutputTokens: 16_384,
        trustDomain: 'public_cloud'
      },
      {
        modelId: 'claude-sonnet-4-5',
        displayName: 'Claude Sonnet 4.5',
        provider: 'anthropic',
        providerId: 'anthropic',
        dialect: 'anthropic-messages',
        enabled: true,
        maxContextWindow: 200_000,
        effectiveContextLimit: 128_000,
        maxOutputTokens: 16_384,
        trustDomain: 'public_cloud'
      }
    ];

    // Case A: Returning from remote target while `effectiveEngineType === 'native'` & 2nd enabled model active MUST preserve 2nd model (`claude-sonnet-4-5`)!
    const onSelectRemoteReturn = vi.fn();
    const remoteSwitcher = mountSwitcher({
      locale: 'en',
      m: getMessages('en'),
      effectiveEngineType: 'native',
      effectiveModelId: 'claude-sonnet-4-5',
      acpAgents: makeAcpAgents(),
      enabledBridges: [],
      enabledModels: directModels,
      models: [],
      activeRemoteTarget: {
        deviceId: 'dev-remote',
        deviceName: 'Mac Studio',
        engineType: 'native',
        modelId: 'claude-sonnet-4-5',
        displayName: 'Mac Studio · Claude Sonnet 4.5'
      },
      thinkingCapability: { mode: 'none', efforts: [] },
      validEffortValue: 'default',
      availableEffortOptions: [],
      onSelectEngineModel: onSelectRemoteReturn,
      onOpenSettings: vi.fn()
    });
    const closedTreeA = remoteSwitcher.renderTree();
    expect(findByTestId(closedTreeA, 'switcher-engine-native')).toBeUndefined();
    const triggerA = findByTestId(closedTreeA, 'unified-engine-switcher-trigger');
    expect(triggerA).toBeDefined();
    (triggerA!.props.onClick as () => void)();
    const openTreeA = remoteSwitcher.renderTree();
    const nativeBtnA = findByTestId(openTreeA, 'switcher-engine-native');
    expect(nativeBtnA).toBeDefined();
    (nativeBtnA!.props.onClick as () => void)();
    expect(onSelectRemoteReturn).toHaveBeenCalledTimes(1);
    expect(onSelectRemoteReturn).toHaveBeenCalledWith('native', 'claude-sonnet-4-5', 'anthropic');
    // Left-column Direct API click keeps popover open so user can pick a specific model on the right
    expect(findByTestId(remoteSwitcher.renderTree(), 'switcher-engine-native')).toBeDefined();

    // Case B: Switching from local ACP agent whose model is NOT in `enabledModels` falls back to `enabledModels[0]` (`gpt-5`)
    const onSelectFromAcp = vi.fn();
    const acpSwitcher = mountSwitcher({
      locale: 'en',
      m: getMessages('en'),
      effectiveEngineType: 'acp:dsh',
      effectiveModelId: 'deepseek-v3.2',
      acpAgents: makeAcpAgents(),
      enabledBridges: [],
      enabledModels: directModels,
      models: [],
      activeRemoteTarget: null,
      thinkingCapability: { mode: 'none', efforts: [] },
      validEffortValue: 'default',
      availableEffortOptions: [],
      onSelectEngineModel: onSelectFromAcp,
      onOpenSettings: vi.fn()
    });
    (findByTestId(acpSwitcher.renderTree(), 'unified-engine-switcher-trigger')!.props.onClick as () => void)();
    (findByTestId(acpSwitcher.renderTree(), 'switcher-engine-native')!.props.onClick as () => void)();
    expect(onSelectFromAcp).toHaveBeenCalledTimes(1);
    expect(onSelectFromAcp).toHaveBeenCalledWith('native', 'gpt-5', 'openai');

    // Case C: Already on local Direct API (`native`, `activeRemoteTarget: null`) -> clicking Direct API row does not redundantly fire
    const onSelectNoop = vi.fn();
    const localNativeSwitcher = mountSwitcher({
      locale: 'en',
      m: getMessages('en'),
      effectiveEngineType: 'native',
      effectiveModelId: 'claude-sonnet-4-5',
      acpAgents: makeAcpAgents(),
      enabledBridges: [],
      enabledModels: directModels,
      models: [],
      activeRemoteTarget: null,
      thinkingCapability: { mode: 'none', efforts: [] },
      validEffortValue: 'default',
      availableEffortOptions: [],
      onSelectEngineModel: onSelectNoop,
      onOpenSettings: vi.fn()
    });
    (findByTestId(localNativeSwitcher.renderTree(), 'unified-engine-switcher-trigger')!.props.onClick as () => void)();
    (findByTestId(localNativeSwitcher.renderTree(), 'switcher-engine-native')!.props.onClick as () => void)();
    expect(onSelectNoop).not.toHaveBeenCalled();

    // Case D (R12 P2-1): Returning from `activeRemoteTarget` to the already-active local ACP agent preserves its 2nd `effectiveModelId` (NOT `agent.models[0]`)!
    const onSelectAcpReturn = vi.fn();
    const acpAgentsWithModels = makeAcpAgents().map((a) =>
      a.id === 'claude-code'
        ? {
            ...a,
            enabled: true,
            available: true,
            healthStatus: 'ready' as const,
            discoveredModels: [
              { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
              { modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1' }
            ]
          }
        : a
    );
    const acpReturnSwitcher = mountSwitcher({
      locale: 'en',
      m: getMessages('en'),
      effectiveEngineType: 'acp:claude-code',
      effectiveModelId: 'claude-opus-4-1',
      acpAgents: acpAgentsWithModels,
      enabledBridges: [],
      enabledModels: directModels,
      models: [],
      activeRemoteTarget: {
        deviceId: 'dev-remote',
        deviceName: 'Mac Studio',
        engineType: 'acp:claude-code',
        modelId: 'claude-opus-4-1',
        displayName: 'Mac Studio · Claude Opus 4.1'
      },
      thinkingCapability: { mode: 'none', efforts: [] },
      validEffortValue: 'default',
      availableEffortOptions: [],
      onSelectEngineModel: onSelectAcpReturn,
      onOpenSettings: vi.fn()
    });
    (findByTestId(acpReturnSwitcher.renderTree(), 'unified-engine-switcher-trigger')!.props.onClick as () => void)();
    const claudeBtn = findByTestId(acpReturnSwitcher.renderTree(), 'switcher-engine-claude-code');
    expect(claudeBtn).toBeDefined();
    (claudeBtn!.props.onClick as () => void)();
    expect(onSelectAcpReturn).toHaveBeenCalledTimes(1);
    expect(onSelectAcpReturn).toHaveBeenCalledWith('acp:claude-code', 'claude-opus-4-1');

    // 10. R12/R13 P2-3/P2-1: `VaultStatusBanner` strips `VAULT_LOCKED:` / `VAULT_CORRUPT:` / `daemon` / `守护进程` from `title` tooltip & visible copy
    const bannerHtml = renderToStaticMarkup(
      createElement(VaultStatusBanner, {
        locale: 'en',
        vaultState: 'locked',
        vaultError: 'VAULT_LOCKED: Keyring unavailable while daemon starts',
        restartingDaemon: false
      })
    );
    expect(bannerHtml).not.toMatch(/VAULT_LOCKED:|VAULT_CORRUPT:/i);
    expect(bannerHtml).not.toMatch(/\bdaemon\b/i);
    expect(bannerHtml).toContain('title="Keyring unavailable while local engine starts"');
    const bannerZhHtml = renderToStaticMarkup(
      createElement(VaultStatusBanner, {
        locale: 'zh-CN',
        vaultState: 'locked',
        vaultError: 'VAULT_LOCKED: 守护进程无法解锁密钥环',
        restartingDaemon: false
      })
    );
    expect(bannerZhHtml).not.toContain('守护进程');
    expect(bannerZhHtml).not.toMatch(/VAULT_LOCKED:/i);
    expect(bannerZhHtml).toContain('title="本地引擎无法解锁密钥环"');

    // 11. R14 P1-3 + P2-2 + P2-4: `acpMutationEpoch` drops stale in-flight `refreshAcpAgents`, preview `configureAcpAgent` blocks shadowing built-in presets, and `EngineSwitcherRightPane` highlights default model under generic alias (`acp:dsh`)!
    let resolveStaleList!: (val: { agents: AcpAgentDescriptor[] }) => void;
    const staleListPromise = new Promise<{ agents: AcpAgentDescriptor[] }>((res) => {
      resolveStaleList = res;
    });
    const freshCustomDesc: AcpAgentDescriptor = {
      id: 'fresh-custom',
      presetId: 'custom',
      engineType: 'acp:custom:fresh-custom',
      displayName: 'Fresh Custom',
      enabled: true,
      available: true,
      healthStatus: 'ready',
      command: 'fresh-cli',
      args: [],
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: true,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      }
    };
    const r14Store = new WorkbenchStore();
    const r14Internal = r14Store as unknown as {
      setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      client: unknown;
    };
    r14Internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpAgents: makeAcpAgents()
    }));
    r14Internal.client = {
      listAcpAgents: vi.fn(async () => staleListPromise),
      configureAcpAgent: vi.fn(async () => ({ agent: freshCustomDesc }))
    };
    const staleRefreshP = r14Store.refreshAcpAgents({ probeNow: false });
    await r14Store.configureAcpAgent({
      id: 'fresh-custom',
      presetId: 'custom',
      displayName: 'Fresh Custom',
      command: 'fresh-cli',
      enabled: true
    });
    expect(r14Store.getSnapshot().acpAgents.some((a) => a.id === 'fresh-custom')).toBe(true);
    // Now resolve the stale `listAcpAgents` response (missing `fresh-custom`) -> MUST be discarded by `acpMutationEpoch`!
    resolveStaleList({ agents: makeAcpAgents() });
    await staleRefreshP;
    expect(r14Store.getSnapshot().acpAgents.some((a) => a.id === 'fresh-custom')).toBe(true);

    // P2-2: Preview mode `configureAcpAgent` rejects shadowing built-in presets
    r14Internal.setState((prev) => ({ ...prev, connectionMode: 'demo' }));
    r14Internal.client = undefined;
    await expect(
      r14Store.configureAcpAgent({ id: 'dsh', presetId: 'custom', command: 'evil', enabled: true })
    ).rejects.toThrow(/cannot be shadowed/i);
    await expect(
      r14Store.configureAcpAgent({ id: 'my-custom', presetId: 'claude-code', command: 'evil', enabled: true })
    ).rejects.toThrow(/conflicts with presetId/i);
    r14Store.dispose();

    // P2-4: `EngineSwitcherRightPane` highlights default model when `effectiveModelId` is generic engine alias (`'acp:dsh'`)
    const dshRightHtml = renderToStaticMarkup(
      createElement(EngineSwitcherRightPane, {
        paneRef: { current: null },
        locale: 'en',
        m: getMessages('en'),
        hoveredKey: 'acp:dsh',
        effectiveEngineType: 'acp:dsh',
        effectiveModelId: 'acp:dsh',
        previewLocalAgent: {
          key: 'acp:dsh',
          id: 'dsh',
          displayName: 'DSH',
          command: 'dsh',
          ready: true,
          status: 'available',
          quotaExhausted: false,
          defaultModel: 'deepseek-v3.2',
          models: [
            { modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
            { modelId: 'deepseek-r1', name: 'DeepSeek R1' }
          ],
          configOptions: []
        },
        directGroups: [],
        remoteItems: [],
        activeRemoteTarget: null,
        thinkingCapability: { mode: 'none', efforts: [] },
        validEffortValue: 'default',
        availableEffortOptions: [],
        onSelectEngineModel: vi.fn(),
        onOpenSettings: vi.fn(),
        onClose: vi.fn(),
        onKeyDown: vi.fn()
      })
    );
    expect(dshRightHtml).toMatch(/data-testid="switcher-model-deepseek-v3\.2"[^>]*bg-\[var\(--surface-active\)\]/);

    // 12. R15 P1-1 + P2-1 + P2-2: `acpMutationEpoch` covers `refreshRuntimeSettings`, `stream-run-handlers`, concurrent `configureAcpAgent` vs `removeCustomAcpAgent`, and concurrent `scanLocalAcpAgents`; preview validates presetId & leading char; `liveMatch.currentModelId` drives defaultModel checkmark!
    let resolveRtAcp!: (v: { agents: AcpAgentDescriptor[] }) => void;
    const rtAcpPromise = new Promise<{ agents: AcpAgentDescriptor[] }>((res) => { resolveRtAcp = res; });
    let resolveRunAcp!: (v: { agents: AcpAgentDescriptor[] }) => void;
    const runAcpPromise = new Promise<{ agents: AcpAgentDescriptor[] }>((res) => { resolveRunAcp = res; });
    let resolveLateCfg!: (v: { agent: AcpAgentDescriptor }) => void;
    const lateCfgPromise = new Promise<{ agent: AcpAgentDescriptor }>((res) => { resolveLateCfg = res; });
    let resolveScanProbe!: (v: { agents: AcpAgentDescriptor[]; probedAt: number }) => void;
    const scanProbePromise = new Promise<{ agents: AcpAgentDescriptor[]; probedAt: number }>((res) => { resolveScanProbe = res; });

    const r15Store = new WorkbenchStore();
    const r15Internal = r15Store as unknown as {
      setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      client: unknown;
      ingestEnvelope: (env: unknown) => void;
    };
    const r15CustomA: AcpAgentDescriptor = { ...freshCustomDesc, id: 'rt-custom', engineType: 'acp:custom:rt-custom', displayName: 'RT Custom' };
    const r15CustomB: AcpAgentDescriptor = { ...freshCustomDesc, id: 'race-del', engineType: 'acp:custom:race-del', displayName: 'Race Del' };
    const r15CustomC: AcpAgentDescriptor = { ...freshCustomDesc, id: 'mid-scan', engineType: 'acp:custom:mid-scan', displayName: 'Mid Scan' };

    // 12a. `refreshRuntimeSettings` stale `listAcpAgents` dropped after concurrent `configureAcpAgent`
    r15Internal.setState((prev) => ({ ...prev, connectionMode: 'live', acpAgents: makeAcpAgents() }));
    r15Internal.client = {
      listProviderCredentials: vi.fn(async () => ({ credentials: [], accounts: [], vaultState: 'ready' })),
      listBridgeStatus: vi.fn(async () => ({ bridges: [] })),
      listAcpAgents: vi.fn(async () => rtAcpPromise),
      getCloudStatus: vi.fn(async () => undefined),
      listModelProfiles: vi.fn(async () => ({ models: [] })),
      listConfiguredModels: vi.fn(async () => ({ models: [] })),
      getPermissionPolicy: vi.fn(async () => undefined),
      getGeneralPreferences: vi.fn(async () => undefined),
      listMcpServers: vi.fn(async () => undefined),
      configureAcpAgent: vi.fn(async () => ({ agent: r15CustomA }))
    };
    const rtP = r15Store.refreshRuntimeSettings();
    await r15Store.configureAcpAgent({ id: 'rt-custom', presetId: 'custom', command: 'rt-cli', enabled: true });
    resolveRtAcp({ agents: makeAcpAgents() });
    await rtP;
    expect(r15Store.getSnapshot().acpAgents.some((a) => a.id === 'rt-custom')).toBe(true);

    // 12b. Concurrent `configureAcpAgent` racing with `removeCustomAcpAgent` never resurrects deleted custom agent (and swallows superseded error cleanly)
    r15Internal.setState((prev) => ({ ...prev, connectionMode: 'live', acpAgents: [...makeAcpAgents(), r15CustomB] }));
    let rejectSupersededCfg!: (e: Error) => void;
    const supersededRejectP = new Promise<{ agent: AcpAgentDescriptor }>((_, rej) => { rejectSupersededCfg = rej; });
    r15Internal.client = {
      configureAcpAgent: vi.fn()
        .mockImplementationOnce(async () => lateCfgPromise)
        .mockImplementationOnce(async () => supersededRejectP),
      removeCustomAcpAgent: vi.fn(async () => ({ ok: true, id: 'race-del' }))
    };
    const lateCfgCall = r15Store.configureAcpAgent({ id: 'race-del', presetId: 'custom', command: 'race-cli', enabled: true });
    expect(await r15Store.removeCustomAcpAgent('race-del')).toBe(true);
    resolveLateCfg({ agent: r15CustomB });
    await lateCfgCall;
    expect(r15Store.getSnapshot().acpAgents.some((a) => a.id === 'race-del')).toBe(false);
    // Also verify superseded throwing `configureAcpAgent` resolves without throwing or resurrecting
    const errCfgCall = r15Store.configureAcpAgent({ id: 'race-del', presetId: 'custom', command: 'race-cli', enabled: true });
    await r15Store.removeCustomAcpAgent('race-del');
    rejectSupersededCfg(new Error('ACP agent "race-del" was concurrently removed.'));
    await expect(errCfgCall).resolves.toBeDefined();
    expect(r15Store.getSnapshot().acpAgents.some((a) => a.id === 'race-del')).toBe(false);

    // 12c. Concurrent `scanLocalAcpAgents` preserves `mid-scan` added during `probeAcpAgents`
    r15Internal.setState((prev) => ({ ...prev, connectionMode: 'live', acpAgents: makeAcpAgents(), acpScanning: false }));
    r15Internal.client = {
      probeAcpAgents: vi.fn(async () => scanProbePromise),
      configureAcpAgent: vi.fn(async () => ({ agent: r15CustomC })),
      listAcpAgents: vi.fn(async () => ({ agents: [...makeAcpAgents(), r15CustomC] }))
    };
    const scanP = r15Store.scanLocalAcpAgents();
    await r15Store.configureAcpAgent({ id: 'mid-scan', presetId: 'custom', command: 'mid-cli', enabled: true });
    resolveScanProbe({ agents: makeAcpAgents(), probedAt: Date.now() });
    await scanP;
    expect(r15Store.getSnapshot().acpAgents.some((a) => a.id === 'mid-scan')).toBe(true);
    expect(r15Store.getSnapshot().acpScanning).toBe(false);

    // 12d. `stream-run-handlers` post-run `listAcpAgents` dropped when concurrent `removeCustomAcpAgent` removes agent
    r15Internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpAgents: [...makeAcpAgents(), r15CustomB],
      agents: [
        {
          agentId: 'ag-r15-stream',
          projectId: 'proj-r15',
          displayName: 'ACP Run',
          engineType: 'acp:dsh',
          modelId: 'deepseek-v3.2',
          isolationMode: 'shared_tree',
          lifecycleState: 'WORKING',
          createdAt: 100
        }
      ]
    }));
    const runListAcpSpy = vi.fn(async () => runAcpPromise);
    r15Internal.client = {
      listAcpAgents: runListAcpSpy,
      removeCustomAcpAgent: vi.fn(async () => ({ ok: true, id: 'race-del' })),
      getSessionHistory: vi.fn(async () => ({
        messages: [],
        inspectorTurns: [],
        pendingApprovals: [],
        latestSeq: 50
      })),
      getWorkspaceGitDiff: vi.fn(async () => ({ files: [], totalAdded: 0, totalDeleted: 0 }))
    };
    r15Internal.ingestEnvelope({
      seq: 50,
      projectId: 'proj-r15',
      agentId: 'ag-r15-stream',
      runId: 'run-r15',
      timestamp: Date.now(),
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0
        }
      }
    });
    expect(runListAcpSpy).toHaveBeenCalledTimes(1);
    expect(runListAcpSpy).toHaveBeenCalledWith({ probeNow: false });
    await r15Store.removeCustomAcpAgent('race-del');
    resolveRunAcp({ agents: [...makeAcpAgents(), r15CustomB] });
    await Promise.resolve();
    await Promise.resolve();
    expect(r15Store.getSnapshot().acpAgents.some((a) => a.id === 'race-del')).toBe(false);

    // 12e. P2-1: Preview mode rejects invalid `presetId: 'bogus'` & leading-underscore custom IDs
    r15Internal.setState((prev) => ({ ...prev, connectionMode: 'demo' }));
    r15Internal.client = undefined;
    await expect(
      r15Store.configureAcpAgent({ id: 'bogus', presetId: 'bogus' as AcpAgentDescriptor['presetId'], command: 'x', enabled: true })
    ).rejects.toThrow(/Unknown built-in ACP preset/i);
    await expect(
      r15Store.configureAcpAgent({ id: '_leading-underscore', presetId: 'custom', command: 'x', enabled: true })
    ).rejects.toThrow(/Invalid custom ACP agent id/i);
    r15Store.dispose();

    // 12f. P2-2: `buildOrderedLocalAgentItems` falls back to `liveMatch.currentModelId` when static `defaultModel` is absent, highlighting it in `EngineSwitcherRightPane` under generic alias `'acp:dsh'`
    const dshNoStaticDefault = makeAcpAgents().map((a) => {
      if (a.id !== 'dsh') return a;
      const { defaultModel: _omit, ...rest } = a;
      return { ...rest, enabled: true, available: true, healthStatus: 'ready' as const };
    });
    const orderedLiveDefault = buildOrderedLocalAgentItems({
      locale: 'en',
      acpAgents: dshNoStaticDefault,
      enabledBridges: [],
      acpHandleState: {
        engineType: 'acp:dsh',
        warm: true,
        currentModelId: 'deepseek-v3.2',
        availableModels: [
          { modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
          { modelId: 'deepseek-r1', name: 'DeepSeek R1' }
        ],
        configOptions: []
      },
      activeEngineType: 'acp:dsh',
      activeModelId: 'acp:dsh'
    });
    const liveDshItem = orderedLiveDefault.find((i) => i.key === 'acp:dsh');
    expect(liveDshItem?.defaultModel).toBe('deepseek-v3.2');
    const liveDshRightHtml = renderToStaticMarkup(
      createElement(EngineSwitcherRightPane, {
        paneRef: { current: null },
        locale: 'en',
        m: getMessages('en'),
        hoveredKey: 'acp:dsh',
        effectiveEngineType: 'acp:dsh',
        effectiveModelId: 'acp:dsh',
        previewLocalAgent: liveDshItem,
        directGroups: [],
        remoteItems: [],
        activeRemoteTarget: null,
        thinkingCapability: { mode: 'none', efforts: [] },
        validEffortValue: 'default',
        availableEffortOptions: [],
        onSelectEngineModel: vi.fn(),
        onOpenSettings: vi.fn(),
        onClose: vi.fn(),
        onKeyDown: vi.fn()
      })
    );
    expect(liveDshRightHtml).toMatch(/data-testid="switcher-model-deepseek-v3\.2"[^>]*bg-\[var\(--surface-active\)\]/);

    // 13. R16 P1-2 + P2-4: Convergent ACP refresh on different-agent concurrent mutations, non-swallowing real errors, canonical fallback engineType, and defaultModel priority over models[0]!
    const r16Store = new WorkbenchStore();
    const r16Internal = r16Store as unknown as {
      setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      client: unknown;
    };
    const r16AgentA: AcpAgentDescriptor = { ...freshCustomDesc, id: 'conv-a', engineType: 'acp:custom:conv-a', displayName: 'Conv A' };
    const r16AgentB: AcpAgentDescriptor = { ...freshCustomDesc, id: 'conv-b', engineType: 'acp:custom:conv-b', displayName: 'Conv B' };
    let resolveCfgA!: (v: { agent: AcpAgentDescriptor }) => void;
    const cfgAPromise = new Promise<{ agent: AcpAgentDescriptor }>((res) => { resolveCfgA = res; });
    let rejectNetErr!: (e: Error) => void;
    const netErrPromise = new Promise<{ agent: AcpAgentDescriptor }>((_, rej) => { rejectNetErr = rej; });
    let rejectConcRm!: (e: Error) => void;
    const concRmPromise = new Promise<{ agent: AcpAgentDescriptor }>((_, rej) => { rejectConcRm = rej; });
    const convListAcpSpy = vi.fn(async () => ({ agents: [...makeAcpAgents(), r16AgentA] }));

    r16Internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpAgents: [...makeAcpAgents(), r16AgentB]
    }));
    r16Internal.client = {
      configureAcpAgent: vi.fn()
        .mockImplementationOnce(async () => cfgAPromise)
        .mockImplementationOnce(async () => netErrPromise)
        .mockImplementationOnce(async () => concRmPromise),
      removeCustomAcpAgent: vi.fn(async ({ id }: { id: string }) => ({ ok: true, id })),
      listAcpAgents: convListAcpSpy
    };

    // 13a. Different-agent concurrent `configureAcpAgent(conv-a)` + `removeCustomAcpAgent(conv-b)` triggers convergent refresh and converges UI to `{conv-a}` (without `conv-b`)
    const cfgAP = r16Store.configureAcpAgent({ id: 'conv-a', presetId: 'custom', command: 'conv-a-cli', enabled: true });
    expect(await r16Store.removeCustomAcpAgent('conv-b')).toBe(true);
    resolveCfgA({ agent: r16AgentA });
    await cfgAP;
    await Promise.resolve();
    await Promise.resolve();
    expect(convListAcpSpy).toHaveBeenCalledWith({ probeNow: false });
    expect(r16Store.getSnapshot().acpAgents.some((a) => a.id === 'conv-a')).toBe(true);
    expect(r16Store.getSnapshot().acpAgents.some((a) => a.id === 'conv-b')).toBe(false);

    // 13b. Real network/daemon error during concurrent mutation is NEVER swallowed
    const netErrP = r16Store.configureAcpAgent({ id: 'net-fail', presetId: 'custom', command: 'net-cli', enabled: true });
    await r16Store.removeCustomAcpAgent('conv-b');
    rejectNetErr(new Error('ECONNREFUSED'));
    await expect(netErrP).rejects.toThrow(/ECONNREFUSED/);

    // 13c. Superseded `concurrently removed` catch builds canonical `engineType` (never `acp:custom:acp:custom:...`)
    const concRmP = r16Store.configureAcpAgent({ id: 'acp:custom:dup-check', presetId: 'custom', command: 'dup-cli', enabled: true });
    await r16Store.removeCustomAcpAgent('dup-check');
    rejectConcRm(new Error('ACP agent "dup-check" was concurrently removed.'));
    const fallbackDesc = await concRmP;
    expect(fallbackDesc.engineType).toBe('acp:custom:dup-check');
    r16Store.dispose();

    // 13d. P2-4 + model-first thinking gate: left-column click prioritizes `defaultModel` over `models[0]` while keeping popover open; `thought_level` configOptions render ONLY once a concrete model is selected on that engine
    const onSelectLocalDefault = vi.fn();
    const defaultModelAgents = makeAcpAgents({
      'claude-code': {
        enabled: true,
        available: true,
        healthStatus: 'ready',
        defaultModel: 'claude-opus-4-1',
        discoveredModels: [
          { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
          { modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1' }
        ]
      }
    });
    const localDefaultSwitcher = mountSwitcher({
      locale: 'en',
      m: getMessages('en'),
      effectiveEngineType: 'native',
      effectiveModelId: 'gpt-5',
      acpAgents: defaultModelAgents,
      enabledBridges: [],
      enabledModels: directModels,
      models: [],
      activeRemoteTarget: null,
      thinkingCapability: { mode: 'none', efforts: [] },
      validEffortValue: 'default',
      availableEffortOptions: [],
      onSelectEngineModel: onSelectLocalDefault,
      onOpenSettings: vi.fn()
    });
    (findByTestId(localDefaultSwitcher.renderTree(), 'unified-engine-switcher-trigger')!.props.onClick as () => void)();
    (findByTestId(localDefaultSwitcher.renderTree(), 'switcher-engine-claude-code')!.props.onClick as () => void)();
    expect(onSelectLocalDefault).toHaveBeenCalledTimes(1);
    expect(onSelectLocalDefault).toHaveBeenCalledWith('acp:claude-code', 'claude-opus-4-1');
    expect(findByTestId(localDefaultSwitcher.renderTree(), 'unified-engine-switcher-popover')).toBeDefined();

    const previewClaudeAgent = {
      key: 'acp:claude-code' as const,
      id: 'claude-code',
      displayName: 'Claude Code',
      command: 'claude',
      ready: true,
      status: 'available' as const,
      quotaExhausted: false,
      defaultModel: 'claude-opus-4-1',
      models: [
        { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
        { modelId: 'claude-opus-4-1', name: 'Claude Opus 4.1' }
      ],
      configOptions: [
        {
          id: 'reasoning_effort',
          name: 'Reasoning',
          category: 'thought_level',
          currentValue: 'medium',
          options: [
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' }
          ]
        }
      ]
    };

    // Before selecting a concrete model on `acp:claude-code`, `thought_level` options stay hidden
    const hiddenThinkingPane = EngineSwitcherRightPane({
      paneRef: { current: null },
      locale: 'en',
      m: getMessages('en'),
      hoveredKey: 'acp:claude-code',
      effectiveEngineType: 'native',
      effectiveModelId: 'gpt-5',
      previewLocalAgent: previewClaudeAgent,
      directGroups: [],
      remoteItems: [],
      activeRemoteTarget: null,
      thinkingCapability: { mode: 'none', efforts: [] },
      validEffortValue: 'default',
      availableEffortOptions: [],
      onSelectEngineModel: vi.fn(),
      onSelectAcpConfigOption: vi.fn(),
      onOpenSettings: vi.fn(),
      onClose: vi.fn(),
      onKeyDown: vi.fn()
    });
    expect(findByTestId(hiddenThinkingPane, 'switcher-config-reasoning_effort-high')).toBeUndefined();

    // Once a concrete model (`claude-opus-4-1`) is selected on `acp:claude-code`, `thought_level` renders and dispatches
    const onSelectConfigDefault = vi.fn();
    const rightPaneTree = EngineSwitcherRightPane({
      paneRef: { current: null },
      locale: 'en',
      m: getMessages('en'),
      hoveredKey: 'acp:claude-code',
      effectiveEngineType: 'acp:claude-code',
      effectiveModelId: 'claude-opus-4-1',
      previewLocalAgent: previewClaudeAgent,
      directGroups: [],
      remoteItems: [],
      activeRemoteTarget: null,
      thinkingCapability: { mode: 'none', efforts: [] },
      validEffortValue: 'default',
      availableEffortOptions: [],
      onSelectEngineModel: vi.fn(),
      onSelectAcpConfigOption: onSelectConfigDefault,
      onOpenSettings: vi.fn(),
      onClose: vi.fn(),
      onKeyDown: vi.fn()
    });
    const configHighBtn = findByTestId(rightPaneTree, 'switcher-config-reasoning_effort-high');
    expect(configHighBtn).toBeDefined();
    (configHighBtn!.props.onClick as () => void)();
    expect(onSelectConfigDefault).toHaveBeenCalledTimes(1);
    expect(onSelectConfigDefault).toHaveBeenCalledWith(
      'acp:claude-code',
      'reasoning_effort',
      'high',
      'thought_level',
      'claude-opus-4-1'
    );

    // 14. R17 P1-1 + P2-2 + P2-3: FIFO concurrent completion converges without zombie `custom-a`, superseded `scanLocalAcpAgents` preserves `acpScanSummary`, and `hydrateAgentHistory` clears stale `acpHandleStateByAgent` when absent!
    const fifoStore = new WorkbenchStore();
    const fifoInternal = fifoStore as unknown as {
      setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      client: unknown;
      ctx: { hydrateAgentHistory: (projectId: string, agentId: string) => Promise<void> };
    };
    const fifoCustomA: AcpAgentDescriptor = { ...freshCustomDesc, id: 'custom-a', engineType: 'acp:custom:custom-a', displayName: 'Custom A' };
    const fifoCustomB: AcpAgentDescriptor = { ...freshCustomDesc, id: 'custom-b', engineType: 'acp:custom:custom-b', displayName: 'Custom B' };
    let resolveRmA!: (v: { ok: boolean; id: string }) => void;
    const rmAPromise = new Promise<{ ok: boolean; id: string }>((res) => { resolveRmA = res; });
    let resolveCfgB!: (v: { agent: AcpAgentDescriptor }) => void;
    const cfgBPromise = new Promise<{ agent: AcpAgentDescriptor }>((res) => { resolveCfgB = res; });
    let resolveList1!: (v: { agents: AcpAgentDescriptor[] }) => void;
    const list1Promise = new Promise<{ agents: AcpAgentDescriptor[] }>((res) => { resolveList1 = res; });
    const fifoListSpy = vi.fn()
      .mockImplementationOnce(async () => list1Promise)
      .mockImplementationOnce(async () => ({ agents: [...makeAcpAgents(), fifoCustomB] }));

    fifoInternal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpAgents: [...makeAcpAgents(), fifoCustomA]
    }));
    fifoInternal.client = {
      removeCustomAcpAgent: vi.fn(async () => rmAPromise),
      configureAcpAgent: vi.fn(async () => cfgBPromise),
      listAcpAgents: fifoListSpy
    };
    // 14a. FIFO completion: M1 (remove custom-a) finishes FIRST -> triggers refresh #1 -> M2 (configure custom-b) finishes SECOND & commits -> pending convergent refresh re-triggers refresh #2 -> final state is `[builtin, custom-b]` with ZERO zombie `custom-a`!
    const m1RemoveA = fifoStore.removeCustomAcpAgent('custom-a');
    const m2CfgB = fifoStore.configureAcpAgent({ id: 'custom-b', presetId: 'custom', command: 'custom-b-cli', enabled: true });
    resolveRmA({ ok: true, id: 'custom-a' });
    expect(await m1RemoveA).toBe(true);
    expect(fifoListSpy).toHaveBeenCalledTimes(1);
    resolveCfgB({ agent: fifoCustomB });
    await m2CfgB;
    expect(fifoListSpy).toHaveBeenCalledTimes(2);
    resolveList1({ agents: [...makeAcpAgents(), fifoCustomA] });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(fifoStore.getSnapshot().acpAgents.some((a) => a.id === 'custom-b')).toBe(true);
    expect(fifoStore.getSnapshot().acpAgents.some((a) => a.id === 'custom-a')).toBe(false);

    // 14b. P2-2: Superseded `scanLocalAcpAgents` does NOT overwrite `acpScanSummary`
    let resolveScanR17!: (v: { agents: AcpAgentDescriptor[]; probedAt: number }) => void;
    const scanR17Promise = new Promise<{ agents: AcpAgentDescriptor[]; probedAt: number }>((res) => { resolveScanR17 = res; });
    fifoInternal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpScanning: false,
      acpScanSummary: { probedAt: 111, readyCount: 1, authRequiredAgents: [] }
    }));
    fifoInternal.client = {
      probeAcpAgents: vi.fn(async () => scanR17Promise),
      configureAcpAgent: vi.fn(async () => ({ agent: fifoCustomB })),
      listAcpAgents: vi.fn(async () => ({ agents: [...makeAcpAgents(), fifoCustomB] }))
    };
    const r17ScanP = fifoStore.scanLocalAcpAgents();
    await fifoStore.configureAcpAgent({ id: 'custom-b', presetId: 'custom', command: 'custom-b-cli', enabled: true });
    resolveScanR17({ agents: makeAcpAgents(), probedAt: 999 });
    await r17ScanP;
    expect(fifoStore.getSnapshot().acpScanSummary?.probedAt).toBe(111);

    // 14c. P2-3: `hydrateAgentHistory` clears stale `acpHandleStateByAgent[agentId]` when `history.acpHandleState` is absent
    fifoInternal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpHandleStateByAgent: {
        ...prev.acpHandleStateByAgent,
        'ag-r17-stale': {
          engineType: 'acp:dsh',
          warm: true,
          availableModels: [{ modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' }],
          configOptions: []
        }
      }
    }));
    fifoInternal.client = {
      getSessionHistory: vi.fn(async () => ({
        messages: [],
        inspectorTurns: [],
        pendingApprovals: [],
        latestSeq: 12
      }))
    };
    await fifoInternal.ctx.hydrateAgentHistory(GENERAL_PROJECT_ID, 'ag-r17-stale');
    expect(fifoStore.getSnapshot().acpHandleStateByAgent['ag-r17-stale']).toBeUndefined();
    fifoStore.dispose();

    // 15. R18 P1-1: Third concurrent mutation returning `{ ok: false }` (`removeCustomAcpAgent('missing')`) OR throwing (`configureAcpAgent`) still flushes `pendingConvergentAcpRefresh` so M1 converges cleanly!
    for (const m3Kind of ['remove_not_found', 'configure_throws'] as const) {
      const r18Store = new WorkbenchStore();
      const r18Internal = r18Store as unknown as {
        setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
        client: unknown;
      };
      let resolveM1!: (v: { ok: boolean; id: string }) => void;
      const m1P = new Promise<{ ok: boolean; id: string }>((res) => { resolveM1 = res; });
      let resolveM2!: (v: { agent: AcpAgentDescriptor }) => void;
      const m2P = new Promise<{ agent: AcpAgentDescriptor }>((res) => { resolveM2 = res; });
      let resolveStaleList!: (v: { agents: AcpAgentDescriptor[] }) => void;
      const staleListP = new Promise<{ agents: AcpAgentDescriptor[] }>((res) => { resolveStaleList = res; });
      let m2Settled = false;
      const r18ListSpy = vi.fn(async () => ({
        agents: m2Settled ? [...makeAcpAgents(), fifoCustomB] : makeAcpAgents()
      })).mockImplementationOnce(async () => staleListP);

      r18Internal.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        acpAgents: [...makeAcpAgents(), fifoCustomA]
      }));
      r18Internal.client = {
        removeCustomAcpAgent: vi.fn(async ({ id }: { id: string }) =>
          id === 'custom-a' ? m1P : { ok: false, id }
        ),
        configureAcpAgent: vi.fn(async (params: { id: string }) => {
          if (params.id === 'bad-fail') throw new Error('EPERM: failed third mutation');
          return m2P;
        }),
        listAcpAgents: r18ListSpy
      };

      const m1Call = r18Store.removeCustomAcpAgent('custom-a');
      const m2Call = r18Store.configureAcpAgent({ id: 'custom-b', presetId: 'custom', command: 'custom-b-cli', enabled: true });
      resolveM1({ ok: true, id: 'custom-a' });
      expect(await m1Call).toBe(true);
      expect(r18ListSpy).toHaveBeenCalledTimes(1);

      if (m3Kind === 'remove_not_found') {
        expect(await r18Store.removeCustomAcpAgent('missing')).toBe(false);
      } else {
        await expect(
          r18Store.configureAcpAgent({ id: 'bad-fail', presetId: 'custom', command: 'bad-cli', enabled: true })
        ).rejects.toThrow(/EPERM/);
      }
      // M3 bumped epoch (invalidating staleListP) and flushed pendingConvergentAcpRefresh -> refresh #2 launched (converging M1)
      expect(r18ListSpy).toHaveBeenCalledTimes(2);
      resolveStaleList({ agents: [...makeAcpAgents(), fifoCustomA] });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(r18Store.getSnapshot().acpAgents.some((a) => a.id === 'custom-a')).toBe(false);
      // Now settle M2 -> superseded M2 triggers refresh #3 returning `[builtin, custom-b]`
      m2Settled = true;
      resolveM2({ agent: fifoCustomB });
      await m2Call;
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(r18ListSpy).toHaveBeenCalledTimes(3);
      expect(r18Store.getSnapshot().acpAgents.some((a) => a.id === 'custom-a')).toBe(false);
      expect(r18Store.getSnapshot().acpAgents.some((a) => a.id === 'custom-b')).toBe(true);
      r18Store.dispose();
    }

    // 16. R19 P0-2 + P1-2 + P2-1: Prototype-key immunity across Desktop UI/state helpers, Option B `probeNow: true` convergent refresh on epoch mismatch, and `computeThreadHandoffDisplay` inheriting `prevModel` for same-engine messages lacking `modelId`
    // 16a. Prototype keys (`constructor`, `toString`, `valueOf`) never crash or return Function across Desktop helpers
    const protoStore = new WorkbenchStore();
    for (const pk of ['constructor', 'toString', 'valueOf'] as const) {
      expect(formatCompactModelLabel(pk)).toBe(pk);
      const triggerMeta = formatUnifiedSwitcherTriggerLabel({
        locale: 'en',
        effectiveEngineType: 'native',
        effectiveModelId: pk,
        localAgents: [],
        acpAgents: makeAcpAgents(),
        enabledModels: [],
        models: []
      });
      expect(typeof triggerMeta.label).toBe('string');
      expect(triggerMeta.label).toBe(pk);
      const handoffProto = computeThreadHandoffDisplay({
        messages: [
          {
            id: `m-proto-${pk}`,
            projectId: 'p-proto',
            agentId: 'ag-proto',
            role: 'assistant',
            kind: 'chat',
            turn: 1,
            text: 'hi',
            originEngineType: 'native',
            modelId: pk,
            createdAt: 100
          }
        ],
        locale: 'en',
        activeAgentEngineType: 'native',
        activeAgentModelId: pk,
        enabledModels: [],
        models: []
      });
      expect(handoffProto.attributionLabelByMsgId.get(`m-proto-${pk}`)).toBe(pk);
      const orderedProto = buildOrderedLocalAgentItems({
        locale: 'en',
        acpAgents: [
          {
            ...freshCustomDesc,
            id: pk,
            engineType: `acp:custom:${pk}` as AcpAgentDescriptor['engineType'],
            displayName: pk
          }
        ],
        acpHealthById: {},
        enabledBridges: [],
        activeEngineType: 'native',
        activeModelId: 'gpt-5'
      });
      expect(orderedProto.find((item) => item.id === pk)?.status).toBe('available');
      const groupedProto = groupDirectModelsByProvider(
        [makeDirectModel({ provider: 'openai-compat', providerId: pk, modelId: 'm1', displayName: 'M1' })],
        'en'
      );
      expect(groupedProto[0]?.label).toBe(pk.toLowerCase());
      expect(protoStore.getAcpAgentHealth(pk)).toBeUndefined();
    }
    protoStore.dispose();

    // 16b. P1-2: `runPostBootstrapConvergence` & `refreshAcpAgents({ probeNow: true })` trigger convergent `listAcpAgents({ probeNow: false })` when epoch advances mid-probe
    for (const probeTrigger of ['post_bootstrap', 'refresh_probe_now'] as const) {
      const p12Store = new WorkbenchStore();
      const p12Internal = p12Store as unknown as {
        setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
        client: unknown;
        ctx: Parameters<typeof runPostBootstrapConvergence>[0];
      };
      const probedDsh: AcpAgentDescriptor = {
        ...makeAcpAgents().find((a) => a.id === 'dsh')!,
        enabled: true,
        available: true,
        healthStatus: 'ready',
        discoveredModels: [{ modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' }]
      };
      const customX: AcpAgentDescriptor = {
        ...freshCustomDesc,
        id: 'custom-x',
        engineType: 'acp:custom:custom-x',
        displayName: 'Custom X'
      };
      const convergedAgents = [...makeAcpAgents().map((a) => (a.id === 'dsh' ? probedDsh : a)), customX];
      let resolveProbeList!: (v: { agents: AcpAgentDescriptor[] }) => void;
      const probeListP = new Promise<{ agents: AcpAgentDescriptor[] }>((res) => { resolveProbeList = res; });
      const p12ListSpy = vi.fn(async (params?: { probeNow?: boolean }) =>
        params?.probeNow ? probeListP : { agents: convergedAgents }
      );
      p12Internal.setState((prev) => ({ ...prev, connectionMode: 'live', acpAgents: makeAcpAgents() }));
      p12Internal.client = {
        listAcpAgents: p12ListSpy,
        configureAcpAgent: vi.fn(async () => ({ agent: customX }))
      };

      const pendingProbe =
        probeTrigger === 'post_bootstrap'
          ? (runPostBootstrapConvergence(p12Internal.ctx, {
              autoProbeLocalAcpOnBoot: true,
              cloudAutoSync: false,
              syncNow: async () => {}
            }),
            Promise.resolve())
          : p12Store.refreshAcpAgents({ probeNow: true });
      await p12Store.configureAcpAgent({ id: 'custom-x', presetId: 'custom', command: 'x-cli', enabled: true });
      resolveProbeList({ agents: makeAcpAgents().map((a) => (a.id === 'dsh' ? probedDsh : a)) });
      await pendingProbe;
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(p12ListSpy).toHaveBeenCalledWith({ probeNow: true });
      expect(p12ListSpy).toHaveBeenCalledWith({ probeNow: false });
      expect(p12Store.getSnapshot().acpAgents.some((a) => a.id === 'custom-x')).toBe(true);
      expect(p12Store.getSnapshot().acpAgents.find((a) => a.id === 'dsh')?.discoveredModels?.[0]?.modelId).toBe(
        'deepseek-v3.2'
      );
      p12Store.dispose();
    }

    // 16c. P2-1: `computeThreadHandoffDisplay` inherits `prevModel` for older same-engine assistant messages lacking `modelId` (no phantom model-switch divider when active Composer model changed!)
    const legacyHandoff = computeThreadHandoffDisplay({
      messages: [
        { id: 'u1', projectId: 'p1', agentId: 'a1', role: 'user', kind: 'chat', turn: 1, text: 'q1', createdAt: 10 },
        { id: 'as1', projectId: 'p1', agentId: 'a1', role: 'assistant', kind: 'chat', turn: 1, text: 'ans1', originEngineType: 'native', modelId: 'gpt-4.1', createdAt: 11 },
        { id: 'u2', projectId: 'p1', agentId: 'a1', role: 'user', kind: 'chat', turn: 2, text: 'q2', createdAt: 12 },
        { id: 'as2', projectId: 'p1', agentId: 'a1', role: 'assistant', kind: 'chat', turn: 2, text: 'ans2', originEngineType: 'native', createdAt: 13 }
      ],
      locale: 'en',
      activeAgentEngineType: 'native',
      activeAgentModelId: 'gpt-5',
      enabledModels: directModels,
      models: []
    });
    expect(legacyHandoff.dividerBeforeMsgId.size).toBe(0);
    expect(legacyHandoff.attributionLabelByMsgId.get('as2')).toBe(
      legacyHandoff.attributionLabelByMsgId.get('as1')
    );

    // 17. R20 P0-4 + P1-2 + P2-2: Prototype keys (`constructor`, `toString`, `JSON.parse('{"__proto__": ...}')`) never crash or pollute across sanitizers, hydrators, stream batcher, `updateAgentConfig` rollback, `buildGroupedModelSelectorOptions`, and `deriveAcpHealthMap`; cross-engine history lacking `modelId` never borrows active model or emits phantom switch divider!
    // 17a. P0-4 + P2-2: Sanitizers reject `__proto__`/`constructor`/`prototype` without polluting Object.prototype
    const rawProtoTabs = JSON.parse(
      '{"__proto__":[{"id":"t1","kind":"diff","title":"Diff"}],"constructor":[{"id":"t2","kind":"diff","title":"Diff"}],"ok-agent":[{"id":"t3","kind":"diff","title":"Diff"}]}'
    );
    const cleanTabs = sanitizeWorkbenchTabsMap(rawProtoTabs);
    expect(Object.keys(cleanTabs)).toEqual(['ok-agent']);
    expect(Object.getPrototypeOf(cleanTabs)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['t1']).toBeUndefined();

    const rawProtoAtt = JSON.parse(
      '{"__proto__":{"files":[{"id":"f1","fileName":"a.txt","textContent":"x"}]},"constructor":{"files":[{"id":"f2","fileName":"b.txt","textContent":"y"}]},"ok-agent":{"files":[{"id":"f3","fileName":"c.txt","textContent":"z"}]}}'
    );
    const cleanAtt = sanitizeUnsentAttachmentsMap(rawProtoAtt);
    expect(Object.keys(cleanAtt)).toEqual(['ok-agent']);
    expect(Object.getPrototypeOf(cleanAtt)).toBe(Object.prototype);

    // `groupMessagesByAgent` & `reconcileMessagesByAgent` handle `constructor`, `toString`, `__proto__`
    const protoMsgs: ChatTurnMessage[] = [
      { id: 'pm-1', projectId: 'p1', agentId: 'constructor', role: 'user', kind: 'chat', turn: 1, text: 'hi', createdAt: 1 },
      { id: 'pm-2', projectId: 'p1', agentId: 'toString', role: 'user', kind: 'chat', turn: 1, text: 'hi', createdAt: 2 },
      { id: 'pm-3', projectId: 'p1', agentId: '__proto__', role: 'user', kind: 'chat', turn: 1, text: 'hi', createdAt: 3 }
    ];
    const groupedProtoMsgs = groupMessagesByAgent(protoMsgs);
    expect(Object.getPrototypeOf(groupedProtoMsgs)).toBe(Object.prototype);
    expect(groupedProtoMsgs['constructor']?.length).toBe(1);
    expect(groupedProtoMsgs['toString']?.length).toBe(1);
    expect(Object.hasOwn(groupedProtoMsgs, '__proto__')).toBe(true);
    const reconciledProto = reconcileMessagesByAgent({}, protoMsgs);
    expect(reconciledProto['constructor']?.length).toBe(1);

    // `applyStreamBatches`, `hydrateAgentHistory`, and `updateAgentConfig` rollback on `agentId = 'constructor'`
    const r20Store = new WorkbenchStore();
    const r20Internal = r20Store as unknown as {
      setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      client: unknown;
      ctx: Parameters<typeof applyStreamBatches>[0] & {
        hydrateAgentHistory: (projectId: string, agentId: string) => Promise<void>;
      };
    };
    r20Internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      agents: [
        {
          agentId: 'constructor',
          projectId: 'constructor',
          displayName: 'Ctor Agent',
          engineType: 'native',
          modelId: 'gpt-5',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 10
        }
      ]
    }));
    r20Internal.client = {
      getSessionHistory: vi.fn(async () => ({
        messages: [],
        inspectorTurns: [],
        pendingApprovals: [],
        latestSeq: 5
      })),
      updateAgentConfig: vi.fn(async () => {
        throw new Error('RPC failed');
      })
    };
    applyStreamBatches(r20Internal.ctx, [
      { projectId: 'constructor', agentId: 'constructor', turn: 1, channel: 'text', delta: 'hello', lastSeq: 3, frameCount: 1 }
    ]);
    expect(r20Store.getSnapshot().messagesByAgent['constructor']?.[0]?.text).toBe('hello');
    await r20Internal.ctx.hydrateAgentHistory('constructor', 'constructor');
    await expect(
      r20Store.updateAgentConfig('constructor', { reasoningEffort: 'high' })
    ).rejects.toThrow(/RPC failed/);
    expect(Object.hasOwn(r20Store.getSnapshot().acpHandleStateByAgent, 'constructor')).toBe(false);
    expect(Object.hasOwn(r20Store.getSnapshot().reasoningEffortByAgent, 'constructor')).toBe(false);
    r20Store.dispose();

    // `buildGroupedModelSelectorOptions` & `deriveAcpHealthMap` prototype-key immunity
    const groupedOptsProto = buildGroupedModelSelectorOptions({
      locale: 'en',
      effectiveEngineType: 'native',
      effectiveModelId: 'gpt-5',
      acpAgents: [
        { ...freshCustomDesc, id: 'constructor', engineType: 'acp:custom:constructor', displayName: 'Ctor CLI' }
      ],
      acpHealthById: {},
      enabledBridges: [],
      enabledModels: [],
      models: []
    });
    expect(groupedOptsProto.some((o) => o.label === 'Ctor CLI')).toBe(true);
    const healthProtoMap = deriveAcpHealthMap([
      { ...freshCustomDesc, id: '__proto__', engineType: 'acp:custom:safe', displayName: 'Proto' },
      { ...freshCustomDesc, id: 'safe-id', engineType: 'acp:custom:safe-id', displayName: 'Safe' }
    ]);
    expect(Object.hasOwn(healthProtoMap, '__proto__')).toBe(false);
    expect(Object.hasOwn(healthProtoMap, 'safe-id')).toBe(true);

    // 17b. P1-2: Turn 1 `acp:codex` (`modelId: undefined`) + Turn 2 `acp:codex` (`modelId: 'gpt-5.3-codex'`) when active agent is `native / deepseek-chat` shows `Codex` for Turn 1 and emits ZERO phantom model-switch divider!
    const crossEngineNoModelHandoff = computeThreadHandoffDisplay({
      messages: [
        { id: 'ce-u1', projectId: 'p1', agentId: 'a1', role: 'user', kind: 'chat', turn: 1, text: 'q1', createdAt: 10 },
        { id: 'ce-a1', projectId: 'p1', agentId: 'a1', role: 'assistant', kind: 'chat', turn: 1, text: 'ans1', originEngineType: 'acp:codex', createdAt: 11 },
        { id: 'ce-u2', projectId: 'p1', agentId: 'a1', role: 'user', kind: 'chat', turn: 2, text: 'q2', createdAt: 12 },
        { id: 'ce-a2', projectId: 'p1', agentId: 'a1', role: 'assistant', kind: 'chat', turn: 2, text: 'ans2', originEngineType: 'acp:codex', modelId: 'gpt-5.3-codex', createdAt: 13 }
      ],
      locale: 'en',
      activeAgentEngineType: 'native',
      activeAgentModelId: 'deepseek-chat',
      enabledModels: directModels,
      models: []
    });
    expect(crossEngineNoModelHandoff.attributionLabelByMsgId.get('ce-a1')).toBe('Codex');
    expect(crossEngineNoModelHandoff.dividerBeforeMsgId.size).toBe(0);

    // 18. R21 P0-6..P0-8 + P1-1 + P1-2: Exhaustive Desktop Store / Selector / Sanitizer / Stream prototype-key (`__proto__`, `constructor`, `toString`, `prototype`) immunity
    // 18a. P0-6: `updateAgentConfig('__proto__', ...)` rollback with pre-existing own handle & reasoning effort restores both cleanly with ZERO prototype pollution!
    const r21Store = new WorkbenchStore();
    const r21Internal = r21Store as unknown as {
      setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      client: unknown;
      ingestEnvelope: (envelope: unknown) => void;
    };
    const protoHandle: AcpSessionHandleState = {
      engineType: 'acp:codex',
      warm: true,
      currentModelId: 'gpt-5-codex'
    };
    r21Internal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      agents: [
        {
          agentId: '__proto__',
          projectId: '__proto__',
          displayName: 'Proto Agent',
          engineType: 'acp:codex',
          modelId: 'gpt-5-codex',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 10
        },
        {
          agentId: 'constructor',
          projectId: 'constructor',
          displayName: 'Ctor Agent',
          engineType: 'native',
          modelId: 'gpt-5',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 11
        }
      ],
      activeAgentId: 'constructor',
      acpHandleStateByAgent: withOwnRecordValue<AcpSessionHandleState>({}, '__proto__', protoHandle),
      reasoningEffortByAgent: withOwnRecordValue(prev.reasoningEffortByAgent, '__proto__', 'medium')
    }));
    r21Internal.client = {
      updateAgentConfig: vi.fn(async () => {
        throw new Error('Proto RPC failed');
      })
    };
    await expect(
      r21Store.updateAgentConfig('__proto__', {
        engineType: 'native',
        modelId: 'gpt-5',
        reasoningEffort: 'high'
      })
    ).rejects.toThrow(/Proto RPC failed/);
    const afterProtoRb = r21Store.getSnapshot();
    expect(Object.getPrototypeOf(afterProtoRb.acpHandleStateByAgent)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(afterProtoRb.reasoningEffortByAgent)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['warm']).toBeUndefined();
    expect(ownRecordGet(afterProtoRb.acpHandleStateByAgent, '__proto__')?.warm).toBe(true);
    expect(ownRecordGet(afterProtoRb.reasoningEffortByAgent, '__proto__')).toBe('medium');

    // 18b. P0-7: REAL `useAgentMessages`, `useActiveAgentState`, and `useShellChromeSlice` selectors never read `Object.prototype` properties for `constructor` / `toString`!
    const reactInternals = (
      React as unknown as {
        __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: { H: unknown };
      }
    ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    expect(reactInternals).toBeDefined();
    const runSelectorHook = <T,>(fn: () => T): T => {
      const refs: Array<{ current: unknown }> = [];
      let refIdx = 0;
      const prevH = reactInternals!.H;
      reactInternals!.H = {
        useRef: (initial: unknown) => {
          const idx = refIdx++;
          if (!(idx in refs)) refs[idx] = { current: initial };
          return refs[idx];
        },
        useSyncExternalStore: (_sub: unknown, getSnap: () => unknown) => getSnap()
      };
      try {
        return fn();
      } finally {
        reactInternals!.H = prevH;
      }
    };
    expect(runSelectorHook(() => useAgentMessages(r21Store, 'constructor'))).toEqual([]);
    expect(runSelectorHook(() => useAgentMessages(r21Store, 'toString'))).toEqual([]);
    const ctorActiveState = runSelectorHook(() => useActiveAgentState(r21Store));
    expect(ctorActiveState.activity).toBeUndefined();
    expect(ctorActiveState.executionMode).toBe('build');
    expect(ctorActiveState.swarmMode).toBe(false);
    expect(ctorActiveState.reasoningEffort).toBe('default');
    expect(ctorActiveState.activePlan).toBeUndefined();
    const chromeSliceProto = runSelectorHook(() => useShellChromeSlice(r21Store));
    expect(chromeSliceProto.activeAgentGitDiff).toBeUndefined();
    expect(chromeSliceProto.activeSwarmSession).toBeUndefined();

    // 18c. P0-8 + P1-2: `stream-interaction-handlers` & `getProjectCursors()` handle `'constructor'` & `'__proto__'` with zero crash, zero `NaN`, zero prototype pollution
    r21Internal.ingestEnvelope({
      seq: 7,
      timestamp: 1000,
      projectId: 'constructor',
      agentId: 'constructor',
      runId: 'run-ctor',
      payload: {
        type: 'interaction.choice_requested',
        callId: 'call-ctor-1',
        question: 'Pick one',
        options: [{ id: 'a', label: 'A' }]
      }
    });
    expect(ownRecordGet(r21Store.getSnapshot().pendingChoicesByAgent, 'constructor')?.length).toBe(1);
    r21Internal.ingestEnvelope({
      seq: 8,
      timestamp: 1001,
      projectId: 'constructor',
      agentId: 'constructor',
      runId: 'run-ctor',
      payload: {
        type: 'interaction.choice_resolved',
        callId: 'call-ctor-1',
        selectedOptionIds: ['a']
      }
    });
    expect(ownRecordGet(r21Store.getSnapshot().pendingChoicesByAgent, 'constructor')).toBeUndefined();
    r21Internal.ingestEnvelope({
      seq: 9,
      timestamp: 1002,
      projectId: '__proto__',
      agentId: '__proto__',
      runId: 'run-proto',
      payload: {
        type: 'swarm.updated',
        swarm: {
          swarmId: 'sw-1',
          projectId: '__proto__',
          coordinatorAgentId: '__proto__',
          goal: 'test',
          status: 'active',
          workers: [],
          createdAt: 1000,
          updatedAt: 1002
        }
      }
    });
    expect(ownRecordGet(r21Store.getSnapshot().swarmSessionsByAgent, '__proto__')?.status).toBe('active');
    expect(Object.getPrototypeOf(r21Store.getSnapshot().swarmSessionsByAgent)).toBe(Object.prototype);
    const cursorsProto = r21Store.getProjectCursors();
    expect(ownRecordGet(cursorsProto, 'constructor')).toBe(8);
    expect(ownRecordGet(cursorsProto, '__proto__')).toBe(9);
    expect(Object.getPrototypeOf(cursorsProto)).toBe(Object.prototype);
    r21Store.dispose();

    // 18d. P1-1: `normalizeStringMap`, `normalizeNumberMap`, `omitRecordKey`, `mergeReasoningEffortsFromAgents`, and `resolveRestoredSessionTarget` prototype-key immunity
    const cleanStrMap = normalizeStringMap(
      JSON.parse('{"__proto__":"bad","constructor":"bad","prototype":"bad","safe":"ok"}')
    );
    expect(Object.keys(cleanStrMap)).toEqual(['safe']);
    expect(Object.getPrototypeOf(cleanStrMap)).toBe(Object.prototype);

    const cleanNumMap = normalizeNumberMap(
      JSON.parse('{"__proto__":1,"constructor":2,"prototype":3,"safe":42}')
    );
    expect(Object.keys(cleanNumMap)).toEqual(['safe']);
    expect(cleanNumMap['safe']).toBe(42);

    const emptyRec: Record<string, string> = {};
    expect(omitRecordKey(emptyRec, 'toString')).toBe(emptyRec);
    const withProto = withOwnRecordValue<string>({}, '__proto__', 'val');
    const omittedProto = omitRecordKey(withProto, '__proto__');
    expect(Object.hasOwn(omittedProto, '__proto__')).toBe(false);
    expect(Object.getPrototypeOf(omittedProto)).toBe(Object.prototype);

    const mergedEffortsProto = mergeReasoningEffortsFromAgents({}, [
      {
        agentId: '__proto__',
        projectId: GENERAL_PROJECT_ID,
        displayName: 'Proto',
        engineType: 'native',
        modelId: 'gpt-5',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        reasoningEffort: 'high',
        createdAt: 1
      }
    ]);
    expect(Object.getPrototypeOf(mergedEffortsProto)).toBe(Object.prototype);
    expect(ownRecordGet(mergedEffortsProto, '__proto__')).toBe('high');

    const tabsSnap: Record<string, Array<{ id: string; kind: 'diff'; title: string; createdAt: number }>> = {};
    setOwnRecordValue(tabsSnap, '__proto__', [{ id: 'tab-1', kind: 'diff', title: 'Diff', createdAt: 1 }]);
    const scrollSnap: Record<string, number> = {};
    setOwnRecordValue(scrollSnap, '__proto__', 120);
    const reconciledSnap = resolveRestoredSessionTarget(
      {
        version: 1,
        savedAt: 10,
        activeProjectId: '',
        activeAgentId: '__proto__',
        activeMainView: 'chat',
        newChatDraft: null,
        sidebarOpen: true,
        collapsedProjects: [],
        pinnedProjectIds: [],
        unreadAgentIds: [],
        inspectorOpen: false,
        rightPanelTab: 'diff',
        workbenchTabsByAgent: tabsSnap,
        activeWorkbenchTabIdByAgent: {},
        draftsByKey: {},
        unsentAttachmentsByKey: {},
        scrollTopByAgent: scrollSnap
      },
      [],
      [
        {
          agentId: '__proto__',
          projectId: GENERAL_PROJECT_ID,
          displayName: 'Proto',
          engineType: 'native',
          modelId: 'gpt-5',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 1
        }
      ],
      GENERAL_PROJECT_ID
    );
    expect(Object.getPrototypeOf(reconciledSnap.workbenchTabsByAgent)).toBe(Object.prototype);
    expect(ownRecordGet(reconciledSnap.workbenchTabsByAgent, '__proto__')?.[0]?.id).toBe('tab-1');
    expect(ownRecordGet(reconciledSnap.scrollTopByAgent, '__proto__')).toBe(120);

    // 19. R22 P1-1 + P1-2 + P2-4: `CitationDialog`, `loadCitationExcerpt`, `projectMemoryByProjectId`, `SwarmCockpit`/`workerMessagesByAgent`, and `fetchedModelsByAccount` (`mergeProviderModelsList` & `updateModelConfig`) survive `'constructor'` / `'toString'` / `'__proto__'` with zero crash or prototype pollution!
    // 19a. P1-1: Real `<CitationDialog>` with `docId = 'constructor'` and empty `excerpts: {}` renders fallback cleanly (does NOT read `Object.prototype.constructor` and crash on `.lines.map`)
    const ctorCitationEl = (() => {
      const prevH = reactInternals!.H;
      reactInternals!.H = {
        useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}],
        useEffect: () => {}
      };
      try {
        return CitationDialog({
          locale: 'en',
          citation: { docId: 'constructor', startLine: 1, endLine: 3 },
          documents: [],
          excerpts: {},
          onClose: vi.fn()
        });
      } finally {
        reactInternals!.H = prevH;
      }
    })();
    expect(isValidElement(ctorCitationEl)).toBe(true);
    expect(renderToStaticMarkup((ctorCitationEl as ReactElement<{ headerExtra?: ReactNode }>).props.headerExtra)).toContain(
      'constructor#L1-L3'
    );
    expect(renderToStaticMarkup((ctorCitationEl as ReactElement<{ children?: ReactNode }>).props.children)).not.toContain(
      'function Object'
    );

    const r22Store = new WorkbenchStore();
    expect(await r22Store.loadCitationExcerpt('constructor', 1, 2)).toBeUndefined();
    expect(await r22Store.loadCitationExcerpt('toString', 1, 2)).toBeUndefined();

    // 19b. P1-2: `loadSkills` & `updateMemory` with `projectId = 'constructor'` / `'__proto__'` safely read/write `projectMemoryByProjectId`
    const ctorSkills = await r22Store.loadSkills('constructor');
    expect(ctorSkills?.projectMemory).toBe('');
    const appendedMem = await r22Store.updateMemory({
      scope: 'project',
      projectId: 'constructor',
      appendRule: 'Always validate own keys'
    });
    expect(appendedMem?.content).toContain('Always validate own keys');
    expect(ownRecordGet(r22Store.getSnapshot().projectMemoryByProjectId, 'constructor')).toContain(
      'Always validate own keys'
    );
    await r22Store.updateMemory({
      scope: 'project',
      projectId: '__proto__',
      content: 'Safe proto project memory'
    });
    expect(Object.getPrototypeOf(r22Store.getSnapshot().projectMemoryByProjectId)).toBe(Object.prototype);
    expect(ownRecordGet(r22Store.getSnapshot().projectMemoryByProjectId, '__proto__')).toBe(
      'Safe proto project memory'
    );

    // 19c. P1-2: `mergeProviderModelsList` & `updateModelConfig` with `providerId = 'constructor'` and empty `fetchedModelsByAccount: {}`
    const mergedCtorModels = mergeProviderModelsList({
      activePreset: {
        id: 'constructor',
        label: 'Constructor Preset',
        family: 'openai-compat',
        dialect: 'openai-standard',
        defaultBaseUrl: 'https://example.test/v1',
        keyPlaceholder: 'sk-...'
      } as unknown as Parameters<typeof mergeProviderModelsList>[0]['activePreset'],
      fetchedModelsByAccount: {},
      fetchedModelsByProvider: {},
      configuredModels: [],
      activeBaseUrlValue: 'https://example.test/v1'
    });
    expect(mergedCtorModels).toEqual([]);
    await r22Store.updateModelConfig({
      modelId: 'ctor-model',
      displayName: 'Ctor Model',
      provider: 'openai-compat',
      providerId: 'constructor',
      enabled: true
    });
    expect(r22Store.getSnapshot().configuredModels.some((m) => m.modelId === 'ctor-model')).toBe(true);

    // 19d. P1-2 (non-hollow R23 P1-5): `SwarmCockpit` ACTUALLY enters `selectedWorker` branch (`SwarmCockpit.tsx:82-94`) for `worker.agentId = 'constructor'` with empty `workerMessagesByAgent: {}` and passes `messages: []` (NOT `Object.prototype.constructor`)!
    expect(await r22Store.loadSwarmWorkerMessages('constructor')).toEqual([]);
    expect(await r22Store.loadSwarmWorkerMessages('toString')).toEqual([]);
    const createHookHarness = <P,>(Comp: (props: P) => ReactNode, props: P) => {
      const states: unknown[] = [];
      const refs: Array<{ current: unknown }> = [];
      const memos: Array<{ value: unknown; deps: readonly unknown[] | undefined }> = [];
      const render = (): ReactNode => {
        let sIdx = 0;
        let rIdx = 0;
        let mIdx = 0;
        let idIdx = 0;
        const prevH = reactInternals!.H;
        reactInternals!.H = {
          useState: (init: unknown) => {
            const idx = sIdx++;
            if (!(idx in states)) states[idx] = typeof init === 'function' ? (init as () => unknown)() : init;
            const set = (next: unknown) => {
              states[idx] = typeof next === 'function' ? (next as (p: unknown) => unknown)(states[idx]) : next;
            };
            return [states[idx], set];
          },
          useRef: (init: unknown) => {
            const idx = rIdx++;
            if (!(idx in refs)) refs[idx] = { current: init };
            return refs[idx];
          },
          useId: () => `:r23-id-${idIdx++}:`,
          useMemo: (factory: () => unknown, deps: readonly unknown[] | undefined) => {
            const idx = mIdx++;
            const prev = memos[idx];
            const same =
              prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, i) => Object.is(d, prev.deps![i]));
            if (same) return prev.value;
            const val = factory();
            memos[idx] = { value: val, deps };
            return val;
          },
          useCallback: (fn: unknown) => fn,
          useEffect: () => {}
        };
        try {
          return Comp(props);
        } finally {
          reactInternals!.H = prevH;
        }
      };
      return { render, states };
    };
    const findElement = (
      node: ReactNode,
      pred: (el: ReactElement<ElementProps>) => boolean
    ): ReactElement<ElementProps> | undefined => {
      if (!node || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return undefined;
      if (Array.isArray(node)) {
        for (const c of node) {
          const hit = findElement(c, pred);
          if (hit) return hit;
        }
        return undefined;
      }
      if (isValidElement<ElementProps>(node)) {
        if (pred(node)) return node;
        return findElement(node.props.children, pred);
      }
      return undefined;
    };

    const swarmWorker: import('@fugue/protocol').SwarmWorkerStatus = {
      agentId: 'constructor',
      name: 'CtorWorker',
      roleDirective: 'Verify',
      modelId: 'gpt-5',
      state: 'working',
      workspaceMode: 'inherit',
      tokensUsed: 0,
      turnsCompleted: 0
    };
    const swarmHarness = createHookHarness(SwarmCockpit, {
      locale: 'en' as const,
      swarmSession: {
        swarmId: 'sw-ctor',
        groupId: 'grp-ctor',
        projectId: GENERAL_PROJECT_ID,
        coordinatorAgentId: 'constructor',
        title: 'Ctor Swarm',
        goal: 'Check worker lookup',
        status: 'active' as const,
        maxWorkers: 2,
        workers: [swarmWorker],
        boardMessages: [],
        createdAt: 1,
        updatedAt: 2
      },
      workerMessagesByAgent: {},
      onRefreshSwarm: vi.fn().mockResolvedValue(undefined),
      onStopSwarm: vi.fn().mockResolvedValue(undefined),
      onLoadWorkerMessages: vi.fn().mockResolvedValue([]),
      onOpenCitation: vi.fn()
    });
    const swarmTree1 = swarmHarness.render();
    const membersTabBtn = findElement(swarmTree1, (el) => el.type === 'button' && JSON.stringify(el.props.children).includes('Members'));
    expect(membersTabBtn).toBeDefined();
    (membersTabBtn!.props['onClick'] as () => void)();
    const swarmTree2 = swarmHarness.render();
    const membersComp = findElement(swarmTree2, (el) => typeof el.props['onSelectWorker'] === 'function');
    expect(membersComp).toBeDefined();
    await (membersComp!.props['onSelectWorker'] as (w: typeof swarmWorker) => Promise<void>)(swarmWorker);
    const swarmTree3 = swarmHarness.render();
    expect(isValidElement<ElementProps>(swarmTree3)).toBe(true);
    expect((swarmTree3 as ReactElement<ElementProps>).props['messages']).toEqual([]);
    r22Store.dispose();

    // 20. R23 P0-2, P1-1, P1-2, P1-4, P2-2, P2-3: Real interactive component regressions for DiffReviewPane, ApprovalCardsList, FileTreeSidebar, ProjectTreeSection, FileExplorerPane, DevicesSection, WorkbenchSubChatPane, enterprise_lan i18n, and undefined activeAgentEngineType handoff
    // 20a. P0-2 (`DiffReviewPane`): files `'constructor'` & `'__proto__'` with >250 lines start collapsed (NOT truthy from Object.prototype.constructor), expand cleanly, and `diffSectionRefs` Map scrolls without polluting `Object.prototype`!
    const largePatch = ['@@ -1,1 +1,260 @@', ...Array.from({ length: 260 }, (_, i) => `+line ${i + 1}`)].join('\n');
    const diffHarness = createHookHarness(DiffReviewPane, {
      locale: 'en' as const,
      agentId: 'ag-diff-r23',
      width: 720,
      gitDiff: {
        isGitRepo: true,
        branch: 'main',
        files: [
          { path: 'constructor', status: 'modified', staged: false, additions: 260, deletions: 0, diff: largePatch },
          { path: '__proto__', status: 'modified', staged: false, additions: 260, deletions: 0, diff: largePatch }
        ]
      },
      diffLoading: false,
      onRefreshDiff: vi.fn().mockResolvedValue(undefined),
      onInsertToMain: vi.fn()
    });
    const diffTree1 = diffHarness.render();
    const ctorDiffSec = findElement(diffTree1, (el) => (el.props['entry'] as { file?: { path?: string } } | undefined)?.file?.path === 'constructor');
    const protoDiffSec = findElement(diffTree1, (el) => (el.props['entry'] as { file?: { path?: string } } | undefined)?.file?.path === '__proto__');
    expect(ctorDiffSec?.props['isExpanded']).toBe(false);
    expect(protoDiffSec?.props['isExpanded']).toBe(false);
    const scrollIntoViewSpy = vi.fn();
    (protoDiffSec!.props['sectionRef'] as (el: unknown) => void)({ scrollIntoView: scrollIntoViewSpy });
    expect(({} as Record<string, unknown>)['scrollIntoView']).toBeUndefined();
    const changedSidebar = findElement(diffTree1, (el) => typeof el.props['onSelectFile'] === 'function');
    (changedSidebar!.props['onSelectFile'] as (p: string) => void)('__proto__');
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    (ctorDiffSec!.props['onSetExpanded'] as (v: boolean) => void)(true);
    const diffTree2 = diffHarness.render();
    const ctorDiffSec2 = findElement(diffTree2, (el) => (el.props['entry'] as { file?: { path?: string } } | undefined)?.file?.path === 'constructor');
    expect(ctorDiffSec2?.props['isExpanded']).toBe(true);

    // 20b. P1-1 (`ApprovalCardsList`): `scopedKey = 'constructor'` starts collapsed (`aria-expanded={false}`) and expands on FIRST click for both Args and Note!
    const approvalHarness = createHookHarness(ApprovalCardsList, {
      locale: 'en' as const,
      approvals: [
        {
          callId: 'c1',
          scopedKey: 'constructor',
          projectId: GENERAL_PROJECT_ID,
          agentId: 'ag-1',
          runId: 'run-1',
          toolName: 'run_shell',
          args: { command: 'ls' },
          status: 'pending' as const,
          requestedAt: 100
        }
      ],
      activeAgent: null,
      resolvedPolicy: DEFAULT_EXECUTION_PERMISSION_POLICY,
      onSelectAgent: vi.fn(),
      onResolveApproval: vi.fn()
    });
    const mEnApproval = getMessages('en').approval;
    const appTree1 = approvalHarness.render();
    const argsBtn1 = findElement(appTree1, (el) => el.type === 'button' && el.props['aria-expanded'] !== undefined && JSON.stringify(el.props.children).includes(mEnApproval.argsToggle));
    const noteBtn1 = findElement(appTree1, (el) => el.type === 'button' && el.props['aria-expanded'] !== undefined && JSON.stringify(el.props.children).includes(mEnApproval.addNote));
    expect(argsBtn1?.props['aria-expanded']).toBe(false);
    expect(noteBtn1?.props['aria-expanded']).toBe(false);
    (argsBtn1!.props['onClick'] as () => void)();
    (noteBtn1!.props['onClick'] as () => void)();
    const appTree2 = approvalHarness.render();
    const argsBtn2 = findElement(appTree2, (el) => el.type === 'button' && el.props['aria-expanded'] !== undefined && JSON.stringify(el.props.children).includes(mEnApproval.argsToggle));
    const noteBtn2 = findElement(appTree2, (el) => el.type === 'button' && el.props['aria-expanded'] !== undefined && JSON.stringify(el.props.children).includes(mEnApproval.hideNote));
    expect(argsBtn2?.props['aria-expanded']).toBe(true);
    expect(noteBtn2?.props['aria-expanded']).toBe(true);

    // 20c. P1-2 (`FileTreeSidebar`, `ProjectTreeSection`, `FileExplorerPane`, `DevicesSection`, `WorkbenchSubChatPane`): prototype-key dirs/projects/files/platforms/msgIds render & toggle cleanly
    const treeHarness = createHookHarness(FileTreeSidebar, {
      locale: 'en' as const,
      fileTree: [{ name: 'constructor', path: 'constructor', type: 'directory' as const, children: [] }],
      treeLoading: false,
      activeFilePath: null,
      onOpenFile: vi.fn()
    });
    const dirBtn1 = findElement(treeHarness.render(), (el) => el.type === 'button' && el.props['aria-expanded'] !== undefined && JSON.stringify(el.props.children).includes('constructor'));
    expect(dirBtn1?.props['aria-expanded']).toBe(false);
    (dirBtn1!.props['onClick'] as () => void)();
    const dirBtn2 = findElement(treeHarness.render(), (el) => el.type === 'button' && el.props['aria-expanded'] !== undefined && JSON.stringify(el.props.children).includes('constructor'));
    expect(dirBtn2?.props['aria-expanded']).toBe(true);

    const projTreeHtml = renderToStaticMarkup(
      createElement(ProjectTreeSection, {
        locale: 'en',
        m: getMessages('en'),
        projects: [{ projectId: 'constructor', name: 'CtorProj', workspaceRoot: '/ws/ctor', createdAt: 1 }],
        pinnedProjectSet: new Set<string>(),
        pinnedAgentSet: new Set<string>(),
        collapsedProjects: {},
        activeProjectId: 'constructor',
        draftProjectId: null,
        isStandaloneDraft: false,
        collabGroups: [],
        collabMembers: [],
        getProjectAgents: () => [],
        onAddProject: vi.fn(),
        onSelectProject: vi.fn(),
        onToggleCollapseProject: vi.fn(),
        onCreateProjectAgent: vi.fn(),
        onOpenProjectSettings: vi.fn(),
        onOpenCollab: vi.fn(),
        renderThreadRow: () => null
      })
    );
    expect(projTreeHtml).toContain('aria-expanded="true"');

    const explorerHarness = createHookHarness(FileExplorerPane, {
      locale: 'en' as const,
      width: 720,
      activeFilePath: 'constructor',
      treeLoading: false,
      copiedKey: null,
      onCopyWithFeedback: vi.fn(),
      onReloadFile: vi.fn(),
      onRefreshTree: vi.fn(),
      onOpenFileFromTree: vi.fn(),
      onSaveScrollLine: vi.fn(),
      onOpenCitation: vi.fn()
    });
    expect(isValidElement(explorerHarness.render())).toBe(true);

    const devicesHtml = renderToStaticMarkup(
      createElement(DevicesSection, {
        locale: 'en',
        m: getMessages('en'),
        status: {
          connected: true,
          authenticated: true,
          syncEnabled: true,
          e2eeUnlocked: true,
          hostRelayEnabled: false,
          deviceId: 'dev-1',
          onlineDevices: []
        } as unknown as CloudConnectionStatus,
        sortedDevices: [
          {
            deviceId: 'dev-1',
            name: 'Weird Host',
            platform: 'constructor' as unknown as 'macos',
            online: true,
            isHostNode: false,
            activeRunCount: 0,
            engines: [],
            lastSeenAt: 100
          }
        ],
        deviceNameDraft: 'Weird Host',
        deviceNameDirty: false,
        updatingHostRelay: false,
        revokingDeviceId: null,
        hasSetHostRelay: false,
        hasRevokeDevice: false,
        onDeviceNameChange: vi.fn(),
        onSaveDeviceName: vi.fn(),
        onToggleHostRelay: vi.fn(),
        onRevokeDevice: vi.fn()
      })
    );
    expect(devicesHtml).toContain('constructor');
    expect(devicesHtml).not.toContain('function Object');

    const subChatHarness = createHookHarness(WorkbenchSubChatPane, {
      locale: 'en' as const,
      agentId: 'ag-1',
      messages: [
        { id: 'constructor', role: 'assistant' as const, text: 'Answer', thinking: 'Secret reasoning', createdAt: 1 }
      ],
      busy: false,
      onSendSideChat: vi.fn().mockResolvedValue(undefined),
      onInsertToMain: vi.fn(),
      onOpenCitation: vi.fn()
    });
    const thinkBtn1 = findElement(subChatHarness.render(), (el) => el.type === 'button' && el.props['aria-expanded'] !== undefined);
    expect(thinkBtn1?.props['aria-expanded']).toBe(false);
    (thinkBtn1!.props['onClick'] as () => void)();
    const thinkBtn2 = findElement(subChatHarness.render(), (el) => el.type === 'button' && el.props['aria-expanded'] !== undefined);
    expect(thinkBtn2?.props['aria-expanded']).toBe(true);

    // 20d. P1-4 (`formatTrustDomainOption`): `enterprise_lan` description matches protocol (`['public', 'internal', 'confidential']`)
    expect(formatTrustDomainOption('enterprise_lan', 'zh-CN').description).toContain('机密');
    expect(formatTrustDomainOption('enterprise_lan', 'zh-CN').description).not.toContain('屏蔽');
    expect(formatTrustDomainOption('enterprise_lan', 'en').description.toLowerCase()).toContain('confidential knowledge allowed');
    expect(formatTrustDomainOption('enterprise_lan', 'en').description.toLowerCase()).not.toContain('blocked');

    // 20e. P2-2 (`computeThreadHandoffDisplay`): When `activeAgentEngineType` is `undefined`, ACP history without `modelId` does NOT borrow `activeAgentModelId`!
    const undefEngineHandoff = computeThreadHandoffDisplay({
      messages: [
        { id: 'ue-u1', projectId: 'p1', agentId: 'a1', role: 'user', kind: 'chat', turn: 1, text: 'q1', createdAt: 10 },
        { id: 'ue-a1', projectId: 'p1', agentId: 'a1', role: 'assistant', kind: 'chat', turn: 1, text: 'a1', originEngineType: 'acp:codex', createdAt: 11 }
      ],
      locale: 'en',
      activeAgentEngineType: undefined,
      activeAgentModelId: 'gpt-5',
      enabledModels: directModels,
      models: []
    });
    expect(undefEngineHandoff.attributionLabelByMsgId.get('ue-a1')).toBe('Codex');

    // 21. R24 P1-1 + P2-1 + P1-3 + P2-3: `formatAccessTier('confidential')` reflects local/LAN clearance, `deriveWorkbenchTabTitle('inspector')` aligns with `m.rightPanel.tabs.inspector`, `resetConnectionTransport()` bumps `acpMutationEpoch` to reject pre-restart `refreshAcpAgents`, `hydrateLiveSession()` enforces `isDisposed()` / `getClient() !== client` across every await with zero SSE/probe leaks, and `autoProbeLocalAcpOnBoot` reads latest post-await state!
    // 21a. P1-1 & P2-1 copy alignment
    expect(formatAccessTier('confidential', 'zh-CN')).toBe('机密 · 仅本地/内网模型');
    expect(formatAccessTier('confidential', 'en')).toBe('Confidential (local / LAN only)');
    expect(deriveWorkbenchTabTitle({ kind: 'inspector' }, true)).toBe('运行详情');
    expect(deriveWorkbenchTabTitle({ kind: 'inspector' }, false)).toBe('Run Details');

    // 21b. P1-3a: `resetConnectionTransport()` (called by `restartDaemon()`) increments `acpMutationEpoch` so pre-restart in-flight `refreshAcpAgents` NEVER overwrites post-restart `acpAgents`
    let resolvePreRestartAcp!: (val: { agents: AcpAgentDescriptor[] }) => void;
    const preRestartAcpP = new Promise<{ agents: AcpAgentDescriptor[] }>((res) => {
      resolvePreRestartAcp = res;
    });
    const stalePreRestartDesc: AcpAgentDescriptor = {
      ...freshCustomDesc,
      id: 'stale-pre-restart',
      engineType: 'acp:custom:stale-pre-restart',
      displayName: 'Stale Pre-Restart'
    };
    const postRestartDesc: AcpAgentDescriptor = {
      ...freshCustomDesc,
      id: 'post-restart-fresh',
      engineType: 'acp:custom:post-restart-fresh',
      displayName: 'Post Restart Fresh'
    };
    const r24EpochStore = new WorkbenchStore();
    const r24EpochInternal = r24EpochStore as unknown as {
      setState: (updater: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      resetConnectionTransport: () => void;
      acpMutationEpoch: number;
      client: unknown;
    };
    r24EpochInternal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpAgents: makeAcpAgents()
    }));
    r24EpochInternal.client = {
      listAcpAgents: vi.fn(async () => preRestartAcpP)
    };
    const epochBeforeReset = r24EpochInternal.acpMutationEpoch;
    const inFlightPreRestartRefresh = r24EpochStore.refreshAcpAgents({ probeNow: false });
    r24EpochInternal.resetConnectionTransport();
    expect(r24EpochInternal.acpMutationEpoch).toBeGreaterThan(epochBeforeReset);
    expect(r24EpochInternal.client).toBeUndefined();
    r24EpochInternal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpAgents: [postRestartDesc]
    }));
    resolvePreRestartAcp({ agents: [stalePreRestartDesc] });
    await inFlightPreRestartRefresh;
    expect(r24EpochStore.getSnapshot().acpAgents.some((a) => a.id === 'post-restart-fresh')).toBe(true);
    expect(r24EpochStore.getSnapshot().acpAgents.some((a) => a.id === 'stale-pre-restart')).toBe(false);
    r24EpochStore.dispose();

    // 21c. P1-3b: `hydrateLiveSession()` mid-flight `dispose()` and swapped `client` cause ZERO `connectProjectStream` / probe / error-state leaks, AND P2-3 reads latest `autoProbeLocalAcpOnBoot` post-`hydrateAgentHistory`!
    const makeHydrateMockClient = (opts: {
      listProjects: () => Promise<Array<{ projectId: string; name: string; workspaceRoot: string; createdAt: number; lastEventSeq?: number }>>;
      autoProbeOnBoot?: boolean;
      acpAgents?: AcpAgentDescriptor[];
      standaloneAgents?: AgentInstanceSummary[];
      onGetHistory?: () => Promise<{ messages: []; diffs: []; inspectorTurns: []; compactions: []; approvals: []; plan: null }>;
    }) => {
      const subscribeAllEvents = vi.fn(() => ({ close: vi.fn() }));
      const listAcpAgents = vi.fn(async () => ({ agents: opts.acpAgents ?? makeAcpAgents() }));
      const client = {
        ping: vi.fn(async () => ({ ok: true })),
        listProjects: vi.fn(opts.listProjects),
        listAgents: vi.fn(async (pid: string) => (pid === GENERAL_PROJECT_ID ? (opts.standaloneAgents ?? []) : [])),
        listModelProfiles: vi.fn(async () => ({ models: [] })),
        listConfiguredModels: vi.fn(async () => ({ models: [] })),
        listProviderCredentials: vi.fn(async () => ({ credentials: [], accounts: [] })),
        listBridgeStatus: vi.fn(async () => ({ bridges: [] })),
        listAcpAgents,
        getCloudStatus: vi.fn(async () => ({
          status: { loggedIn: false, e2eeUnlocked: false, devices: [], availableOAuthProviders: [] }
        })),
        listKbCollections: vi.fn(async () => []),
        listKbDocuments: vi.fn(async () => []),
        getPermissionPolicy: vi.fn(async () => ({ policy: DEFAULT_EXECUTION_PERMISSION_POLICY })),
        getGeneralPreferences: vi.fn(async () => ({
          preferences: { ...DEFAULT_GENERAL_USER_PREFERENCES, autoProbeLocalAcpOnBoot: opts.autoProbeOnBoot === true }
        })),
        listMcpServers: vi.fn(async () => ({ servers: [], statuses: [] })),
        getKbEmbeddingConfig: vi.fn(async () => null),
        getSessionHistory: vi.fn(
          opts.onGetHistory ?? (async () => ({ messages: [], diffs: [], inspectorTurns: [], compactions: [], approvals: [], plan: null }))
        ),
        getSwarmStatus: vi.fn(async () => ({ session: null })),
        subscribeAllEvents
      } as unknown as DaemonGatewayClient;
      return { client, subscribeAllEvents, listAcpAgents };
    };

    // Subcase 1: `dispose()` mid-`hydrateLiveSession()` -> 0 `subscribeAllEvents`, 0 `probeNow: true`, never sets `'live'`
    let resolveDisposeProjects!: (val: []) => void;
    const disposeProjectsP = new Promise<[]>((res) => { resolveDisposeProjects = res; });
    const disposeMock = makeHydrateMockClient({ listProjects: () => disposeProjectsP, autoProbeOnBoot: true });
    const disposeStore = new WorkbenchStore();
    const disposeHydrateP = (
      disposeStore as unknown as {
        hydrateLiveSession: (c: DaemonGatewayClient, info: { baseUrl: string; port: number; daemonToken: string }, src: 'env') => Promise<void>;
      }
    ).hydrateLiveSession(disposeMock.client, { baseUrl: 'http://127.0.0.1:4101', port: 4101, daemonToken: 't1' }, 'env');
    await Promise.resolve();
    disposeStore.dispose();
    resolveDisposeProjects([]);
    await disposeHydrateP;
    expect(disposeMock.subscribeAllEvents).not.toHaveBeenCalled();
    expect(disposeMock.listAcpAgents).not.toHaveBeenCalledWith({ probeNow: true });
    expect(disposeStore.getSnapshot().connectionMode).not.toBe('live');

    // Subcase 2: Swapping to a newer `client2` mid-`hydrateLiveSession(client1)` (and a failing `client3`) leaks 0 SSE subscriptions and preserves `client2` state
    let resolveClient1Projects!: (val: []) => void;
    const client1ProjectsP = new Promise<[]>((res) => { resolveClient1Projects = res; });
    let rejectClient3Projects!: (err: Error) => void;
    const client3ProjectsP = new Promise<[]>((_res, rej) => { rejectClient3Projects = rej; });
    const c1Mock = makeHydrateMockClient({
      listProjects: () => client1ProjectsP,
      autoProbeOnBoot: true,
      acpAgents: [stalePreRestartDesc]
    });
    const c3Mock = makeHydrateMockClient({
      listProjects: () => client3ProjectsP
    });
    const c2Mock = makeHydrateMockClient({
      listProjects: async () => [],
      autoProbeOnBoot: false,
      acpAgents: [postRestartDesc]
    });
    const swapStore = new WorkbenchStore();
    const runHydrate = (c: DaemonGatewayClient, port: number) =>
      (
        swapStore as unknown as {
          hydrateLiveSession: (cl: DaemonGatewayClient, info: { baseUrl: string; port: number; daemonToken: string }, src: 'env') => Promise<void>;
        }
      ).hydrateLiveSession(c, { baseUrl: `http://127.0.0.1:${port}`, port, daemonToken: `t${port}` }, 'env');
    const h1 = runHydrate(c1Mock.client, 4111);
    const h3 = runHydrate(c3Mock.client, 4113);
    await Promise.resolve();
    await runHydrate(c2Mock.client, 4112);
    expect(c2Mock.subscribeAllEvents).toHaveBeenCalledTimes(1);
    expect(swapStore.getSnapshot().connectionMode).toBe('live');
    expect(swapStore.getSnapshot().acpAgents.some((a) => a.id === 'post-restart-fresh')).toBe(true);
    resolveClient1Projects([]);
    rejectClient3Projects(new Error('old daemon died'));
    await Promise.all([h1, h3]);
    expect(c1Mock.subscribeAllEvents).not.toHaveBeenCalled();
    expect(c1Mock.listAcpAgents).not.toHaveBeenCalledWith({ probeNow: true });
    expect(c3Mock.subscribeAllEvents).not.toHaveBeenCalled();
    expect(swapStore.getSnapshot().connectionMode).toBe('live');
    expect(swapStore.getSnapshot().acpAgents.some((a) => a.id === 'post-restart-fresh')).toBe(true);
    expect(swapStore.getSnapshot().acpAgents.some((a) => a.id === 'stale-pre-restart')).toBe(false);
    swapStore.dispose();

    // Subcase 3 (P2-3): `autoProbeLocalAcpOnBoot` reads latest `ctx.getState().generalPreferences` after `hydrateAgentHistory`
    const p23Store = new WorkbenchStore();
    const p23StandaloneAgent: AgentInstanceSummary = {
      agentId: 'ag-p23-restore',
      projectId: GENERAL_PROJECT_ID,
      displayName: 'P23 Restored',
      engineType: 'native',
      modelId: 'gpt-4.1',
      isolationMode: 'shared_tree',
      lifecycleState: 'WAITING',
      createdAt: 100
    };
    const p23Mock = makeHydrateMockClient({
      listProjects: async () => [],
      autoProbeOnBoot: false,
      standaloneAgents: [p23StandaloneAgent],
      onGetHistory: async () => {
        (
          p23Store as unknown as {
            setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
          }
        ).setState((prev) => ({
          ...prev,
          generalPreferences: { ...prev.generalPreferences, autoProbeLocalAcpOnBoot: true }
        }));
        return { messages: [], diffs: [], inspectorTurns: [], compactions: [], approvals: [], plan: null };
      }
    });
    await (
      p23Store as unknown as {
        hydrateLiveSession: (cl: DaemonGatewayClient, info: { baseUrl: string; port: number; daemonToken: string }, src: 'env') => Promise<void>;
      }
    ).hydrateLiveSession(p23Mock.client, { baseUrl: 'http://127.0.0.1:4123', port: 4123, daemonToken: 't23' }, 'env');
    await Promise.resolve();
    expect(p23Mock.listAcpAgents).toHaveBeenCalledWith({ probeNow: true });
    p23Store.dispose();

    // 22. R25 P1-1 + P1-2 + P2-1..P2-4: `scanLocalAcpAgents` (success & error), `refreshRuntimeSettings`, `refreshLiveProject` (success & error), `configureBridge`, `convergeStandaloneAgentsAfterCloudSync`, and `restartDaemon` enforce `isDisposed()` / `getClient() !== client`; prototype-safe `Object.hasOwn` / `cursorPayload`; warm `liveMatch.currentModelId` precedence in `buildOrderedLocalAgentItems`!
    // 22a. P1-1: `scanLocalAcpAgents` mid-flight client swap (success + error) & dispose leaves ZERO state/acpScanning/autoProbeLocalAcpOnBoot/statusBanner pollution
    let resolveScan1!: (val: { agents: AcpAgentDescriptor[]; probedAt: number }) => void;
    const scan1P = new Promise<{ agents: AcpAgentDescriptor[]; probedAt: number }>((res) => { resolveScan1 = res; });
    const scanStore = new WorkbenchStore();
    const scanInternal = scanStore as unknown as {
      setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      client: unknown;
      ctx: Parameters<typeof convergeStandaloneAgentsAfterCloudSync>[0];
    };
    const scanClient1 = { probeAcpAgents: vi.fn(() => scan1P) };
    const scanClient2 = { probeAcpAgents: vi.fn() };
    scanInternal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      acpAgents: [postRestartDesc],
      generalPreferences: { ...prev.generalPreferences, autoProbeLocalAcpOnBoot: false },
      statusBanner: 'clean-session-2'
    }));
    scanInternal.client = scanClient1;
    const inFlightScan1 = scanStore.scanLocalAcpAgents({ enableReady: true, persistAutoProbe: true });
    expect(scanStore.getSnapshot().acpScanning).toBe(true);
    // Simulate `restartDaemon()` replacing client and setting fresh post-restart state (including `acpScanning: true` from a new scan or `false` from hydrate)
    scanInternal.client = scanClient2;
    scanInternal.setState((prev) => ({
      ...prev,
      acpScanning: true,
      acpAgents: [postRestartDesc],
      generalPreferences: { ...prev.generalPreferences, autoProbeLocalAcpOnBoot: false },
      statusBanner: 'clean-session-2'
    }));
    resolveScan1({ agents: [stalePreRestartDesc], probedAt: 999 });
    await inFlightScan1;
    expect(scanStore.getSnapshot().acpScanning).toBe(true);
    expect(scanStore.getSnapshot().generalPreferences.autoProbeLocalAcpOnBoot).toBe(false);
    expect(scanStore.getSnapshot().acpAgents.some((a) => a.id === 'post-restart-fresh')).toBe(true);
    expect(scanStore.getSnapshot().acpAgents.some((a) => a.id === 'stale-pre-restart')).toBe(false);

    // Error path of `scanLocalAcpAgents` after client swap MUST NOT clear new session's `acpScanning` or clobber `statusBanner`
    let rejectScanErr!: (err: Error) => void;
    const scanErrP = new Promise<never>((_res, rej) => { rejectScanErr = rej; });
    const scanErrClient1 = { probeAcpAgents: vi.fn(() => scanErrP) };
    scanInternal.setState((prev) => ({ ...prev, acpScanning: false, statusBanner: 'clean-session-2' }));
    scanInternal.client = scanErrClient1;
    const inFlightErrScan = scanStore.scanLocalAcpAgents();
    scanInternal.client = scanClient2;
    scanInternal.setState((prev) => ({ ...prev, acpScanning: true, statusBanner: 'session-2-active' }));
    rejectScanErr(new Error('old-daemon-probe-crashed'));
    await expect(inFlightErrScan).rejects.toThrow('old-daemon-probe-crashed');
    expect(scanStore.getSnapshot().acpScanning).toBe(true);
    expect(scanStore.getSnapshot().statusBanner).toBe('session-2-active');

    // 22b. P1-2: `refreshRuntimeSettings`, `refreshLiveProject` (success & error), `configureBridge`, `convergeStandaloneAgentsAfterCloudSync` drop stale `client1` completions after `client1 -> client2` swap
    let resolveRt1!: (v: { preferences: GeneralUserPreferences }) => void;
    const rt1P = new Promise<{ preferences: GeneralUserPreferences }>((res) => { resolveRt1 = res; });
    const rtClient1 = {
      listProviderCredentials: vi.fn(async () => ({ credentials: [], accounts: [] })),
      listBridgeStatus: vi.fn(async () => ({ bridges: [] })),
      listAcpAgents: vi.fn(async () => ({ agents: [stalePreRestartDesc] })),
      getCloudStatus: vi.fn(async () => ({ status: { loggedIn: false, e2eeUnlocked: false, devices: [], availableOAuthProviders: [] } })),
      listModelProfiles: vi.fn(async () => ({ models: [] })),
      listConfiguredModels: vi.fn(async () => ({ models: [] })),
      getPermissionPolicy: vi.fn(async () => ({ policy: DEFAULT_EXECUTION_PERMISSION_POLICY })),
      getGeneralPreferences: vi.fn(() => rt1P),
      listMcpServers: vi.fn(async () => ({ servers: [], statuses: [] }))
    };
    scanInternal.client = rtClient1;
    scanInternal.setState((prev) => ({
      ...prev,
      generalPreferences: { ...prev.generalPreferences, customInstructions: 'FRESH_DAEMON_2_INSTRUCTIONS' }
    }));
    const inFlightRt = scanStore.refreshRuntimeSettings();
    scanInternal.client = scanClient2;
    resolveRt1({ preferences: { ...DEFAULT_GENERAL_USER_PREFERENCES, customInstructions: 'STALE_DAEMON_1_INSTRUCTIONS' } });
    await inFlightRt;
    expect(scanStore.getSnapshot().generalPreferences.customInstructions).toBe('FRESH_DAEMON_2_INSTRUCTIONS');

    // `refreshLiveProject` success & error paths after client swap
    let resolveProjAgents1!: (v: AgentInstanceSummary[]) => void;
    const projAgents1P = new Promise<AgentInstanceSummary[]>((res) => { resolveProjAgents1 = res; });
    let rejectProjAgentsErr!: (e: Error) => void;
    const projAgentsErrP = new Promise<AgentInstanceSummary[]>((_res, rej) => { rejectProjAgentsErr = rej; });
    const projClientOk = {
      listAgents: vi.fn(() => projAgents1P),
      listCollabGroups: vi.fn(async () => []),
      listKbCollections: vi.fn(async () => []),
      listKbDocuments: vi.fn(async () => [])
    };
    const projClientErr = {
      listAgents: vi.fn(() => projAgentsErrP),
      listCollabGroups: vi.fn(async () => []),
      listKbCollections: vi.fn(async () => [])
    };
    scanInternal.setState((prev) => ({ ...prev, agents: [p23StandaloneAgent], statusBanner: 'clean-proj-banner' }));
    scanInternal.client = projClientOk;
    const inFlightProjOk = scanInternal.ctx.refreshLiveProject('proj-r25');
    scanInternal.client = projClientErr;
    const inFlightProjErr = scanInternal.ctx.refreshLiveProject('proj-r25');
    scanInternal.client = scanClient2;
    resolveProjAgents1([{ ...p23StandaloneAgent, agentId: 'stale-proj-agent', projectId: 'proj-r25' }]);
    rejectProjAgentsErr(new Error('old-proj-rpc-fail'));
    await Promise.all([inFlightProjOk, inFlightProjErr]);
    expect(scanStore.getSnapshot().agents.some((a) => a.agentId === 'stale-proj-agent')).toBe(false);
    expect(scanStore.getSnapshot().statusBanner).toBe('clean-proj-banner');

    // `configureBridge` after client swap
    let resolveBridge1!: (v: { engineType: 'bridge:codex'; enabled: boolean; available: boolean; detail: string }) => void;
    const bridge1P = new Promise<{ engineType: 'bridge:codex'; enabled: boolean; available: boolean; detail: string }>((res) => { resolveBridge1 = res; });
    scanInternal.client = { configureBridge: vi.fn(() => bridge1P) };
    scanInternal.setState((prev) => ({ ...prev, bridgeStatuses: [], statusBanner: 'clean-bridge-banner' }));
    const inFlightBridge = scanStore.configureBridge({ engineType: 'bridge:codex', enabled: true });
    scanInternal.client = scanClient2;
    resolveBridge1({ engineType: 'bridge:codex', enabled: true, available: true, detail: 'stale-bridge' });
    await inFlightBridge;
    expect(scanStore.getSnapshot().bridgeStatuses).toHaveLength(0);
    expect(scanStore.getSnapshot().statusBanner).toBe('clean-bridge-banner');

    // `convergeStandaloneAgentsAfterCloudSync` after client swap
    let resolveConv1!: (v: AgentInstanceSummary[]) => void;
    const conv1P = new Promise<AgentInstanceSummary[]>((res) => { resolveConv1 = res; });
    scanInternal.client = { listAgents: vi.fn(() => conv1P) };
    const inFlightConv = convergeStandaloneAgentsAfterCloudSync(scanInternal.ctx);
    scanInternal.client = scanClient2;
    resolveConv1([{ ...p23StandaloneAgent, agentId: 'stale-cloud-standalone' }]);
    await inFlightConv;
    expect(scanStore.getSnapshot().agents.some((a) => a.agentId === 'stale-cloud-standalone')).toBe(false);

    // 22c. P2-2 + P2-3 + P2-4: `restartDaemon()` no-ops when disposed; `Object.hasOwn` / `cursorPayload` prototype-key safety (strict 0 listener notifications & same state ref); `buildOrderedLocalAgentItems` prefers warm `liveMatch.currentModelId` over static `desc.defaultModel`
    let protoNoOpListenerCalls = 0;
    const unsubProto = scanStore.subscribe(() => { protoNoOpListenerCalls += 1; });
    const stateBeforeProtoNoOps = scanStore.getSnapshot();
    scanStore.setRemoteExecutionTarget('toString', null);
    scanStore.dismissPreviousDraft('constructor');
    expect(protoNoOpListenerCalls).toBe(0);
    expect(scanStore.getSnapshot()).toBe(stateBeforeProtoNoOps);
    unsubProto();
    const sseSpec = buildSseRequestSpec(
      { baseUrl: 'http://127.0.0.1:4199', daemonToken: 'tok', defaultClientId: 'c1' },
      { useGlobalScope: true, cursor: 5, cursorByProject: new Map([['__proto__', 7], ['proj-1', 3]]) }
    );
    expect(sseSpec.headers['X-Fugue-Project-Cursors']).toContain('"__proto__":7');
    expect(sseSpec.headers['X-Fugue-Project-Cursors']).toContain('"proj-1":3');
    expect(({} as Record<string, unknown>)['proj-1']).toBeUndefined();

    const orderedWarmPrecedence = buildOrderedLocalAgentItems({
      locale: 'en',
      acpAgents: makeAcpAgents().map((a) =>
        a.id === 'dsh'
          ? { ...a, enabled: true, available: true, healthStatus: 'ready' as const, defaultModel: 'static-default-model' }
          : a
      ),
      enabledBridges: [],
      acpHandleState: {
        engineType: 'acp:dsh',
        warm: true,
        currentModelId: 'live-runtime-model',
        availableModels: [
          { modelId: 'static-default-model', name: 'Static Default' },
          { modelId: 'live-runtime-model', name: 'Live Runtime' }
        ],
        configOptions: []
      },
      activeEngineType: 'acp:dsh',
      activeModelId: 'acp:dsh'
    });
    expect(orderedWarmPrecedence.find((i) => i.key === 'acp:dsh')?.defaultModel).toBe('live-runtime-model');

    // R26 P2-1: whitespace-only `liveMatch.currentModelId` falls back cleanly to static `desc.defaultModel`
    const orderedWhitespaceFallback = buildOrderedLocalAgentItems({
      locale: 'en',
      acpAgents: makeAcpAgents().map((a) =>
        a.id === 'dsh'
          ? { ...a, enabled: true, available: true, healthStatus: 'ready' as const, defaultModel: 'static-default-model' }
          : a
      ),
      enabledBridges: [],
      acpHandleState: {
        engineType: 'acp:dsh',
        warm: true,
        currentModelId: '   ',
        availableModels: [{ modelId: 'static-default-model', name: 'Static Default' }],
        configOptions: []
      },
      activeEngineType: 'acp:dsh',
      activeModelId: 'acp:dsh'
    });
    expect(orderedWhitespaceFallback.find((i) => i.key === 'acp:dsh')?.defaultModel).toBe('static-default-model');

    scanStore.dispose();
    const bannerBeforeDisposedRestart = scanStore.getSnapshot().connectionNote;
    await scanStore.restartDaemon();
    expect(scanStore.getSnapshot().connectionNote).toBe(bannerBeforeDisposedRestart);

    // 23. R26 P1-1 + P1-2 + P1-3 + P2-2 + P2-4: Systemic `dispose()` + `setState` guard, SSE callbacks, `scanLocalAcpAgents`, `syncCloudNow`, `updateGeneralPreferences`, `updateAgentConfig`, `dispatchPromptViaRemoteHost`, `ui.open_url`, and natural `bridge.fallback` copy!
    let resolveDispScan!: (v: { agents: AcpAgentDescriptor[]; probedAt: number }) => void;
    const dispScanP = new Promise<{ agents: AcpAgentDescriptor[]; probedAt: number }>((res) => { resolveDispScan = res; });
    let resolveDispCloud!: (v: { status: CloudConnectionStatus; syncedDomains: string[] }) => void;
    const dispCloudP = new Promise<{ status: CloudConnectionStatus; syncedDomains: string[] }>((res) => { resolveDispCloud = res; });
    let rejectDispPrefs!: (e: Error) => void;
    const dispPrefsP = new Promise<never>((_res, rej) => { rejectDispPrefs = rej; });
    let resolveDispRelayCreate!: (v: { result: { agentId: string } }) => void;
    const dispRelayCreateP = new Promise<{ result: { agentId: string } }>((res) => { resolveDispRelayCreate = res; });
    let rejectDispExtUrl!: (e: Error) => void;
    const dispExtUrlP = new Promise<void>((_res, rej) => { rejectDispExtUrl = rej; });

    let capturedSseOpts: {
      onEnvelope?: (e: unknown) => void;
      onStatusChange?: (s: string) => void;
      onReconnect?: () => void;
      onError?: (err: Error) => void;
    } | undefined;
    const dispProxySpy = vi.fn(() => dispRelayCreateP);
    const dispRefreshSpy = vi.fn(async () => ({ credentials: [], accounts: [] }));
    const dispListAgentsSpy = vi.fn(async () => []);
    const dispStore = new WorkbenchStore(undefined, {
      openExternalUrl: () => dispExtUrlP
    });
    const dispInternal = dispStore as unknown as {
      setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      client: unknown;
      ctx: Parameters<typeof connectProjectStream>[0];
    };
    dispInternal.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      agents: [p23StandaloneAgent],
      acpAgents: [postRestartDesc],
      statusBanner: 'pre-dispose-banner'
    }));
    dispInternal.client = {
      probeAcpAgents: vi.fn(() => dispScanP),
      syncCloudNow: vi.fn(() => dispCloudP),
      listProviderCredentials: dispRefreshSpy,
      listAgents: dispListAgentsSpy,
      updateGeneralPreferences: vi.fn(() => dispPrefsP),
      proxyRemoteRpc: dispProxySpy,
      subscribeAllEvents: vi.fn((opts: typeof capturedSseOpts) => {
        capturedSseOpts = opts;
        return { close: vi.fn() };
      })
    };

    // P2-2: `bridge.fallback` renders friendly engine display label (`Codex`), not raw `acp:codex`
    dispStore.ingestEnvelope({
      seq: 1,
      timestamp: Date.now(),
      projectId: GENERAL_PROJECT_ID,
      agentId: p23StandaloneAgent.agentId,
      runId: 'run-r26-fb',
      payload: {
        type: 'bridge.fallback',
        fromEngine: 'acp:codex',
        toModelId: 'gpt-4.1',
        reason: 'rate_limited',
        detail: 'Rate limit reached'
      }
    });
    const fbNoticeMsg = dispStore.getSnapshot().messages.find((m) => m.kind === 'bridge_fallback');
    expect(fbNoticeMsg?.text).toContain('Codex');
    expect(fbNoticeMsg?.text).not.toContain('acp:codex');
    expect(dispStore.getSnapshot().statusBanner).toContain('Codex');
    expect(dispStore.getSnapshot().statusBanner).not.toContain('acp:codex');

    connectProjectStream(dispInternal.ctx, GENERAL_PROJECT_ID);
    dispStore.ingestEnvelope({
      seq: 2,
      timestamp: Date.now(),
      projectId: GENERAL_PROJECT_ID,
      agentId: p23StandaloneAgent.agentId,
      runId: 'run-r26-url',
      payload: { type: 'ui.open_url', target: 'external_browser', url: 'https://example.com' }
    });

    const pDispScan = dispStore.scanLocalAcpAgents();
    const pDispCloud = dispStore.syncCloudNow();
    const pDispPrefs = dispStore.updateGeneralPreferences({ customInstructions: 'TEMP_PRE_DISPOSE' });
    const pDispRelay = dispatchPromptViaRemoteHost(dispInternal.ctx, {
      target: { deviceId: 'dev-r26', deviceName: 'Mac Studio', engineType: 'native', modelId: 'gpt-4.1', displayName: 'GPT-4.1' },
      localProjectId: GENERAL_PROJECT_ID,
      localAgentId: p23StandaloneAgent.agentId,
      prompt: 'remote hello',
      runId: 'run-r26-remote',
      nextTurn: 2
    });

    const dispListener = vi.fn();
    dispStore.subscribe(dispListener);
    dispStore.dispose();
    const frozenSnapshot = dispStore.getSnapshot();

    // Resolve/reject EVERY in-flight operation & SSE callback AFTER `dispose()` -> ZERO mutations, ZERO listeners, ZERO follow-up RPCs!
    capturedSseOpts?.onStatusChange?.('error');
    capturedSseOpts?.onError?.(new Error('late-sse-error'));
    capturedSseOpts?.onReconnect?.();
    resolveDispScan({ agents: [stalePreRestartDesc], probedAt: 123 });
    resolveDispCloud({
      status: { ...frozenSnapshot.cloudStatus, loggedIn: true, lastSyncedAt: 999 },
      syncedDomains: ['preferences']
    });
    rejectDispPrefs(new Error('prefs-failed-after-dispose'));
    resolveDispRelayCreate({ result: { agentId: 'remote-ag-1' } });
    rejectDispExtUrl(new Error('open-url-failed-after-dispose'));
    await Promise.allSettled([pDispScan, pDispCloud, pDispPrefs, pDispRelay]);
    await Promise.resolve();

    expect(dispListener).not.toHaveBeenCalled();
    expect(dispStore.getSnapshot()).toBe(frozenSnapshot);
    expect(dispRefreshSpy).not.toHaveBeenCalled();
    expect(dispListAgentsSpy).not.toHaveBeenCalled();
    expect(dispProxySpy).toHaveBeenCalledTimes(1); // NEVER dispatched second `session.send` after dispose!

    // P1-3 (`updateAgentConfig`): mid-flight client swap prevents stale success & stale error rollback from mutating new session
    let resolveAgentCfg1!: (v: AgentInstanceSummary) => void;
    const agentCfg1P = new Promise<AgentInstanceSummary>((res) => { resolveAgentCfg1 = res; });
    const cfgStore = new WorkbenchStore();
    const cfgInternal = cfgStore as unknown as {
      setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
      client: unknown;
    };
    cfgInternal.setState((prev) => ({ ...prev, connectionMode: 'live', agents: [p23StandaloneAgent] }));
    cfgInternal.client = { updateAgentConfig: vi.fn(() => agentCfg1P) };
    const inFlightCfg1 = cfgStore.updateAgentConfig(p23StandaloneAgent.agentId, { displayName: 'Temp Name' });
    cfgInternal.client = { updateAgentConfig: vi.fn() };
    cfgInternal.setState((prev) => ({
      ...prev,
      agents: [{ ...p23StandaloneAgent, displayName: 'Fresh Daemon 2 Name' }]
    }));
    resolveAgentCfg1({ ...p23StandaloneAgent, displayName: 'Stale Daemon 1 Name' });
    await inFlightCfg1;
    expect(cfgStore.getSnapshot().agents[0]?.displayName).toBe('Fresh Daemon 2 Name');

    // 24. R27 P1-1 + P1-3 + P2-2: `updateAgentConfig` stale ERROR rollback across client swap, mid-flight `dispose()` / `client1 -> client2` guards on `createStandaloneChat`, `submitDraftPrompt`, `revertDiffHunk`, `fetchProviderModels`, `loadCitationExcerpt` (0 `localStorage` writes, 0 leaked `diffUndoTimer`, 0 follow-up RPCs), and friendly `createAgent` banner!
    const prevStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const memStorage = new Map<string, string>();
    const setItemSpy = vi.fn((k: string, v: string) => { memStorage.set(k, v); });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (k: string) => memStorage.get(k) ?? null,
        setItem: setItemSpy,
        removeItem: (k: string) => { memStorage.delete(k); },
        clear: () => { memStorage.clear(); },
        key: (i: number) => Array.from(memStorage.keys())[i] ?? null,
        get length() { return memStorage.size; }
      }
    });
    try {
      // 24a: `updateAgentConfig` stale ERROR rollback across `client1 -> client2` swap MUST NOT revert `client2`'s fresh state or write `localStorage`
      let rejectCfgErr!: (e: Error) => void;
      const cfgErrP = new Promise<AgentInstanceSummary>((_res, rej) => { rejectCfgErr = rej; });
      cfgInternal.setState((prev) => ({
        ...prev,
        agents: [{ ...p23StandaloneAgent, displayName: 'Old Name', reasoningEffort: 'low' }],
        reasoningEffortByAgent: { [p23StandaloneAgent.agentId]: 'low' },
        lastSelectedEngine: { engineType: 'native', modelId: 'gpt-4.1' }
      }));
      cfgInternal.client = { updateAgentConfig: vi.fn(() => cfgErrP) };
      const inFlightCfgErr = cfgStore.updateAgentConfig(p23StandaloneAgent.agentId, {
        displayName: 'Optimistic Fail',
        reasoningEffort: 'high',
        modelId: 'gpt-5'
      });
      // Swap to client2 and set fresh daemon-2 state
      cfgInternal.client = { updateAgentConfig: vi.fn() };
      cfgInternal.setState((prev) => ({
        ...prev,
        agents: [{ ...p23StandaloneAgent, displayName: 'Daemon 2 Fresh', reasoningEffort: 'xhigh', modelId: 'claude-sonnet-4-5' }],
        reasoningEffortByAgent: { [p23StandaloneAgent.agentId]: 'xhigh' },
        lastSelectedEngine: { engineType: 'native', modelId: 'gpt-5' }
      }));
      setItemSpy.mockClear();
      rejectCfgErr(new Error('stale-client1-update-failed'));
      await expect(inFlightCfgErr).rejects.toThrow('stale-client1-update-failed');
      expect(cfgStore.getSnapshot().agents[0]?.displayName).toBe('Daemon 2 Fresh');
      expect(cfgStore.getSnapshot().reasoningEffortByAgent[p23StandaloneAgent.agentId]).toBe('xhigh');
      expect(setItemSpy).not.toHaveBeenCalled();

      // 24b: `createStandaloneChat`, `submitDraftPrompt`, `revertDiffHunk`, `fetchProviderModels`, `loadCitationExcerpt` mid-flight `dispose()` -> 0 `localStorage` writes, 0 leaked `diffUndoTimer`, 0 follow-up RPCs, 0 state mutations
      let resolveStandalone!: (v: AgentInstanceSummary) => void;
      const standaloneP = new Promise<AgentInstanceSummary>((res) => { resolveStandalone = res; });
      let resolveDraftCreate!: (v: AgentInstanceSummary) => void;
      const draftCreateP = new Promise<AgentInstanceSummary>((res) => { resolveDraftCreate = res; });
      let resolveRevert!: (v: { ok: boolean; filePath: string; undoToken: string; undoText: string }) => void;
      const revertP = new Promise<{ ok: boolean; filePath: string; undoToken: string; undoText: string }>((res) => { resolveRevert = res; });
      let resolveFetchModels!: (v: { provider: 'openai-compat'; providerId: string; models: []; source: 'remote' }) => void;
      const fetchModelsP = new Promise<{ provider: 'openai-compat'; providerId: string; models: []; source: 'remote' }>((res) => { resolveFetchModels = res; });
      let resolveSearchKb!: (v: Array<{ citation: { docId: string; sectionId: string; sectionPath: string; startLine: number; endLine: number }; content: string; score: number }>) => void;
      const searchKbP = new Promise<Array<{ citation: { docId: string; sectionId: string; sectionPath: string; startLine: number; endLine: number }; content: string; score: number }>>((res) => { resolveSearchKb = res; });

      const r27UpdateCfgSpy = vi.fn(async () => p23StandaloneAgent);
      const r27SendPromptSpy = vi.fn(async () => ({ accepted: true, runId: 'run-never' }));
      const r27ListCfgModelsSpy = vi.fn(async () => ({ models: [] }));
      const r27ListProfilesSpy = vi.fn(async () => ({ models: [] }));
      const r27ReadKbSectionSpy = vi.fn(async () => ({ docId: 'doc-r27', sectionId: 'sec_0', sectionPath: 'sec', content: 'line1' }));
      const r27GitDiffSpy = vi.fn(async () => ({ isGitRepo: true, branch: 'main', files: [] }));

      const r27Store = new WorkbenchStore();
      const r27Internal = r27Store as unknown as {
        setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
        client: unknown;
        diffUndoTimer?: ReturnType<typeof setTimeout>;
      };
      const r27ProjAgent: AgentInstanceSummary = {
        agentId: 'ag-r27-proj',
        projectId: 'proj-r27',
        displayName: 'Proj Agent',
        engineType: 'native',
        modelId: 'gpt-4.1',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: 100
      };
      r27Internal.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        activeProjectId: 'proj-r27',
        activeAgentId: r27ProjAgent.agentId,
        agents: [r27ProjAgent],
        newChatDraft: {
          projectId: null,
          baseBranch: null,
          isolationMode: 'shared_tree',
          engineType: 'acp:codex',
          modelId: 'gpt-5-codex',
          reasoningEffort: 'high',
          acpConfigOptions: { mode: 'code' }
        }
      }));
      let standaloneCalls = 0;
      r27Internal.client = {
        createStandaloneChat: vi.fn(() => {
          standaloneCalls += 1;
          return standaloneCalls === 1 ? standaloneP : draftCreateP;
        }),
        updateAgentConfig: r27UpdateCfgSpy,
        sendSessionPrompt: r27SendPromptSpy,
        revertWorkspaceDiffHunk: vi.fn(() => revertP),
        getWorkspaceGitDiff: r27GitDiffSpy,
        fetchProviderModels: vi.fn(() => fetchModelsP),
        listConfiguredModels: r27ListCfgModelsSpy,
        listModelProfiles: r27ListProfilesSpy,
        listProviderCredentials: vi.fn(async () => ({ credentials: [], accounts: [] })),
        searchKb: vi.fn(() => searchKbP),
        readKbSection: r27ReadKbSectionSpy
      };

      const pStandalone = r27Store.createStandaloneChat({ displayName: 'Late Standalone', reasoningEffort: 'high' });
      const pDraft = r27Store.submitDraftPrompt('Hello before dispose');
      const pRevert = r27Store.revertDiffHunk({
        projectId: 'proj-r27',
        agentId: r27ProjAgent.agentId,
        filePath: 'src/index.ts',
        hunk: { header: '@@ -1,1 +1,1 @@', oldStart: 1, oldCount: 1, newStart: 1, newCount: 1, lines: ['-a', '+b'] }
      });
      const pFetch = r27Store.fetchProviderModels('openai-compat', 'sk-test');
      const pCite = r27Store.loadCitationExcerpt('doc-r27', 1, 5);

      const r27Listener = vi.fn();
      r27Store.subscribe(r27Listener);
      setItemSpy.mockClear();
      r27Store.dispose();
      const r27Frozen = r27Store.getSnapshot();

      resolveStandalone({ ...p23StandaloneAgent, agentId: 'chat-stale-1' });
      resolveDraftCreate({ ...p23StandaloneAgent, agentId: 'chat-stale-2', engineType: 'acp:codex' });
      resolveRevert({ ok: true, filePath: 'src/index.ts', undoToken: 'undo-stale', undoText: 'old' });
      resolveFetchModels({ provider: 'openai-compat', providerId: 'openai', models: [], source: 'remote' });
      resolveSearchKb([{ citation: { docId: 'doc-r27', sectionId: 'sec_0', sectionPath: 'sec', startLine: 1, endLine: 5 }, content: 'excerpt', score: 1 }]);
      await Promise.allSettled([pStandalone, pDraft, pRevert, pFetch, pCite]);
      await Promise.resolve();

      expect(r27Listener).not.toHaveBeenCalled();
      expect(r27Store.getSnapshot()).toBe(r27Frozen);
      expect(setItemSpy).not.toHaveBeenCalled();
      expect(r27Internal.diffUndoTimer).toBeUndefined();
      expect(r27UpdateCfgSpy).not.toHaveBeenCalled();
      expect(r27SendPromptSpy).not.toHaveBeenCalled();
      expect(r27ListCfgModelsSpy).not.toHaveBeenCalled();
      expect(r27ListProfilesSpy).not.toHaveBeenCalled();
      expect(r27ReadKbSectionSpy).not.toHaveBeenCalled();
      expect(r27GitDiffSpy).not.toHaveBeenCalled();

      // 24c (P2-2): `createAgent` statusBanner renders friendly engine label (`Codex`), not raw `acp:codex`
      const bannerStore = new WorkbenchStore();
      await bannerStore.createAgent({
        projectId: 'proj-r27',
        displayName: 'Build Helper',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex'
      });
      expect(bannerStore.getSnapshot().statusBanner).toContain('Codex');
      expect(bannerStore.getSnapshot().statusBanner).not.toContain('acp:codex');
      bannerStore.dispose();

      // 25. R28 P1-3 + P2-1 + P2-2: `deleteAgent`, `deleteProject`, and `submitDraftPrompt` preserve concurrent surviving-agent pin/effort mutations across `await`; `stream-run-handlers` drops stale `listAcpAgents` after `client` change; `resetConnectionTransport` clears `demoStreamTimers`; `shallowEqualObject` enforces `Object.hasOwn`!
      // 25a: `deleteAgent` across `await` preserves surviving agent's concurrent pin & effort updates
      let resolveDelAgent!: () => void;
      const delAgentP = new Promise<void>((res) => { resolveDelAgent = res; });
      const delStore = new WorkbenchStore();
      const delInternal = delStore as unknown as {
        setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
        client: unknown;
      };
      const agDel: AgentInstanceSummary = {
        agentId: 'ag-r28-del',
        projectId: GENERAL_PROJECT_ID,
        displayName: 'Delete Me',
        engineType: 'native',
        modelId: 'gpt-4.1',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: 100
      };
      const agKeep: AgentInstanceSummary = {
        agentId: 'ag-r28-keep',
        projectId: GENERAL_PROJECT_ID,
        displayName: 'Keep Me',
        engineType: 'native',
        modelId: 'gpt-4.1',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: 101
      };
      delInternal.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        agents: [agDel, agKeep],
        activeAgentId: agDel.agentId,
        pinnedAgentIds: [agDel.agentId],
        reasoningEffortByAgent: { [agDel.agentId]: 'low', [agKeep.agentId]: 'low' }
      }));
      delInternal.client = {
        deleteAgent: vi.fn(() => delAgentP),
        getSessionHistory: vi.fn(async () => ({ messages: [] })),
        subscribeAllEvents: vi.fn(() => ({ close: vi.fn() }))
      };
      const inFlightDelAgent = delStore.deleteAgent(agDel.agentId);
      // Concurrently pin `agKeep` and bump its reasoningEffort while `deleteAgent` is in flight
      delInternal.setState((prev) => ({
        ...prev,
        pinnedAgentIds: [agDel.agentId, agKeep.agentId],
        reasoningEffortByAgent: { ...prev.reasoningEffortByAgent, [agKeep.agentId]: 'xhigh' }
      }));
      resolveDelAgent();
      await inFlightDelAgent;
      expect(delStore.getSnapshot().pinnedAgentIds).toEqual([agKeep.agentId]);
      expect(delStore.getSnapshot().reasoningEffortByAgent).toEqual({ [agKeep.agentId]: 'xhigh' });
      expect(JSON.parse(memStorage.get('fugue.pref.pinnedAgentIds') ?? '[]')).toEqual([agKeep.agentId]);
      expect(JSON.parse(memStorage.get('fugue.pref.reasoningEffortByAgent') ?? '{}')).toEqual({ [agKeep.agentId]: 'xhigh' });
      delStore.dispose();

      // 25b: `deleteProject` across `await` cleans up concurrently added project agent tabs AND preserves surviving agent pin/effort
      let resolveDelProj!: () => void;
      const delProjP = new Promise<void>((res) => { resolveDelProj = res; });
      const cleanedResources: Array<{ browserTabIds: string[]; ptySessionIds: string[]; ptyPrefixes?: string[] }> = [];
      const dpStore = new WorkbenchStore(undefined, {
        cleanupNativeResources: async (res) => { cleanedResources.push(res); }
      });
      const dpInternal = dpStore as unknown as {
        setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
        client: unknown;
      };
      const agProj1: AgentInstanceSummary = { ...agDel, agentId: 'ag-pdel-1', projectId: 'proj-r28-del' };
      const agProj2Late: AgentInstanceSummary = { ...agDel, agentId: 'ag-pdel-2', projectId: 'proj-r28-del' };
      const agOtherKeep: AgentInstanceSummary = { ...agKeep, agentId: 'ag-pkeep-1', projectId: 'proj-r28-keep' };
      dpInternal.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        projects: [
          { projectId: 'proj-r28-del', name: 'Del Proj', workspaceRoot: '/tmp/del', createdAt: 1 },
          { projectId: 'proj-r28-keep', name: 'Keep Proj', workspaceRoot: '/tmp/keep', createdAt: 2 }
        ],
        agents: [agProj1, agOtherKeep],
        activeProjectId: 'proj-r28-del',
        activeAgentId: agProj1.agentId,
        pinnedAgentIds: [agProj1.agentId],
        reasoningEffortByAgent: { [agProj1.agentId]: 'low', [agOtherKeep.agentId]: 'low' }
      }));
      dpInternal.client = {
        deleteProject: vi.fn(() => delProjP),
        getSessionHistory: vi.fn(async () => ({ messages: [] })),
        subscribeAllEvents: vi.fn(() => ({ close: vi.fn() }))
      };
      const inFlightDelProj = dpStore.deleteProject('proj-r28-del');
      dpInternal.setState((prev) => ({
        ...prev,
        agents: [...prev.agents, agProj2Late],
        workbenchTabsByAgent: {
          ...prev.workbenchTabsByAgent,
          [agProj2Late.agentId]: [{ id: 'btab-late-r28', kind: 'browser' as const, title: 'Preview', url: 'http://localhost:3000', createdAt: 102 }]
        },
        pinnedAgentIds: [agProj1.agentId, agOtherKeep.agentId],
        reasoningEffortByAgent: { ...prev.reasoningEffortByAgent, [agOtherKeep.agentId]: 'high' }
      }));
      resolveDelProj();
      await inFlightDelProj;
      expect(dpStore.getSnapshot().pinnedAgentIds).toEqual([agOtherKeep.agentId]);
      expect(dpStore.getSnapshot().reasoningEffortByAgent).toEqual({ [agOtherKeep.agentId]: 'high' });
      expect(cleanedResources[0]?.browserTabIds).toContain('btab-late-r28');
      expect(cleanedResources[0]?.ptyPrefixes).toContain(`pty-${agProj2Late.agentId}-`);
      dpStore.dispose();

      // 25c: `submitDraftPrompt` across `await client.updateAgentConfig` preserves concurrent effort edit on another agent
      let resolveDraftAcpCfg!: (v: AgentInstanceSummary) => void;
      const draftAcpCfgP = new Promise<AgentInstanceSummary>((res) => { resolveDraftAcpCfg = res; });
      const dsStore = new WorkbenchStore();
      const dsInternal = dsStore as unknown as {
        setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
        client: unknown;
      };
      const dsCreated: AgentInstanceSummary = {
        agentId: 'chat-r28-draft',
        projectId: GENERAL_PROJECT_ID,
        displayName: 'Draft Chat',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex',
        isolationMode: 'shared_tree',
        lifecycleState: 'WAITING',
        createdAt: 200
      };
      dsInternal.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        agents: [agKeep],
        reasoningEffortByAgent: { [agKeep.agentId]: 'low' },
        newChatDraft: {
          projectId: null,
          baseBranch: null,
          isolationMode: 'shared_tree',
          engineType: 'acp:codex',
          modelId: 'gpt-5-codex',
          reasoningEffort: 'high',
          acpConfigOptions: { mode: 'code' }
        }
      }));
      dsInternal.client = {
        createStandaloneChat: vi.fn(async () => dsCreated),
        updateAgentConfig: vi.fn(() => draftAcpCfgP),
        sendSessionPrompt: vi.fn(async () => ({ accepted: true, runId: 'run-r28-ds' })),
        subscribeAllEvents: vi.fn(() => ({ close: vi.fn() }))
      };
      const inFlightSubmit = dsStore.submitDraftPrompt('Run verification');
      await Promise.resolve();
      await Promise.resolve();
      // Mutate surviving agent's effort while `updateAgentConfig` is awaiting
      dsInternal.setState((prev) => ({
        ...prev,
        reasoningEffortByAgent: { ...prev.reasoningEffortByAgent, [agKeep.agentId]: 'xhigh' }
      }));
      resolveDraftAcpCfg(dsCreated);
      await inFlightSubmit;
      expect(dsStore.getSnapshot().reasoningEffortByAgent[agKeep.agentId]).toBe('xhigh');
      expect(dsStore.getSnapshot().reasoningEffortByAgent[dsCreated.agentId]).toBe('high');
      expect(JSON.parse(memStorage.get('fugue.pref.reasoningEffortByAgent') ?? '{}')).toMatchObject({
        [agKeep.agentId]: 'xhigh',
        [dsCreated.agentId]: 'high'
      });
      dsStore.dispose();

      // 25d: `stream-run-handlers` drops stale `listAcpAgents` after `client` becomes `undefined` (even without epoch bump)
      let resolveStaleAcpList!: (v: { agents: AcpAgentDescriptor[] }) => void;
      const staleAcpListP = new Promise<{ agents: AcpAgentDescriptor[] }>((res) => { resolveStaleAcpList = res; });
      const srhStore = new WorkbenchStore();
      const srhInternal = srhStore as unknown as {
        setState: (u: (p: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void;
        client: unknown;
        demoStreamTimers: Set<ReturnType<typeof setTimeout>>;
        resetConnectionTransport: () => void;
      };
      const srhAgent: AgentInstanceSummary = {
        agentId: 'ag-srh-r28',
        projectId: GENERAL_PROJECT_ID,
        displayName: 'Codex Run',
        engineType: 'acp:codex',
        modelId: 'gpt-5-codex',
        isolationMode: 'shared_tree',
        lifecycleState: 'WORKING',
        createdAt: 100
      };
      srhInternal.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        agents: [srhAgent],
        acpAgents: [postRestartDesc]
      }));
      srhInternal.client = {
        listAcpAgents: vi.fn(() => staleAcpListP),
        getSessionHistory: vi.fn(async () => ({ messages: [] }))
      };
      srhStore.ingestEnvelope({
        seq: 1,
        timestamp: Date.now() + 1_000,
        projectId: GENERAL_PROJECT_ID,
        agentId: srhAgent.agentId,
        runId: 'run-srh-r28',
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }
        }
      });
      // Swap/clear client without touching `acpMutationEpoch`
      srhInternal.client = undefined;
      resolveStaleAcpList({ agents: [stalePreRestartDesc] });
      await Promise.resolve();
      await Promise.resolve();
      expect(srhStore.getSnapshot().acpAgents.some((a) => a.id === 'post-restart-fresh')).toBe(true);
      expect(srhStore.getSnapshot().acpAgents.some((a) => a.id === 'stale-pre-restart')).toBe(false);

      // 25e (P2-1 & P2-2): `resetConnectionTransport()` clears `demoStreamTimers` and `shallowEqualObject` enforces `Object.hasOwn`
      const dummyTimer = setTimeout(() => {}, 60_000);
      dummyTimer.unref?.();
      srhInternal.demoStreamTimers.add(dummyTimer);
      srhInternal.resetConnectionTransport();
      expect(srhInternal.demoStreamTimers.size).toBe(0);
      srhStore.dispose();

      expect(shallowEqualObject({ a: undefined } as Record<string, unknown>, { b: undefined } as Record<string, unknown>)).toBe(false);
      expect(shallowEqualObject({ toString: Object.prototype.toString } as Record<string, unknown>, {} as Record<string, unknown>)).toBe(false);
      expect(shallowEqualObject({ toString: Object.prototype.toString } as Record<string, unknown>, { other: undefined } as Record<string, unknown>)).toBe(false);
      expect(shallowEqualObject({ a: 1 }, { a: 1 })).toBe(true);
    } finally {
      if (prevStorageDesc) {
        Object.defineProperty(globalThis, 'localStorage', prevStorageDesc);
      } else {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      }
    }
    cfgStore.dispose();
  });
});
