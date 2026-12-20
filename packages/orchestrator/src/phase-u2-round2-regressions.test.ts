import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpBridge, AcpProcessPool } from '@fugue/bridges';
import { DEFAULT_GENERAL_USER_PREFERENCES } from '@fugue/protocol';
import {
  applyIncomingConversationEvent,
  applyRemoteConversationMetaItem
} from './cloud/delta-apply-events.js';
import { CloudStateStore } from './cloud/state-store.js';
import { createDaemonAcpController } from './daemon/acp-controller.js';
import {
  AgentSessionHost,
  GENERAL_WORKSPACE_PROJECT_ID,
  GitWorktreeManager,
  LocalDaemonGateway,
  LocalWorkspaceOrchestrator,
  OrchestratorStore,
  RuntimeSettingsStore
} from './index.js';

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

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const AUDIT_MOCK_ACP_SCRIPT = `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const logFile = process.env.MOCK_LOG_FILE || '';
const engineName = process.env.MOCK_ENGINE_NAME || 'mock-acp';
const mockTag = process.env.MOCK_TAG || 'default';
const loadSession = process.env.MOCK_LOAD_SESSION !== '0';
const loadFail = process.env.MOCK_LOAD_FAIL === '1';
const loadReplayHistory = process.env.MOCK_LOAD_REPLAY === '1';
const failPrompt = process.env.MOCK_FAIL_PROMPT === '1';
const setModeFail = process.env.MOCK_SET_MODE_FAIL === '1';
const setModeDelayMs = Number(process.env.MOCK_SET_MODE_DELAY_MS || '0');
const initDelayMs = Number(process.env.MOCK_INIT_DELAY_MS || '0');
const cancelMode = process.env.MOCK_CANCEL_MODE || 'none';
const emitForeignSessionUpdate = process.env.MOCK_FOREIGN_UPDATE === '1';
const stderrNoise = process.env.MOCK_STDERR_NOISE === '1';

let sessionSeq = 0;
let currentModelId = engineName + '-default';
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
  }
];
const availableModels = [
  { modelId: engineName + '-default', name: engineName + ' Default' },
  { modelId: engineName + '-pro', name: engineName + ' Pro' }
];
let pendingPromptId = null;

function log(entry) {
  if (!logFile) return;
  appendFileSync(logFile, JSON.stringify({ pid: process.pid, engine: engineName, tag: mockTag, ...entry }) + '\\n');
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
    const reply = () => send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession },
        agentInfo: { name: engineName, version: '1.0.0' }
      }
    });
    if (initDelayMs > 0) setTimeout(reply, initDelayMs);
    else reply();
    return;
  }

  if (method === 'session/new') {
    sessionSeq += 1;
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: 'ses_' + engineName + '_' + process.pid + '_' + sessionSeq,
        models: { currentModelId, availableModels },
        modes: {
          currentModeId,
          availableModes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }]
        },
        configOptions
      }
    });
    return;
  }

  if (method === 'session/load') {
    if (loadFail) {
      send({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Session expired' } });
      return;
    }
    if (loadReplayHistory) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'REPLAYED_HISTORY_POLLUTION' }
          }
        }
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'replayed_tool_1',
            title: 'replayed_old_tool',
            rawInput: { cmd: 'echo old' }
          }
        }
      });
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: params.sessionId,
        models: { currentModelId, availableModels },
        modes: {
          currentModeId,
          availableModes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }]
        },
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
    const reply = () => {
      if (setModeFail) {
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'set_mode unsupported' } });
        return;
      }
      currentModeId = params.modeId;
      send({ jsonrpc: '2.0', id, result: {} });
    };
    if (setModeDelayMs > 0) setTimeout(reply, setModeDelayMs);
    else reply();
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
    if (pendingPromptId !== null) {
      const replyId = pendingPromptId;
      pendingPromptId = null;
      if (cancelMode === 'graceful_silent') {
        send({ jsonrpc: '2.0', id: replyId, result: { stopReason: 'cancelled' } });
      } else if (cancelMode === 'race_end_turn') {
        send({ jsonrpc: '2.0', id: replyId, result: { stopReason: 'end_turn' } });
      }
    }
    return;
  }

  if (method === 'session/prompt') {
    if (stderrNoise) {
      process.stderr.write('noise-per-turn\\n');
    }
    if (failPrompt) {
      send({ jsonrpc: '2.0', id, error: { code: -32050, message: 'Simulated upstream prompt failure' } });
      return;
    }
    const promptText = Array.isArray(params?.prompt)
      ? params.prompt.map((p) => p.text || '').join('')
      : '';
    if ((cancelMode === 'graceful_silent' || cancelMode === 'race_end_turn') && promptText.includes('HOLD_NOW')) {
      pendingPromptId = id;
      return;
    }
    if (emitForeignSessionUpdate) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'ses_foreign_other_999',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'FOREIGN_SESSION_LEAK' }
          }
        }
      });
    }
    const lastLine = promptText.split('\\n').map((s) => s.trim()).filter(Boolean).at(-1) || '';
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '[' + engineName + ':' + mockTag + '] ' + lastLine }
        }
      }
    });
    send({
      jsonrpc: '2.0',
      id,
      result: { stopReason: 'end_turn', usage: { inputTokens: 8, outputTokens: 4 } }
    });
    return;
  }

  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown ' + method } });
  }
});
`;

interface AuditLogEntry {
  pid: number;
  engine: string;
  tag: string;
  event: 'spawn' | 'rpc';
  method?: string;
  params?: Record<string, unknown>;
}

async function readLog(logPath: string): Promise<AuditLogEntry[]> {
  try {
    const raw = await readFile(logPath, 'utf8');
    return raw.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l) as AuditLogEntry);
  } catch {
    return [];
  }
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Condition timed out after ${timeoutMs}ms`);
}

function makeBridge(opts: {
  engineType: 'acp:claude-code' | 'acp:codex';
  scriptPath: string;
  logFile: string;
  engineName: string;
  pool: AcpProcessPool;
  env?: Record<string, string>;
}): AcpBridge {
  return new AcpBridge({
    engineType: opts.engineType,
    presetId: opts.engineType === 'acp:claude-code' ? 'claude-code' : 'codex',
    command: process.execPath,
    args: [opts.scriptPath],
    env: {
      MOCK_LOG_FILE: opts.logFile,
      MOCK_ENGINE_NAME: opts.engineName,
      ...(opts.env ?? {})
    },
    processPool: opts.pool
  });
}

describe('Phase U2 Blind-Audit Round 2 Regressions (P0-1..P0-3, P1-4..P1-9, P2-10..P2-11)', () => {
  it('P0-1 + P0-2: drops session/load history replay & foreign sessionId updates, and invalidates stale session handle on post-fallback prompt failure', async () => {
    const root = await makeTempDir('fugue-u2-r2-p0-12-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const claudeLog = path.join(root, 'claude.jsonl');
    const codexLog = path.join(root, 'codex.jsonl');
    await writeFile(scriptPath, AUDIT_MOCK_ACP_SCRIPT, 'utf8');

    const dbPath = path.join(root, 'orchestrator.sqlite');
    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const store = new OrchestratorStore(dbPath);
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      enableBridgeFallbackToNative: false
    });

    try {
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: claudeLog,
          engineName: 'claude',
          pool,
          env: { MOCK_LOAD_REPLAY: '1', MOCK_FOREIGN_UPDATE: '1' }
        })
      );
      host.registerBridge(
        makeBridge({
          engineType: 'acp:codex',
          scriptPath,
          logFile: codexLog,
          engineName: 'codex',
          pool
        })
      );

      const project = await orchestrator.registerProject('P0Proj', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'AuditAgent',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      // Turn 1 on Claude (verifies foreign sessionId updates are dropped)
      const t1 = await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'TURN_1_ORIGIN' });
      expect(t1.messages.some((m) => JSON.stringify(m.blocks).includes('FOREIGN_SESSION_LEAK'))).toBe(false);

      // Turn 2 on Codex -> persists handoffSummary in SQLite
      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:codex', modelId: 'acp:codex' });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'TURN_2_CODEX' });

      // P0-1: Evict Claude so Turn 3 calls session/load (which replays historical text + tool_call!)
      await host.evictBridgeSessions(agent.agentId, 'acp:claude-code');
      orchestrator.updateAgentConfig({ agentId: agent.agentId, engineType: 'acp:claude-code', modelId: 'acp:claude-code' });
      const t3 = await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'TURN_3_CLEAN' });

      expect(t3.events.some((e) => JSON.stringify(e.payload).includes('REPLAYED_HISTORY_POLLUTION'))).toBe(false);
      expect(t3.events.some((e) => JSON.stringify(e.payload).includes('replayed_old_tool'))).toBe(false);
      const persistedAfterT3 = store.listAgentMessages(agent.agentId);
      expect(JSON.stringify(persistedAfterT3)).not.toContain('REPLAYED_HISTORY_POLLUTION');
      expect(JSON.stringify(persistedAfterT3)).not.toContain('replayed_old_tool');
      expect(JSON.stringify(persistedAfterT3)).not.toContain('FOREIGN_SESSION_LEAK');

      // P0-2: Evict Claude, register failing session/load + failing session/prompt -> fallback session/new MUST NOT persist stale lastSyncedTurn!
      await host.evictBridgeSessions(agent.agentId, 'acp:claude-code');
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: claudeLog,
          engineName: 'claude',
          pool,
          env: { MOCK_LOAD_FAIL: '1', MOCK_FAIL_PROMPT: '1' }
        })
      );
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'TURN_4_FAILS' });

      const handleAfterFail = store.getEngineHandle(agent.agentId, 'acp:claude-code');
      expect(handleAfterFail?.acpSessionId).toBeUndefined();
      expect(handleAfterFail?.lastSyncedTurn).toBe(0);
      expect(handleAfterFail?.currentModelId).toBe('claude-default');
      expect(handleAfterFail?.configOptions?.length).toBeGreaterThan(0);

      // Recovery retry on healthy Claude MUST run full_projection carrying TURN_1_ORIGIN!
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: claudeLog,
          engineName: 'claude',
          pool
        })
      );
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'TURN_4_RETRY' });
      const claudePrompts = (await readLog(claudeLog)).filter((l) => l.method === 'session/prompt');
      const retryPromptText = ((claudePrompts.at(-1)!.params?.prompt as Array<{ text: string }>)[0]!).text;
      expect(retryPromptText).toContain('TURN_1_ORIGIN');
      expect(retryPromptText).toContain('TURN_2_CODEX');

      // P2-11: SQLite close + reopen preserves persisted handoffSummary cleanly
      host.close();
      await host.disposeBridgePool();
      store.close();

      const reopened = new OrchestratorStore(dbPath);
      try {
        const history = reopened.getAgentHistory(project.projectId, agent.agentId);
        const codexMsg = history.messages.find(
          (m) => m.role === 'assistant' && m.originEngineType === 'acp:codex'
        );
        expect(codexMsg?.handoffSummary?.handoffMode).toBe('full_projection');
        expect(codexMsg?.handoffSummary?.fromEngineType).toBe('acp:claude-code');
        expect(history.acpHandleState?.warm).toBe(false);
      } finally {
        reopened.close();
      }
    } finally {
      host.close();
      await host.disposeBridgePool();
      try { store.close(); } catch { /* already closed above */ }
    }
  });

  it('P0-3: awaits full child termination on host.close() + disposeBridgePool() (ESRCH) and rejects in-flight initialize racing with evict()/dispose()', async () => {
    const root = await makeTempDir('fugue-u2-r2-p0-3-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const log1 = path.join(root, 'c1.jsonl');
    const log2 = path.join(root, 'c2.jsonl');
    await writeFile(scriptPath, AUDIT_MOCK_ACP_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      enableBridgeFallbackToNative: false
    });

    try {
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: log1,
          engineName: 'claude',
          pool
        })
      );
      const project = await orchestrator.registerProject('DisposeProj', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Warm1',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'warm up' });
      const spawnedPids = (await readLog(log1)).filter((l) => l.event === 'spawn').map((l) => l.pid);
      expect(spawnedPids).toHaveLength(1);
      expect(isPidAlive(spawnedPids[0]!)).toBe(true);

      // Double-call race: host.close() fires void disposeBridgePool(), then awaiting disposeBridgePool() MUST wait until child actually exits!
      host.close();
      await host.disposeBridgePool();
      expect(isPidAlive(spawnedPids[0]!)).toBe(false);

      // In-flight initialize racing with evict() and dispose()
      const pool2 = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
      const slowBridge = makeBridge({
        engineType: 'acp:codex',
        scriptPath,
        logFile: log2,
        engineName: 'codex',
        pool: pool2,
        env: { MOCK_INIT_DELAY_MS: '220' }
      });

      const store2 = new OrchestratorStore(':memory:');
      const orch2 = new LocalWorkspaceOrchestrator({ store: store2 });
      const host2 = new AgentSessionHost({
        orchestrator: orch2,
        acpProcessPool: pool2,
        bridges: { 'acp:codex': slowBridge },
        enableBridgeFallbackToNative: false
      });
      try {
        const p2 = await orch2.registerProject('RaceProj', workspace);
        const a2 = await orch2.createAgent({
          projectId: p2.projectId,
          displayName: 'SlowInit',
          engineType: 'acp:codex',
          modelId: 'acp:codex'
        });

        const runPromise = host2.runAgent({ projectId: p2.projectId, agentId: a2.agentId, prompt: 'slow init' });
        await waitFor(async () => (await readLog(log2)).some((l) => l.method === 'initialize'));
        await pool2.evict(a2.agentId, 'acp:codex');
        await runPromise;

        expect(pool2.getStats().total).toBe(0);
        const racePids = (await readLog(log2)).filter((l) => l.event === 'spawn').map((l) => l.pid);
        expect(racePids).toHaveLength(1);
        expect(isPidAlive(racePids[0]!)).toBe(false);
      } finally {
        host2.close();
        await host2.disposeBridgePool();
        store2.close();
      }
    } finally {
      store.close();
    }
  });

  it('P1-4 + P2-11: blocks prompt/cancel on pre-prompt abort, evicts on zero-delta or end_turn cancel race, and falls back to Plan prefix when set_mode fails', async () => {
    const root = await makeTempDir('fugue-u2-r2-p1-4-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const preAbortLog = path.join(root, 'pre.jsonl');
    const silentCancelLog = path.join(root, 'silent.jsonl');
    const raceEndLog = path.join(root, 'race.jsonl');
    const setModeFailLog = path.join(root, 'setmode.jsonl');
    await writeFile(scriptPath, AUDIT_MOCK_ACP_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      enableBridgeFallbackToNative: false
    });

    try {
      const project = await orchestrator.registerProject('CancelRaces', workspace);

      // (a) Pre-prompt abort during slow session/set_mode -> ZERO session/cancel and ZERO session/prompt!
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: preAbortLog,
          engineName: 'claude',
          pool,
          env: { MOCK_SET_MODE_DELAY_MS: '200' }
        })
      );
      const aPre = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'PreAbort',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      const sentPre = await host.sendPrompt({
        projectId: project.projectId,
        agentId: aPre.agentId,
        prompt: 'Should never reach session/prompt',
        executionMode: 'plan'
      });
      await waitFor(async () => (await readLog(preAbortLog)).some((l) => l.method === 'session/set_mode'));
      await host.abortAgent({ projectId: project.projectId, agentId: aPre.agentId, runId: sentPre.runId });
      await host.waitForAgentIdle(aPre.agentId);

      const preLogs = await readLog(preAbortLog);
      expect(preLogs.some((l) => l.method === 'session/cancel')).toBe(false);
      expect(preLogs.some((l) => l.method === 'session/prompt')).toBe(false);

      // (b) Zero-delta post-prompt cancel -> MUST evict warm session to prevent child/SQLite split-brain
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: silentCancelLog,
          engineName: 'claude',
          pool,
          env: { MOCK_CANCEL_MODE: 'graceful_silent' }
        })
      );
      const aSilent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'SilentCancel',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      const sentSilent = await host.sendPrompt({
        projectId: project.projectId,
        agentId: aSilent.agentId,
        prompt: 'HOLD_NOW silent cancel'
      });
      await waitFor(async () => (await readLog(silentCancelLog)).some((l) => l.method === 'session/prompt'));
      await host.abortAgent({ projectId: project.projectId, agentId: aSilent.agentId, runId: sentSilent.runId });
      await host.waitForAgentIdle(aSilent.agentId);
      expect(pool.hasWarm(aSilent.agentId, 'acp:claude-code', workspace)).toBe(false);

      // (c) Post-prompt abort where child races and returns stopReason='end_turn' -> MUST evict warm session
      host.registerBridge(
        makeBridge({
          engineType: 'acp:codex',
          scriptPath,
          logFile: raceEndLog,
          engineName: 'codex',
          pool,
          env: { MOCK_CANCEL_MODE: 'race_end_turn' }
        })
      );
      const aRace = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'RaceEndTurn',
        engineType: 'acp:codex',
        modelId: 'acp:codex'
      });
      const sentRace = await host.sendPrompt({
        projectId: project.projectId,
        agentId: aRace.agentId,
        prompt: 'HOLD_NOW race end turn'
      });
      await waitFor(async () => (await readLog(raceEndLog)).some((l) => l.method === 'session/prompt'));
      await host.abortAgent({ projectId: project.projectId, agentId: aRace.agentId, runId: sentRace.runId });
      await host.waitForAgentIdle(aRace.agentId);
      expect(pool.hasWarm(aRace.agentId, 'acp:codex', workspace)).toBe(false);

      // (d) P2-11: session/set_mode failure -> falls back cleanly to BRIDGE_PLAN_MODE_PREFIX
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: setModeFailLog,
          engineName: 'claude',
          pool,
          env: { MOCK_SET_MODE_FAIL: '1' }
        })
      );
      const aModeFail = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'ModeFail',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({
        projectId: project.projectId,
        agentId: aModeFail.agentId,
        prompt: 'Plan safely',
        executionMode: 'plan'
      });
      const modeFailPrompt = (
        (await readLog(setModeFailLog)).filter((l) => l.method === 'session/prompt')[0]!.params
          ?.prompt as Array<{ text: string }>
      )[0]!.text;
      expect(modeFailPrompt).toContain('[Execution Mode: PLAN (Read-Only)]');
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('P1-5 + P1-7 + P1-8 + P2-11: evicts warm child BEFORE removeWorktree, auto-evicts on direct updateAgentWorktree/project.delete/acp.configureAgent env change, and honors updated agent.reasoningEffort', async () => {
    const root = await makeTempDir('fugue-u2-r2-p1-578-');
    const workspace = path.join(root, 'repo');
    const wtDir = path.join(root, 'wt-a');
    await mkdir(workspace, { recursive: true });
    await mkdir(wtDir, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const logFile = path.join(root, 'acp.jsonl');
    await writeFile(scriptPath, AUDIT_MOCK_ACP_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      enableBridgeFallbackToNative: false
    });
    const runtimeSettings = new RuntimeSettingsStore({ dataDir: root });
    const acpController = createDaemonAcpController({
      runtimeSettings,
      sessionHost: host,
      acpBridgeFactory: (cfg) =>
        new AcpBridge({
          engineType: cfg.engineType,
          presetId: cfg.presetId,
          command: cfg.command,
          args: cfg.args,
          env: { MOCK_LOG_FILE: logFile, MOCK_ENGINE_NAME: 'claude', ...(cfg.env ?? {}) },
          processPool: pool
        }),
      onCapabilitiesChanged: () => {}
    });

    let warmAtRemoveWorktreeCall: boolean | undefined;
    const fakeWorktreeManager = {
      inspectWorktreeSafety: async () => ({
        hasUncommittedChanges: false,
        dirtyFiles: [],
        trackedDirtyFiles: [],
        untrackedFiles: [],
        unmergedCommitCount: 0,
        uninspectable: false
      }),
      removeWorktree: async () => {
        warmAtRemoveWorktreeCall = pool.hasWarm(agent.agentId, 'acp:claude-code');
      }
    } as unknown as GitWorktreeManager;

    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      acpController,
      worktreeManager: fakeWorktreeManager,
      emitBeaconToStdout: false
    });

    const project = await orchestrator.registerProject('OpsProj', workspace);
    const agent = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'OpsAgent',
      engineType: 'acp:claude-code',
      modelId: 'acp:claude-code'
    });

    try {
      // P1-7: Configure ACP agent with MOCK_TAG=v1, warm it, then reconfigure to MOCK_TAG=v2 -> MUST auto-evict v1 child!
      await acpController.configureAgent({
        id: 'claude-code',
        presetId: 'claude-code',
        enabled: true,
        command: process.execPath,
        args: [scriptPath],
        env: { MOCK_TAG: 'v1' },
        probeNow: false
      });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Turn v1' });
      const v1Pid = (await readLog(logFile)).find((l) => l.event === 'spawn' && l.tag === 'v1')!.pid;
      expect(isPidAlive(v1Pid)).toBe(true);

      await acpController.configureAgent({
        id: 'claude-code',
        presetId: 'claude-code',
        enabled: true,
        command: process.execPath,
        args: [scriptPath],
        env: { MOCK_TAG: 'v2' },
        probeNow: false
      });
      expect(isPidAlive(v1Pid)).toBe(false);
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code')).toBe(false);

      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Turn v2' });
      const v2Spawn = (await readLog(logFile)).find((l) => l.event === 'spawn' && l.tag === 'v2');
      expect(v2Spawn).toBeDefined();

      // P1-8: Updating persisted agent.reasoningEffort via agent.updateConfig updates thought_level on warm session!
      await gateway.invokeRpcMethod('agent.updateConfig', {
        agentId: agent.agentId,
        reasoningEffort: 'high'
      });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Use high effort' });
      const logsAfterEffort = await readLog(logFile);
      expect(
        logsAfterEffort.some(
          (l) =>
            l.tag === 'v2' &&
            l.method === 'session/set_config_option' &&
            l.params?.configId === 'thought_level' &&
            l.params?.value === 'high'
        )
      ).toBe(true);

      // Explicit acpConfigOptions.thought_level overrides back to 'low' cleanly
      await gateway.invokeRpcMethod('agent.updateConfig', {
        agentId: agent.agentId,
        acpConfigOptions: { thought_level: 'low' }
      });
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Use low effort' });
      const logsAfterOpt = await readLog(logFile);
      expect(
        logsAfterOpt.some(
          (l) =>
            l.tag === 'v2' &&
            l.method === 'session/set_config_option' &&
            l.params?.configId === 'thought_level' &&
            l.params?.value === 'low'
        )
      ).toBe(true);

      // P1-5: Direct orchestrator.updateAgentWorktree() auto-evicts without manual evictBridgeSessions()
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', workspace)).toBe(true);
      await orchestrator.updateAgentWorktree(agent.agentId, {
        isolationMode: 'git_worktree',
        worktreePath: wtDir,
        worktreeBranch: 'wt-a'
      });
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code')).toBe(false);

      // Warm inside worktree, then detach via agent.updateConfig -> MUST evict BEFORE removeWorktree runs!
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Warm in wt' });
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code', wtDir)).toBe(true);
      await gateway.invokeRpcMethod('agent.updateConfig', {
        agentId: agent.agentId,
        isolationMode: 'shared_tree'
      });
      expect(warmAtRemoveWorktreeCall).toBe(false);
      expect(pool.hasWarm(agent.agentId, 'acp:claude-code')).toBe(false);

      // P2-11: project.delete RPC evicts warm ACP processes immediately
      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Before project delete' });
      const pidBeforeDelete = (await readLog(logFile)).filter((l) => l.event === 'spawn').at(-1)!.pid;
      expect(isPidAlive(pidBeforeDelete)).toBe(true);
      await gateway.invokeRpcMethod('project.delete', { projectId: project.projectId });
      expect(isPidAlive(pidBeforeDelete)).toBe(false);
      expect(pool.getStats().total).toBe(0);
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('P1-6 + P1-9 + P2-11: cleans warm ACP on remote Cloud deletion, invalidates reuse_warm on Cloud delta & out-of-order merge, isolates cross-engine while recovering same-engine under shareCrossEngineMemory=false, and survives 12 warm turns without listener/stderr leaks', async () => {
    const root = await makeTempDir('fugue-u2-r2-p1-69-');
    const workspace = path.join(root, 'repo');
    const generalDir = path.join(root, 'general');
    await mkdir(workspace, { recursive: true });
    await mkdir(generalDir, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    const claudeLog = path.join(root, 'claude.jsonl');
    const codexLog = path.join(root, 'codex.jsonl');
    await writeFile(scriptPath, AUDIT_MOCK_ACP_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    let shareMemory = true;
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      enableBridgeFallbackToNative: false,
      getGeneralPreferences: () => ({
        ...DEFAULT_GENERAL_USER_PREFERENCES,
        shareCrossEngineMemory: shareMemory
      })
    });
    const stateStore = new CloudStateStore(path.join(root, 'cloud.json'), 'https://cloud.example.test', () => 50_000);

    try {
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: claudeLog,
          engineName: 'claude',
          pool,
          env: { MOCK_STDERR_NOISE: '1' }
        })
      );
      host.registerBridge(
        makeBridge({
          engineType: 'acp:codex',
          scriptPath,
          logFile: codexLog,
          engineName: 'codex',
          pool
        })
      );

      // P2-11: Cloud Sync hasUninjectedCloudDelta + out-of-order insertion + P1-6 remote deletion cleanup
      await orchestrator.ensureGeneralWorkspace(generalDir);
      const standalone = await orchestrator.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'StandaloneCloud',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: standalone.agentId,
        prompt: 'LOCAL_TURN_1'
      });
      expect(pool.hasWarm(standalone.agentId, 'acp:claude-code', generalDir)).toBe(true);

      // Remote Cloud Sync appends Turn 2 (higher calibratedTsMs) -> next local turn MUST NOT reuse_warm; runs delta_catchup!
      await applyIncomingConversationEvent(
        {
          orchestrator,
          stateStore,
          onStandaloneSessionSynced: (id) => host.reloadAgentMessagesFromStore(id),
          onStandaloneAgentDeleted: (id) => host.cleanupAgentSession(id)
        },
        {
          seq: 10,
          eventId: 'evt_remote_u2',
          conversationId: standalone.agentId,
          eventType: 'message.user',
          calibratedTsMs: Date.now() + 10_000,
          deviceId: 'remote_phone_1',
          envelope: {
            version: 1,
            kdfSaltBase64: 'a',
            ivBase64: 'b',
            ciphertextBase64: 'c',
            authTagBase64: 'd',
            keyFingerprint: 'fp',
            revision: 1,
            updatedAt: 1_000,
            updatedByDeviceId: 'remote_phone_1'
          }
        },
        {
          messageId: 'remote_msg_2',
          conversationId: standalone.agentId,
          role: 'user',
          text: 'REMOTE_PHONE_DELTA_TURN',
          calibratedTsMs: Date.now() + 10_000,
          sourceDeviceId: 'remote_phone_1'
        }
      );

      await host.runAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: standalone.agentId,
        prompt: 'LOCAL_TURN_3'
      });
      const claudePromptsAfterCloud = (await readLog(claudeLog)).filter((l) => l.method === 'session/prompt');
      const t3Prompt = ((claudePromptsAfterCloud.at(-1)!.params?.prompt as Array<{ text: string }>)[0]!).text;
      expect(t3Prompt).toContain('REMOTE_PHONE_DELTA_TURN');
      expect(t3Prompt).toContain('mode=delta_catchup');

      // Out-of-order remote Cloud Sync event with older timestamp (turn 1) invalidates handle -> forces full_projection!
      await applyIncomingConversationEvent(
        {
          orchestrator,
          stateStore,
          onStandaloneSessionSynced: (id) => host.reloadAgentMessagesFromStore(id),
          onStandaloneAgentDeleted: (id) => host.cleanupAgentSession(id)
        },
        {
          seq: 11,
          eventId: 'evt_remote_old',
          conversationId: standalone.agentId,
          eventType: 'message.user',
          calibratedTsMs: 1,
          deviceId: 'remote_phone_1',
          envelope: {
            version: 1,
            kdfSaltBase64: 'a',
            ivBase64: 'b',
            ciphertextBase64: 'c',
            authTagBase64: 'd',
            keyFingerprint: 'fp',
            revision: 1,
            updatedAt: 1_000,
            updatedByDeviceId: 'remote_phone_1'
          }
        },
        {
          messageId: 'remote_msg_old',
          conversationId: standalone.agentId,
          role: 'user',
          text: 'OUT_OF_ORDER_EARLIER_MSG',
          calibratedTsMs: 1,
          sourceDeviceId: 'remote_phone_1'
        }
      );
      expect(store.getEngineHandle(standalone.agentId, 'acp:claude-code')?.acpSessionId).toBeUndefined();

      // Re-warm and verify P1-6 remote deletion via BOTH conversation.deleted & conversation_meta(deleted=true) kills child
      await host.runAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: standalone.agentId,
        prompt: 'Re-warm before cloud delete'
      });
      const cloudPid1 = (await readLog(claudeLog)).filter((l) => l.event === 'spawn').at(-1)!.pid;
      expect(isPidAlive(cloudPid1)).toBe(true);
      await applyIncomingConversationEvent(
        {
          orchestrator,
          stateStore,
          onStandaloneAgentDeleted: (id) => host.cleanupAgentSession(id)
        },
        {
          seq: 12,
          eventId: 'evt_remote_del',
          conversationId: standalone.agentId,
          eventType: 'conversation.deleted',
          calibratedTsMs: Date.now() + 20_000,
          deviceId: 'remote_phone_1',
          envelope: {
            version: 1,
            kdfSaltBase64: 'a',
            ivBase64: 'b',
            ciphertextBase64: 'c',
            authTagBase64: 'd',
            keyFingerprint: 'fp',
            revision: 1,
            updatedAt: 1_000,
            updatedByDeviceId: 'remote_phone_1'
          }
        },
        {}
      );
      expect(isPidAlive(cloudPid1)).toBe(false);
      expect(store.getAgent(standalone.agentId)).toBeUndefined();

      // Also verify applyRemoteConversationMetaItem(..., deleted=true) cleans up warm process
      const standalone2 = await orchestrator.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'StandaloneMetaDel',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: standalone2.agentId,
        prompt: 'Warm before meta delete'
      });
      const cloudPid2 = (await readLog(claudeLog)).filter((l) => l.event === 'spawn').at(-1)!.pid;
      expect(isPidAlive(cloudPid2)).toBe(true);
      await applyRemoteConversationMetaItem(
        {
          orchestrator,
          stateStore,
          onStandaloneAgentDeleted: (id) => host.cleanupAgentSession(id)
        },
        standalone2.agentId,
        { conversationId: standalone2.agentId },
        true
      );
      expect(isPidAlive(cloudPid2)).toBe(false);

      // P1-9: shareCrossEngineMemory=false blocks cross-engine turns while STILL recovering same-engine turns on eviction
      shareMemory = false;
      const proj = await orchestrator.registerProject('ShareOffProj', workspace);
      const isoAgent = await orchestrator.createAgent({
        projectId: proj.projectId,
        displayName: 'IsoRecovery',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({ projectId: proj.projectId, agentId: isoAgent.agentId, prompt: 'CLAUDE_OWN_SECRET_T1' });
      orchestrator.updateAgentConfig({ agentId: isoAgent.agentId, engineType: 'acp:codex', modelId: 'acp:codex' });
      await host.runAgent({ projectId: proj.projectId, agentId: isoAgent.agentId, prompt: 'CODEX_OTHER_SECRET_T2' });

      const codexPromptT2 = (
        (await readLog(codexLog)).filter((l) => l.method === 'session/prompt').at(-1)!.params
          ?.prompt as Array<{ text: string }>
      )[0]!.text;
      expect(codexPromptT2).toBe('CODEX_OTHER_SECRET_T2');
      expect(codexPromptT2).not.toContain('CLAUDE_OWN_SECRET_T1');

      // Evict Claude and return to Claude -> MUST recover CLAUDE_OWN_SECRET_T1 while strictly excluding CODEX_OTHER_SECRET_T2!
      await host.evictBridgeSessions(isoAgent.agentId, 'acp:claude-code');
      orchestrator.updateAgentConfig({ agentId: isoAgent.agentId, engineType: 'acp:claude-code', modelId: 'acp:claude-code' });
      await host.runAgent({ projectId: proj.projectId, agentId: isoAgent.agentId, prompt: 'CLAUDE_RECOVERY_T3' });

      const claudeRecoveryPrompt = (
        (await readLog(claudeLog)).filter((l) => l.method === 'session/prompt').at(-1)!.params
          ?.prompt as Array<{ text: string }>
      )[0]!.text;
      expect(claudeRecoveryPrompt).toContain('CLAUDE_OWN_SECRET_T1');
      expect(claudeRecoveryPrompt).not.toContain('CODEX_OTHER_SECRET_T2');

      // P2-11: 12 consecutive reused warm turns -> zero listener growth and per-turn stderr reset
      shareMemory = true;
      const soakAgent = await orchestrator.createAgent({
        projectId: proj.projectId,
        displayName: 'Soak12',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({ projectId: proj.projectId, agentId: soakAgent.agentId, prompt: 'Soak turn 1' });
      const entry = pool.getEntry(soakAgent.agentId, 'acp:claude-code')!;
      const initialStdoutListeners = entry.transport.child.stdout?.listenerCount('data') ?? 0;
      const initialStderrListeners = entry.transport.child.stderr?.listenerCount('data') ?? 0;
      for (let t = 2; t <= 12; t += 1) {
        await host.runAgent({ projectId: proj.projectId, agentId: soakAgent.agentId, prompt: `Soak turn ${t}` });
      }
      const entryAfter = pool.getEntry(soakAgent.agentId, 'acp:claude-code')!;
      expect(entryAfter.transport.child.pid).toBe(entry.transport.child.pid);
      expect(entryAfter.transport.child.stdout?.listenerCount('data')).toBe(initialStdoutListeners);
      expect(entryAfter.transport.child.stderr?.listenerCount('data')).toBe(initialStderrListeners);
      expect(entryAfter.transport.getStderr().trim()).toBe('noise-per-turn');
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });
});
