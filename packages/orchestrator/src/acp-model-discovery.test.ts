import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACP_BRIDGE_CAPABILITIES } from '@fugue/bridges';
import { createDaemonAcpController } from './daemon/acp-controller.js';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import { RuntimeSettingsStore } from './runtime-config.js';
import { AgentSessionHost, type SessionBridge } from './session-host.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('ACP model discovery & persistence across restarts', () => {
  it('immediately discovers and persists Codex models + defaultModel on configureAgent(probeNow) and restores them after restart without probing', async () => {
    const dataDir = createTempDir('fugue-orch-data-');
    const codexHome = createTempDir('fugue-orch-codex-');

    writeFileSync(
      path.join(codexHome, 'models_cache.json'),
      JSON.stringify({
        models: [
          {
            slug: 'gpt-6.3-astra',
            display_name: 'GPT-6.3-Astra',
            visibility: 'list',
            default_reasoning_level: 'high',
            supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }]
          },
          {
            slug: 'gpt-6.2-astra',
            display_name: 'GPT-6.2-Astra',
            visibility: 'list',
            supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }]
          },
          {
            slug: 'hidden-model',
            visibility: 'hide'
          }
        ]
      }),
      'utf8'
    );
    writeFileSync(path.join(codexHome, 'config.toml'), 'model = "gpt-6.3-astra"\n', 'utf8');

    const orch1 = new LocalWorkspaceOrchestrator({ dbPath: path.join(dataDir, 'orch.db') });
    const host1 = new AgentSessionHost({ orchestrator: orch1 });
    const settings1 = new RuntimeSettingsStore({ dataDir });

    const stubBridgeFactory = (cfg: { engineType: Exclude<import('@fugue/protocol').AgentEngineType, 'native'> }): SessionBridge => ({
      engineType: cfg.engineType,
      capabilities: { ...ACP_BRIDGE_CAPABILITIES },
      isAvailable: async () => true,
      async *dispatchPrompt() {}
    });

    const controller1 = createDaemonAcpController({
      runtimeSettings: settings1,
      sessionHost: host1,
      acpBridgeFactory: stubBridgeFactory,
      diagnoseHealth: async (target) => ({
        presetId: typeof target === 'string' ? target : (target.presetId ?? 'codex'),
        displayName: 'Codex',
        status: 'available',
        command: 'codex',
        detail: 'Codex ready (0.179.0)'
      }),
      onCapabilitiesChanged: vi.fn()
    });

    const configured = await controller1.configureAgent({
      id: 'codex',
      presetId: 'codex',
      enabled: true,
      env: { CODEX_HOME: codexHome },
      probeNow: true
    });

    expect(configured.available).toBe(true);
    expect(configured.healthStatus).toBe('ready');
    expect(configured.defaultModel).toBe('gpt-6.3-astra');
    expect(configured.discoveredModels).toEqual([
      {
        modelId: 'gpt-6.3-astra',
        name: 'GPT-6.3-Astra',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'high'
      },
      {
        modelId: 'gpt-6.2-astra',
        name: 'GPT-6.2-Astra',
        supportedReasoningEfforts: ['low', 'high']
      }
    ]);

    host1.close();
    orch1.close();

    // Simulate full daemon restart: cold listAgents({ probeNow: false }) MUST return persisted models & defaultModel
    const orch2 = new LocalWorkspaceOrchestrator({ dbPath: path.join(dataDir, 'orch.db') });
    const host2 = new AgentSessionHost({ orchestrator: orch2 });
    const settings2 = new RuntimeSettingsStore({ dataDir });
    const diagnoseSpy = vi.fn();

    const controller2 = createDaemonAcpController({
      runtimeSettings: settings2,
      sessionHost: host2,
      acpBridgeFactory: stubBridgeFactory,
      diagnoseHealth: diagnoseSpy,
      onCapabilitiesChanged: vi.fn()
    });

    const listedAfterRestart = await controller2.listAgents({ probeNow: false });
    const restoredCodex = listedAfterRestart.find((a) => a.id === 'codex');
    expect(diagnoseSpy).not.toHaveBeenCalled();
    expect(restoredCodex?.defaultModel).toBe('gpt-6.3-astra');
    expect(restoredCodex?.discoveredModels?.map((m) => m.modelId)).toEqual([
      'gpt-6.3-astra',
      'gpt-6.2-astra'
    ]);
    expect(restoredCodex?.discoveredModels?.[0]?.supportedReasoningEfforts).toEqual([
      'low',
      'medium',
      'high',
      'xhigh'
    ]);

    host2.close();
    orch2.close();
  });

  it('probes and persists discoveredModels + configOptions for native ACP CLIs on probeAgents', async () => {
    const dataDir = createTempDir('fugue-orch-acp-probe-');
    const orch = new LocalWorkspaceOrchestrator({ dbPath: path.join(dataDir, 'orch.db') });
    const host = new AgentSessionHost({ orchestrator: orch });
    const settings = new RuntimeSettingsStore({ dataDir });

    const probeMetadataSpy = vi.fn(async () => ({
      defaultModel: 'opencode-sonnet',
      models: [
        { modelId: 'opencode-sonnet', name: 'OpenCode Sonnet' },
        { modelId: 'opencode-opus', name: 'OpenCode Opus' }
      ],
      configOptions: [
        {
          id: 'thought_level',
          name: 'Reasoning',
          category: 'thought_level',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' }
          ]
        }
      ]
    }));

    const controller = createDaemonAcpController({
      runtimeSettings: settings,
      sessionHost: host,
      acpBridgeFactory: (cfg) => ({
        engineType: cfg.engineType,
        capabilities: { ...ACP_BRIDGE_CAPABILITIES },
        isAvailable: async () => true,
        probeMetadata: probeMetadataSpy,
        async *dispatchPrompt() {}
      }),
      diagnoseHealth: async (target) => ({
        presetId: typeof target === 'string' ? target : (target.presetId ?? 'opencode'),
        displayName: 'OpenCode',
        status: 'available',
        command: 'opencode',
        detail: 'OpenCode ready'
      }),
      onCapabilitiesChanged: vi.fn()
    });

    const probed = await controller.probeAgents!({ presetIds: ['opencode'], enableReady: true });
    const oc = probed.agents.find((a) => a.id === 'opencode');
    expect(probeMetadataSpy).toHaveBeenCalledTimes(1);
    expect(oc?.defaultModel).toBe('opencode-sonnet');
    expect(oc?.discoveredModels?.map((m) => m.modelId)).toEqual(['opencode-sonnet', 'opencode-opus']);
    expect(oc?.discoveredConfigOptions?.[0]?.id).toBe('thought_level');

    const stored = settings.getStoredAcpAgent('opencode');
    expect(stored?.discoveredModels?.map((m) => m.modelId)).toEqual(['opencode-sonnet', 'opencode-opus']);
    expect(stored?.discoveredConfigOptions?.[0]?.id).toBe('thought_level');

    host.close();
    orch.close();
  });
});
