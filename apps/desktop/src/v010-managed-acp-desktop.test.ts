import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AcpAgentDescriptor, EventEnvelope } from '@fugue/protocol';
import { describe, expect, it, vi } from 'vitest';
import { buildRunnableAcpLoginCommand } from './components/settings/providers/acp-health';
import { AcpEngineDetail } from './components/settings/providers/AcpEngineDetail';
import { ProviderListSidebar } from './components/settings/providers/ProviderListSidebar';
import { UninstallManagedAgentModal } from './components/settings/providers/UninstallManagedAgentModal';
import { BUILT_IN_ACP_PRESETS } from './components/settings/shared';
import { processSseChunk, type SseCursorState } from './services/daemon/sse-parser';
import { WorkbenchStore } from './state/workbench-store';

function makeDescriptor(overrides: Partial<AcpAgentDescriptor> & { id: AcpAgentDescriptor['id'] }): AcpAgentDescriptor {
  const preset = BUILT_IN_ACP_PRESETS.find((p) => p.id === overrides.id);
  return {
    engineType: (preset?.engineType ?? `acp:${overrides.id}`) as AcpAgentDescriptor['engineType'],
    presetId: (preset?.id ?? 'codex') as AcpAgentDescriptor['presetId'],
    displayName: preset?.displayName ?? overrides.id,
    enabled: false,
    available: false,
    healthStatus: 'disabled',
    command: preset?.defaultCommand ?? overrides.id,
    args: preset ? [...preset.defaultArgs] : ['--acp'],
    installState: 'not_installed',
    installable: overrides.id !== 'dsh',
    updateAvailable: false,
    registryMirror: 'official',
    capabilities: {
      supportsInteractiveApproval: true,
      supportsSessionHistory: true,
      supportsMidRunModelSwitch: true,
      supportsTokenUsage: true
    },
    ...overrides
  };
}

describe('v0.10.0 Managed ACP Desktop Store, SSE & Warm Atelier UI', () => {
  it('delivers transient seq=0 acp.lifecycle.progress SSE frames without dropping or advancing project cursors', () => {
    const received: EventEnvelope[] = [];
    const state: SseCursorState = {
      useGlobalScope: true,
      cursor: 12,
      cursorByProject: new Map([['__general__', 12]])
    };
    const envelope: EventEnvelope = {
      seq: 0,
      projectId: '__general__',
      agentId: 'codex',
      runId: 'acp_lifecycle',
      timestamp: 1_700_000_000_000,
      payload: {
        type: 'acp.lifecycle.progress',
        progress: {
          agentId: 'codex',
          operation: 'install',
          phase: 'downloading',
          percent: 42,
          logTail: ['Downloading package...'],
          updatedAt: 1_700_000_000_000
        }
      }
    };
    processSseChunk(`event: message\nid: 0\ndata: ${JSON.stringify(envelope)}\n\n`, false, state, (env) =>
      received.push(env)
    );
    expect(received).toHaveLength(1);
    expect(received[0]?.payload.type).toBe('acp.lifecycle.progress');
    expect(state.cursorByProject.get('__general__')).toBe(12);
    expect(state.cursor).toBe(12);
  });

  it('wires WorkbenchStore live SSE progress updates and all 6 managed ACP RPC actions', async () => {
    const store = new WorkbenchStore();
    const internal = store as unknown as {
      client: Record<string, ReturnType<typeof vi.fn>> | null;
      state: ReturnType<WorkbenchStore['getSnapshot']>;
      ctx: { setState: (fn: (prev: ReturnType<WorkbenchStore['getSnapshot']>) => ReturnType<WorkbenchStore['getSnapshot']>) => void };
      ingestEnvelope: (env: EventEnvelope) => void;
    };

    const installedCodex = makeDescriptor({
      id: 'codex',
      enabled: true,
      available: true,
      healthStatus: 'ready',
      installState: 'installed_managed',
      installedVersion: '1.0.0',
      managedSizeBytes: 32 * 1024 * 1024
    });
    const updatedCodex = { ...installedCodex, installedVersion: '1.2.0', updateAvailable: false };
    const uninstalledCodex = makeDescriptor({ id: 'codex', installState: 'not_installed' });

    const mockClient = {
      installAcpAgent: vi.fn(async () => ({ agent: installedCodex, installedVersion: '1.0.0' })),
      updateAcpAgent: vi.fn(async () => ({ agent: updatedCodex, previousVersion: '1.0.0', installedVersion: '1.2.0' })),
      uninstallAcpAgent: vi.fn(async () => ({
        ok: true,
        agent: uninstalledCodex,
        removedPaths: ['/var/tmp/demo-home/.codex'],
        freedBytes: 32 * 1024 * 1024
      })),
      cancelAcpAgentTask: vi.fn(async () => ({ ok: true, id: 'codex', cancelled: true })),
      checkAcpAgentUpdates: vi.fn(async () => ({
        agents: [{ ...installedCodex, latestVersion: '1.2.0', updateAvailable: true }],
        checkedAt: 1000,
        registryMirror: 'npmmirror' as const
      })),
      setAcpRegistryMirror: vi.fn(async ({ mirror }: { mirror: 'official' | 'npmmirror' }) => ({ mirror })),
      listAcpAgents: vi.fn(async () => ({ agents: [installedCodex] }))
    };

    internal.client = mockClient;
    internal.ctx.setState((prev) => ({ ...prev, connectionMode: 'live' }));

    // Live SSE progress transitions codex to `installing` with 60%
    internal.ingestEnvelope({
      seq: 0,
      projectId: '__general__',
      agentId: 'codex',
      runId: 'acp_lifecycle',
      timestamp: Date.now(),
      payload: {
        type: 'acp.lifecycle.progress',
        progress: {
          agentId: 'codex',
          operation: 'install',
          phase: 'installing',
          percent: 60,
          logTail: ['Installing components...'],
          updatedAt: Date.now()
        }
      }
    });
    const duringInstall = store.getSnapshot().acpAgents.find((a) => a.id === 'codex');
    expect(duringInstall?.installState).toBe('installing');
    expect(duringInstall?.installProgress?.percent).toBe(60);

    await store.setAcpRegistryMirror('npmmirror');
    expect(mockClient.setAcpRegistryMirror).toHaveBeenCalledWith({ mirror: 'npmmirror' });
    expect(store.getSnapshot().generalPreferences.acpRegistryMirror).toBe('npmmirror');

    await store.installAcpAgent({ id: 'codex' });
    expect(mockClient.installAcpAgent).toHaveBeenCalledWith({ id: 'codex' });
    expect(store.getSnapshot().acpAgents.find((a) => a.id === 'codex')?.installState).toBe('installed_managed');

    await store.checkAcpAgentUpdates({ ids: ['codex'], forceRefresh: true });
    expect(store.getSnapshot().acpAgents.find((a) => a.id === 'codex')?.updateAvailable).toBe(true);

    await store.updateAcpAgent({ id: 'codex' });
    expect(store.getSnapshot().acpAgents.find((a) => a.id === 'codex')?.installedVersion).toBe('1.2.0');

    await store.cancelAcpAgentTask('codex');
    expect(mockClient.cancelAcpAgentTask).toHaveBeenCalledWith({ id: 'codex' });

    await store.uninstallAcpAgent({ id: 'codex' });
    expect(mockClient.uninstallAcpAgent).toHaveBeenCalledWith({
      id: 'codex',
      purgeOfficialConfig: true
    });
    expect(store.getSnapshot().acpAgents.find((a) => a.id === 'codex')?.installState).toBe('not_installed');

    store.dispose();
  });

  it('renders Warm Atelier ProviderListSidebar, AcpEngineDetail states & UninstallManagedAgentModal with zero CLI jargon', () => {
    const claudeManagedUpdate = makeDescriptor({
      id: 'claude-code',
      enabled: true,
      available: true,
      healthStatus: 'ready',
      installState: 'installed_managed',
      installedVersion: '1.0.42',
      latestVersion: '1.5.0',
      updateAvailable: true,
      managedSizeBytes: 42.3 * 1024 * 1024,
      removableConfigPaths: ['/var/tmp/demo-home/.claude', '/var/tmp/demo-home/.claude.json'],
      registryMirror: 'npmmirror'
    });
    const codexInstalling = makeDescriptor({
      id: 'codex',
      installState: 'installing',
      installProgress: {
        agentId: 'codex',
        operation: 'install',
        phase: 'downloading',
        percent: 54,
        logTail: ['Fetching package metadata...'],
        updatedAt: Date.now()
      }
    });
    const geminiExternalDisabled = makeDescriptor({
      id: 'gemini',
      enabled: false,
      available: false,
      healthStatus: 'disabled',
      installState: 'installed_external',
      installedVersion: '0.24.0'
    });
    const opencodeNotInstalled = makeDescriptor({
      id: 'opencode',
      installState: 'not_installed',
      installable: true
    });
    const dshNotInstalled = makeDescriptor({
      id: 'dsh',
      installState: 'not_installed',
      installable: false
    });

    const map = new Map<string, AcpAgentDescriptor>(
      [dshNotInstalled, claudeManagedUpdate, codexInstalling, geminiExternalDisabled, opencodeNotInstalled].map(
        (d) => [d.engineType, d]
      )
    );

    // 1. Sidebar renders all states cleanly including terracotta update dot + installing spinner + external 未启用
    const sidebarHtml = renderToStaticMarkup(
      createElement(ProviderListSidebar, {
        locale: 'zh-CN',
        selectedProvider: 'acp:claude-code',
        credentials: [],
        acpAgentByEngine: map,
        customAcpAgents: [],
        bridges: [],
        useLegacyBridgesOnly: false,
        canAddCustomAcp: true,
        onSelectProvider: vi.fn()
      })
    );
    expect(sidebarHtml).toContain('data-testid="acp-update-dot-claude-code"');
    expect(sidebarHtml).toContain('可更新至 v1.5.0');
    expect(sidebarHtml).toContain('安装中');
    expect(sidebarHtml).toContain('未启用');
    expect(sidebarHtml).toContain('未安装');
    expect(sidebarHtml).not.toContain('CLI');
    expect(sidebarHtml).not.toContain('&gt;_');

    const baseDetailProps = {
      locale: 'zh-CN' as const,
      enabledNativeModels: [],
      nameValue: '',
      commandValue: '',
      argsValue: '',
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
      onRemoveCustom: vi.fn().mockResolvedValue(undefined),
      onInstallAgent: vi.fn().mockResolvedValue(undefined),
      onUpdateAgent: vi.fn().mockResolvedValue(undefined),
      onUninstallAgent: vi.fn().mockResolvedValue(undefined),
      onCancelAgentTask: vi.fn().mockResolvedValue(undefined),
      onChangeRegistryMirror: vi.fn().mockResolvedValue(undefined)
    };

    // 2. Detail: `not_installed` shows 一键安装 + download source, NO uninstall footer
    const notInstalledHtml = renderToStaticMarkup(
      createElement(AcpEngineDetail, {
        ...baseDetailProps,
        engineKey: 'acp:opencode',
        preset: BUILT_IN_ACP_PRESETS.find((p) => p.id === 'opencode'),
        descriptor: opencodeNotInstalled,
        health: {
          id: 'opencode',
          presetId: 'opencode',
          engineType: 'acp:opencode',
          displayName: 'OpenCode',
          command: 'opencode',
          status: 'disabled',
          ready: false,
          detail: '',
          quotaExhausted: false
        }
      })
    );
    expect(notInstalledHtml).toContain('data-testid="acp-install-btn"');
    expect(notInstalledHtml).toContain('一键安装');
    expect(notInstalledHtml).toContain('data-testid="acp-download-source-row"');
    expect(notInstalledHtml).not.toContain('data-testid="acp-managed-footer"');
    expect(notInstalledHtml).not.toContain('CLI');

    // 3. Detail: `installed_external` hides download source & uninstall footer, shows honest note + Switch
    const externalHtml = renderToStaticMarkup(
      createElement(AcpEngineDetail, {
        ...baseDetailProps,
        engineKey: 'acp:gemini',
        preset: BUILT_IN_ACP_PRESETS.find((p) => p.id === 'gemini'),
        descriptor: geminiExternalDisabled,
        health: {
          id: 'gemini',
          presetId: 'gemini',
          engineType: 'acp:gemini',
          displayName: 'Gemini',
          command: 'gemini',
          status: 'disabled',
          ready: false,
          detail: '',
          quotaExhausted: false
        }
      })
    );
    expect(externalHtml).toContain('v0.24.0 · 本机已有');
    expect(externalHtml).toContain('在 Fugue 中启用');
    expect(externalHtml).toContain('data-testid="acp-external-note"');
    expect(externalHtml).toContain('不会修改或卸载你的原有程序');
    expect(externalHtml).not.toContain('data-testid="acp-download-source-row"');
    expect(externalHtml).not.toContain('data-testid="acp-managed-footer"');
    expect(externalHtml).not.toContain('data-testid="acp-uninstall-btn"');

    // 4. Detail: `installed_managed` + updateAvailable + npmmirror shows update pill, China mirror hint, & uninstall footer
    const managedHtml = renderToStaticMarkup(
      createElement(AcpEngineDetail, {
        ...baseDetailProps,
        engineKey: 'acp:claude-code',
        preset: BUILT_IN_ACP_PRESETS.find((p) => p.id === 'claude-code'),
        descriptor: claudeManagedUpdate,
        registryMirror: 'npmmirror',
        health: {
          id: 'claude-code',
          presetId: 'claude-code',
          engineType: 'acp:claude-code',
          displayName: 'Claude Code',
          command: 'claude',
          status: 'available',
          ready: true,
          detail: 'Ready',
          quotaExhausted: false
        }
      })
    );
    expect(managedHtml).toContain('v1.0.42 · Fugue 托管');
    expect(managedHtml).toContain('data-testid="acp-update-btn"');
    expect(managedHtml).toContain('更新到 v1.5.0');
    expect(managedHtml).toContain('加速程序包下载，对话时仍直连官方服务');
    expect(managedHtml).toContain('data-testid="acp-managed-footer"');
    expect(managedHtml).toContain('42.3 MB');
    expect(managedHtml).toContain('data-testid="acp-uninstall-btn"');

    // 5. Detail: `installing` shows progress bar + collapsed log toggle (logs hidden by default!) + Cancel button
    const installingHtml = renderToStaticMarkup(
      createElement(AcpEngineDetail, {
        ...baseDetailProps,
        engineKey: 'acp:codex',
        preset: BUILT_IN_ACP_PRESETS.find((p) => p.id === 'codex'),
        descriptor: codexInstalling,
        health: {
          id: 'codex',
          presetId: 'codex',
          engineType: 'acp:codex',
          displayName: 'Codex',
          command: 'codex',
          status: 'disabled',
          ready: false,
          detail: '',
          quotaExhausted: false
        }
      })
    );
    expect(installingHtml).toContain('role="progressbar"');
    expect(installingHtml).toContain('54%');
    expect(installingHtml).toContain('查看安装详情');
    expect(installingHtml).not.toContain('data-testid="acp-install-log-tail"');
    expect(installingHtml).toContain('data-testid="acp-cancel-task-btn"');

    // 6. Detail: failed install shows China mirror retry CTA
    const failedHtml = renderToStaticMarkup(
      createElement(AcpEngineDetail, {
        ...baseDetailProps,
        engineKey: 'acp:codex',
        preset: BUILT_IN_ACP_PRESETS.find((p) => p.id === 'codex'),
        descriptor: makeDescriptor({
          id: 'codex',
          installState: 'not_installed',
          registryMirror: 'official',
          installProgress: {
            agentId: 'codex',
            operation: 'install',
            phase: 'failed',
            percent: 0,
            error: 'Network timeout while fetching package.',
            logTail: ['ETIMEDOUT registry.npmjs.org'],
            updatedAt: Date.now()
          }
        }),
        health: {
          id: 'codex',
          presetId: 'codex',
          engineType: 'acp:codex',
          displayName: 'Codex',
          command: 'codex',
          status: 'disabled',
          ready: false,
          detail: '',
          quotaExhausted: false
        }
      })
    );
    expect(failedHtml).toContain('data-testid="acp-install-error-strip"');
    expect(failedHtml).toContain('切换国内镜像重试');
    expect(failedHtml).toContain('复制日志');

    // 7. UninstallManagedAgentModal: default-checked purge checkbox + exact resolved absolute paths
    const modalHtml = renderToStaticMarkup(
      createElement(UninstallManagedAgentModal, {
        open: true,
        locale: 'zh-CN',
        displayName: 'Claude Code',
        managedSizeBytes: 42.3 * 1024 * 1024,
        removableConfigPaths: ['/var/tmp/demo-home/.claude', '/var/tmp/demo-home/.claude.json'],
        busy: false,
        onCancel: vi.fn(),
        onConfirm: vi.fn()
      })
    );
    expect(modalHtml).toContain('卸载 Claude Code？');
    expect(modalHtml).toContain('42.3 MB');
    expect(modalHtml).toContain('data-testid="uninstall-purge-config-checkbox"');
    expect(modalHtml).toMatch(/data-testid="uninstall-purge-config-checkbox"[^>]*checked/);
    expect(modalHtml).toContain('/var/tmp/demo-home/.claude');
    expect(modalHtml).toContain('/var/tmp/demo-home/.claude.json');
    expect(modalHtml).toContain('确认卸载');
    expect(modalHtml).not.toContain('CLI');
    expect(modalHtml).not.toContain('&gt;_');

    // 8. P1 Audit Fix: Managed agents surface exact quoted runnable sign-in command (never bare global command)
    const managedCodexAuth = makeDescriptor({
      id: 'codex',
      enabled: true,
      available: false,
      healthStatus: 'auth_required',
      installState: 'installed_managed',
      installedVersion: '1.2.0',
      resolvedBinaryPath: '/var/tmp/demo-home/.fugue/managed-agents/codex/node_modules/.bin/codex'
    });
    expect(
      buildRunnableAcpLoginCommand({
        descriptor: managedCodexAuth,
        authHint: 'codex login',
        defaultCommand: 'codex',
        agentId: 'codex'
      })
    ).toBe('"/var/tmp/demo-home/.fugue/managed-agents/codex/node_modules/.bin/codex" login');
    expect(
      buildRunnableAcpLoginCommand({
        descriptor: {
          ...managedCodexAuth,
          id: 'gemini',
          resolvedBinaryPath: '/var/tmp/demo-home/.fugue/managed-agents/gemini/cli.js'
        },
        authHint: 'gemini auth',
        defaultCommand: 'gemini',
        agentId: 'gemini'
      })
    ).toBe('node "/var/tmp/demo-home/.fugue/managed-agents/gemini/cli.js" auth');
    expect(
      buildRunnableAcpLoginCommand({
        descriptor: geminiExternalDisabled,
        authHint: 'gemini auth',
        defaultCommand: 'gemini',
        agentId: 'gemini'
      })
    ).toBe('gemini auth');

    const managedAuthHtml = renderToStaticMarkup(
      createElement(AcpEngineDetail, {
        ...baseDetailProps,
        engineKey: 'acp:codex',
        preset: BUILT_IN_ACP_PRESETS.find((p) => p.id === 'codex'),
        descriptor: managedCodexAuth,
        health: {
          id: 'codex',
          presetId: 'codex',
          engineType: 'acp:codex',
          displayName: 'Codex',
          command: 'codex',
          status: 'auth_required',
          ready: false,
          detail: 'Not logged in',
          quotaExhausted: false
        }
      })
    );
    expect(managedAuthHtml).toContain('data-testid="acp-login-command-preview"');
    expect(managedAuthHtml).toContain(
      '&quot;/var/tmp/demo-home/.fugue/managed-agents/codex/node_modules/.bin/codex&quot; login'
    );
  });

  it('guards SettingsDialogHost & SettingsDialog against infinite checkAcpAgentUpdates re-render storms', () => {
    const srcDir = path.dirname(fileURLToPath(import.meta.url));
    const settingsDialogHostSrc = readFileSync(
      path.join(srcDir, 'app/SettingsDialogHost.tsx'),
      'utf8'
    );
    const settingsDialogSrc = readFileSync(
      path.join(srcDir, 'components/SettingsDialog.tsx'),
      'utf8'
    );

    // 1. SettingsDialogHost stabilizes onCheckAcpAgentUpdates via useCallback([store]) (never inline arrow prop!)
    expect(settingsDialogHostSrc).toContain('const handleCheckAcpAgentUpdates = useCallback(');
    expect(settingsDialogHostSrc).toContain('onCheckAcpAgentUpdates={handleCheckAcpAgentUpdates}');
    expect(settingsDialogHostSrc).not.toContain(
      'onCheckAcpAgentUpdates={() => store.checkAcpAgentUpdates()}'
    );

    // 2. SettingsDialog ref-guards checkAcpAgentUpdates so effect deps are strictly [open, section] (at most once per dialog open)
    expect(settingsDialogSrc).toContain('checkedAcpUpdatesForOpenRef');
    expect(settingsDialogSrc).toContain('onCheckAcpAgentUpdatesRef');
    expect(settingsDialogSrc).toMatch(/checkedAcpUpdatesForOpenRef\.current\s*=\s*true[\s\S]*?\},\s*\[open,\s*section\]\)/);
  });
});
