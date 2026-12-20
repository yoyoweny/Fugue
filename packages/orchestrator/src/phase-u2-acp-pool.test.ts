import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AcpBridge,
  AcpProcessPool,
  computeDefaultAcpPoolMaxProcesses,
  type BridgeDispatchParams,
  type ExternalRuntimeBridge
} from '@fugue/bridges';
import {
  DEFAULT_GENERAL_USER_PREFERENCES,
  createEventEnvelope,
  type AcpAgentDescriptor,
  type EventEnvelope,
  type GeneralUserPreferences,
  type SessionGetHistoryRpcResult
} from '@fugue/protocol';
import {
  AgentSessionHost,
  LocalDaemonGateway,
  LocalWorkspaceOrchestrator,
  OrchestratorStore,
  RuntimeSettingsStore
} from './index.js';
import { createDaemonAcpController } from './daemon/acp-controller.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

const MOCK_ACP_SERVER_SCRIPT = `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const logFile = process.env.MOCK_LOG_FILE || '';
const engineName = process.env.MOCK_ENGINE_NAME || 'mock-acp';
const loadSession = process.env.MOCK_LOAD_SESSION !== '0';
const loadFail = process.env.MOCK_LOAD_FAIL === '1';
const advertiseModes = process.env.MOCK_ADVERTISE_MODES !== '0';
const emitUpdates = process.env.MOCK_EMIT_UPDATES === '1';
const cancelMode = process.env.MOCK_CANCEL_MODE || 'none';
const holdMs = Number(process.env.MOCK_HOLD_MS || '0');

let sessionSeq = 0;
let currentModelId = engineName + '-default-model';
let currentModeId = 'build';
let configOptions = [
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
  },
  {
    id: 'verbosity',
    name: 'Verbosity',
    currentValue: 'normal',
    options: [
      { value: 'normal', name: 'Normal' },
      { value: 'concise', name: 'Concise' }
    ]
  }
];
const availableModels = [
  { modelId: engineName + '-default-model', name: engineName + ' Default' },
  { modelId: engineName + '-pro-model', name: engineName + ' Pro' }
];
let pendingPromptId = null;

function log(entry) {
  if (!logFile) return;
  appendFileSync(logFile, JSON.stringify({ pid: process.pid, engine: engineName, ...entry }) + '\\n');
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

log({ event: 'spawn' });

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  const { id, method, params } = msg;
  log({ event: 'rpc', method, params });

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession },
        agentInfo: { name: engineName, version: '1.0.0' }
      }
    });
    return;
  }

  if (method === 'session/new') {
    sessionSeq += 1;
    const sessionId = 'ses_' + engineName + '_' + process.pid + '_' + sessionSeq;
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId,
        models: { currentModelId, availableModels },
        ...(advertiseModes
          ? {
              modes: {
                currentModeId,
                availableModes: [
                  { id: 'build', name: 'Build' },
                  { id: 'plan', name: 'Plan' }
                ]
              }
            }
          : {}),
        configOptions
      }
    });
    return;
  }

  if (method === 'session/load') {
    if (loadFail) {
      send({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Session expired on disk' } });
      return;
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: params.sessionId,
        models: { currentModelId, availableModels },
        ...(advertiseModes
          ? {
              modes: {
                currentModeId,
                availableModes: [
                  { id: 'build', name: 'Build' },
                  { id: 'plan', name: 'Plan' }
                ]
              }
            }
          : {}),
        configOptions
      }
    });
    return;
  }

  if (method === 'session/set_model') {
    currentModelId = params.modelId;
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'session/set_mode') {
    currentModeId = params.modeId;
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'session/set_config_option') {
    configOptions = configOptions.map((o) =>
      o.id === params.configId ? { ...o, currentValue: params.value } : o
    );
    send({ jsonrpc: '2.0', id, result: { configOptions } });
    return;
  }

  if (method === 'session/cancel') {
    if (cancelMode === 'graceful' && pendingPromptId !== null) {
      const replyId = pendingPromptId;
      pendingPromptId = null;
      send({ jsonrpc: '2.0', id: replyId, result: { stopReason: 'cancelled' } });
    }
    return;
  }

  if (method === 'session/prompt') {
    const promptText = Array.isArray(params?.prompt)
      ? params.prompt.map((p) => p.text || '').join('')
      : '';
    if (
      (cancelMode === 'graceful' || cancelMode === 'hang') &&
      promptText.includes('HOLD_FOR_CANCEL')
    ) {
      pendingPromptId = id;
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Working...' }
          }
        }
      });
      return;
    }

    const completeTurn = () => {
      if (emitUpdates) {
        currentModeId = 'plan';
        configOptions = configOptions.map((o) =>
          o.id === 'verbosity' ? { ...o, currentValue: 'concise' } : o
        );
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: params.sessionId,
            update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' }
          }
        });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: params.sessionId,
            update: { sessionUpdate: 'config_option_update', configOptions }
          }
        });
      }
      const lastPromptLine =
        promptText
          .split('\\n')
          .map((s) => s.trim())
          .filter(Boolean)
          .at(-1) || '';
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: '[' + engineName + ':' + currentModelId + '] ' + lastPromptLine
            }
          }
        }
      });
      send({
        jsonrpc: '2.0',
        id,
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 12, outputTokens: 8 }
        }
      });
    };

    if (holdMs > 0) {
      setTimeout(completeTurn, holdMs);
    } else {
      completeTurn();
    }
    return;
  }

  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method ' + method } });
  }
});
`;

interface MockLogRecord {
  pid: number;
  engine: string;
  event: 'spawn' | 'rpc';
  method?: string;
  params?: Record<string, unknown>;
}

async function readMockLog(logPath: string): Promise<MockLogRecord[]> {
  try {
    const raw = await readFile(logPath, 'utf8');
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as MockLogRecord);
  } catch {
    return [];
  }
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5_000,
  intervalMs = 25
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function createHarness(
  root: string,
  options?: {
    pool?: AcpProcessPool;
    getGeneralPreferences?: () => GeneralUserPreferences;
    now?: () => number;
  }
) {
  const store = new OrchestratorStore(path.join(root, 'orchestrator.sqlite'));
  const orchestrator = new LocalWorkspaceOrchestrator({ store, ...(options?.now ? { now: options.now } : {}) });
  const host = new AgentSessionHost({
    orchestrator,
    enableBridgeFallbackToNative: false,
    ...(options?.pool ? { acpProcessPool: options.pool } : {}),
    ...(options?.getGeneralPreferences ? { getGeneralPreferences: options.getGeneralPreferences } : {}),
    ...(options?.now ? { now: options.now } : {})
  });
  return { store, orchestrator, host };
}

function makeMockAcpBridge(params: {
  engineType: 'acp:claude-code' | 'acp:codex' | 'acp:gemini' | 'acp:dsh';
  scriptPath: string;
  logFile: string;
  engineName: string;
  pool: AcpProcessPool;
  env?: Record<string, string>;
  cancelGraceMs?: number;
  fallbackToCodexExec?: boolean;
  codexFallbackBridge?: ExternalRuntimeBridge;
}): AcpBridge {
  const presetId =
    params.engineType === 'acp:claude-code'
      ? 'claude-code'
      : params.engineType === 'acp:codex'
        ? 'codex'
        : params.engineType === 'acp:gemini'
          ? 'gemini'
          : 'dsh';
  return new AcpBridge({
    engineType: params.engineType,
    presetId,
    command: process.execPath,
    args: [params.scriptPath],
    env: {
      MOCK_LOG_FILE: params.logFile,
      MOCK_ENGINE_NAME: params.engineName,
      ...(params.env ?? {})
    },
    processPool: params.pool,
    ...(params.cancelGraceMs !== undefined ? { cancelGraceMs: params.cancelGraceMs } : {}),
    ...(params.fallbackToCodexExec !== undefined
      ? { fallbackToCodexExec: params.fallbackToCodexExec }
      : {}),
    ...(params.codexFallbackBridge !== undefined
      ? { codexFallbackBridge: params.codexFallbackBridge }
      : {})
  });
}

describe('Phase U2: Persistent AcpProcessPool, 3-mode delta sync, dynamic controls & anti-split-brain', () => {
  it('reuses warm pooled subprocess across same-engine turns and surfaces live acpHandleState in session.getHistory', async () => {
    const root = await makeTempDir('fugue-u2-warm-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const logFile = path.join(root, 'claude.log.jsonl');
    await writeFile(scriptPath, MOCK_ACP_SERVER_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const { store, orchestrator, host } = createHarness(root, { pool });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      emitBeaconToStdout: false
    });

    try {
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile,
          engineName: 'claude',
          pool
        })
      );

      const project = await orchestrator.registerProject('WarmProj', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Lead',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Turn 1: hello' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Turn 2: follow up' });

      const logs = await readMockLog(logFile);
      const spawns = logs.filter((l) => l.event === 'spawn');
      const sessionNews = logs.filter((l) => l.event === 'rpc' && l.method === 'session/new');
      const prompts = logs.filter((l) => l.event === 'rpc' && l.method === 'session/prompt');

      expect(spawns).toHaveLength(1);
      expect(sessionNews).toHaveLength(1);
      expect(prompts).toHaveLength(2);
      expect(prompts[0]!.pid).toBe(prompts[1]!.pid);
      const secondPromptText = ((prompts[1]!.params?.prompt as Array<{ text: string }>)[0]!).text;
      expect(secondPromptText).toBe('Turn 2: follow up');

      const history = (await gateway.invokeRpcMethod('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      })) as SessionGetHistoryRpcResult;
      expect(history.acpHandleState?.warm).toBe(true);
      expect(history.acpHandleState?.lastHandoffMode).toBe('reuse_warm');
      expect(history.acpHandleState?.lastSyncedTurn).toBe(2);
      expect(history.acpHandleState?.availableModels?.map((m) => m.modelId)).toEqual([
        'claude-default-model',
        'claude-pro-model'
      ]);
      expect(history.acpHandleState?.acpSessionId).toMatch(/^ses_claude_/);
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('executes Claude -> Codex -> Claude roundtrip across warm delta_catchup, evicted session/load, load error fallback, and loadSession=false downgrade', async () => {
    const root = await makeTempDir('fugue-u2-roundtrip-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const claudeLog = path.join(root, 'claude.jsonl');
    const codexLog = path.join(root, 'codex.jsonl');
    const geminiLog = path.join(root, 'gemini.jsonl');
    await writeFile(scriptPath, MOCK_ACP_SERVER_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const { store, orchestrator, host } = createHarness(root, { pool });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      emitBeaconToStdout: false
    });

    try {
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: claudeLog,
          engineName: 'claude',
          pool
        })
      );
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:codex',
          scriptPath,
          logFile: codexLog,
          engineName: 'codex',
          pool
        })
      );
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:gemini',
          scriptPath,
          logFile: geminiLog,
          engineName: 'gemini',
          pool,
          env: { MOCK_LOAD_SESSION: '0' }
        })
      );

      const project = await orchestrator.registerProject('Roundtrip', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Architect',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      // Turn 1 & Turn 2 on Claude (warm reuse)
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'ALPHA_TURN_1_SECRET' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'BETA_TURN_2_SECRET' });

      // Turn 3 on Codex -> full_projection containing Turn 1 & Turn 2 + persisted handoffSummary
      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:codex', modelId: 'acp:codex' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'GAMMA_TURN_3_CODEX' });

      const codexPrompts = (await readMockLog(codexLog)).filter((l) => l.method === 'session/prompt');
      expect(codexPrompts).toHaveLength(1);
      const t3Prompt = ((codexPrompts[0]!.params?.prompt as Array<{ text: string }>)[0]!).text;
      expect(t3Prompt).toContain('ALPHA_TURN_1_SECRET');
      expect(t3Prompt).toContain('BETA_TURN_2_SECRET');
      expect(t3Prompt).toContain('GAMMA_TURN_3_CODEX');

      const historyAfterT3 = (await gateway.invokeRpcMethod('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      })) as SessionGetHistoryRpcResult;
      const t3Assistant = historyAfterT3.messages.filter((m) => m.role === 'assistant').at(-1);
      expect(t3Assistant?.handoffSummary?.handoffMode).toBe('full_projection');
      expect(t3Assistant?.handoffSummary?.fromEngineType).toBe('acp:claude-code');
      expect(t3Assistant?.handoffSummary?.syncedTurnCount).toBe(2);

      // (a) Turn 4 back on Claude while still warm -> delta_catchup injecting ONLY Turn 3!
      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:claude-code', modelId: 'acp:claude-code' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'DELTA_TURN_4_CLAUDE' });

      const claudeLogsAfterT4 = await readMockLog(claudeLog);
      expect(claudeLogsAfterT4.filter((l) => l.event === 'spawn')).toHaveLength(1);
      expect(claudeLogsAfterT4.filter((l) => l.method === 'session/new')).toHaveLength(1);
      const t4Prompt = ((claudeLogsAfterT4.filter((l) => l.method === 'session/prompt')[2]!.params?.prompt as Array<{ text: string }>)[0]!).text;
      expect(t4Prompt).toContain('GAMMA_TURN_3_CODEX');
      expect(t4Prompt).not.toContain('ALPHA_TURN_1_SECRET');
      expect(t4Prompt).not.toContain('BETA_TURN_2_SECRET');

      const historyAfterT4 = (await gateway.invokeRpcMethod('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      })) as SessionGetHistoryRpcResult;
      expect(historyAfterT4.acpHandleState?.lastHandoffMode).toBe('delta_catchup');
      const t4Assistant = historyAfterT4.messages.filter((m) => m.role === 'assistant').at(-1);
      expect(t4Assistant?.handoffSummary?.handoffMode).toBe('delta_catchup');
      expect(t4Assistant?.handoffSummary?.syncedTurnCount).toBe(1);

      // (b) Evict Claude warm process, run Turn 5 on Codex, then return to Claude for Turn 6 -> session/load + delta_catchup!
      await host.evictBridgeSessions(agent.agentId, 'acp:claude-code');
      const historyWhileEvicted = (await gateway.invokeRpcMethod('session.getHistory', {
        projectId: project.projectId,
        agentId: agent.agentId
      })) as SessionGetHistoryRpcResult;
      expect(historyWhileEvicted.acpHandleState?.warm).toBe(false);

      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:codex', modelId: 'acp:codex' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'EPSILON_TURN_5_CODEX' });

      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:claude-code', modelId: 'acp:claude-code' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'ZETA_TURN_6_CLAUDE' });

      const claudeLogsAfterT6 = await readMockLog(claudeLog);
      expect(claudeLogsAfterT6.filter((l) => l.event === 'spawn')).toHaveLength(2);
      expect(claudeLogsAfterT6.filter((l) => l.method === 'session/load')).toHaveLength(1);
      const t6Prompt = ((claudeLogsAfterT6.filter((l) => l.method === 'session/prompt')[3]!.params?.prompt as Array<{ text: string }>)[0]!).text;
      expect(t6Prompt).toContain('EPSILON_TURN_5_CODEX');
      expect(t6Prompt).not.toContain('ALPHA_TURN_1_SECRET');

      // (c-i) Evict Claude + make session/load fail -> graceful downgrade to session/new + full_projection
      await host.evictBridgeSessions(agent.agentId, 'acp:claude-code');
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: claudeLog,
          engineName: 'claude',
          pool,
          env: { MOCK_LOAD_FAIL: '1' }
        })
      );
      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:codex', modelId: 'acp:codex' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'ETA_TURN_7_CODEX' });

      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:claude-code', modelId: 'acp:claude-code' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'THETA_TURN_8_CLAUDE' });

      const claudeLogsAfterT8 = await readMockLog(claudeLog);
      expect(claudeLogsAfterT8.filter((l) => l.method === 'session/load')).toHaveLength(2);
      expect(claudeLogsAfterT8.filter((l) => l.method === 'session/new')).toHaveLength(2);
      const t8Prompt = ((claudeLogsAfterT8.filter((l) => l.method === 'session/prompt')[4]!.params?.prompt as Array<{ text: string }>)[0]!).text;
      expect(t8Prompt).toContain('ETA_TURN_7_CODEX');
      expect(t8Prompt).toContain('ALPHA_TURN_1_SECRET');

      // (c-ii) Engine advertising loadSession=false: after eviction + intervening turn, skips session/load and uses full_projection
      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:gemini', modelId: 'acp:gemini' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'IOTA_TURN_9_GEMINI' });
      await host.evictBridgeSessions(agent.agentId, 'acp:gemini');
      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:codex', modelId: 'acp:codex' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'KAPPA_TURN_10_CODEX' });
      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:gemini', modelId: 'acp:gemini' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'LAMBDA_TURN_11_GEMINI' });

      const geminiLogs = await readMockLog(geminiLog);
      expect(geminiLogs.filter((l) => l.method === 'session/load')).toHaveLength(0);
      expect(geminiLogs.filter((l) => l.method === 'session/new')).toHaveLength(2);
      const lastGeminiPrompt = ((geminiLogs.filter((l) => l.method === 'session/prompt').at(-1)!.params?.prompt as Array<{ text: string }>)[0]!).text;
      expect(lastGeminiPrompt).toContain('KAPPA_TURN_10_CODEX');
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('applies dynamic set_model, set_mode (native vs plan fallback prefix), set_config_option, incoming updates, and acp.listAgents discovery', async () => {
    const root = await makeTempDir('fugue-u2-controls-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const claudeLog = path.join(root, 'claude.jsonl');
    const dshLog = path.join(root, 'dsh.jsonl');
    await writeFile(scriptPath, MOCK_ACP_SERVER_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const { store, orchestrator, host } = createHarness(root, { pool });
    const runtimeSettings = new RuntimeSettingsStore({ dataDir: root });
    await runtimeSettings.upsertStoredAcpAgent({
      id: 'claude-code',
      presetId: 'claude-code',
      enabled: true,
      command: process.execPath,
      args: [scriptPath]
    });
    const claudeBridge = makeMockAcpBridge({
      engineType: 'acp:claude-code',
      scriptPath,
      logFile: claudeLog,
      engineName: 'claude',
      pool,
      env: { MOCK_EMIT_UPDATES: '1' }
    });
    const dshNoModesBridge = makeMockAcpBridge({
      engineType: 'acp:dsh',
      scriptPath,
      logFile: dshLog,
      engineName: 'dsh',
      pool,
      env: { MOCK_ADVERTISE_MODES: '0' }
    });
    host.registerBridge(claudeBridge);
    host.registerBridge(dshNoModesBridge);

    const acpController = createDaemonAcpController({
      runtimeSettings,
      sessionHost: host,
      acpBridgeFactory: () => claudeBridge,
      onCapabilitiesChanged: () => {}
    });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      acpController,
      emitBeaconToStdout: false
    });

    try {
      const project = await orchestrator.registerProject('Controls', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'ControlAgent',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      // Turn 1 discovers models/modes/configOptions and emits incoming current_mode_update + config_option_update
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Discover capabilities' });

      const handleAfterT1 = store.getEngineHandle(agent.agentId, 'acp:claude-code');
      expect(handleAfterT1?.currentModeId).toBe('plan');
      expect(handleAfterT1?.configOptions?.find((o) => o.id === 'verbosity')?.currentValue).toBe('concise');

      const listRes = (await gateway.invokeRpcMethod('acp.listAgents', {})) as {
        agents: AcpAgentDescriptor[];
      };
      const claudeDesc = listRes.agents.find((d) => d.engineType === 'acp:claude-code');
      expect(claudeDesc?.discoveredModels?.map((m) => m.modelId)).toEqual([
        'claude-default-model',
        'claude-pro-model'
      ]);
      expect(claudeDesc?.discoveredConfigOptions?.find((o) => o.id === 'verbosity')?.currentValue).toBe(
        'concise'
      );

      // Turn 2 switches model, mode (build -> plan tested cleanly), reasoningEffort, and configOptions on warm session
      await gateway.invokeRpcMethod('agent.updateConfig', {
        agentId: agent.agentId,
        modelId: 'claude-pro-model',
        acpConfigOptions: { verbosity: 'normal' }
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Plan the refactor',
        executionMode: 'plan',
        reasoningEffort: 'high'
      });

      const claudeLogs = await readMockLog(claudeLog);
      expect(claudeLogs.filter((l) => l.event === 'spawn')).toHaveLength(1);
      expect(claudeLogs.some((l) => l.method === 'session/set_model' && l.params?.modelId === 'claude-pro-model')).toBe(
        true
      );
      expect(
        claudeLogs.some(
          (l) =>
            l.method === 'session/set_config_option' &&
            l.params?.configId === 'thought_level' &&
            l.params?.value === 'high'
        )
      ).toBe(true);
      expect(
        claudeLogs.some(
          (l) =>
            l.method === 'session/set_config_option' &&
            l.params?.configId === 'verbosity' &&
            l.params?.value === 'normal'
        )
      ).toBe(true);
      const t2Prompt = ((claudeLogs.filter((l) => l.method === 'session/prompt')[1]!.params?.prompt as Array<{ text: string }>)[0]!).text;
      // Native plan mode already active -> must NOT inject fallback prefix
      expect(t2Prompt).not.toContain('[Execution Mode: PLAN (Read-Only)]');

      // Now test native session/set_mode call transitioning to build
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Apply edits now',
        executionMode: 'build'
      });
      const claudeLogsT3 = await readMockLog(claudeLog);
      expect(claudeLogsT3.some((l) => l.method === 'session/set_mode' && l.params?.modeId === 'build')).toBe(
        true
      );

      // Engine without advertised modes falls back cleanly to BRIDGE_PLAN_MODE_PREFIX
      const dshAgent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'DshNoModes',
        engineType: 'acp:dsh',
        modelId: 'acp:dsh'
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: dshAgent.agentId,
        prompt: 'Inspect architecture',
        executionMode: 'plan'
      });
      const dshPrompts = (await readMockLog(dshLog)).filter((l) => l.method === 'session/prompt');
      const dshPromptText = ((dshPrompts[0]!.params?.prompt as Array<{ text: string }>)[0]!).text;
      expect(dshPromptText).toContain('[Execution Mode: PLAN (Read-Only)]');
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('preserves warm session on graceful session/cancel and escalates to kill + eviction when child hangs', async () => {
    const root = await makeTempDir('fugue-u2-cancel-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const gracefulLog = path.join(root, 'graceful.jsonl');
    const hangLog = path.join(root, 'hang.jsonl');
    await writeFile(scriptPath, MOCK_ACP_SERVER_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const { store, orchestrator, host } = createHarness(root, { pool });

    try {
      const project = await orchestrator.registerProject('CancelProj', workspace);

      // (a) Graceful cancel keeps warm process alive
      const gracefulAgent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Graceful',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: gracefulLog,
          engineName: 'claude',
          pool,
          cancelGraceMs: 2_000,
          env: { MOCK_CANCEL_MODE: 'graceful' }
        })
      );

      const sent = await host.sendPrompt({
        projectId: project.projectId,
        agentId: gracefulAgent.agentId,
        prompt: 'HOLD_FOR_CANCEL: Long running prompt'
      });
      await waitForCondition(async () =>
        (await readMockLog(gracefulLog)).some((l) => l.method === 'session/prompt')
      );
      await host.abortAgent({ projectId: project.projectId, agentId: gracefulAgent.agentId, runId: sent.runId });
      await host.waitForAgentIdle(gracefulAgent.agentId);

      const gracefulLogsAfterAbort = await readMockLog(gracefulLog);
      expect(gracefulLogsAfterAbort.some((l) => l.method === 'session/cancel')).toBe(true);
      expect(pool.hasWarm(gracefulAgent.agentId, 'acp:claude-code', workspace)).toBe(true);

      // Next turn on same graceful agent reuses the exact same warm child & session!
      await host.runAgent({
        projectId: project.projectId,
        agentId: gracefulAgent.agentId,
        prompt: 'Follow up after graceful cancel'
      });
      const gracefulLogsAfterNext = await readMockLog(gracefulLog);
      expect(gracefulLogsAfterNext.filter((l) => l.event === 'spawn')).toHaveLength(1);
      expect(gracefulLogsAfterNext.filter((l) => l.method === 'session/new')).toHaveLength(1);
      expect(gracefulLogsAfterNext.filter((l) => l.method === 'session/prompt')).toHaveLength(2);

      // (b) Hanging child escalates after cancelGraceMs -> killed + evicted, next turn spawns fresh child
      const hangAgent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Hanging',
        engineType: 'acp:codex',
        modelId: 'acp:codex'
      });
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:codex',
          scriptPath,
          logFile: hangLog,
          engineName: 'codex',
          pool,
          cancelGraceMs: 200,
          env: { MOCK_CANCEL_MODE: 'hang' }
        })
      );

      const sentHang = await host.sendPrompt({
        projectId: project.projectId,
        agentId: hangAgent.agentId,
        prompt: 'HOLD_FOR_CANCEL: Stuck prompt'
      });
      await waitForCondition(async () =>
        (await readMockLog(hangLog)).some((l) => l.method === 'session/prompt')
      );
      await host.abortAgent({ projectId: project.projectId, agentId: hangAgent.agentId, runId: sentHang.runId });
      await host.waitForAgentIdle(hangAgent.agentId);

      expect(pool.hasWarm(hangAgent.agentId, 'acp:codex', workspace)).toBe(false);

      // Next turn on healthy child spawns a second process
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:codex',
          scriptPath,
          logFile: hangLog,
          engineName: 'codex',
          pool
        })
      );
      await host.runAgent({
        projectId: project.projectId,
        agentId: hangAgent.agentId,
        prompt: 'Recovered prompt'
      });
      const hangLogs = await readMockLog(hangLog);
      expect(hangLogs.filter((l) => l.event === 'spawn')).toHaveLength(2);
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('enforces RAM-tier default caps, IDLE-only LRU eviction (never busy), idle TTL expiry, and dispose() teardown', async () => {
    const GiB = 1024 * 1024 * 1024;
    expect(computeDefaultAcpPoolMaxProcesses(8 * GiB)).toBe(2);
    expect(computeDefaultAcpPoolMaxProcesses(16 * GiB)).toBe(2);
    expect(computeDefaultAcpPoolMaxProcesses(24 * GiB)).toBe(3);
    expect(computeDefaultAcpPoolMaxProcesses(32 * GiB)).toBe(4);
    expect(computeDefaultAcpPoolMaxProcesses(64 * GiB)).toBe(4);

    const root = await makeTempDir('fugue-u2-pool-lru-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const logA = path.join(root, 'lru.jsonl');
    await writeFile(scriptPath, MOCK_ACP_SERVER_SCRIPT, 'utf8');

    let clockMs = 1_000_000;
    const pool = new AcpProcessPool({
      maxWarmProcesses: 2,
      idleTtlMs: 12 * 60_000,
      now: () => clockMs,
      sweepIntervalMs: 0
    });
    const { store, orchestrator, host } = createHarness(root, { pool, now: () => clockMs });

    try {
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: logA,
          engineName: 'claude',
          pool,
          env: { MOCK_HOLD_MS: '120' }
        })
      );

      const project = await orchestrator.registerProject('PoolProj', workspace);
      const a1 = await orchestrator.createAgent({ projectId: project.projectId, displayName: 'A1', engineType: 'acp:claude-code', modelId: 'acp:claude-code' });
      const a2 = await orchestrator.createAgent({ projectId: project.projectId, displayName: 'A2', engineType: 'acp:claude-code', modelId: 'acp:claude-code' });
      const a3 = await orchestrator.createAgent({ projectId: project.projectId, displayName: 'A3', engineType: 'acp:claude-code', modelId: 'acp:claude-code' });

      await host.runAgent({ projectId: project.projectId, agentId: a1.agentId, prompt: 'warm a1' });
      clockMs += 1_000;
      await host.runAgent({ projectId: project.projectId, agentId: a2.agentId, prompt: 'warm a2' });
      expect(pool.getStats()).toMatchObject({ total: 2, idle: 2, busy: 0 });

      // Start A2 (making A2 busy!) and concurrently launch A3 -> LRU must evict IDLE A1, NEVER busy A2!
      clockMs += 1_000;
      const runA2 = host.runAgent({ projectId: project.projectId, agentId: a2.agentId, prompt: 'busy a2' });
      const runA3 = host.runAgent({ projectId: project.projectId, agentId: a3.agentId, prompt: 'new a3' });
      const [resA2, resA3] = await Promise.all([runA2, runA3]);
      expect(resA2.finalLifecycleState).toBe('WAITING');
      expect(resA3.finalLifecycleState).toBe('WAITING');
      expect(pool.hasWarm(a1.agentId, 'acp:claude-code', workspace)).toBe(false);
      expect(pool.hasWarm(a2.agentId, 'acp:claude-code', workspace)).toBe(true);
      expect(pool.hasWarm(a3.agentId, 'acp:claude-code', workspace)).toBe(true);

      // Advance clock past 12 min idle TTL -> evicts all expired idle entries cleanly
      clockMs += 13 * 60_000;
      expect(pool.evictExpiredIdle()).toBe(2);
      expect(pool.getStats().total).toBe(0);

      // Warm one more and verify dispose() kills it completely
      await host.runAgent({ projectId: project.projectId, agentId: a1.agentId, prompt: 'before dispose' });
      expect(pool.getStats().total).toBe(1);
      await pool.dispose();
      expect(pool.getStats().total).toBe(0);
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('enforces anti-split-brain eviction on Rewind, Fork isolation, Worktree/cwd switch, Agent delete, and Manual session.compact', async () => {
    const root = await makeTempDir('fugue-u2-evict-');
    const workspace = path.join(root, 'repo');
    const worktreeDir = path.join(root, 'wt-1');
    await mkdir(workspace, { recursive: true });
    await mkdir(worktreeDir, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const claudeLog = path.join(root, 'claude.jsonl');
    await writeFile(scriptPath, MOCK_ACP_SERVER_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const { store, orchestrator, host } = createHarness(root, { pool });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      emitBeaconToStdout: false
    });

    try {
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: claudeLog,
          engineName: 'claude',
          pool
        })
      );

      const project = await orchestrator.registerProject('EvictProj', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Primary',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'First turn' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Second turn' });
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', workspace)).toBe(true);

      // 1. Fork isolation: forked agent does NOT inherit warm process or acpSessionId
      const forked = await host.forkAgent({ agentId: agent.agentId, displayName: 'Forked' });
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', workspace)).toBe(true);
      expect(pool.hasWarm(forked.agentId, 'acp:claude-code', workspace)).toBe(false);
      expect(store.getEngineHandle(forked.agentId, 'acp:claude-code')).toBeUndefined();
      await host.runAgent({ projectId: project.projectId, agentId: forked.agentId, prompt: 'Forked follow up' });
      expect(pool.hasWarm(forked.agentId, 'acp:claude-code', workspace)).toBe(true);

      // 2. Agent delete via RPC evicts warm process immediately
      await gateway.invokeRpcMethod('agent.delete', { agentId: forked.agentId });
      expect(pool.hasWarm(forked.agentId, 'acp:claude-code', workspace)).toBe(false);

      // 3. Rewind evicts warm process and clears SQLite acpSessionId
      const msgs = store.listAgentMessages(agent.agentId);
      const secondUserMsg = msgs.filter((m) => m.role === 'user')[1]!;
      await host.rewindToMessage({ projectId: project.projectId, agentId: agent.agentId, messageId: secondUserMsg.id });
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', workspace)).toBe(false);
      expect(store.getEngineHandle(agent.agentId, 'acp:claude-code')?.acpSessionId).toBeUndefined();

      // Re-warm agent
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Post-rewind turn' });
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', workspace)).toBe(true);

      // 4. Manual session.compact evicts warm process and invalidates SQLite handle
      const compactRes = await host.compactSession({ projectId: project.projectId, agentId: agent.agentId });
      expect(compactRes.compacted).toBe(true);
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', workspace)).toBe(false);
      expect(store.getEngineHandle(agent.agentId, 'acp:claude-code')?.acpSessionId).toBeUndefined();

      // Re-warm agent, then switch worktree/cwd
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Pre-worktree turn' });
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', workspace)).toBe(true);

      // 5. Worktree / cwd change invalidates handle + evicts old warm process, and switching back via RPC auto-evicts!
      await orchestrator.updateAgentWorktree(agent.agentId, {
        isolationMode: 'git_worktree',
        worktreePath: worktreeDir,
        worktreeBranch: 'wt-branch'
      });
      await host.evictBridgeSessions(agent.agentId);
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', workspace)).toBe(false);
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Inside worktree' });
      expect(store.getEngineHandle(agent.agentId, 'acp:claude-code')?.cwd).toBe(worktreeDir);
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', worktreeDir)).toBe(true);

      // Switching back to shared_tree via agent.updateConfig RPC must automatically evict the worktree process
      await gateway.invokeRpcMethod('agent.updateConfig', {
        agentId: agent.agentId,
        isolationMode: 'shared_tree',
        forceWorktreeRemoval: true
      });
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', worktreeDir)).toBe(false);
      expect(store.getEngineHandle(agent.agentId, 'acp:claude-code')?.acpSessionId).toBeUndefined();
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('records transportKind=codex_exec_fallback with full_projection (never delta_catchup) and respects shareCrossEngineMemory=false', async () => {
    const root = await makeTempDir('fugue-u2-fallback-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const claudeLog = path.join(root, 'claude.jsonl');
    await writeFile(scriptPath, MOCK_ACP_SERVER_SCRIPT, 'utf8');

    const unsupportedAcpScript = path.join(root, 'unsupported-acp.mjs');
    await writeFile(
      unsupportedAcpScript,
      `process.stderr.write('error: unexpected argument --acp\\n'); process.exit(2);\n`,
      'utf8'
    );

    const capturedCodexFallbackPrompts: string[] = [];
    const stubCodexExecBridge: ExternalRuntimeBridge = {
      engineType: 'bridge:codex',
      capabilities: {
        supportsInteractiveApproval: false,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: false,
        supportsTokenUsage: true
      },
      async isAvailable() {
        return true;
      },
      async *dispatchPrompt(params: BridgeDispatchParams): AsyncIterable<EventEnvelope> {
        capturedCodexFallbackPrompts.push(params.prompt);
        let seq = params.initialSeq ?? 0;
        const base = { projectId: params.projectId, agentId: params.agentId, runId: params.runId };
        yield createEventEnvelope({ ...base, seq: ++seq, payload: { type: 'run.started', modelId: 'codex-exec', workspaceRoot: params.workspaceRoot } });
        yield createEventEnvelope({ ...base, seq: ++seq, payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Codex exec reply' } });
        yield createEventEnvelope({ ...base, seq: ++seq, payload: { type: 'run.finished', status: 'completed', totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 } } });
      }
    };

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    let shareMemory = true;
    const { store, orchestrator, host } = createHarness(root, {
      pool,
      getGeneralPreferences: () => ({
        ...DEFAULT_GENERAL_USER_PREFERENCES,
        shareCrossEngineMemory: shareMemory
      })
    });

    try {
      host.registerBridge(
        makeMockAcpBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: claudeLog,
          engineName: 'claude',
          pool
        })
      );
      host.registerBridge(
        new AcpBridge({
          engineType: 'acp:codex',
          presetId: 'codex',
          command: process.execPath,
          args: [unsupportedAcpScript],
          fallbackToCodexExec: true,
          codexFallbackBridge: stubCodexExecBridge,
          processPool: pool
        })
      );

      const project = await orchestrator.registerProject('FallbackProj', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Hybrid',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'SECRET_CLAUDE_CONTEXT' });
      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:codex', modelId: 'acp:codex' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'First codex exec turn' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Second codex exec turn' });

      const codexHandle = store.getEngineHandle(agent.agentId, 'acp:codex');
      expect(codexHandle?.transportKind).toBe('codex_exec_fallback');
      expect(codexHandle?.acpSessionId).toBeUndefined();
      expect(capturedCodexFallbackPrompts).toHaveLength(2);
      expect(capturedCodexFallbackPrompts[0]).toContain('SECRET_CLAUDE_CONTEXT');
      // Second turn on codex_exec_fallback MUST STILL run full_projection (NEVER delta_catchup)
      expect(capturedCodexFallbackPrompts[1]).toContain('SECRET_CLAUDE_CONTEXT');
      expect(capturedCodexFallbackPrompts[1]).toContain('First codex exec turn');

      // Now verify shareCrossEngineMemory === false skips cross-engine handoff completely
      shareMemory = false;
      const isolatedAgent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Isolated',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: isolatedAgent.agentId,
        prompt: 'PRIVATE_NO_SHARE_TOKEN'
      });
      orchestrator.updateAgentConfig({
        agentId: isolatedAgent.agentId,
        engineType: 'acp:codex',
        modelId: 'acp:codex'
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: isolatedAgent.agentId,
        prompt: 'Fresh isolated turn'
      });

      const lastPrompt = capturedCodexFallbackPrompts.at(-1)!;
      expect(lastPrompt).toBe('Fresh isolated turn');
      expect(lastPrompt).not.toContain('PRIVATE_NO_SHARE_TOKEN');
      const isolatedHistory = orchestrator.getAgentHistory(project.projectId, isolatedAgent.agentId);
      const lastAssistant = isolatedHistory.messages.filter((m) => m.role === 'assistant').at(-1);
      expect(lastAssistant?.handoffSummary).toBeUndefined();
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });
});
