#!/usr/bin/env node
/**
 * Fugue Live Handoff & Real ACP/MCP Verification CLI (`v0.9.0` Phase 2A).
 * Usage:
 *   node scripts/verify-live-handoff.mjs --mode=self-check [--json]
 *   node scripts/verify-live-handoff.mjs --mode=live [--json] [--timeout-ms=15000]
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ACP_TARGETS = [
  { id: 'claude-code', engineType: 'acp:claude-code', command: 'claude', args: ['--acp'] },
  { id: 'codex', engineType: 'acp:codex', command: 'codex', args: ['--acp'] },
  { id: 'gemini', engineType: 'acp:gemini', command: 'gemini', args: ['--experimental-acp'], altArgs: ['--acp'] },
  { id: 'dsh', engineType: 'acp:dsh', command: 'dsh', args: ['--profile', 'acp'] },
  { id: 'opencode', engineType: 'acp:opencode', command: 'opencode', args: ['acp'] }
];
const DIRECT_API_ENV_KEYS = [
  { provider: 'openai', envVar: 'OPENAI_API_KEY' },
  { provider: 'anthropic', envVar: 'ANTHROPIC_API_KEY' },
  { provider: 'gemini', envVar: 'GEMINI_API_KEY' },
  { provider: 'deepseek', envVar: 'DEEPSEEK_API_KEY' }
];

function parseCliArgs(argv) {
  let mode = 'self-check';
  let json = false;
  let timeoutMs = 15_000;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/verify-live-handoff.mjs --mode=self-check|live [--json] [--timeout-ms=15000]');
      process.exit(0);
    }
    if (arg.startsWith('--mode=')) mode = arg.slice(7).trim();
    else if (arg === '--json') json = true;
    else if (arg.startsWith('--timeout-ms=')) {
      const n = Number(arg.slice(13));
      if (Number.isFinite(n) && n >= 1000) timeoutMs = Math.floor(n);
    }
  }
  if (mode !== 'self-check' && mode !== 'live') throw new Error(`Unsupported --mode="${mode}".`);
  return { mode, json, timeoutMs };
}

function resolveExecutable(command) {
  const home = os.homedir();
  const dirs = new Set([
    ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean),
    ...['nodejs/bin', '.local/bin', '.npm-global/bin', '.volta/bin', '.asdf/shims', '.cargo/bin'].map((r) => path.join(home, r)),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ]);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.join(dir, `${command}${ext}`);
      try {
        fs.accessSync(p, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
        if (fs.statSync(p).isFile()) return p;
      } catch { /* continue */ }
    }
  }
  return null;
}

function redactHomePath(rawPath) {
  const home = os.homedir();
  return rawPath && home && rawPath.startsWith(home) ? `~${rawPath.slice(home.length)}` : rawPath;
}

function createJsonRpcStdioClient(child) {
  let nextId = 1;
  let buf = '';
  const pending = new Map();
  const notifications = [];
  const stderrChunks = [];
  child.stderr?.on('data', (c) => { stderrChunks.push(String(c)); if (stderrChunks.length > 30) stderrChunks.shift(); });
  child.stdout?.on('data', (c) => {
    buf += String(c);
    let idx = buf.indexOf('\n');
    while (idx !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line.startsWith('{')) {
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined && pending.has(msg.id)) {
            const p = pending.get(msg.id);
            pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) p.reject(new Error(`RPC ${msg.error.code}: ${msg.error.message}`));
            else p.resolve(msg.result);
          } else if (msg.method) notifications.push(msg);
        } catch { /* ignore */ }
      }
      idx = buf.indexOf('\n');
    }
  });
  child.on('exit', (code, sig) => {
    for (const [id, p] of pending.entries()) {
      clearTimeout(p.timer);
      pending.delete(id);
      p.reject(new Error(`ACP exited before reply (code=${code}, signal=${sig})`));
    }
  });
  return {
    notifications,
    getStderr: () => stderrChunks.join('').trim().slice(-500),
    request(method, params, timeoutMs) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`ACP "${method}" timed out (${timeoutMs}ms)`)); }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    }
  };
}

async function startProbeLoopbackMcpServer() {
  const token = `fugue_probe_${randomBytes(16).toString('hex')}`;
  const receivedMethods = [];
  const server = http.createServer((req, res) => {
    if (req.url !== '/mcp/memory' || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (req.method === 'DELETE') { res.writeHead(204); res.end(); return; }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST, DELETE' });
      res.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }));
      return;
    }
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => {
      try {
        const msg = JSON.parse(body);
        receivedMethods.push(String(msg.method ?? 'unknown'));
        if (msg.id === undefined) { res.writeHead(202); res.end(); return; }
        if (msg.method === 'initialize') {
          const ver = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'].includes(msg.params?.protocolVersion)
            ? msg.params.protocolVersion : '2025-03-26';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: ver, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'fugue-session-memory', version: '0.9.0-probe' } } }));
        } else if (msg.method === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [
            { name: 'fugue_get_session_brief', description: 'Probe brief', inputSchema: { type: 'object', properties: {} } },
            { name: 'fugue_list_peer_agents', description: 'Probe peer list', inputSchema: { type: 'object', properties: {} } }
          ] } }));
        } else if (msg.method === 'tools/call') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: '{"ok":true,"probe":true}' }], isError: false } }));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Unsupported MCP method: "${msg.method}".` } }));
        }
      } catch { res.writeHead(400); res.end(); }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/mcp/memory`, token, receivedMethods, close: () => new Promise((r) => server.close(r)) };
}

function extractModelsFromSessionNew(created) {
  const fromModels = Array.isArray(created?.models?.availableModels)
    ? created.models.availableModels.map((m) => m.modelId ?? m.id).filter(Boolean) : [];
  if (fromModels.length > 0) return { models: fromModels, configId: null, current: created?.models?.currentModelId ?? null };
  const cfg = Array.isArray(created?.configOptions)
    ? created.configOptions.find((c) => c.category === 'model' || c.id === 'model') : null;
  const fromCfg = Array.isArray(cfg?.options) ? cfg.options.map((o) => o.value).filter(Boolean) : [];
  return { models: fromCfg, configId: cfg?.id ?? null, current: cfg?.currentValue ?? null };
}

async function probeLiveAcpBinary(target, binaryPath, tempCwd, mcpProbe, timeoutMs) {
  const argSets = target.altArgs ? [target.args, target.altArgs] : [target.args];
  let lastError = 'Unknown probe failure';
  for (const args of argSets) {
    const child = spawn(binaryPath, args, { cwd: tempCwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const client = createJsonRpcStdioClient(child);
    try {
      const init = await client.request('initialize', {
        protocolVersion: 1,
        clientInfo: { name: 'fugue-live-handoff-verifier', version: '0.9.0' },
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true }
      }, timeoutMs);
      const httpMcp = init?.agentCapabilities?.mcpCapabilities?.http === true;
      const mcpServers = httpMcp
        ? [{ type: 'http', name: 'fugue-session-memory', url: mcpProbe.url, headers: [{ name: 'Authorization', value: `Bearer ${mcpProbe.token}` }] }]
        : [];
      const beforeMcp = mcpProbe.receivedMethods.length;
      let created = null;
      let sessionNewError = null;
      try { created = await client.request('session/new', { cwd: tempCwd, mcpServers }, timeoutMs); }
      catch (err) { sessionNewError = err instanceof Error ? err.message : String(err); }

      const sessionId = created?.sessionId ?? null;
      const modelInfo = extractModelsFromSessionNew(created);
      const authMethods = Array.isArray(init?.authMethods) ? init.authMethods.map((a) => a.id ?? a.name) : [];
      const mcpObserved = mcpProbe.receivedMethods.slice(beforeMcp);
      let promptCheck = { attempted: false, status: 'skipped' };

      if (sessionId) {
        const runPrompt = async (promptText) => {
          const startNotif = client.notifications.length;
          const res = await client.request('session/prompt', {
            sessionId, prompt: [{ type: 'text', text: promptText }]
          }, Math.min(timeoutMs, 25_000));
          const txt = client.notifications.slice(startNotif)
            .filter((n) => n.method === 'session/update' && n.params?.update?.sessionUpdate === 'agent_message_chunk')
            .map((n) => n.params?.update?.content?.text ?? '').join('').trim();
          return { stopReason: res?.stopReason ?? 'end_turn', replyPreview: txt.slice(0, 140) };
        };
        let activeModel = modelInfo.current;
        try {
          promptCheck = { attempted: true, status: 'completed', ...(await runPrompt('Reply with exactly: FUGUE_PROBE_OK')) };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const altModel = modelInfo.configId && /deprecated|unavailable|not found/i.test(msg)
            ? modelInfo.models.find((m) => m !== modelInfo.current && /free|flash|mini|pickle/i.test(m))
            : null;
          if (altModel) {
            try {
              await client.request('session/set_config_option', { sessionId, configId: modelInfo.configId, value: altModel }, timeoutMs);
              activeModel = altModel;
              promptCheck = { attempted: true, status: 'completed', switchedModel: altModel, ...(await runPrompt('Reply with exactly: FUGUE_PROBE_OK')) };
            } catch (err2) {
              const msg2 = err2 instanceof Error ? err2.message : String(err2);
              promptCheck = { attempted: true, status: /auth|login|api.?key|credential|unauthorized|token|401|403/i.test(msg2) ? 'unauthenticated' : 'error', switchedModel: altModel, detail: msg2.slice(0, 240) };
            }
          } else {
            promptCheck = { attempted: true, status: /auth|login|api.?key|credential|unauthorized|token|401|403/i.test(msg) ? 'unauthenticated' : 'error', detail: msg.slice(0, 240) };
          }
        }
        if (promptCheck.status === 'completed' && httpMcp) {
          const beforeCall = mcpProbe.receivedMethods.length;
          try {
            const mcpTurn = await runPrompt('Call the fugue_get_session_brief tool from fugue-session-memory and remember token FUGUE_TOKEN_917. Then reply with OK and the token.');
            promptCheck.liveMcpToolCallObserved = mcpProbe.receivedMethods.slice(beforeCall).includes('tools/call');
            promptCheck.mcpTurnPreview = mcpTurn.replyPreview;
            const secondModel = modelInfo.configId
              ? modelInfo.models.find((m) => m !== activeModel && m !== modelInfo.current && /free|flash|mini|pickle/i.test(m))
              : null;
            if (secondModel) {
              await client.request('session/set_config_option', { sessionId, configId: modelInfo.configId, value: secondModel }, timeoutMs);
              const recallTurn = await runPrompt('What exact FUGUE_TOKEN_* value did I ask you to remember in the previous turn? Reply with only the token.');
              await client.request('session/set_config_option', { sessionId, configId: modelInfo.configId, value: activeModel }, timeoutMs);
              promptCheck.liveModelSwitchRecall = {
                fromModel: activeModel, toModel: secondModel,
                recalledToken: recallTurn.replyPreview.includes('FUGUE_TOKEN_917'),
                replyPreview: recallTurn.replyPreview
              };
            }
          } catch (liveErr) {
            promptCheck.liveHandoffDetail = (liveErr instanceof Error ? liveErr.message : String(liveErr)).slice(0, 200);
          }
        }
      }

      const unauthSession = sessionNewError && /auth|login|credential|unauthorized|token|401|403/i.test(sessionNewError);
      const status = promptCheck.status === 'completed'
        ? 'ready_and_verified'
        : unauthSession || promptCheck.status === 'unauthenticated' || (!sessionId && authMethods.length > 0)
          ? 'binary_detected_unauthenticated'
          : sessionId ? 'handshake_ok_prompt_blocked' : 'handshake_ok_session_error';
      return {
        id: target.id, engineType: target.engineType, binary: redactHomePath(binaryPath), args, status,
        agentInfo: init?.agentInfo ?? null, mcpCapabilities: init?.agentCapabilities?.mcpCapabilities ?? null,
        loadSession: init?.agentCapabilities?.loadSession === true, authMethods, sessionNewOk: Boolean(sessionId),
        ...(sessionNewError ? { sessionNewError: sessionNewError.slice(0, 240) } : {}),
        availableModelCount: modelInfo.models.length, currentModel: modelInfo.current,
        mcpHandshakeObserved: mcpObserved, promptCheck
      };
    } catch (err) {
      lastError = `${err instanceof Error ? err.message : String(err)}${client.getStderr() ? ` | stderr: ${client.getStderr()}` : ''}`;
    } finally {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
  }
  return { id: target.id, engineType: target.engineType, binary: redactHomePath(binaryPath), status: 'binary_detected_handshake_failed', error: lastError.slice(0, 320) };
}

async function runLiveMode(timeoutMs) {
  const tempCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-live-probe-'));
  const mcpProbe = await startProbeLoopbackMcpServer();
  try {
    const directApiKeys = DIRECT_API_ENV_KEYS.map(({ provider, envVar }) => ({ provider, envVar, configured: Boolean(process.env[envVar]?.trim()) }));
    const acpResults = [];
    for (const target of ACP_TARGETS) {
      const bin = resolveExecutable(target.command);
      acpResults.push(bin ? await probeLiveAcpBinary(target, bin, tempCwd, mcpProbe, timeoutMs) : { id: target.id, engineType: target.engineType, status: 'not_installed' });
    }
    return {
      mode: 'live', ok: true,
      summary: {
        detectedAcpBinaries: acpResults.filter((r) => r.status !== 'not_installed').length,
        verifiedLivePrompts: acpResults.filter((r) => r.status === 'ready_and_verified').length,
        configuredDirectApiVendors: directApiKeys.filter((k) => k.configured).length
      },
      acpResults, directApiKeys
    };
  } finally {
    await mcpProbe.close();
    fs.rmSync(tempCwd, { recursive: true, force: true });
  }
}

const MOCK_ACP_SCRIPT = `
import fs from 'node:fs'; import path from 'node:path'; import readline from 'node:readline'; import { spawn } from 'node:child_process';
const label = process.env.MOCK_ENGINE_LABEL || 'mock'; const httpOk = process.env.MOCK_SUPPORTS_HTTP === '1';
let seq = 0; const sessions = new Map();
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
async function callMcp(spec, method, params) {
  if (!spec) return null;
  if (spec.type === 'http') {
    const headers = { 'Content-Type': 'application/json' };
    for (const h of spec.headers || []) headers[h.name] = h.value;
    const r = await fetch(spec.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }) });
    return await r.json();
  }
  return await new Promise((resolve, reject) => {
    const env = { ...process.env }; for (const e of spec.env || []) env[e.name] = e.value;
    const c = spawn(spec.command, spec.args || [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; const t = setTimeout(() => { c.kill(); reject(new Error('stdio mcp timeout')); }, 10000);
    c.stdout.on('data', (d) => { out += String(d); const n = out.indexOf('\\n'); if (n !== -1) { clearTimeout(t); c.kill(); resolve(JSON.parse(out.slice(0, n))); } });
    c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\\n'); c.stdin.end();
  });
}
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentInfo: { name: label, version: '1.0.0' }, agentCapabilities: { loadSession: true, mcpCapabilities: { http: httpOk, sse: false } } } });
  if (method === 'session/new') {
    const sid = label + '_s' + (++seq);
    sessions.set(sid, { cwd: params.cwd, mcp: (params.mcpServers || []).find((s) => s.name === 'fugue-session-memory') || null, turns: 0 });
    return send({ jsonrpc: '2.0', id, result: { sessionId: sid } });
  }
  if (method === 'session/prompt') {
    const s = sessions.get(params.sessionId); s.turns += 1;
    const text = (params.prompt || []).map((b) => b.text || '').join('\\n');
    const currentInstr = text.includes('### Current User Instruction') ? text.split('### Current User Instruction').at(-1) : text;
    let reply = '';
    if (currentInstr.includes('VERIFY_MEMORY_RECALL')) {
      const [brief, search, changes] = await Promise.all([
        callMcp(s.mcp, 'tools/call', { name: 'fugue_get_session_brief', arguments: {} }),
        callMcp(s.mcp, 'tools/call', { name: 'fugue_search_history', arguments: { query: 'CONSTRAINT-749' } }),
        callMcp(s.mcp, 'tools/call', { name: 'fugue_list_workspace_changes', arguments: {} })
      ]);
      reply = JSON.stringify({ engine: label, mcpTransport: s.mcp?.type || 'stdio', hasConstraintInSearch: (search?.result?.content?.[0]?.text || '').includes('CONSTRAINT-749'), hasFileInChanges: (changes?.result?.content?.[0]?.text || '').includes('handoff-check.txt'), hasStateCard: (brief?.result?.content?.[0]?.text || '').includes('stateCard'), receivedHandoffPrefix: text.includes('Fugue Cross-Engine') });
    } else if (currentInstr.includes('PING_PEER:')) {
      const targetId = currentInstr.split('PING_PEER:')[1].trim().split(/\\s+/)[0];
      const listed = await callMcp(s.mcp, 'tools/call', { name: 'fugue_list_peer_agents', arguments: {} });
      const sent = await callMcp(s.mcp, 'tools/call', { name: 'fugue_send_peer_message', arguments: { targetAgentId: targetId, message: 'Cross-vendor ping from ' + label, waitForReply: true } });
      reply = JSON.stringify({ listedOk: !listed?.result?.isError, sentText: sent?.result?.content?.[0]?.text || '' });
    } else if (currentInstr.includes('EDIT_HANDOFF_FILE')) {
      const f = path.join(s.cwd, 'notes', 'handoff-check.txt'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'constraint=CONSTRAINT-749\\n', 'utf8');
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc_edit_1', title: 'write notes/handoff-check.txt', status: 'completed', rawInput: { path: 'notes/handoff-check.txt' }, content: [{ type: 'diff', path: 'notes/handoff-check.txt', oldText: '', newText: 'constraint=CONSTRAINT-749\\n' }] } } });
      reply = 'Applied CONSTRAINT-749 and wrote notes/handoff-check.txt.';
    } else reply = 'ACK:' + label + ':turn=' + s.turns + ':warm=' + (!text.includes('Fugue Cross-Engine'));
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
  }
});
`;

async function runSelfCheckMode() {
  const orchDist = path.join(REPO_ROOT, 'packages/orchestrator/dist/index.js');
  const bridgesDist = path.join(REPO_ROOT, 'packages/bridges/dist/index.js');
  if (!fs.existsSync(orchDist) || !fs.existsSync(bridgesDist)) {
    throw new Error('Compiled dist/ not found. Run pnpm build (remotely via scripts/remote-dev.sh) before --mode=self-check.');
  }
  const orch = await import(pathToFileURL(orchDist).href);
  const bridges = await import(pathToFileURL(bridgesDist).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-selfcheck-'));
  const mockScript = path.join(tmpDir, 'mock-acp-agent.mjs');
  const bridgeCliPath = path.join(REPO_ROOT, 'packages/orchestrator/dist/mcp-memory/bridge-cli.js');
  fs.writeFileSync(mockScript, MOCK_ACP_SCRIPT, 'utf8');
  const workspace = path.join(tmpDir, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });

  const orchestrator = new orch.LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
  const acpPool = new bridges.AcpProcessPool({ maxWarmProcesses: 4 });
  const host = new orch.AgentSessionHost({
    orchestrator, acpProcessPool: acpPool, mcpMemoryBridgeScriptPath: bridgeCliPath, enableBridgeFallbackToNative: false,
    getGeneralPreferences: () => ({ customInstructions: '', defaultExpandThinking: false, desktopNotifications: false, shareCrossEngineMemory: true, allowPeerAgentCollaboration: true })
  });
  const gateway = new orch.LocalDaemonGateway(orchestrator, { sessionHost: host, port: 0, host: '127.0.0.1' });

  try {
    await gateway.start();
    host.registerBridge(new bridges.AcpBridge({ engineType: 'acp:claude-code', command: process.execPath, args: [mockScript], env: { MOCK_ENGINE_LABEL: 'claude-http', MOCK_SUPPORTS_HTTP: '1' }, processPool: acpPool }));
    host.registerBridge(new bridges.AcpBridge({ engineType: 'acp:codex', command: process.execPath, args: [mockScript], env: { MOCK_ENGINE_LABEL: 'codex-stdio', MOCK_SUPPORTS_HTTP: '0' }, processPool: acpPool }));
    const project = await orchestrator.registerProject('SelfCheck', workspace);
    const agentA = await orchestrator.createAgent({ projectId: project.projectId, displayName: 'Claude Lead', engineType: 'acp:claude-code', modelId: 'claude-sonnet' });
    const agentB = await orchestrator.createAgent({ projectId: project.projectId, displayName: 'Codex Peer', engineType: 'acp:codex', modelId: 'gpt-5-codex' });

    await host.runAgent({ projectId: project.projectId, agentId: agentA.agentId, prompt: 'CONSTRAINT-749: always use snake_case. EDIT_HANDOFF_FILE now.' });
    orchestrator.updateAgentConfig({ agentId: agentA.agentId, engineType: 'acp:codex', modelId: 'gpt-5-codex' });
    const turn2 = await host.runAgent({ projectId: project.projectId, agentId: agentA.agentId, prompt: 'VERIFY_MEMORY_RECALL' });
    const recall = JSON.parse(turn2.messages.at(-1)?.blocks?.find((b) => b.type === 'text')?.text ?? '{}');

    orchestrator.updateAgentConfig({ agentId: agentA.agentId, engineType: 'acp:claude-code', modelId: 'claude-sonnet' });
    await host.runAgent({ projectId: project.projectId, agentId: agentA.agentId, prompt: 'Continue after handoff' });
    const turn4 = await host.runAgent({ projectId: project.projectId, agentId: agentA.agentId, prompt: 'Confirm warm reuse' });
    const turn4Text = turn4.messages.at(-1)?.blocks?.find((b) => b.type === 'text')?.text ?? '';
    const warmMeta = host.getLiveAcpHandleOverlay(agentA.agentId);

    const peerTurn = await host.runAgent({ projectId: project.projectId, agentId: agentA.agentId, prompt: `PING_PEER:${agentB.agentId}` });
    const peerCheck = JSON.parse(peerTurn.messages.at(-1)?.blocks?.find((b) => b.type === 'text')?.text ?? '{}');
    const historyA = orchestrator.getAgentHistory(project.projectId, agentA.agentId);
    const historyB = orchestrator.getAgentHistory(project.projectId, agentB.agentId);
    const hasOutgoingHandoff = historyA.messages.some((m) => m.peerHandoff?.direction === 'outgoing' && m.peerHandoff.status === 'replied');
    const hasIncomingOrigin = historyB.messages.some((m) => m.peerOrigin?.senderAgentId === agentA.agentId);

    const checks = {
      turn1FileCreated: fs.existsSync(path.join(workspace, 'notes', 'handoff-check.txt')),
      turn2StdioMcpRecall: recall.mcpTransport === 'stdio' && recall.hasConstraintInSearch && recall.hasFileInChanges && recall.hasStateCard,
      turn4WarmReuse: warmMeta?.lastHandoffMode === 'reuse_warm' && turn4Text.includes('warm=true'),
      crossVendorPeerCollab: peerCheck.listedOk && peerCheck.sentText.includes('ACK:codex-stdio') && hasOutgoingHandoff && hasIncomingOrigin
    };
    return { mode: 'self-check', ok: Object.values(checks).every(Boolean), checks, details: { recall, warmMode: warmMeta?.lastHandoffMode, hasOutgoingHandoff, hasIncomingOrigin } };
  } finally {
    host.close();
    await gateway.stop();
    orchestrator.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const { mode, json, timeoutMs } = parseCliArgs(process.argv.slice(2));
  const report = mode === 'live' ? await runLiveMode(timeoutMs) : await runSelfCheckMode();
  console.log(json ? JSON.stringify(report, null, 2) : `[verify-live-handoff] mode=${report.mode} ok=${report.ok}\n${JSON.stringify(report, null, 2)}`);
  if (!report.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[verify-live-handoff] FAILED:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
