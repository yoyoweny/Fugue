import { describe, expect, it } from 'vitest';
import { buildMobileAcpEngineItems } from '../components/model-engine/acp-switcher-model';
import { resolveTopBarCenterViewModel } from '../components/top-bar-model';
import { resolveMobileStrings } from '../i18n/mobile-i18n';
import { computeMobileHandoffDisplay } from '../screens/chat/handoff-display';
import { resolveUnifiedChatStageState } from '../screens/chat/unified-thread-selector';
import { MobileStore, formatEngineBadgeLabel, type MobileChatMessage } from './index';

const MOCK_CAPS = {
  supportsInteractiveApproval: true,
  supportsSessionHistory: true,
  supportsMidRunModelSwitch: true,
  supportsTokenUsage: true
};

describe('Phase U5 — ACP Switcher Order, Handoff Dividers & Unified Stage Selectors', () => {
  it('orders Local Agents strictly DSH -> Claude Code -> Codex -> Gemini -> OpenCode, marks 去登录, and drops generic aliases', () => {
    const items = buildMobileAcpEngineItems({
      hostOnline: true,
      activeEngineType: 'acp:claude-code',
      activeModelId: 'claude-sonnet-4-5',
      acpAgents: [
        { id: 'opencode', presetId: 'opencode', displayName: 'OpenCode', engineType: 'acp:opencode', command: 'opencode', args: [], enabled: true, available: true, healthStatus: 'ready', defaultModel: 'opencode', capabilities: MOCK_CAPS },
        { id: 'custom-x', presetId: 'custom', displayName: 'My Custom Agent', engineType: 'acp:custom:x', command: 'custom', args: [], enabled: true, available: true, healthStatus: 'ready', capabilities: MOCK_CAPS },
        { id: 'codex', presetId: 'codex', displayName: 'Codex', engineType: 'acp:codex', command: 'codex', args: [], enabled: true, available: false, healthStatus: 'auth_required', defaultModel: 'codex', capabilities: MOCK_CAPS },
        { id: 'gemini', presetId: 'gemini', displayName: 'Gemini CLI', engineType: 'acp:gemini', command: 'gemini', args: [], enabled: true, available: true, healthStatus: 'ready', defaultModel: 'gemini-2.5-pro', capabilities: MOCK_CAPS },
        { id: 'dsh', presetId: 'dsh', displayName: 'DSH', engineType: 'acp:dsh', command: 'dsh', args: [], enabled: true, available: true, healthStatus: 'ready', defaultModel: 'deepseek-chat', discoveredModels: [{ modelId: 'deepseek-chat', name: 'DeepSeek V3' }, { modelId: 'deepseek-reasoner', name: 'DeepSeek R1' }], capabilities: MOCK_CAPS },
        { id: 'claude', presetId: 'claude-code', displayName: 'Claude Code', engineType: 'acp:claude-code', command: 'claude', args: [], enabled: true, available: true, healthStatus: 'ready', defaultModel: 'claude', discoveredModels: [{ modelId: 'claude-sonnet-4-5', name: 'Sonnet 4.5' }], capabilities: MOCK_CAPS }
      ]
    });

    expect(items.map((i) => i.engineType)).toEqual([
      'acp:dsh',
      'acp:claude-code',
      'acp:codex',
      'acp:gemini',
      'acp:opencode',
      'acp:custom:x'
    ]);
    expect(items[0]?.displayName).toBe('DSH');
    expect(items[3]?.displayName).toBe('Gemini');
    expect(formatEngineBadgeLabel('acp:gemini')).toBe('Gemini');
    expect(items[0]?.models.map((m) => m.modelId)).toEqual(['deepseek-chat', 'deepseek-reasoner']);
    expect(items[2]?.authRequired).toBe(true);
    expect(items[2]?.ready).toBe(false);
    // Generic aliases `'codex'` / `'claude'` are filtered out cleanly
    expect(items[2]?.models.some((m) => m.modelId === 'codex')).toBe(false);
    expect(items[1]?.models.map((m) => m.modelId)).toEqual(['claude-sonnet-4-5']);
  });

  it('computes 1px handoff dividers, diff-only assistant origin attribution, and summary relay notice', () => {
    const msgs: MobileChatMessage[] = [
      { id: 'u1', projectId: 'p', agentId: 'a', runId: 'r1', role: 'user', turn: 1, text: 'Start', createdAt: 100 },
      { id: 'a1', projectId: 'p', agentId: 'a', runId: 'r1', role: 'assistant', turn: 1, text: 'Step 1', originEngineType: 'acp:claude-code', originModelId: 'claude-sonnet-4-5', createdAt: 110 },
      { id: 'u2', projectId: 'p', agentId: 'a', runId: 'r2', role: 'user', turn: 2, text: 'Same engine follow-up', createdAt: 120 },
      { id: 'a2', projectId: 'p', agentId: 'a', runId: 'r2', role: 'assistant', turn: 2, text: 'Step 2', originEngineType: 'acp:claude-code', originModelId: 'claude-sonnet-4-5', createdAt: 130 },
      { id: 'u3', projectId: 'p', agentId: 'a', runId: 'r3', role: 'user', turn: 3, text: 'Switch model', createdAt: 140 },
      { id: 'a3', projectId: 'p', agentId: 'a', runId: 'r3', role: 'assistant', turn: 3, text: 'Step 3', originEngineType: 'acp:claude-code', originModelId: 'claude-opus-4-6', createdAt: 150 },
      { id: 'u4', projectId: 'p', agentId: 'a', runId: 'r4', role: 'user', turn: 4, text: 'Continue in Codex', createdAt: 160 },
      { id: 'a4', projectId: 'p', agentId: 'a', runId: 'r4', role: 'assistant', turn: 4, text: 'Step 4', originEngineType: 'acp:codex', originModelId: 'gpt-5.3-codex', handoffSummary: { syncedTurnCount: 3, fromEngineType: 'acp:claude-code', fromModelId: 'claude-opus-4-6', handoffMode: 'full_projection' }, createdAt: 170 }
    ];

    const disp = computeMobileHandoffDisplay(msgs, 'zh-CN');
    expect(disp.showAttributionByMsgId.get('a1')).toBe(true);
    expect(disp.showAttributionByMsgId.get('a2')).toBeUndefined();
    expect(disp.showAttributionByMsgId.get('a3')).toBe(true);
    expect(disp.dividerBeforeMsgId.get('u3')?.label).toContain('Opus 4.6');
    expect(disp.dividerBeforeMsgId.get('u4')?.label).toContain('Codex');
    expect(disp.showAttributionByMsgId.get('a4')).toBe(true);
    expect(disp.latestSummaryNotice?.text).toContain('已整理前 3 轮要点接续给 Codex');
  });

  it('switches TopBar pill and stage state seamlessly when a bound host goes offline', () => {
    const store = new MobileStore({ now: () => 5000 });
    store.setDirectCredential('deepseek', 'sk-ds');
    store.updateSnapshot({
      selectedNodeId: 'mac_host',
      relayState: 'connected',
      hostDevices: [{ deviceId: 'mac_host', name: 'MacBook Pro', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 5000, activeRunCount: 0, engines: [] }],
      hostWorkspaces: {
        mac_host: {
          deviceId: 'mac_host',
          selectedProjectId: 'proj-general',
          selectedAgentId: 'conv_1',
          projects: [{ projectId: 'proj-general', name: 'General', workspaceRoot: '', createdAt: 1000 }],
          agentsByProject: { 'proj-general': [{ agentId: 'conv_1', projectId: 'proj-general', displayName: 'Codex Session', engineType: 'acp:codex', modelId: 'gpt-5.3-codex', isolationMode: 'shared_tree', lifecycleState: 'WAITING', createdAt: 1000 }] },
          messagesByAgent: { conv_1: [] },
          pendingApprovalsByAgent: {},
          pendingChoicesByAgent: {},
          activePlanByAgent: {},
          activeSwarmByAgent: {},
          diffsByAgent: {},
          artifactsByAgent: {}
        }
      }
    });

    const { t } = resolveMobileStrings('zh-CN');
    const onlineVm = resolveTopBarCenterViewModel(store, store.getSnapshot(), t);
    expect(onlineVm.primaryTitle).toBe('Codex · GPT-5.3 Codex');
    expect(onlineVm.statusLineText).toBe('MacBook Pro');

    // Host disconnects -> TopBar shifts gracefully to direct model + Pocket Direct fallback
    store.updateSnapshot({
      hostDevices: [{ deviceId: 'mac_host', name: 'MacBook Pro', platform: 'macos', isHostNode: true, online: false, lastSeenAt: 5100, activeRunCount: 0, engines: [] }]
    });
    const offlineStage = resolveUnifiedChatStageState(store, store.getSnapshot());
    const offlineVm = resolveTopBarCenterViewModel(store, store.getSnapshot(), t);
    expect(offlineStage.isOfflinePocketFallback).toBe(true);
    expect(offlineVm.primaryTitle).toBe('随身直连 · R1');
    expect(offlineVm.statusLineText).toBe(t.pocketDirect);

    // Host toggles relay off (drops from hostDevices while relay stays connected and name stays in accountDevices)
    store.updateSnapshot({
      relayState: 'connected',
      hostDevices: [],
      accountDevices: [{ deviceId: 'mac_host', name: 'MacBook Pro', platform: 'macos', isHostNode: false, online: true, lastSeenAt: 5200, activeRunCount: 0, engines: [] }]
    });
    expect(store.isHostReachable('mac_host')).toBe(false);
    expect(store.resolveHostDisplayName('mac_host')).toBe('MacBook Pro');
    const relayDisabledStage = resolveUnifiedChatStageState(store, store.getSnapshot());
    const relayDisabledVm = resolveTopBarCenterViewModel(store, store.getSnapshot(), t);
    expect(relayDisabledStage.isOfflinePocketFallback).toBe(true);
    expect(relayDisabledStage.hostDisplayName).toBe('MacBook Pro');
    expect(relayDisabledVm.primaryTitle).toBe('随身直连 · R1');
    expect(relayDisabledVm.statusLineText).toBe(t.pocketDirect);

    // When neither hostDevices nor accountDevices has a friendly name, hostDisplayName stays '' (never raw dev_... ID)
    store.updateSnapshot({ accountDevices: [] });
    expect(resolveUnifiedChatStageState(store, store.getSnapshot()).hostDisplayName).toBe('');
    store.updateSnapshot({
      accountDevices: [{ deviceId: 'mac_host', name: 'MacBook Pro', platform: 'macos', isHostNode: false, online: true, lastSeenAt: 5200, activeRunCount: 0, engines: [] }]
    });

    // Gemini compact title format & CLI suffix stripping
    store.updateSnapshot({
      hostDevices: [{ deviceId: 'mac_host', name: 'MacBook Pro', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 5300, activeRunCount: 0, engines: [] }],
      hostWorkspaces: {
        ...store.getSnapshot().hostWorkspaces,
        mac_host: {
          ...store.getSnapshot().hostWorkspaces.mac_host!,
          agentsByProject: { 'proj-general': [{ agentId: 'conv_1', projectId: 'proj-general', displayName: 'Gemini Session', engineType: 'acp:gemini', modelId: 'gemini-2.5-pro', isolationMode: 'shared_tree', lifecycleState: 'WAITING', createdAt: 1000 }] }
        }
      }
    });
    expect(resolveTopBarCenterViewModel(store, store.getSnapshot(), t).primaryTitle).toBe('Gemini · 2.5 Pro');
  });

  it('localizes Pocket Direct & Fugue Native labels, and clears stale direct summary notice upon converging to native host', () => {
    const msgs: MobileChatMessage[] = [
      { id: 'u1', projectId: 'p', agentId: 'a', runId: 'r1', role: 'user', turn: 1, text: 'Host turn', createdAt: 100 },
      { id: 'a1', projectId: 'p', agentId: 'a', runId: 'r1', role: 'assistant', turn: 1, text: 'Done on host', originEngineType: 'acp:codex', originModelId: 'gpt-5.3-codex', createdAt: 110 },
      { id: 'u2', projectId: 'p', agentId: 'a', runId: 'r2', role: 'user', turn: 2, text: 'Offline turn', createdAt: 120 },
      { id: 'a2', projectId: 'p', agentId: 'a', runId: 'r2', role: 'assistant', turn: 2, text: 'Pocket reply', originEngineType: 'direct', originModelId: 'deepseek-reasoner', handoffSummary: { syncedTurnCount: 1, fromEngineType: 'acp:codex', fromModelId: 'gpt-5.3-codex', handoffMode: 'full_projection' }, createdAt: 130 }
    ];
    const offlineDisp = computeMobileHandoffDisplay(msgs, 'zh-CN');
    expect(offlineDisp.dividerBeforeMsgId.get('u2')?.label).toContain('随身直连');
    expect(offlineDisp.dividerBeforeMsgId.get('u2')?.label).not.toContain('Direct API');
    expect(offlineDisp.attributionLabelByMsgId.get('a2')).toBe('随身直连 · DeepSeek R1');
    expect(offlineDisp.latestSummaryNotice?.text).toContain('随身直连');

    // Once host converges with T14 (`native`), stale direct summary notice clears automatically
    const convergedMsgs: MobileChatMessage[] = [
      ...msgs,
      { id: 'u3', projectId: 'p', agentId: 'a', runId: 'r3', role: 'user', turn: 3, text: 'Native converged', createdAt: 140 },
      { id: 'a3', projectId: 'p', agentId: 'a', runId: 'r3', role: 'assistant', turn: 3, text: 'Mac reply', originEngineType: 'native', originModelId: 'deepseek-reasoner', createdAt: 150 }
    ];
    const convergedDisp = computeMobileHandoffDisplay(convergedMsgs, 'zh-CN');
    expect(convergedDisp.dividerBeforeMsgId.get('u3')?.label).toContain('电脑直连');
    expect(convergedDisp.dividerBeforeMsgId.get('u3')?.label).not.toContain('Direct API');
    expect(convergedDisp.attributionLabelByMsgId.get('a3')).toBe('电脑直连 · DeepSeek R1');
    expect(convergedDisp.latestSummaryNotice).toBeNull();
  });
});
