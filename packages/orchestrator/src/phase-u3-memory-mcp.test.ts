import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpBridge, AcpProcessPool } from '@fugue/bridges';
import { buildStructuredToolClueStub } from '@fugue/core';
import {
  DEFAULT_GENERAL_USER_PREFERENCES,
  type AccessClearanceTier,
  type CanonicalMessage
} from '@fugue/protocol';
import {
  AgentSessionHost,
  LocalDaemonGateway,
  LocalWorkspaceOrchestrator,
  MCP_MEMORY_BRIDGE_FLAG,
  MCP_MEMORY_SERVER_NAME,
  OrchestratorStore,
  resolveDefaultMcpBridgeScriptPath,
  updateDeterministicStateCard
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

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../..');
const BUNDLED_DAEMON_PATH = path.resolve(REPO_ROOT, 'apps/desktop/resources/daemon.mjs');
const BUNDLED_BRIDGE_PATH = path.resolve(REPO_ROOT, 'apps/desktop/resources/mcp-memory-bridge.mjs');
const COMPILED_DAEMON_MAIN_PATH = path.resolve(REPO_ROOT, 'packages/orchestrator/dist/daemon-main.js');

/**
 * Real-subprocess mock ACP server supporting BOTH:
 * - `MOCK_MCP_HTTP=1`: advertises `mcpCapabilities: { http: true }` and invokes the mounted
 *   HTTP `/mcp/memory` server directly during `session/prompt`.
 * - `MOCK_MCP_HTTP=0`: advertises `mcpCapabilities: { http: false }` and ACTUALLY SPAWNS the
 *   mounted stdio `--mcp-memory-bridge` child process, exchanging real newline-delimited
 *   JSON-RPC 2.0 frames over stdin/stdout!
 */
const PHASE_U3_MOCK_ACP_SCRIPT = `
import { spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.argv.includes('--version') || process.argv.includes('-v')) {
  process.stdout.write('phase-u3-mock-acp 1.0.0\\n');
  process.exit(0);
}

const logFile = process.env.MOCK_LOG_FILE || '';
const resultFile = process.env.MOCK_RESULT_FILE || '';
const supportsHttp = process.env.MOCK_MCP_HTTP === '1';
const artifactIdToRead = process.env.MOCK_ARTIFACT_ID || '';
const searchQuery = process.env.MOCK_SEARCH_QUERY || 'ALPHA_SECRET_PORT';

let sessionSeq = 0;
let mountedMcpServers = [];

function log(entry) {
  if (!logFile) return;
  appendFileSync(logFile, JSON.stringify({ pid: process.pid, ...entry }) + '\\n');
}
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

async function callHttpMcp(spec, body) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (Array.isArray(spec.headers)) {
    for (const h of spec.headers) headers[h.name] = h.value;
  }
  const resp = await fetch(spec.url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  const text = await resp.text();
  return { status: resp.status, body: text ? JSON.parse(text) : null };
}

async function runHttpScenario(spec) {
  const initRes = await callHttpMcp(spec, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', clientInfo: { name: 'mock-acp-http', version: '1.0' } }
  });
  const notifRes = await callHttpMcp(spec, {
    jsonrpc: '2.0',
    method: 'notifications/initialized'
  });
  const pingRes = await callHttpMcp(spec, { jsonrpc: '2.0', id: 2, method: 'ping' });
  const listRes = await callHttpMcp(spec, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
  const briefRes = await callHttpMcp(spec, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'fugue_get_session_brief', arguments: {} }
  });
  const searchAllRes = await callHttpMcp(spec, {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'fugue_search_history', arguments: { query: searchQuery } }
  });
  const searchFilteredRes = await callHttpMcp(spec, {
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'fugue_search_history', arguments: { query: 'CODEX_MARKER', engineFilter: 'acp:codex' } }
  });
  const readTurnsRes = await callHttpMcp(spec, {
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'fugue_read_turns', arguments: { startTurn: 1, endTurn: 2 } }
  });
  const badTurnsRes = await callHttpMcp(spec, {
    jsonrpc: '2.0',
    id: 8,
    method: 'tools/call',
    params: { name: 'fugue_read_turns', arguments: { startTurn: 5, endTurn: 2 } }
  });
  const artifactRes = artifactIdToRead
    ? await callHttpMcp(spec, {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'fugue_read_artifact', arguments: { artifactId: artifactIdToRead } }
      })
    : null;
  const changesRes = await callHttpMcp(spec, {
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: { name: 'fugue_list_workspace_changes', arguments: {} }
  });
  return {
    transport: 'http',
    spec,
    initRes,
    notifStatus: notifRes.status,
    pingRes,
    listRes,
    briefRes,
    searchAllRes,
    searchFilteredRes,
    readTurnsRes,
    badTurnsRes,
    artifactRes,
    changesRes
  };
}

async function runStdioScenario(spec) {
  const childEnv = { ...process.env };
  if (Array.isArray(spec.env)) {
    for (const pair of spec.env) childEnv[pair.name] = pair.value;
  }
  const child = spawn(spec.command, spec.args || [], {
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let rawStdout = '';
  let rawStderr = '';
  const parsedLines = [];
  const waiters = new Map();

  child.stderr.on('data', (chunk) => {
    rawStderr += chunk.toString('utf8');
  });

  const childRl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  childRl.on('line', (line) => {
    rawStdout += line + '\\n';
    const parsed = JSON.parse(line);
    parsedLines.push(parsed);
    const w = waiters.get(parsed.id);
    if (w) {
      waiters.delete(parsed.id);
      w(parsed);
    }
  });

  const rpc = (id, method, params) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Stdio bridge RPC timeout: ' + method)), 8000);
      waiters.set(id, (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\\n');
    });

  const initRes = await rpc(1, 'initialize', {
    protocolVersion: '2025-03-26',
    clientInfo: { name: 'mock-acp-stdio', version: '1.0' }
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\\n');
  const listRes = await rpc(2, 'tools/list');
  const searchRes = await rpc(3, 'tools/call', {
    name: 'fugue_search_history',
    arguments: { query: searchQuery }
  });
  child.stdin.end();
  const exitCode = await new Promise((resolve) => {
    child.once('exit', (code) => resolve(code));
  });

  return {
    transport: 'stdio',
    spec,
    initRes,
    listRes,
    searchRes,
    parsedLineCount: parsedLines.length,
    rawStdout,
    rawStderr,
    exitCode
  };
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  const { id, method, params } = msg;
  log({ method, params });

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: supportsHttp, sse: false }
        },
        agentInfo: { name: 'phase-u3-mock-acp', version: '1.0.0' }
      }
    });
    return;
  }

  if (method === 'session/new') {
    sessionSeq += 1;
    mountedMcpServers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
    send({
      jsonrpc: '2.0',
      id,
      result: { sessionId: 'ses_u3_' + process.pid + '_' + sessionSeq }
    });
    return;
  }

  if (method === 'session/load') {
    mountedMcpServers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
    send({ jsonrpc: '2.0', id, result: { sessionId: params.sessionId } });
    return;
  }

  if (method === 'session/prompt') {
    const promptText = Array.isArray(params?.prompt)
      ? params.prompt.map((p) => p.text || '').join('')
      : '';
    const memorySpec = mountedMcpServers.find((s) => s.name === 'fugue-session-memory');
    let report = { mountedCount: mountedMcpServers.length, promptText };
    if (memorySpec) {
      try {
        report = {
          ...report,
          ...(memorySpec.type === 'http'
            ? await runHttpScenario(memorySpec)
            : await runStdioScenario(memorySpec))
        };
      } catch (err) {
        report = { ...report, error: err instanceof Error ? err.message : String(err) };
      }
    }
    if (resultFile) {
      writeFileSync(resultFile, JSON.stringify(report, null, 2), 'utf8');
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'U3_ACP_DONE mounted=' + String(Boolean(memorySpec)) }
        }
      }
    });
    send({
      jsonrpc: '2.0',
      id,
      result: { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 6 } }
    });
    return;
  }

  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown ' + method } });
  }
});
`;

async function rawHttpPost(options: {
  host: string;
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: options.host,
        port: options.port,
        path: options.path,
        method: options.method ?? 'POST',
        headers: options.headers
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

async function runStdioSmokeAgainstScript(params: {
  scriptPath: string;
  endpointUrl: string;
  token: string;
  query: string;
}): Promise<{
  initRes: Record<string, unknown>;
  listRes: Record<string, unknown>;
  searchRes: Record<string, unknown>;
  stdoutLines: string[];
  exitCode: number | null;
}> {
  const child = spawn(process.execPath, [params.scriptPath, MCP_MEMORY_BRIDGE_FLAG], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_NO_WARNINGS: '1',
      FUGUE_MCP_MEMORY_URL: params.endpointUrl,
      FUGUE_MCP_MEMORY_TOKEN: params.token
    },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const stdoutLines: string[] = [];
  const waiters = new Map<number, (msg: Record<string, unknown>) => void>();
  let buf = '';
  child.stdout.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.length > 0) {
        stdoutLines.push(line);
        const parsed = JSON.parse(line) as Record<string, unknown>;
        const id = parsed['id'];
        if (typeof id === 'number') {
          const fn = waiters.get(id);
          if (fn) {
            waiters.delete(id);
            fn(parsed);
          }
        }
      }
      nl = buf.indexOf('\n');
    }
  });

  const call = (id: number, method: string, rpcParams?: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 8_000);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', id, method, ...(rpcParams ? { params: rpcParams } : {}) })}\n`
      );
    });

  const initRes = await call(1, 'initialize', {
    protocolVersion: '2025-03-26',
    clientInfo: { name: 'bundle-smoke', version: '1.0' }
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const listRes = await call(2, 'tools/list');
  const searchRes = await call(3, 'tools/call', {
    name: 'fugue_search_history',
    arguments: { query: params.query }
  });
  child.stdin.end();
  const exitCode = await new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
  });
  return { initRes, listRes, searchRes, stdoutLines, exitCode };
}

function seedLongCrossEngineSession(params: {
  store: OrchestratorStore;
  projectId: string;
  agentId: string;
  workspaceRoot: string;
  artifactDir: string;
  includeConfidential?: boolean;
}): { publicArtifactId: string; confidentialArtifactId: string } {
  const largePayload = `ARCHIVED_TOOL_HEADER_OK\n${'LOG_LINE_DATA_9876543210 '.repeat(220)}\nARCHIVED_TAIL_MARKER_Z9`;
  expect(Buffer.byteLength(largePayload, 'utf8')).toBeGreaterThan(4 * 1024);
  const publicStub = buildStructuredToolClueStub({
    block: {
      type: 'tool_result',
      callId: 'call_big_1',
      toolName: 'read_file',
      content: largePayload,
      isError: false
    },
    artifactDir: params.artifactDir,
    toolArgs: { path: 'logs/build.log' }
  });
  expect(publicStub.persisted).toBe(true);

  const secretPayload = `[clearance=confidential]\nCONFIDENTIAL_KEY_MATERIAL=TOP_SECRET_999\n${'CONF_LINE '.repeat(450)}`;
  const confidentialStub = buildStructuredToolClueStub({
    block: {
      type: 'tool_result',
      callId: 'call_secret_1',
      toolName: 'kb_read_section',
      content: secretPayload,
      isError: false
    },
    artifactDir: params.artifactDir,
    toolArgs: { docId: 'doc_conf_1' }
  });
  expect(confidentialStub.persisted).toBe(true);

  const messages: CanonicalMessage[] = [
    {
      id: 'm_u1',
      role: 'user',
      turnIndex: 1,
      blocks: [{ type: 'text', text: 'Configure service with ALPHA_SECRET_PORT=7419 and inspect logs.' }],
      createdAt: 100
    },
    {
      id: 'm_a1_call',
      role: 'assistant',
      turnIndex: 1,
      originEngineType: 'direct',
      originModelId: 'gpt-5',
      blocks: [
        { type: 'tool_call', callId: 'call_big_1', toolName: 'read_file', args: { path: 'logs/build.log' } },
        {
          type: 'tool_call',
          callId: 'call_edit_1',
          toolName: 'edit_file',
          args: { path: path.join(params.workspaceRoot, 'src/auth/token.ts') }
        },
        {
          type: 'tool_call',
          callId: 'call_edit_fail',
          toolName: 'edit_file',
          args: { path: path.join(params.workspaceRoot, 'src/never-changed.ts') }
        }
      ],
      createdAt: 105
    },
    {
      id: 'm_t1',
      role: 'tool',
      turnIndex: 1,
      blocks: [
        {
          type: 'tool_result',
          callId: 'call_big_1',
          toolName: 'read_file',
          content: publicStub.stub,
          archivedArtifactPath: publicStub.artifactPath,
          isError: false
        },
        {
          type: 'tool_result',
          callId: 'call_edit_1',
          toolName: 'edit_file',
          content: `[file.diff | path=${path.join(params.workspaceRoot, 'src/auth/token.ts')} | +18/-4]`,
          isError: false
        },
        {
          type: 'tool_result',
          callId: 'call_edit_fail',
          toolName: 'edit_file',
          content: 'Permission denied editing src/never-changed.ts',
          isError: true
        }
      ],
      createdAt: 108
    },
    {
      id: 'm_a1',
      role: 'assistant',
      turnIndex: 1,
      originEngineType: 'direct',
      originModelId: 'gpt-5',
      blocks: [{ type: 'text', text: 'Set ALPHA_SECRET_PORT=7419 in auth config.' }],
      createdAt: 110
    },
    ...(params.includeConfidential === false
      ? [
          {
            id: 'm_u2',
            role: 'user' as const,
            turnIndex: 2,
            blocks: [{ type: 'text' as const, text: 'Inspect public design notes.' }],
            createdAt: 120
          },
          {
            id: 'm_a2',
            role: 'assistant' as const,
            turnIndex: 2,
            originEngineType: 'direct' as const,
            originModelId: 'gpt-5',
            blocks: [{ type: 'text' as const, text: 'Reviewed public design notes.' }],
            createdAt: 130
          }
        ]
      : [
          {
            id: 'm_u2',
            role: 'user' as const,
            turnIndex: 2,
            blocks: [{ type: 'text' as const, text: 'Inspect restricted financial spec.' }],
            createdAt: 120
          },
          {
            id: 'm_a2_call',
            role: 'assistant' as const,
            turnIndex: 2,
            originEngineType: 'direct' as const,
            originModelId: 'local-private-model',
            blocks: [
              { type: 'tool_call' as const, callId: 'call_secret_1', toolName: 'kb_read_section', args: { docId: 'doc_conf_1' } }
            ],
            createdAt: 125
          },
          {
            id: 'm_t2',
            role: 'tool' as const,
            turnIndex: 2,
            blocks: [
              {
                type: 'tool_result' as const,
                callId: 'call_secret_1',
                toolName: 'kb_read_section',
                content: `[clearance=confidential] ${confidentialStub.stub}`,
                archivedArtifactPath: confidentialStub.artifactPath,
                isError: false
              }
            ],
            createdAt: 128
          },
          {
            id: 'm_a2',
            role: 'assistant' as const,
            turnIndex: 2,
            originEngineType: 'direct' as const,
            originModelId: 'local-private-model',
            blocks: [{ type: 'text' as const, text: 'Reviewed confidential doc_conf_1.' }],
            createdAt: 130
          }
        ])
  ];

  // Add 24 more turns (turns 3..26) including an acp:codex turn and additional file edits
  for (let turn = 3; turn <= 26; turn += 1) {
    const isCodexTurn = turn === 15;
    messages.push({
      id: `m_u${turn}`,
      role: 'user',
      turnIndex: turn,
      blocks: [{ type: 'text', text: isCodexTurn ? 'Run CODEX_MARKER refactor on MCP server.' : `Routine follow-up step ${turn}` }],
      createdAt: 100 + turn * 20
    });
    messages.push({
      id: `m_a${turn}`,
      role: 'assistant',
      turnIndex: turn,
      originEngineType: isCodexTurn ? 'acp:codex' : 'direct',
      originModelId: isCodexTurn ? 'codex-pro' : 'gpt-5',
      blocks: isCodexTurn
        ? [
            {
              type: 'tool_call',
              callId: 'call_edit_2',
              toolName: 'edit_file',
              args: { path: 'src/auth/token.ts' }
            },
            {
              type: 'tool_result',
              callId: 'call_edit_2',
              toolName: 'edit_file',
              content: '[file.diff | path=src/auth/token.ts | +5/-2]\n[file.diff | path=src/mcp/server.ts | +42/-0]',
              isError: false
            },
            { type: 'text', text: 'Completed CODEX_MARKER refactor across auth and mcp.' }
          ]
        : [{ type: 'text', text: `Completed step ${turn}.` }],
      createdAt: 100 + turn * 20 + 10
    });
  }

  params.store.replaceAgentMessages({
    projectId: params.projectId,
    agentId: params.agentId,
    messages
  });
  return {
    publicArtifactId: publicStub.artifactId,
    confidentialArtifactId: confidentialStub.artifactId
  };
}

describe('Phase U3: Built-in fugue-session-memory MCP Server (HTTP Priority, Electron Stdio Shim, Least-Privilege Security)', () => {
  it('enforces strict security isolation: token separation, loopback/LAN/Host/Origin guard, immediate revocation on eviction/rewind/worktree/delete/shutdown/TTL, cross-session & clearance isolation', async () => {
    const root = await makeTempDir('fugue-u3-sec-');
    const workspaceA = path.join(root, 'repo-a');
    const workspaceB = path.join(root, 'repo-b');
    const artifactDir = path.join(root, 'artifacts');
    await mkdir(workspaceA, { recursive: true });
    await mkdir(workspaceB, { recursive: true });
    await mkdir(artifactDir, { recursive: true });

    let fakeNow = 1_700_000_000_000;
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store, now: () => fakeNow });
    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0, now: () => fakeNow });
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      kernelOptions: { artifactDir },
      now: () => fakeNow
    });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      allowLanAccess: true,
      emitBeaconToStdout: false
    });
    const started = await gateway.start();

    try {
      const projA = await orchestrator.registerProject('ProjA', workspaceA);
      const projB = await orchestrator.registerProject('ProjB', workspaceB);
      const agentA = await orchestrator.createAgent({
        projectId: projA.projectId,
        displayName: 'AgentA',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });
      const agentB = await orchestrator.createAgent({
        projectId: projB.projectId,
        displayName: 'AgentB',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      const { publicArtifactId, confidentialArtifactId } = seedLongCrossEngineSession({
        store,
        projectId: projA.projectId,
        agentId: agentA.agentId,
        workspaceRoot: workspaceA,
        artifactDir
      });

      const issueA = (tiers: readonly AccessClearanceTier[] = ['public', 'internal'], ttlMs?: number) =>
        host.mcpMemoryTokens.issue({
          projectId: projA.projectId,
          agentId: agentA.agentId,
          allowedClearanceTiers: tiers,
          workspaceRoot: workspaceA,
          engineType: 'acp:claude-code',
          ...(ttlMs !== undefined ? { ttlMs } : {})
        });

      const issuedA = issueA(['public', 'internal']);
      const issuedB = host.mcpMemoryTokens.issue({
        projectId: projB.projectId,
        agentId: agentB.agentId,
        allowedClearanceTiers: ['public', 'internal'],
        workspaceRoot: workspaceB,
        engineType: 'acp:claude-code'
      });

      // 1. mcpSessionToken MUST be rejected on /rpc, /events, and /health
      const rpcWithMcpToken = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/rpc',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${issuedA.token}`
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'project.list' })
      });
      expect(rpcWithMcpToken.status).toBe(403);

      const eventsWithMcpToken = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: `/events?projectId=${encodeURIComponent(projA.projectId)}`,
        method: 'GET',
        headers: { Authorization: `Bearer ${issuedA.token}` }
      });
      expect(eventsWithMcpToken.status).toBe(403);

      const healthWithMcpToken = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/health',
        method: 'GET',
        headers: { Authorization: `Bearer ${issuedA.token}` }
      });
      expect(healthWithMcpToken.status).toBe(403);

      // 2. Master daemonToken MUST be rejected on /mcp/memory
      const mcpWithMasterToken = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${started.token}`
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
      });
      expect(mcpWithMasterToken.status).toBe(401);

      // 3. Non-loopback Host header (both private LAN IP and DNS rebinding host) & browser Origin header MUST be rejected on /mcp/memory
      const spoofedLanHost = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        headers: {
          Host: `10.0.0.50:${started.port}`,
          'Content-Type': 'application/json',
          Authorization: `Bearer ${issuedA.token}`
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
      });
      expect(spoofedLanHost.status).toBe(403);
      expect(JSON.parse(spoofedLanHost.body).error).toBe('FORBIDDEN_HOST');

      const spoofedDnsHost = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        headers: {
          Host: `evil.example:${started.port}`,
          'Content-Type': 'application/json',
          Authorization: `Bearer ${issuedA.token}`
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
      });
      expect(spoofedDnsHost.status).toBe(403);
      expect(JSON.parse(spoofedDnsHost.body).error).toBe('FORBIDDEN_HOST');

      const browserOriginReq = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        headers: {
          Origin: 'http://localhost:5173',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${issuedA.token}`
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
      });
      expect(browserOriginReq.status).toBe(403);
      expect(JSON.parse(browserOriginReq.body).error).toBe('FORBIDDEN_ORIGIN');

      // 4. Companion LAN listener MUST refuse /mcp/memory with 403 FORBIDDEN_LOOPBACK_ONLY
      const lanInfo = gateway.getLanPairingInfo();
      if (lanInfo && lanInfo.host !== '127.0.0.1') {
        const lanMcpResp = await rawHttpPost({
          host: lanInfo.host,
          port: lanInfo.port,
          path: '/mcp/memory',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${issuedA.token}`
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
        });
        expect(lanMcpResp.status).toBe(403);
        expect(JSON.parse(lanMcpResp.body).error).toBe('FORBIDDEN_LOOPBACK_ONLY');
      }

      // 5. GET /mcp/memory returns 405 Method Not Allowed with Allow: POST, DELETE
      const getResp = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        method: 'GET',
        headers: { Authorization: `Bearer ${issuedA.token}` }
      });
      expect(getResp.status).toBe(405);
      expect(getResp.headers.allow).toBe('POST, DELETE');

      // 6. AccessClearanceTier blocks confidential artifact in fugue_read_artifact & search
      const confArtifactResp = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${issuedA.token}`
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: { name: 'fugue_read_artifact', arguments: { artifactId: confidentialArtifactId } }
        })
      });
      expect(confArtifactResp.status).toBe(200);
      const confParsed = JSON.parse(confArtifactResp.body);
      expect(confParsed.result.isError).toBe(true);
      expect(confParsed.result.content[0].text).toContain('[REDACTED:');
      expect(confParsed.result.content[0].text).not.toContain('TOP_SECRET_999');

      // 7. Cross-session isolation: Agent B CANNOT read Agent A's artifact from shared dataDir/artifacts
      const crossAgentResp = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${issuedB.token}`
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: 'fugue_read_artifact', arguments: { artifactId: publicArtifactId } }
        })
      });
      expect(crossAgentResp.status).toBe(200);
      const crossParsed = JSON.parse(crossAgentResp.body);
      expect(crossParsed.result.isError).toBe(true);
      expect(crossParsed.result.content[0].text).toContain('not referenced by this session');

      // 8. Immediate token revocation on: (a) Eviction, (b) Rewind, (c) Worktree switch, (d) TTL, (e) Delete
      const pingWith = async (tok: string) =>
        rawHttpPost({
          host: '127.0.0.1',
          port: started.port,
          path: '/mcp/memory',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' })
        });

      expect((await pingWith(issuedA.token)).status).toBe(200);
      await host.evictBridgeSessions(agentA.agentId);
      expect((await pingWith(issuedA.token)).status).toBe(401);

      const tokRewind = issueA();
      expect((await pingWith(tokRewind.token)).status).toBe(200);
      await host.rewindToMessage({
        projectId: projA.projectId,
        agentId: agentA.agentId,
        messageId: 'm_u2'
      });
      expect((await pingWith(tokRewind.token)).status).toBe(401);

      const tokWt = issueA();
      expect((await pingWith(tokWt.token)).status).toBe(200);
      const newWtDir = path.join(root, 'wt-switched');
      await mkdir(newWtDir, { recursive: true });
      await orchestrator.updateAgentWorktree(agentA.agentId, {
        isolationMode: 'git_worktree',
        worktreePath: newWtDir,
        worktreeBranch: 'feat/u3-wt'
      });
      expect((await pingWith(tokWt.token)).status).toBe(401);

      // TTL expiration
      const tokTtl = host.mcpMemoryTokens.issue({
        projectId: projA.projectId,
        agentId: agentA.agentId,
        allowedClearanceTiers: ['public'],
        workspaceRoot: newWtDir,
        engineType: 'acp:claude-code',
        ttlMs: 5_000
      });
      expect((await pingWith(tokTtl.token)).status).toBe(200);
      fakeNow += 5_001;
      expect((await pingWith(tokTtl.token)).status).toBe(401);

      // Agent delete revokes immediately
      const tokDelAgent = host.mcpMemoryTokens.issue({
        projectId: projA.projectId,
        agentId: agentA.agentId,
        allowedClearanceTiers: ['public'],
        workspaceRoot: newWtDir,
        engineType: 'acp:claude-code'
      });
      expect((await pingWith(tokDelAgent.token)).status).toBe(200);
      orchestrator.deleteAgent(agentA.agentId);
      expect((await pingWith(tokDelAgent.token)).status).toBe(401);

      // Project delete revokes immediately
      expect((await pingWith(issuedB.token)).status).toBe(200);
      orchestrator.deleteProject(projB.projectId);
      expect((await pingWith(issuedB.token)).status).toBe(401);
    } finally {
      await gateway.stop();
      expect(host.mcpMemoryTokens.activeCount()).toBe(0);
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('mounts loopback Streamable HTTP MCP when agent advertises mcpCapabilities.http=true and executes all 5 read-only tools end-to-end across 26 turns + >4KiB artifact', async () => {
    const root = await makeTempDir('fugue-u3-http-');
    const workspace = path.join(root, 'repo');
    const artifactDir = path.join(root, 'artifacts');
    await mkdir(workspace, { recursive: true });
    await mkdir(artifactDir, { recursive: true });
    const mockScriptPath = path.join(root, 'mock-acp-u3.mjs');
    await writeFile(mockScriptPath, PHASE_U3_MOCK_ACP_SCRIPT, 'utf8');
    const resultFile = path.join(root, 'http-result.json');

    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      kernelOptions: { artifactDir }
    });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      emitBeaconToStdout: false
    });
    const started = await gateway.start();

    try {
      const project = await orchestrator.registerProject('HttpMcpProj', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'HttpMcpAgent',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      const { publicArtifactId } = seedLongCrossEngineSession({
        store,
        projectId: project.projectId,
        agentId: agent.agentId,
        workspaceRoot: workspace,
        artifactDir,
        includeConfidential: false
      });
      store.upsertAgentPlan(project.projectId, {
        agentId: agent.agentId,
        title: 'Phase U3 Rollout Plan',
        steps: [
          { id: 's1', title: 'Implement token registry', status: 'completed' },
          { id: 's2', title: 'Verify HTTP + Stdio MCP', status: 'in_progress' }
        ],
        updatedAt: Date.now()
      });
      await updateDeterministicStateCard({
        projectId: project.projectId,
        agentId: agent.agentId,
        workspaceRoot: workspace,
        messages: store.listAgentMessages(agent.agentId),
        anchors: host.anchors,
        activePlan: store.getAgentPlan(agent.agentId)
      });

      host.registerBridge(
        new AcpBridge({
          engineType: 'acp:claude-code',
          presetId: 'claude-code',
          command: process.execPath,
          args: [mockScriptPath],
          env: {
            MOCK_MCP_HTTP: '1',
            MOCK_RESULT_FILE: resultFile,
            MOCK_ARTIFACT_ID: publicArtifactId,
            MOCK_SEARCH_QUERY: 'ALPHA_SECRET_PORT'
          },
          processPool: pool
        })
      );

      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Verify all 5 memory MCP tools over HTTP'
      });

      const report = JSON.parse(await readFile(resultFile, 'utf8'));
      expect(report.error).toBeUndefined();
      expect(report.mountedCount).toBe(1);
      expect(report.transport).toBe('http');
      expect(report.spec.type).toBe('http');
      expect(report.spec.name).toBe(MCP_MEMORY_SERVER_NAME);
      expect(report.spec.url).toBe(`http://127.0.0.1:${started.port}/mcp/memory`);
      expect(report.spec.url).not.toContain('fmem_');
      expect(report.spec.headers[0].name).toBe('Authorization');
      expect(report.spec.headers[0].value).toMatch(/^Bearer fmem_[0-9a-f]{64}$/);
      // Never exposes master daemonToken
      expect(report.spec.headers[0].value).not.toContain(started.token);
      // Handoff brief includes concise 1-line tool-availability hint
      expect(report.promptText).toContain('`fugue-session-memory` MCP tools');

      // Protocol handshake checks
      expect(report.initRes.status).toBe(200);
      expect(report.initRes.body.result.serverInfo.name).toBe(MCP_MEMORY_SERVER_NAME);
      expect(report.notifStatus).toBe(202);
      expect(report.pingRes.body.result).toEqual({});

      // 5 read-only memory tools + 3 peer collaboration tools (2 read-only + 1 controlled send) advertised
      const tools = report.listRes.body.result.tools as Array<{
        name: string;
        annotations?: { readOnlyHint?: boolean };
      }>;
      expect(tools.map((t) => t.name)).toEqual([
        'fugue_get_session_brief',
        'fugue_search_history',
        'fugue_read_turns',
        'fugue_read_artifact',
        'fugue_list_workspace_changes',
        'fugue_list_peer_agents',
        'fugue_read_peer_context',
        'fugue_send_peer_message'
      ]);
      expect(
        tools
          .filter((t) => t.name !== 'fugue_send_peer_message')
          .every((t) => t.annotations?.readOnlyHint === true)
      ).toBe(true);
      expect(
        tools.find((t) => t.name === 'fugue_send_peer_message')?.annotations?.readOnlyHint
      ).toBe(false);

      // 1. fugue_get_session_brief
      const briefPayload = JSON.parse(report.briefRes.body.result.content[0].text);
      expect(briefPayload.stateCardByteLength).toBeGreaterThan(0);
      expect(briefPayload.stateCardByteLength).toBeLessThanOrEqual(16 * 1024);
      expect(briefPayload.activePlan?.title).toBe('Phase U3 Rollout Plan');
      expect(briefPayload.engineSwitchHistory.length).toBeGreaterThanOrEqual(2);

      // 2. fugue_search_history recalls Turn-1 fact from 25+ turns earlier written by another engine
      const searchAllText: string = report.searchAllRes.body.result.content[0].text;
      expect(searchAllText).toContain('ALPHA_SECRET_PORT=7419');
      expect(searchAllText).toContain('Turn 1');
      expect(searchAllText.length).toBeLessThanOrEqual(12_000);

      const searchFilteredText: string = report.searchFilteredRes.body.result.content[0].text;
      expect(searchFilteredText).toContain('CODEX_MARKER');
      expect(searchFilteredText).toContain('engine=acp:codex');

      // 3. fugue_read_turns (valid + invalid inverted range)
      const readTurnsText: string = report.readTurnsRes.body.result.content[0].text;
      expect(readTurnsText).toContain('Turn 1');
      expect(readTurnsText).toContain('ALPHA_SECRET_PORT=7419');
      expect(readTurnsText).not.toContain('TOP_SECRET_999');
      expect(report.badTurnsRes.body.result.isError).toBe(true);

      // 4. fugue_read_artifact retrieves > 4 KiB archived tool output without leaking host path
      const artifactText: string = report.artifactRes.body.result.content[0].text;
      expect(report.artifactRes.body.result.isError).toBe(false);
      expect(artifactText).toContain('ARCHIVED_TOOL_HEADER_OK');
      expect(artifactText).toContain('ARCHIVED_TAIL_MARKER_Z9');
      expect(artifactText).not.toContain(artifactDir);

      // 5. fugue_list_workspace_changes deduplicates repo-relative paths, avoids 2x double-count, skips failed edits
      const changesPayload = JSON.parse(report.changesRes.body.result.content[0].text);
      const tokenEntry = changesPayload.changes.find(
        (c: { path: string }) => c.path === 'src/auth/token.ts'
      );
      const serverEntry = changesPayload.changes.find(
        (c: { path: string }) => c.path === 'src/mcp/server.ts'
      );
      const failedEntry = changesPayload.changes.find(
        (c: { path: string }) => c.path === 'src/never-changed.ts'
      );
      expect(tokenEntry).toBeDefined();
      expect(tokenEntry.additions).toBe(23);
      expect(tokenEntry.deletions).toBe(6);
      expect(tokenEntry.editCount).toBe(2);
      expect(serverEntry).toBeDefined();
      expect(serverEntry.additions).toBe(42);
      expect(serverEntry.deletions).toBe(0);
      expect(failedEntry).toBeUndefined();
    } finally {
      await gateway.stop();
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('falls back to safe Electron-aware stdio shim (--mcp-memory-bridge) when mcpCapabilities.http=false, keeps stdout 100% pure JSON-RPC, and smoke-checks bundled daemon.mjs', async () => {
    const bridgeScriptPath = resolveDefaultMcpBridgeScriptPath();
    expect(bridgeScriptPath).toBeDefined();

    const root = await makeTempDir('fugue-u3-stdio-');
    const workspace = path.join(root, 'repo');
    const artifactDir = path.join(root, 'artifacts');
    await mkdir(workspace, { recursive: true });
    await mkdir(artifactDir, { recursive: true });
    const mockScriptPath = path.join(root, 'mock-acp-u3-stdio.mjs');
    await writeFile(mockScriptPath, PHASE_U3_MOCK_ACP_SCRIPT, 'utf8');
    const resultFile = path.join(root, 'stdio-result.json');

    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      kernelOptions: { artifactDir }
    });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      emitBeaconToStdout: false,
      ...(bridgeScriptPath ? { mcpMemoryBridgeScriptPath: bridgeScriptPath } : {})
    });
    const started = await gateway.start();

    try {
      const project = await orchestrator.registerProject('StdioMcpProj', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'StdioMcpAgent',
        engineType: 'acp:codex',
        modelId: 'acp:codex'
      });
      seedLongCrossEngineSession({
        store,
        projectId: project.projectId,
        agentId: agent.agentId,
        workspaceRoot: workspace,
        artifactDir
      });

      host.registerBridge(
        new AcpBridge({
          engineType: 'acp:codex',
          presetId: 'codex',
          command: process.execPath,
          args: [mockScriptPath],
          env: {
            MOCK_MCP_HTTP: '0',
            MOCK_RESULT_FILE: resultFile,
            MOCK_SEARCH_QUERY: 'ALPHA_SECRET_PORT'
          },
          processPool: pool
        })
      );

      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Verify Electron-aware stdio MCP bridge'
      });

      const report = JSON.parse(await readFile(resultFile, 'utf8'));
      expect(report.error).toBeUndefined();
      expect(report.mountedCount).toBe(1);
      expect(report.transport).toBe('stdio');
      expect(report.spec.type).toBe('stdio');
      expect(report.spec.name).toBe(MCP_MEMORY_SERVER_NAME);
      expect(report.spec.command).toBe(process.execPath);
      expect(report.spec.args).toEqual([bridgeScriptPath, MCP_MEMORY_BRIDGE_FLAG]);
      // Token MUST NOT appear anywhere in argv
      expect(report.spec.args.join(' ')).not.toContain('fmem_');

      const envMap = Object.fromEntries(
        (report.spec.env as Array<{ name: string; value: string }>).map((e) => [e.name, e.value])
      );
      expect(envMap['ELECTRON_RUN_AS_NODE']).toBe('1');
      expect(envMap['NODE_NO_WARNINGS']).toBe('1');
      expect(envMap['FUGUE_MCP_MEMORY_URL']).toBe(`http://127.0.0.1:${started.port}/mcp/memory`);
      expect(envMap['FUGUE_MCP_MEMORY_TOKEN']).toMatch(/^fmem_[0-9a-f]{64}$/);
      expect(envMap['FUGUE_MCP_MEMORY_TOKEN']).not.toBe(started.token);

      // Real spawned --mcp-memory-bridge responses & 100% pure JSON-RPC stdout
      expect(report.exitCode).toBe(0);
      expect(report.parsedLineCount).toBe(3); // initialize + tools/list + tools/call (0 lines for notification)
      expect(report.initRes.result.serverInfo.name).toBe(MCP_MEMORY_SERVER_NAME);
      expect(report.listRes.result.tools).toHaveLength(8);
      expect(report.searchRes.result.content[0].text).toContain('ALPHA_SECRET_PORT=7419');
      // Verify every single line on raw stdout parses as valid JSON-RPC 2.0 (zero beacons/logs)
      const stdoutLines = (report.rawStdout as string).trim().split('\n');
      expect(stdoutLines).toHaveLength(3);
      for (const l of stdoutLines) {
        const parsed = JSON.parse(l);
        expect(parsed.jsonrpc).toBe('2.0');
      }

      // Smoke check against bundled lightweight mcp-memory-bridge.mjs (and daemon.mjs) with ZERO SQLite warning without NODE_NO_WARNINGS
      const standaloneScript = existsSync(BUNDLED_BRIDGE_PATH)
        ? BUNDLED_BRIDGE_PATH
        : COMPILED_DAEMON_MAIN_PATH;
      expect(existsSync(standaloneScript)).toBe(true);
      const smokeToken = host.mcpMemoryTokens.issue({
        projectId: project.projectId,
        agentId: agent.agentId,
        allowedClearanceTiers: ['public', 'internal'],
        workspaceRoot: workspace,
        engineType: 'acp:codex'
      });
      const bundleSmoke = await runStdioSmokeAgainstScript({
        scriptPath: standaloneScript,
        endpointUrl: `http://127.0.0.1:${started.port}/mcp/memory`,
        token: smokeToken.token,
        query: 'ALPHA_SECRET_PORT'
      });
      expect(bundleSmoke.exitCode).toBe(0);
      expect(bundleSmoke.stdoutLines).toHaveLength(3);
      expect((bundleSmoke.initRes['result'] as { serverInfo: { name: string } }).serverInfo.name).toBe(
        MCP_MEMORY_SERVER_NAME
      );
      expect((bundleSmoke.listRes['result'] as { tools: unknown[] }).tools).toHaveLength(8);
      expect(
        (bundleSmoke.searchRes['result'] as { content: Array<{ text: string }> }).content[0]!.text
      ).toContain('ALPHA_SECRET_PORT=7419');

      // Also verify bundled daemon.mjs --mcp-memory-bridge works cleanly when bundled
      if (existsSync(BUNDLED_DAEMON_PATH)) {
        const daemonSmoke = await runStdioSmokeAgainstScript({
          scriptPath: BUNDLED_DAEMON_PATH,
          endpointUrl: `http://127.0.0.1:${started.port}/mcp/memory`,
          token: smokeToken.token,
          query: 'ALPHA_SECRET_PORT'
        });
        expect(daemonSmoke.exitCode).toBe(0);
        expect(daemonSmoke.stdoutLines).toHaveLength(3);
      }
    } finally {
      await gateway.stop();
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });

  it('respects shareCrossEngineMemory=false: mounts mcpServers=[], sets memoryMcpMounted=false, omits tool hint, and revokes existing token when toggled off mid-session', async () => {
    const root = await makeTempDir('fugue-u3-optout-');
    const workspace = path.join(root, 'repo');
    await mkdir(workspace, { recursive: true });
    const mockScriptPath = path.join(root, 'mock-acp-u3-optout.mjs');
    await writeFile(mockScriptPath, PHASE_U3_MOCK_ACP_SCRIPT, 'utf8');
    const resultFile = path.join(root, 'optout-result.json');

    let shareMemory = false;
    let allowPeerCollab = false;
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const pool = new AcpProcessPool({ maxWarmProcesses: 4, sweepIntervalMs: 0 });
    const host = new AgentSessionHost({
      orchestrator,
      acpProcessPool: pool,
      getGeneralPreferences: () => ({
        ...DEFAULT_GENERAL_USER_PREFERENCES,
        shareCrossEngineMemory: shareMemory,
        allowPeerAgentCollaboration: allowPeerCollab
      })
    });
    const gateway = new LocalDaemonGateway(orchestrator, {
      sessionHost: host,
      emitBeaconToStdout: false
    });
    const started = await gateway.start();

    try {
      const project = await orchestrator.registerProject('OptOutProj', workspace);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'OptOutAgent',
        engineType: 'acp:claude-code',
        modelId: 'acp:claude-code'
      });

      // Seed prior turn from another engine
      store.replaceAgentMessages({
        projectId: project.projectId,
        agentId: agent.agentId,
        messages: [
          {
            id: 'ou1',
            role: 'user',
            turnIndex: 1,
            blocks: [{ type: 'text', text: 'Prior native context SECRET_NATIVE_FACT' }],
            createdAt: 10
          },
          {
            id: 'oa1',
            role: 'assistant',
            turnIndex: 1,
            originEngineType: 'direct',
            blocks: [{ type: 'text', text: 'Acknowledged SECRET_NATIVE_FACT' }],
            createdAt: 20
          }
        ]
      });

      host.registerBridge(
        new AcpBridge({
          engineType: 'acp:claude-code',
          presetId: 'claude-code',
          command: process.execPath,
          args: [mockScriptPath],
          env: { MOCK_MCP_HTTP: '1', MOCK_RESULT_FILE: resultFile },
          processPool: pool
        })
      );

      // 1. shareCrossEngineMemory = false -> mcpServers: [], 0 active tokens, no hint
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Turn with memory sharing disabled'
      });
      const optOutReport = JSON.parse(await readFile(resultFile, 'utf8'));
      expect(optOutReport.mountedCount).toBe(0);
      expect(optOutReport.promptText).not.toContain('fugue-session-memory');
      expect(optOutReport.promptText).not.toContain('SECRET_NATIVE_FACT');
      expect(host.mcpMemoryTokens.activeCount()).toBe(0);
      expect(pool.getEntry(agent.agentId, 'acp:claude-code')?.memoryMcpMounted).toBe(false);

      // 2. Toggle ON -> recycles warm process & mounts HTTP memory MCP cleanly
      shareMemory = true;
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Turn after enabling memory sharing'
      });
      const optInReport = JSON.parse(await readFile(resultFile, 'utf8'));
      expect(optInReport.mountedCount).toBe(1);
      expect(optInReport.transport).toBe('http');
      const liveToken = (optInReport.spec.headers[0].value as string).replace(/^Bearer\s+/, '');
      expect(host.mcpMemoryTokens.activeCount()).toBe(1);
      expect(pool.getEntry(agent.agentId, 'acp:claude-code')?.memoryMcpMounted).toBe(true);

      // 3. Toggle OFF mid-session -> previously minted token IMMEDIATELY returns 401 & next turn mounts []
      shareMemory = false;
      const staleCheck = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${liveToken}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
      });
      expect(staleCheck.status).toBe(401);

      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Turn after disabling memory sharing again'
      });
      const toggledOffReport = JSON.parse(await readFile(resultFile, 'utf8'));
      expect(toggledOffReport.mountedCount).toBe(0);
      expect(host.mcpMemoryTokens.activeCount()).toBe(0);

      // 4. Decoupled Peer-Only MCP: shareCrossEngineMemory=false + allowPeerAgentCollaboration=true
      //    MUST still mount MCP with ONLY peer tools (zero memory tools, zero secret leak).
      allowPeerCollab = true;
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Turn with peer collab ON but cross-engine memory OFF'
      });
      const peerOnlyReport = JSON.parse(await readFile(resultFile, 'utf8'));
      expect(peerOnlyReport.mountedCount).toBe(1);
      expect(peerOnlyReport.promptText).not.toContain('SECRET_NATIVE_FACT');
      const peerOnlyToken = (peerOnlyReport.spec.headers[0].value as string).replace(/^Bearer\s+/, '');
      const toolsListRes = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${peerOnlyToken}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
      });
      expect(toolsListRes.status).toBe(200);
      const listedTools = (JSON.parse(toolsListRes.body).result?.tools ?? []).map(
        (t: { name: string }) => t.name
      );
      expect(listedTools).toEqual([
        'fugue_list_peer_agents',
        'fugue_read_peer_context',
        'fugue_send_peer_message'
      ]);
      const blockedMemCall = await rawHttpPost({
        host: '127.0.0.1',
        port: started.port,
        path: '/mcp/memory',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${peerOnlyToken}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'fugue_read_session_history', arguments: {} }
        })
      });
      const blockedMemParsed = JSON.parse(blockedMemCall.body) as {
        result?: { isError?: boolean };
        error?: { code?: number; message?: string };
      };
      expect(blockedMemParsed.result).toBeUndefined();
      expect(blockedMemParsed.error?.code).toBe(-32602);
    } finally {
      await gateway.stop();
      host.close();
      await host.disposeBridgePool();
      store.close();
    }
  });
});
