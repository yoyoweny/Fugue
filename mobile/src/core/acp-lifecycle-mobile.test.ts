import { describe, expect, it, vi } from 'vitest';
import type { AcpAgentDescriptor } from '@fugue/protocol';
import {
  buildMobileAcpEngineItems,
  resolveAcpAgentInstallState
} from '../components/model-engine/acp-switcher-model';
import { MobileStore } from '../store/mobile-store';
import { createEmptyHostCache } from '../store/selectors';
import { LanDirectClient } from './relay/lan-direct-client';

function makeDescriptor(
  overrides: Partial<AcpAgentDescriptor> & { engineType?: AcpAgentDescriptor['engineType'] }
): AcpAgentDescriptor {
  const engineType = overrides.engineType ?? 'acp:claude-code';
  return {
    engineType,
    presetId: 'claude-code',
    id: 'claude-code',
    displayName: 'Claude Code',
    enabled: false,
    available: false,
    command: 'claude',
    args: [],
    capabilities: {
      supportsInteractiveApproval: true,
      supportsSessionHistory: true,
      supportsMidRunModelSwitch: true,
      supportsTokenUsage: true
    },
    ...overrides
  };
}

describe('v0.10.0 Managed ACP Agent Lifecycle — Protocol, Store, RPC, SSE & Model', () => {
  it('resolves all orthogonal install x enable states plus legacy <0.10.0 host backwards compatibility', () => {
    const items = buildMobileAcpEngineItems({
      hostOnline: true,
      acpAgents: [
        // 1. DSH external installed + disabled
        makeDescriptor({
          engineType: 'acp:dsh',
          presetId: 'dsh',
          id: 'dsh',
          displayName: 'DSH',
          enabled: false,
          available: true,
          installState: 'installed_external',
          installable: false,
          installedVersion: '1.0.0'
        }),
        // 2. Claude Code managed + enabled + updateAvailable + config purge paths
        makeDescriptor({
          engineType: 'acp:claude-code',
          presetId: 'claude-code',
          id: 'claude-code',
          displayName: 'Claude Code',
          enabled: true,
          available: true,
          healthStatus: 'ready',
          installState: 'installed_managed',
          installable: true,
          installedVersion: '1.0.20',
          latestVersion: '1.0.25',
          updateAvailable: true,
          managedSizeBytes: 84_000_000,
          removableConfigPaths: ['~/.claude', '~/.claude.json'],
          registryMirror: 'npmmirror'
        }),
        // 3. Codex not installed yet, one-click installable
        makeDescriptor({
          engineType: 'acp:codex',
          presetId: 'codex',
          id: 'codex',
          displayName: 'Codex',
          enabled: false,
          available: false,
          healthStatus: 'missing_binary',
          installState: 'not_installed',
          installable: true
        }),
        // 4. Gemini older <0.10.0 PC host omitting installState (ready external fallback)
        makeDescriptor({
          engineType: 'acp:gemini',
          presetId: 'gemini',
          id: 'gemini',
          displayName: 'Gemini CLI',
          enabled: true,
          available: true,
          healthStatus: 'ready'
        }),
        // 5. OpenCode older <0.10.0 PC host omitting installState with missing binary
        makeDescriptor({
          engineType: 'acp:opencode',
          presetId: 'opencode',
          id: 'opencode',
          displayName: 'OpenCode',
          enabled: false,
          available: false,
          healthStatus: 'missing_binary'
        })
      ],
      progressByAgentId: {
        codex: {
          agentId: 'codex',
          operation: 'install',
          phase: 'downloading',
          percent: 64,
          updatedAt: 100
        }
      }
    });

    const dsh = items.find((i) => i.engineType === 'acp:dsh')!;
    expect(dsh.installState).toBe('installed_external');
    expect(dsh.enabled).toBe(false);
    expect(dsh.ready).toBe(false);
    expect(dsh.installed).toBe(true);
    expect(dsh.installable).toBe(false);

    const claude = items.find((i) => i.engineType === 'acp:claude-code')!;
    expect(claude.installState).toBe('installed_managed');
    expect(claude.ready).toBe(true);
    expect(claude.updateAvailable).toBe(true);
    expect(claude.installedVersion).toBe('1.0.20');
    expect(claude.latestVersion).toBe('1.0.25');
    expect(claude.removableConfigPaths).toEqual(['~/.claude', '~/.claude.json']);
    expect(claude.legacyHost).toBe(false);

    const codex = items.find((i) => i.engineType === 'acp:codex')!;
    expect(codex.installState).toBe('installing');
    expect(codex.installProgress?.percent).toBe(64);
    expect(codex.installed).toBe(false);
    expect(codex.ready).toBe(false);

    const gemini = items.find((i) => i.engineType === 'acp:gemini')!;
    expect(gemini.installState).toBe('installed_external');
    expect(gemini.legacyHost).toBe(true);
    expect(gemini.installable).toBe(false);
    expect(gemini.ready).toBe(true);

    const opencode = items.find((i) => i.engineType === 'acp:opencode')!;
    expect(opencode.installState).toBe('not_installed');
    expect(opencode.legacyHost).toBe(true);
    expect(opencode.installed).toBe(false);

    // Standalone helper recovers properly from failed progress error
    const errored = resolveAcpAgentInstallState(
      makeDescriptor({ presetId: 'codex', id: 'codex', installState: 'not_installed', installable: true }),
      { agentId: 'codex', operation: 'install', phase: 'failed', error: 'EACCES', updatedAt: 200 }
    );
    expect(errored.installState).toBe('not_installed');
    expect(errored.effectiveProgress?.error).toBe('EACCES');
  });

  it('routes all 7 lifecycle RPCs over LAN & Relay, defaults purgeOfficialConfig=true, and updates live SSE progress', async () => {
    const store = new MobileStore({ deviceId: 'mob-acp' });
    const hostId = 'mac-acp';
    const cache = createEmptyHostCache(hostId);
    cache.acpAgents = [
      makeDescriptor({
        engineType: 'acp:codex',
        presetId: 'codex',
        id: 'codex',
        displayName: 'Codex',
        installState: 'not_installed',
        installable: true
      })
    ];
    store.updateSnapshot(
      {
        selectedNodeId: hostId,
        hostDevices: [
          {
            deviceId: hostId,
            name: 'Mac Studio',
            platform: 'macos',
            isHostNode: true,
            online: true,
            lastSeenAt: 1,
            activeRunCount: 0,
            engines: []
          }
        ],
        lanHosts: [
          {
            deviceId: hostId,
            name: 'Mac Studio',
            platform: 'macos',
            host: '127.0.0.1',
            port: 4999,
            token: 'tok',
            online: true,
            lastSeenAt: 1,
            activeRunCount: 0,
            engines: []
          }
        ],
        hostWorkspaces: { [hostId]: cache }
      },
      false
    );

    // 1. Live SSE acp.lifecycle.progress updates workspace cache & clears on completion
    store.ingestRemoteEvent(hostId, {
      projectId: 'p1',
      agentId: '__acp__',
      runId: '',
      seq: 1,
      timestamp: 100,
      payload: {
        type: 'acp.lifecycle.progress',
        progress: {
          agentId: 'codex',
          operation: 'install',
          phase: 'installing',
          percent: 42,
          updatedAt: 100
        }
      } as never
    });
    expect(store.getSnapshot().hostWorkspaces[hostId]?.acpProgressByAgentId?.codex?.percent).toBe(42);
    expect(store.getSnapshot().hostWorkspaces[hostId]?.acpAgents?.[0]?.installState).toBe('installing');

    const subscribeSpy = vi
      .spyOn(store.getLanClient(), 'subscribeProjectEvents')
      .mockImplementation(() => ({ close: vi.fn() }));
    const callRpcSpy = vi.spyOn(store.getLanClient(), 'callRpc').mockImplementation(async (_ep, method, rpcParams) => {
      if (method === 'acp.installAgent') {
        const p = rpcParams as { id: string; registryMirror?: string; enableOnComplete?: boolean };
        expect(p.enableOnComplete).toBe(true);
        expect(p.registryMirror).toBe('npmmirror');
        return {
          installedVersion: '0.1.0',
          agent: makeDescriptor({
            engineType: 'acp:codex',
            presetId: 'codex',
            id: 'codex',
            displayName: 'Codex',
            enabled: true,
            available: true,
            healthStatus: 'ready',
            installState: 'installed_managed',
            installable: true,
            installedVersion: '0.1.0',
            latestVersion: '0.2.0',
            updateAvailable: true,
            registryMirror: 'npmmirror'
          })
        };
      }
      if (method === 'acp.updateAgent') {
        return {
          previousVersion: '0.1.0',
          installedVersion: '0.2.0',
          agent: makeDescriptor({
            engineType: 'acp:codex',
            presetId: 'codex',
            id: 'codex',
            displayName: 'Codex',
            enabled: true,
            available: true,
            healthStatus: 'ready',
            installState: 'installed_managed',
            installable: true,
            installedVersion: '0.2.0',
            latestVersion: '0.2.0',
            updateAvailable: false
          })
        };
      }
      if (method === 'acp.configureAgent') {
        const p = rpcParams as { enabled: boolean };
        return {
          agent: makeDescriptor({
            engineType: 'acp:codex',
            presetId: 'codex',
            id: 'codex',
            displayName: 'Codex',
            enabled: p.enabled,
            available: p.enabled,
            healthStatus: p.enabled ? 'ready' : 'disabled',
            installState: 'installed_managed',
            installable: true,
            installedVersion: '0.2.0'
          })
        };
      }
      if (method === 'acp.uninstallAgent') {
        const p = rpcParams as { id: string; purgeOfficialConfig?: boolean };
        return {
          ok: true,
          removedPaths: p.purgeOfficialConfig ? ['~/.codex'] : [],
          freedBytes: p.purgeOfficialConfig ? 2048 : 1024,
          agent: makeDescriptor({
            engineType: 'acp:codex',
            presetId: 'codex',
            id: 'codex',
            displayName: 'Codex',
            enabled: false,
            available: false,
            healthStatus: 'missing_binary',
            installState: 'not_installed',
            installable: true
          })
        };
      }
      if (method === 'acp.cancelAgentTask') {
        return { ok: true, id: 'codex', cancelled: true };
      }
      if (method === 'acp.setRegistryMirror') {
        const p = rpcParams as { mirror: 'official' | 'npmmirror' };
        return { mirror: p.mirror };
      }
      if (method === 'acp.checkAgentUpdates') {
        return { agents: [], checkedAt: 999, registryMirror: 'official' };
      }
      return {};
    });

    const installRes = await store.installHostAcpAgent(hostId, { id: 'codex', registryMirror: 'npmmirror' });
    expect(subscribeSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: 'all' }),
      expect.any(Function)
    );
    expect(callRpcSpy).toHaveBeenCalledWith(
      expect.anything(),
      'acp.installAgent',
      { id: 'codex', registryMirror: 'npmmirror', enableOnComplete: true },
      undefined,
      900_000
    );
    expect(installRes.agent.installState).toBe('installed_managed');
    expect(store.getSnapshot().hostWorkspaces[hostId]?.acpProgressByAgentId?.codex).toBeUndefined();
    expect(store.getSnapshot().hostWorkspaces[hostId]?.acpRegistryMirror).toBe('npmmirror');

    const mirrorRes = await store.setHostAcpRegistryMirror(hostId, { mirror: 'official' });
    expect(mirrorRes.mirror).toBe('official');
    expect(store.getSnapshot().hostWorkspaces[hostId]?.acpRegistryMirror).toBe('official');

    const updateRes = await store.updateHostAcpAgent(hostId, { id: 'codex' });
    expect(callRpcSpy).toHaveBeenCalledWith(
      expect.anything(),
      'acp.updateAgent',
      { id: 'codex' },
      undefined,
      900_000
    );
    expect(updateRes.agent.installedVersion).toBe('0.2.0');
    expect(updateRes.agent.updateAvailable).toBe(false);

    const toggleRes = await store.toggleHostAcpAgentEnabled(hostId, {
      id: 'codex',
      presetId: 'codex',
      enabled: false
    });
    expect(toggleRes.agent.enabled).toBe(false);
    expect(store.getSnapshot().hostWorkspaces[hostId]?.acpAgents?.[0]?.enabled).toBe(false);

    // Uninstall MUST default purgeOfficialConfig: true when omitted
    const uninstallDefault = await store.uninstallHostAcpAgent(hostId, { id: 'codex' });
    expect(callRpcSpy).toHaveBeenCalledWith(
      expect.anything(),
      'acp.uninstallAgent',
      { id: 'codex', purgeOfficialConfig: true },
      undefined,
      60_000
    );
    expect(uninstallDefault.removedPaths).toEqual(['~/.codex']);

    // Respects explicit purgeOfficialConfig: false
    const uninstallKeep = await store.uninstallHostAcpAgent(hostId, {
      id: 'codex',
      purgeOfficialConfig: false
    });
    expect(callRpcSpy).toHaveBeenCalledWith(
      expect.anything(),
      'acp.uninstallAgent',
      { id: 'codex', purgeOfficialConfig: false },
      undefined,
      60_000
    );
    expect(uninstallKeep.removedPaths).toEqual([]);

    // Cancel clears transient progress state
    store.ingestRemoteEvent(hostId, {
      projectId: 'p1',
      agentId: '__acp__',
      runId: '',
      seq: 2,
      timestamp: 200,
      payload: {
        type: 'acp.lifecycle.progress',
        progress: { agentId: 'codex', operation: 'install', phase: 'downloading', percent: 15, updatedAt: 200 }
      } as never
    });
    const cancelRes = await store.cancelHostAcpTask(hostId, { id: 'codex' });
    expect(cancelRes.cancelled).toBe(true);
    expect(store.getSnapshot().hostWorkspaces[hostId]?.acpProgressByAgentId?.codex).toBeUndefined();

    // Update check also works cleanly over Cloud Relay when LAN endpoint is absent
    store.updateSnapshot({ lanHosts: [] }, false);
    const relaySpy = vi.spyOn(store.getRelayClient(), 'callRpc').mockResolvedValueOnce({
      agents: [],
      checkedAt: 1234,
      registryMirror: 'npmmirror'
    });
    const updCheck = await store.checkHostAcpUpdates(hostId, { forceRefresh: true });
    expect(updCheck.checkedAt).toBe(1234);
    expect(store.getSnapshot().hostWorkspaces[hostId]?.acpRegistryMirror).toBe('npmmirror');
    expect(relaySpy).toHaveBeenCalledWith(hostId, 'acp.checkAgentUpdates', { forceRefresh: true }, 60_000);
  });

  it('treats capability-only online host engines with missing acpAgents as installed_external and ready (P1-4)', () => {
    const items = buildMobileAcpEngineItems({
      acpAgents: [],
      hostOnline: true,
      hostCapabilities: [
        { engineType: 'acp:codex', displayName: 'Codex', available: true },
        { engineType: 'acp:gemini', displayName: 'Gemini', available: false }
      ]
    });
    const codex = items.find((i) => i.engineType === 'acp:codex');
    const gemini = items.find((i) => i.engineType === 'acp:gemini');
    expect(codex).toMatchObject({
      installState: 'installed_external',
      installable: false,
      installed: true,
      enabled: true,
      ready: true,
      legacyHost: true
    });
    expect(gemini).toMatchObject({
      installState: 'not_installed',
      installed: false,
      enabled: false,
      ready: false
    });
  });

  it('aborts LAN Direct RPCs cleanly when timeoutMs expires before fetch resolves (P1-3)', async () => {
    const client = new LanDirectClient({
      fetchImpl: (_url, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        })
    });

    await expect(
      client.callRpc(
        {
          host: '127.0.0.1',
          port: 4999,
          token: 'tok'
        },
        'acp.installAgent',
        { id: 'codex' },
        undefined,
        25
      )
    ).rejects.toThrow('LAN RPC acp.installAgent timed out after 25ms');
  });

  it('opens scope=all LAN SSE stream when no project/agent is selected and ingests acp.lifecycle.progress (P1-2)', () => {
    const store = new MobileStore();
    const hostId = 'mac-sse-zero-proj';
    store.updateSnapshot(
      {
        selectedNodeId: hostId,
        hostDevices: [
          {
            deviceId: hostId,
            name: 'Mac Studio',
            platform: 'macos',
            isHostNode: true,
            online: true,
            lastSeenAt: 1,
            activeRunCount: 0,
            engines: []
          }
        ],
        lanHosts: [
          {
            deviceId: hostId,
            name: 'Mac Studio',
            platform: 'macos',
            host: '127.0.0.1',
            port: 4999,
            token: 'tok',
            online: true,
            lastSeenAt: 1,
            activeRunCount: 0,
            engines: []
          }
        ],
        hostWorkspaces: { [hostId]: createEmptyHostCache(hostId) }
      },
      false
    );

    let onEventCb: ((ev: import('@fugue/protocol').EventEnvelope) => void) | null = null;
    const subscribeSpy = vi
      .spyOn(store.getLanClient(), 'subscribeProjectEvents')
      .mockImplementation((_ep, _params, onEvent) => {
        onEventCb = onEvent;
        return { close: vi.fn() };
      });

    store.ensureHostLifecycleEventStream(hostId);
    expect(subscribeSpy).toHaveBeenCalledTimes(1);
    expect(subscribeSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: 'all' }),
      expect.any(Function)
    );

    onEventCb!({
      projectId: 'proj-general',
      agentId: '__acp__',
      runId: '',
      seq: 10,
      timestamp: 500,
      payload: {
        type: 'acp.lifecycle.progress',
        progress: {
          agentId: 'gemini',
          operation: 'install',
          phase: 'downloading',
          percent: 77,
          updatedAt: 500
        }
      } as never
    });
    expect(store.getSnapshot().hostWorkspaces[hostId]?.acpProgressByAgentId?.gemini?.percent).toBe(77);

    store.ensureHostLifecycleEventStream(hostId);
    expect(subscribeSpy).toHaveBeenCalledTimes(1);
  });
});
