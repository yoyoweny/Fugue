import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AcpBridge,
  AcpProcessPool,
  type BridgeDispatchParams,
  type ExternalRuntimeBridge
} from '@fugue/bridges';
import { DEFAULT_GENERAL_USER_PREFERENCES, type ModelProfile, type ModelProviderAdapter } from '@fugue/protocol';
import {
  applyIncomingConversationEvent,
  applyRemoteConversationMetaItem
} from './cloud/delta-apply-events.js';
import { applyDomainSnapshot } from './cloud/legacy-domain-snapshot.js';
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

if (process.argv.includes('--version') || process.argv.includes('-v')) {
  process.stdout.write('mock-acp 1.0.0\\n');
  process.exit(0);
}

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
const budgetOptMode = process.env.MOCK_BUDGET_OPT === '1';
const overflowStdout = process.env.MOCK_STDOUT_OVERFLOW === '1';
const postAbortWriteFile = process.env.MOCK_POST_ABORT_WRITE || '';
const multiDeltaTurn = process.env.MOCK_MULTI_DELTA === '1';
const rateLimitOnHold = process.env.MOCK_RATE_LIMIT_PROMPT === '1';

let sessionSeq = 0;
let currentModelId = engineName + '-default';
let currentModeId = 'build';
let configOptions = [
  {
    id: budgetOptMode ? 'thinking_budget' : 'thought_level',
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
      } else if (cancelMode === 'chunk_during_cancel' || cancelMode === 'pre_and_post_chunk_cancel') {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'LATE_POST_ABORT_CHUNK' }
            }
          }
        });
        send({ jsonrpc: '2.0', id: replyId, result: { stopReason: 'cancelled' } });
      } else if (cancelMode === 'post_abort_fs_write') {
        send({
          jsonrpc: '2.0',
          id: 'fs_post_abort_1',
          method: 'fs/write_text_file',
          params: { path: postAbortWriteFile, content: 'UNAUTHORIZED_POST_ABORT_WRITE' }
        });
        setTimeout(() => {
          send({ jsonrpc: '2.0', id: replyId, result: { stopReason: 'cancelled' } });
        }, 40);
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
    if (overflowStdout) {
      const chunk = 'X'.repeat(1024 * 1024);
      for (let i = 0; i < 18; i += 1) {
        process.stdout.write(chunk);
      }
      return;
    }
    if (failPrompt) {
      send({ jsonrpc: '2.0', id, error: { code: -32050, message: 'Simulated upstream prompt failure' } });
      return;
    }
    const promptText = Array.isArray(params?.prompt)
      ? params.prompt.map((p) => p.text || '').join('')
      : '';
    const lastLine = promptText.split('\\n').map((s) => s.trim()).filter(Boolean).at(-1) || '';
    if (rateLimitOnHold && lastLine.includes('TRIGGER_FALLBACK')) {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'HTTP 429 rate limit exceeded' } });
      return;
    }
    if (
      (cancelMode === 'graceful_silent' ||
        cancelMode === 'chunk_during_cancel' ||
        cancelMode === 'pre_and_post_chunk_cancel' ||
        cancelMode === 'post_abort_fs_write' ||
        cancelMode === 'race_end_turn') &&
      lastLine.includes('HOLD_NOW')
    ) {
      pendingPromptId = id;
      if (cancelMode === 'pre_and_post_chunk_cancel' || cancelMode === 'post_abort_fs_write') {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'PRE_ABORT_CHUNK_1' }
            }
          }
        });
      }
      return;
    }
    if (multiDeltaTurn && lastLine.includes('MULTI_DELTA')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DELTA_PART_1 ' } }
        }
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DELTA_PART_2' } }
        }
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 8, outputTokens: 4 } } });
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
      // P1-3: Pre-prompt abort after cold session/new MUST evict warm process AND clear SQLite handle
      expect(pool.hasWarm(aPre.agentId, 'acp:claude-code')).toBe(false);
      expect(store.getEngineHandle(aPre.agentId, 'acp:claude-code')?.acpSessionId).toBeUndefined();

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
      const stderrDrainDeadline = Date.now() + 250;
      while (entryAfter.transport.getStderr().trim().length === 0 && Date.now() < stderrDrainDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const stderrLines = entryAfter.transport.getStderr().split('\n').map((s) => s.trim()).filter(Boolean);
      expect(stderrLines.length).toBeGreaterThanOrEqual(1);
      expect(stderrLines.length).toBeLessThanOrEqual(3);
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('Round 3 (P0-1 Path A/B, P1-2, P1-4, P1-5, P2-7): prevents warm cancel/queue-drain split-brain, preserves CODEX_NON_INTERACTIVE_ENV, aborts fallback loops on eviction, syncs thinking_budget category, caps stdout buffer, guards active-run isolation switch, and evicts on removeCustomAgent', async () => {
    const root = await makeTempDir('fugue-u2-r3-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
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
          ...(cfg.env ? { env: cfg.env } : {}),
          processPool: pool
        }),
      onCapabilitiesChanged: () => {}
    });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      acpController,
      emitBeaconToStdout: false
    });

    try {
      const project = await orchestrator.registerProject('Round3Proj', workspace);

      // P0-1 Path A: Warm Turn 2 emits chunk AFTER abort during session/cancel before stopReason='cancelled'
      const pathALog = path.join(root, 'path-a.jsonl');
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: pathALog,
          engineName: 'claude',
          pool,
          env: { MOCK_CANCEL_MODE: 'chunk_during_cancel' }
        })
      );
      const aPathA = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'PathA',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({ projectId: project.projectId, agentId: aPathA.agentId, prompt: 'Warm Turn 1' });
      expect(pool.hasWarm(aPathA.agentId, 'acp:claude-code', workspace)).toBe(true);
      const sentA = await host.sendPrompt({
        projectId: project.projectId,
        agentId: aPathA.agentId,
        prompt: 'HOLD_NOW Path A Turn 2'
      });
      await waitFor(
        async () => (await readLog(pathALog)).filter((l) => l.method === 'session/prompt').length >= 2
      );
      await host.abortAgent({ projectId: project.projectId, agentId: aPathA.agentId, runId: sentA.runId });
      await host.waitForAgentIdle(aPathA.agentId);
      expect(pool.hasWarm(aPathA.agentId, 'acp:claude-code')).toBe(false);
      expect(store.getEngineHandle(aPathA.agentId, 'acp:claude-code')?.acpSessionId).toBeUndefined();
      expect(store.getEngineHandle(aPathA.agentId, 'acp:claude-code')?.lastSyncedTurn).toBe(0);

      // P0-1 Path B: Warm Turn 2 completes (end_turn + warm release) while abort races before queue drain
      const pathBLog = path.join(root, 'path-b.jsonl');
      const innerBridgeB = makeBridge({
        engineType: 'acp:codex',
        scriptPath,
        logFile: pathBLog,
        engineName: 'codex',
        pool
      });
      let pathBRunCount = 0;
      const racingBridgeB: ExternalRuntimeBridge = {
        engineType: 'acp:codex',
        capabilities: innerBridgeB.capabilities,
        isAvailable: () => innerBridgeB.isAvailable(),
        hasWarmSession: (id, cwd) => innerBridgeB.hasWarmSession(id, cwd),
        evictSession: (id) => innerBridgeB.evictSession(id),
        dispose: () => innerBridgeB.dispose(),
        async *dispatchPrompt(params: BridgeDispatchParams) {
          pathBRunCount += 1;
          if (pathBRunCount !== 2) {
            yield* innerBridgeB.dispatchPrompt(params);
            return;
          }
          // Let innerBridgeB finish Turn 2 (end_turn + warm pool release) BEFORE yielding frames to dispatcher
          const buffered = [];
          for await (const env of innerBridgeB.dispatchPrompt(params)) {
            buffered.push(env);
          }
          expect(pool.hasWarm(params.agentId, 'acp:codex', workspace)).toBe(true);
          for (const env of buffered) {
            yield env;
            if (env.payload.type === 'run.started') {
              await host.abortAgent({ projectId: params.projectId, agentId: params.agentId, runId: params.runId });
            }
          }
        }
      };
      host.registerBridge(racingBridgeB);
      const aPathB = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'PathB',
        engineType: 'acp:codex',
        modelId: 'acp:codex'
      });
      await host.runAgent({ projectId: project.projectId, agentId: aPathB.agentId, prompt: 'Warm Turn 1' });
      expect(pool.hasWarm(aPathB.agentId, 'acp:codex', workspace)).toBe(true);
      await host.runAgent({ projectId: project.projectId, agentId: aPathB.agentId, prompt: 'Racing Turn 2' });
      expect(pool.hasWarm(aPathB.agentId, 'acp:codex')).toBe(false);
      expect(store.getEngineHandle(aPathB.agentId, 'acp:codex')?.acpSessionId).toBeUndefined();
      expect(store.getEngineHandle(aPathB.agentId, 'acp:codex')?.lastSyncedTurn).toBe(0);

      // P1-2: AcpBridge.buildChildEnv preserves CODEX_NON_INTERACTIVE_ENV when options.env is omitted & scrubs FUGUE_*/ELECTRON_*
      const envDumpScript = path.join(root, 'env-dump-acp.mjs');
      const envOut1 = path.join(root, 'env1.json');
      const envOut2 = path.join(root, 'env2.json');
      await writeFile(
        envDumpScript,
        `import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const outFile = process.argv[2];
writeFileSync(outFile, JSON.stringify(process.env));
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
  else if (msg.method === 'session/new') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's_env' } }) + '\\n');
  else if (msg.method === 'session/prompt') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
});`,
        'utf8'
      );
      const prevForceColor = process.env.FORCE_COLOR;
      const prevGitPrompt = process.env.GIT_TERMINAL_PROMPT;
      process.env.FORCE_COLOR = '1';
      process.env.GIT_TERMINAL_PROMPT = '1';
      try {
        const noEnvBridge = new AcpBridge({
          engineType: 'acp:claude-code',
          presetId: 'claude-code',
          command: process.execPath,
          args: [envDumpScript, envOut1],
          processPool: pool
        });
        for await (const _ of noEnvBridge.dispatchPrompt({
          projectId: project.projectId,
          agentId: 'env_check_1',
          runId: 'r_env_1',
          workspaceRoot: workspace,
          prompt: 'hi'
        })) {
          /* drain */
        }
        const dumped1 = JSON.parse(await readFile(envOut1, 'utf8')) as Record<string, string>;
        expect(dumped1.FORCE_COLOR).toBe('0');
        expect(dumped1.GIT_TERMINAL_PROMPT).toBe('0');

        const secretEnvBridge = new AcpBridge({
          engineType: 'acp:codex',
          presetId: 'codex',
          command: process.execPath,
          args: [envDumpScript, envOut2],
          env: { FUGUE_VAULT_KEY: 'secret_leak', ELECTRON_RUN_AS_NODE: '1', SAFE_FLAG: 'yes' },
          processPool: pool
        });
        for await (const _ of secretEnvBridge.dispatchPrompt({
          projectId: project.projectId,
          agentId: 'env_check_2',
          runId: 'r_env_2',
          workspaceRoot: workspace,
          prompt: 'hi'
        })) {
          /* drain */
        }
        const dumped2 = JSON.parse(await readFile(envOut2, 'utf8')) as Record<string, string>;
        expect(dumped2.FUGUE_VAULT_KEY).toBeUndefined();
        expect(dumped2.ELECTRON_RUN_AS_NODE).toBeUndefined();
        expect(dumped2.SAFE_FLAG).toBe('yes');
      } finally {
        if (prevForceColor === undefined) delete process.env.FORCE_COLOR;
        else process.env.FORCE_COLOR = prevForceColor;
        if (prevGitPrompt === undefined) delete process.env.GIT_TERMINAL_PROMPT;
        else process.env.GIT_TERMINAL_PROMPT = prevGitPrompt;
        await pool.evict('env_check_1');
        await pool.evict('env_check_2');
      }

      // P1-4: Spawn fallback loop aborts on pool.evictEngine() deterministically via spawn marker (no fixed sleep)
      const slowFailLauncher1 = path.join(root, 'slow-fail-1.mjs');
      const launcher1SpawnedMarker = path.join(root, 'launcher1.spawned');
      const launcher2Marker = path.join(root, 'launcher2.hit');
      await writeFile(
        slowFailLauncher1,
        `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(launcher1SpawnedMarker)}, 'started');
setTimeout(() => { process.stderr.write('unexpected argument --acp\\n'); process.exit(2); }, 180);`,
        'utf8'
      );
      const launcher2Script = path.join(root, 'launcher2.mjs');
      await writeFile(launcher2Script, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(launcher2Marker)}, 'hit');`, 'utf8');
      let codexFallbackCalled = false;
      const fallbackBridge = new AcpBridge({
        engineType: 'acp:codex',
        presetId: 'codex',
        command: process.execPath,
        args: [slowFailLauncher1],
        fallbackLaunchers: [{ command: process.execPath, args: [launcher2Script] }],
        fallbackToCodexExec: true,
        codexFallbackBridge: {
          engineType: 'bridge:codex',
          capabilities: { supportsInteractiveApproval: false, supportsSessionHistory: false, supportsMidRunModelSwitch: false, supportsTokenUsage: true },
          isAvailable: async () => true,
          async *dispatchPrompt() {
            codexFallbackCalled = true;
          }
        },
        processPool: pool
      });
      const eventsFallback: string[] = [];
      const fallbackIter = (async () => {
        for await (const env of fallbackBridge.dispatchPrompt({
          projectId: project.projectId,
          agentId: 'evict_fallback_agent',
          runId: 'r_fb',
          workspaceRoot: workspace,
          prompt: 'hello'
        })) {
          if (env.payload.type === 'run.finished') eventsFallback.push(env.payload.status);
        }
      })();
      await waitFor(async () => {
        try {
          return (await readFile(launcher1SpawnedMarker, 'utf8')) === 'started';
        } catch {
          return false;
        }
      });
      await pool.evictEngine('acp:codex');
      await fallbackIter;
      expect(eventsFallback).toEqual(['aborted']);
      expect(codexFallbackCalled).toBe(false);
      await expect(readFile(launcher2Marker, 'utf8')).rejects.toThrow();

      // P1-4b + P2-7: await host.unregisterBridge & acp.removeCustomAgent guarantee child ESRCH
      const unregLog = path.join(root, 'unreg.jsonl');
      host.registerBridge(
        makeBridge({ engineType: 'acp:claude-code', scriptPath, logFile: unregLog, engineName: 'claude', pool })
      );
      const aUnreg = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'UnregAgent',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({ projectId: project.projectId, agentId: aUnreg.agentId, prompt: 'Warm before unreg' });
      const unregPid = (await readLog(unregLog)).filter((l) => l.event === 'spawn').at(-1)!.pid;
      expect(isPidAlive(unregPid)).toBe(true);
      await host.unregisterBridge('acp:claude-code');
      expect(isPidAlive(unregPid)).toBe(false);

      const customLog = path.join(root, 'custom.jsonl');
      const customDesc = await acpController.configureAgent({
        id: 'my-custom',
        presetId: 'custom',
        displayName: 'My Custom',
        enabled: true,
        command: process.execPath,
        args: [scriptPath],
        env: { MOCK_LOG_FILE: customLog, MOCK_ENGINE_NAME: 'custom' },
        probeNow: false
      });
      const aCustom = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'CustomAgent',
        engineType: customDesc.engineType,
        modelId: customDesc.engineType
      });
      await host.runAgent({ projectId: project.projectId, agentId: aCustom.agentId, prompt: 'Warm custom' });
      const customPid = (await readLog(customLog)).filter((l) => l.event === 'spawn').at(-1)!.pid;
      expect(isPidAlive(customPid)).toBe(true);
      await acpController.removeCustomAgent('my-custom');
      expect(isPidAlive(customPid)).toBe(false);

      // P1-5: category='thought_level' option named 'thinking_budget' overrides prior reasoningEffort='high'
      const budgetLog = path.join(root, 'budget.jsonl');
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: budgetLog,
          engineName: 'claude',
          pool,
          env: { MOCK_BUDGET_OPT: '1' }
        })
      );
      const aBudget = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'BudgetAgent',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code',
        reasoningEffort: 'high'
      });
      await host.runAgent({ projectId: project.projectId, agentId: aBudget.agentId, prompt: 'Turn 1 high' });
      await gateway.invokeRpcMethod('agent.updateConfig', {
        agentId: aBudget.agentId,
        acpConfigOptions: { thinking_budget: 'low' }
      });
      await host.runAgent({ projectId: project.projectId, agentId: aBudget.agentId, prompt: 'Turn 2 low budget' });
      const budgetLogs = await readLog(budgetLog);
      expect(
        budgetLogs.some(
          (l) =>
            l.method === 'session/set_config_option' &&
            l.params?.configId === 'thinking_budget' &&
            l.params?.value === 'low'
        )
      ).toBe(true);

      // P2-7: agent.updateConfig rejects isolationMode switch while agent has an active run
      const activeLog = path.join(root, 'active-iso.jsonl');
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: activeLog,
          engineName: 'claude',
          pool,
          env: { MOCK_CANCEL_MODE: 'graceful_silent' }
        })
      );
      const aBusy = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'BusyIso',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      const sentBusy = await host.sendPrompt({
        projectId: project.projectId,
        agentId: aBusy.agentId,
        prompt: 'HOLD_NOW busy'
      });
      await waitFor(async () => (await readLog(activeLog)).some((l) => l.method === 'session/prompt'));
      await expect(
        gateway.invokeRpcMethod('agent.updateConfig', {
          agentId: aBusy.agentId,
          isolationMode: 'git_worktree'
        })
      ).rejects.toThrow(/Cannot change isolationMode/i);
      await host.abortAgent({ projectId: project.projectId, agentId: aBusy.agentId, runId: sentBusy.runId });
      await host.waitForAgentIdle(aBusy.agentId);

      // P2-7: MAX_ACP_STDOUT_BUFFER_BYTES safety limit kills runaway child cleanly without OOM
      const overflowLog = path.join(root, 'overflow.jsonl');
      host.registerBridge(
        makeBridge({
          engineType: 'acp:codex',
          scriptPath,
          logFile: overflowLog,
          engineName: 'codex',
          pool,
          env: { MOCK_STDOUT_OVERFLOW: '1' }
        })
      );
      const aOverflow = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'OverflowAgent',
        engineType: 'acp:codex',
        modelId: 'acp:codex'
      });
      const overflowRun = await host.runAgent({
        projectId: project.projectId,
        agentId: aOverflow.agentId,
        prompt: 'Trigger stdout overflow'
      });
      const finishedOverflow = overflowRun.events.find((e) => e.payload.type === 'run.finished');
      expect(finishedOverflow?.payload.type === 'run.finished' && finishedOverflow.payload.status).toBe('failed');
      expect(finishedOverflow?.payload.type === 'run.finished' ? finishedOverflow.payload.error : '').toContain(
        'safety limit'
      );
      const overflowPid = (await readLog(overflowLog)).filter((l) => l.event === 'spawn').at(-1)!.pid;
      expect(isPidAlive(overflowPid)).toBe(false);
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('Round 4a (P0-1, P0-2): prevents pre+post-abort update divergence and mid-delta queue-drop divergence', async () => {
    const root = await makeTempDir('fugue-u2-r4a-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    await writeFile(scriptPath, AUDIT_MOCK_ACP_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const host = new AgentSessionHost({ orchestrator, acpProcessPool: pool });

    try {
      const project = await orchestrator.registerProject('Round4aProj', workspace);

      // 1. P0-1: Warm Turn 2 emits chunk #1 BEFORE abort AND chunk #2 DURING session/cancel -> MUST evict & invalidate, Turn 3 runs full_projection
      const p01Log = path.join(root, 'p01.jsonl');
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: p01Log,
          engineName: 'claude',
          pool,
          env: { MOCK_CANCEL_MODE: 'pre_and_post_chunk_cancel' }
        })
      );
      const aP01 = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'P01Diverge',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({ projectId: project.projectId, agentId: aP01.agentId, prompt: 'P01_TURN_1_ORIGIN' });
      expect(pool.hasWarm(aP01.agentId, 'acp:claude-code', workspace)).toBe(true);

      let sawPreChunk1 = false;
      const unsubP01 = orchestrator.onEvent((env) => {
        if (env.agentId === aP01.agentId && env.payload.type === 'message.delta' && env.payload.delta.includes('PRE_ABORT_CHUNK_1')) {
          sawPreChunk1 = true;
        }
      });
      const sentP01 = await host.sendPrompt({
        projectId: project.projectId,
        agentId: aP01.agentId,
        prompt: 'HOLD_NOW P01 Turn 2'
      });
      await waitFor(() => sawPreChunk1);
      unsubP01();
      await host.abortAgent({ projectId: project.projectId, agentId: aP01.agentId, runId: sentP01.runId });
      await host.waitForAgentIdle(aP01.agentId);

      expect(pool.hasWarm(aP01.agentId, 'acp:claude-code')).toBe(false);
      expect(store.getEngineHandle(aP01.agentId, 'acp:claude-code')?.acpSessionId).toBeUndefined();
      expect(store.getEngineHandle(aP01.agentId, 'acp:claude-code')?.lastSyncedTurn).toBe(0);

      await host.runAgent({ projectId: project.projectId, agentId: aP01.agentId, prompt: 'P01 Turn 3' });
      const p01Turn3Prompt = (
        (await readLog(p01Log)).filter((l) => l.method === 'session/prompt').at(-1)!.params
          ?.prompt as Array<{ text: string }>
      )[0]!.text;
      expect(p01Turn3Prompt).toContain('P01_TURN_1_ORIGIN');
      expect(p01Turn3Prompt).toContain('PRE_ABORT_CHUNK_1');
      expect(p01Turn3Prompt).not.toContain('LATE_POST_ABORT_CHUNK');

      // 2. P0-2: Warm Turn 2 aborts AFTER consuming delta #1 while delta #2 + run.finished(completed) are buffered
      const p02Log = path.join(root, 'p02.jsonl');
      const innerP02 = makeBridge({
        engineType: 'acp:codex',
        scriptPath,
        logFile: p02Log,
        engineName: 'codex',
        pool,
        env: { MOCK_MULTI_DELTA: '1' }
      });
      let p02Count = 0;
      const midDeltaRaceBridge: ExternalRuntimeBridge = {
        engineType: 'acp:codex',
        capabilities: innerP02.capabilities,
        isAvailable: () => innerP02.isAvailable(),
        hasWarmSession: (id, cwd) => innerP02.hasWarmSession(id, cwd),
        evictSession: (id) => innerP02.evictSession(id),
        dispose: () => innerP02.dispose(),
        async *dispatchPrompt(params: BridgeDispatchParams) {
          p02Count += 1;
          if (p02Count !== 2) {
            yield* innerP02.dispatchPrompt(params);
            return;
          }
          const buffered = [];
          for await (const env of innerP02.dispatchPrompt(params)) buffered.push(env);
          let yieldedDeltas = 0;
          for (const env of buffered) {
            yield env;
            if (env.payload.type === 'message.delta') {
              yieldedDeltas += 1;
              if (yieldedDeltas === 1) {
                await host.abortAgent({ projectId: params.projectId, agentId: params.agentId, runId: params.runId });
              }
            }
          }
        }
      };
      host.registerBridge(midDeltaRaceBridge);
      const aP02 = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'P02MidDelta',
        engineType: 'acp:codex',
        modelId: 'acp:codex'
      });
      await host.runAgent({ projectId: project.projectId, agentId: aP02.agentId, prompt: 'Warm Turn 1' });
      await host.runAgent({ projectId: project.projectId, agentId: aP02.agentId, prompt: 'MULTI_DELTA Turn 2' });
      expect(pool.hasWarm(aP02.agentId, 'acp:codex')).toBe(false);
      expect(store.getEngineHandle(aP02.agentId, 'acp:codex')?.acpSessionId).toBeUndefined();
      expect(store.getEngineHandle(aP02.agentId, 'acp:codex')?.lastSyncedTurn).toBe(0);
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('Round 4b (P1-2, P1-3): blocks post-abort fs/write_text_file mutation and invalidates stale ACP handle on native fallback', async () => {
    const root = await makeTempDir('fugue-u2-r4b-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    await writeFile(scriptPath, AUDIT_MOCK_ACP_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const fallbackModel: ModelProfile = {
      id: 'fallback-native-model',
      displayName: 'Fallback Native',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      baseUrl: 'https://mock.local/v1',
      maxContextWindow: 128_000,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false, thinkingSupport: 'none' },
      trustDomain: 'public_cloud'
    };
    const stubNativeProvider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference() {
        yield { type: 'text_delta', delta: 'Recovered via native fallback' };
        yield {
          type: 'done',
          stopReason: 'end_turn',
          usage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
        };
      }
    };
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      provider: stubNativeProvider,
      modelRegistry: { [fallbackModel.id]: fallbackModel },
      fallbackModelId: fallbackModel.id,
      enableBridgeFallbackToNative: true
    });

    try {
      const project = await orchestrator.registerProject('Round4bProj', workspace);

      // 3. P1-2: Post-abort fs/write_text_file during cancel grace is rejected without touching disk
      const forbiddenFile = path.join(workspace, 'post-abort-forbidden.txt');
      const p12Log = path.join(root, 'p12.jsonl');
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: p12Log,
          engineName: 'claude',
          pool,
          env: { MOCK_CANCEL_MODE: 'post_abort_fs_write', MOCK_POST_ABORT_WRITE: forbiddenFile }
        })
      );
      const aP12 = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'P12FsGuard',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      let sawP12Chunk = false;
      const unsubP12 = orchestrator.onEvent((env) => {
        if (env.agentId === aP12.agentId && env.payload.type === 'message.delta') sawP12Chunk = true;
      });
      const sentP12 = await host.sendPrompt({
        projectId: project.projectId,
        agentId: aP12.agentId,
        prompt: 'HOLD_NOW attempt write on cancel'
      });
      await waitFor(() => sawP12Chunk);
      unsubP12();
      await host.abortAgent({ projectId: project.projectId, agentId: aP12.agentId, runId: sentP12.runId });
      await host.waitForAgentIdle(aP12.agentId);
      await expect(readFile(forbiddenFile, 'utf8')).rejects.toThrow();
      expect(pool.hasWarm(aP12.agentId, 'acp:claude-code')).toBe(false);

      // 4. P1-3: Native fallback invalidates ACP handle & evicts warm process
      const p13Log = path.join(root, 'p13.jsonl');
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: p13Log,
          engineName: 'claude',
          pool,
          env: { MOCK_RATE_LIMIT_PROMPT: '1' }
        })
      );
      const aP13 = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'P13Fallback',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      await host.runAgent({ projectId: project.projectId, agentId: aP13.agentId, prompt: 'Warm Turn 1' });
      expect(store.getEngineHandle(aP13.agentId, 'acp:claude-code')?.acpSessionId).toBeDefined();
      const fbRun = await host.runAgent({
        projectId: project.projectId,
        agentId: aP13.agentId,
        prompt: 'TRIGGER_FALLBACK Turn 2'
      });
      expect(fbRun.events.some((e) => e.payload.type === 'bridge.fallback')).toBe(true);
      expect(pool.hasWarm(aP13.agentId, 'acp:claude-code')).toBe(false);
      expect(store.getEngineHandle(aP13.agentId, 'acp:claude-code')?.acpSessionId).toBeUndefined();
      expect(store.getEngineHandle(aP13.agentId, 'acp:claude-code')?.lastSyncedTurn).toBe(0);
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('Round 4c (P2-4): guards stale-worktree active detach and invalidates engine handles on legacy snapshot overwrite', async () => {
    const root = await makeTempDir('fugue-u2-r4c-');
    const workspace = path.join(root, 'repo');
    const generalDir = path.join(root, 'general');
    await mkdir(workspace, { recursive: true });
    await mkdir(generalDir, { recursive: true });
    const scriptPath = path.join(root, 'mock-acp.mjs');
    await writeFile(scriptPath, AUDIT_MOCK_ACP_SCRIPT, 'utf8');

    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const host = new AgentSessionHost({ orchestrator, acpProcessPool: pool });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      emitBeaconToStdout: false
    });

    try {
      const project = await orchestrator.registerProject('Round4cProj', workspace);

      // 5. P2-4a: Stale worktreePath on shared_tree rejects detach while active run is in flight
      const staleWtAgent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'StaleWtActive',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code',
        isolationMode: 'shared_tree',
        worktreePath: path.join(root, 'stale-wt-dir')
      });
      host.registerBridge(
        makeBridge({
          engineType: 'acp:claude-code',
          scriptPath,
          logFile: path.join(root, 'stale-wt.jsonl'),
          engineName: 'claude',
          pool,
          env: { MOCK_CANCEL_MODE: 'graceful_silent' }
        })
      );
      const sentStale = await host.sendPrompt({
        projectId: project.projectId,
        agentId: staleWtAgent.agentId,
        prompt: 'HOLD_NOW active stale wt'
      });
      await waitFor(
        async () => (await readLog(path.join(root, 'stale-wt.jsonl'))).some((l) => l.method === 'session/prompt')
      );
      await expect(
        gateway.invokeRpcMethod('agent.updateConfig', {
          agentId: staleWtAgent.agentId,
          isolationMode: 'shared_tree'
        })
      ).rejects.toThrow(/Cannot change isolationMode/i);
      await host.abortAgent({ projectId: project.projectId, agentId: staleWtAgent.agentId, runId: sentStale.runId });
      await host.waitForAgentIdle(staleWtAgent.agentId);

      // 6. P2-4b: Legacy snapshot overwrite invalidates engine handles in SQLite
      await orchestrator.ensureGeneralWorkspace(generalDir);
      const legacyAgent = await orchestrator.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'LegacySnap',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      store.upsertEngineHandle({
        agentId: legacyAgent.agentId,
        engineType: 'acp:claude-code',
        transportKind: 'acp',
        acpSessionId: 'ses_legacy_1',
        cwd: generalDir,
        lastSyncedTurn: 1,
        updatedAt: Date.now()
      });
      await applyDomainSnapshot(
        {
          orchestrator,
          providerVault: {} as never,
          onStandaloneSessionSynced: (id: string) => host.reloadAgentMessagesFromStore(id)
        },
        'standalone_sessions',
        {
          sessions: [
            {
              agent: legacyAgent,
              messages: [
                { id: 'lu1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'Legacy msg 1' }], createdAt: 10 },
                { id: 'la1', role: 'assistant', turnIndex: 1, blocks: [{ type: 'text', text: 'Legacy ans 1' }], createdAt: 20 }
              ]
            }
          ]
        }
      );
      expect(store.getEngineHandle(legacyAgent.agentId, 'acp:claude-code')?.acpSessionId).toBeUndefined();
      expect(store.getEngineHandle(legacyAgent.agentId, 'acp:claude-code')?.lastSyncedTurn).toBe(0);
    } finally {
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });
});
