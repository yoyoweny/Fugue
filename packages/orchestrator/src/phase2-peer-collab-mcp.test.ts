import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpBridge, AcpProcessPool } from '@fugue/bridges';
import {
  createEventEnvelope,
  resolveEnginePeerCollabCapability,
  type AnchoredStateCard,
  type EventEnvelope,
  type GeneralUserPreferences
} from '@fugue/protocol';
import { extractStrictPreferencePatch } from './cloud/delta-apply-items-validation.js';
import { LocalDaemonGateway } from './gateway.js';
import { handleMcpMemoryJsonRpc } from './mcp-memory/index.js';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import { createPeerTools } from './peer-tools.js';
import { RuntimeSettingsStore } from './runtime-config.js';
import { AgentSessionHost, type SessionBridge } from './session-host.js';

const MOCK_PEER_ACP_SCRIPT = `
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const label = process.env.MOCK_LABEL || 'mock';
const supportsHttp = process.env.MOCK_HTTP === '1';
let seq = 0;
const sessions = new Map();
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

async function callMcp(spec, method, params) {
  if (!spec) throw new Error('MCP spec missing');
  if (spec.type === 'http') {
    const headers = { 'Content-Type': 'application/json' };
    for (const h of spec.headers || []) headers[h.name] = h.value;
    const res = await fetch(spec.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params })
    });
    return await res.json();
  }
  return await new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const e of spec.env || []) env[e.name] = e.value;
    const child = spawn(spec.command, spec.args || [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('stdio mcp timeout')); }, 15000);
    child.stdout.on('data', (d) => {
      out += String(d);
      const idx = out.indexOf('\\n');
      if (idx !== -1) {
        clearTimeout(timer);
        const line = out.slice(0, idx);
        child.kill();
        resolve(JSON.parse(line));
      }
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\\n');
    child.stdin.end();
  });
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: label, version: '1.0.0' },
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: supportsHttp, sse: false } }
      }
    });
    return;
  }
  if (method === 'session/new') {
    const sid = label + '_s' + (++seq);
    const mcp = (params.mcpServers || []).find((s) => s.name === 'fugue-session-memory') || null;
    sessions.set(sid, { mcp });
    send({ jsonrpc: '2.0', id, result: { sessionId: sid } });
    return;
  }
  if (method === 'session/prompt') {
    const sess = sessions.get(params.sessionId);
    const raw = (params.prompt || []).map((b) => b.text || '').join('\\n');
    const instr = raw.includes('### Current User Instruction')
      ? raw.split('### Current User Instruction').at(-1)
      : raw;
    let reply = '';
    if (instr.includes('CMD:LIST_READ_SEND:')) {
      const targetId = instr.split('CMD:LIST_READ_SEND:')[1].trim().split(/\\s+/)[0];
      const listRes = await callMcp(sess.mcp, 'tools/call', { name: 'fugue_list_peer_agents', arguments: {} });
      const readRes = await callMcp(sess.mcp, 'tools/call', { name: 'fugue_read_peer_context', arguments: { targetAgentId: targetId, limit: 5 } });
      const sendRes = await callMcp(sess.mcp, 'tools/call', {
        name: 'fugue_send_peer_message',
        arguments: { targetAgentId: targetId, message: 'Hello from ' + label + ' -> please confirm', waitForReply: true }
      });
      reply = JSON.stringify({
        list: listRes?.result?.content?.[0]?.text || '',
        read: readRes?.result?.content?.[0]?.text || '',
        send: sendRes?.result?.content?.[0]?.text || '',
        sendError: sendRes?.error || null
      });
    } else if (instr.includes('CMD:CHECK_TOOLS_AND_SEND:')) {
      const targetId = instr.split('CMD:CHECK_TOOLS_AND_SEND:')[1].trim().split(/\\s+/)[0];
      const listed = await callMcp(sess.mcp, 'tools/list', {});
      const sendRes = await callMcp(sess.mcp, 'tools/call', {
        name: 'fugue_send_peer_message',
        arguments: { targetAgentId: targetId, message: 'Should fail when disabled', waitForReply: true }
      });
      reply = JSON.stringify({
        toolNames: (listed?.result?.tools || []).map((t) => t.name),
        sendError: sendRes?.error || null,
        sendIsError: Boolean(sendRes?.result?.isError)
      });
    } else if (instr.includes('CMD:CHAIN:')) {
      const hops = instr.split('CMD:CHAIN:')[1].trim().split(',').map((s) => s.trim()).filter(Boolean);
      const nextTarget = hops[0];
      const rest = hops.slice(1).join(',');
      const sendRes = await callMcp(sess.mcp, 'tools/call', {
        name: 'fugue_send_peer_message',
        arguments: {
          targetAgentId: nextTarget,
          message: rest ? 'CMD:CHAIN:' + rest : 'FINAL_HOP',
          waitForReply: true
        }
      });
      reply = JSON.stringify({
        hopBy: label,
        isError: Boolean(sendRes?.result?.isError),
        text: sendRes?.result?.content?.[0]?.text || ''
      });
    } else if (instr.includes('CMD:PINGPONG:')) {
      const [nextTarget, bounceTarget] = instr.split('CMD:PINGPONG:')[1].trim().split('|').map((s) => s.trim());
      const sendRes = await callMcp(sess.mcp, 'tools/call', {
        name: 'fugue_send_peer_message',
        arguments: { targetAgentId: nextTarget, message: 'CMD:PINGPONG:' + bounceTarget + '|' + nextTarget, waitForReply: true }
      });
      reply = JSON.stringify({
        bounceBy: label,
        isError: Boolean(sendRes?.result?.isError),
        text: sendRes?.result?.content?.[0]?.text || ''
      });
    } else {
      reply = 'PEER_REPLY_FROM:' + label + '::' + instr.slice(0, 80);
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } }
    });
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
  }
});
`;

const cleanupFns: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

async function setupCrossVendorHarness(initialAllowCollab = true) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-phase2-peer-'));
  const scriptPath = path.join(tmpDir, 'mock-peer-acp.mjs');
  fs.writeFileSync(scriptPath, MOCK_PEER_ACP_SCRIPT, 'utf8');
  const workspaceA = path.join(tmpDir, 'ws-a');
  const workspaceB = path.join(tmpDir, 'ws-b');
  fs.mkdirSync(workspaceA, { recursive: true });
  fs.mkdirSync(workspaceB, { recursive: true });

  const bridgeCliPath = path.resolve(process.cwd(), 'packages/orchestrator/dist/mcp-memory/bridge-cli.js');
  const runtimeSettings = new RuntimeSettingsStore({ dataDir: tmpDir });
  await runtimeSettings.updateGeneralPreferences({
    shareCrossEngineMemory: true,
    allowPeerAgentCollaboration: initialAllowCollab
  });

  const orchestrator = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
  const acpPool = new AcpProcessPool({ maxWarmProcesses: 6 });
  const host = new AgentSessionHost({
    orchestrator,
    acpProcessPool: acpPool,
    mcpMemoryBridgeScriptPath: bridgeCliPath,
    enableBridgeFallbackToNative: false,
    getGeneralPreferences: () => runtimeSettings.getGeneralPreferences()
  });
  const gateway = new LocalDaemonGateway(orchestrator, {
    sessionHost: host,
    runtimeSettings,
    port: 0
  });
  const started = await gateway.start();

  host.registerBridge(
    new AcpBridge({
      engineType: 'acp:claude-code',
      command: process.execPath,
      args: [scriptPath],
      env: { MOCK_LABEL: 'claude-http', MOCK_HTTP: '1' },
      processPool: acpPool
    })
  );
  host.registerBridge(
    new AcpBridge({
      engineType: 'acp:codex',
      command: process.execPath,
      args: [scriptPath],
      env: { MOCK_LABEL: 'codex-stdio', MOCK_HTTP: '0' },
      processPool: acpPool
    })
  );

  cleanupFns.push(async () => {
    host.close();
    await gateway.stop();
    orchestrator.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  return { orchestrator, host, gateway, runtimeSettings, started, workspaceA, workspaceB };
}

function getLastAssistantText(messages: ReadonlyArray<{ role: string; blocks: ReadonlyArray<{ type: string; text?: string }> }>): string {
  const last = [...messages].reverse().find((m) => m.role === 'assistant');
  return last?.blocks.find((b) => b.type === 'text')?.text ?? '';
}

function makeStateCard(focus: string, constraint: string): AnchoredStateCard {
  return {
    compactionGeneration: 1,
    coveredThroughTurn: 2,
    slot1_goalAndHardConstraintsRef: [constraint],
    slot2_architecturalConsensus: ['Keep 3-layer boundary clean'],
    slot3_modifiedFilesLedger: [{ path: 'src/auth.ts', symbolsChanged: [], changeSummary: 'Added token guard' }],
    slot4_ruledOutHypothesesAndFixes: [],
    slot5_keyUserDirectivesVerbatim: [constraint],
    slot6_currentActiveFocus: focus,
    slot7_pendingNextSteps: ['Run verification suite']
  };
}

describe('Phase 2B: Cross-Vendor Bidirectional ACP Peer Collaboration MCP', () => {
  it('supports acp:claude-code <-> acp:codex list/read/send via HTTP & Stdio MCP and persists peerHandoff + peerOrigin', async () => {
    const { orchestrator, host, workspaceA } = await setupCrossVendorHarness(true);
    const project = await orchestrator.registerProject('Alpha', workspaceA);
    const claudeAgent = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'Claude Architect',
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet'
    });
    const codexAgent = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'Codex Implementer',
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex'
    });

    expect(claudeAgent.peerCollabCapability).toBe('bidirectional');
    expect(codexAgent.peerCollabCapability).toBe('bidirectional');

    // Seed Codex agent with an AnchoredStateCard + initial turn so Claude can read its context
    await host.anchors.saveStateCard?.(
      project.projectId,
      codexAgent.agentId,
      makeStateCard('Implementing OAuth PKCE', 'MUST preserve zero-trust loopback token')
    );
    await host.runAgent({
      projectId: project.projectId,
      agentId: codexAgent.agentId,
      prompt: 'Seed initial Codex turn for peer context inspection.'
    });

    // Direction 1: Claude (HTTP MCP) -> Codex (Stdio MCP)
    const claudeTurn = await host.runAgent({
      projectId: project.projectId,
      agentId: claudeAgent.agentId,
      prompt: `CMD:LIST_READ_SEND:${codexAgent.agentId}`
    });
    const parsedA = JSON.parse(getLastAssistantText(claudeTurn.messages)) as {
      list: string;
      read: string;
      send: string;
    };
    const listed = JSON.parse(parsedA.list) as { agents: Array<{ agentId: string; engineType: string; peerCollabCapability: string }> };
    expect(listed.agents.some((a) => a.agentId === codexAgent.agentId && a.engineType === 'acp:codex' && a.peerCollabCapability === 'bidirectional')).toBe(true);

    const readCtx = JSON.parse(parsedA.read) as {
      engineType: string;
      stateCard: AnchoredStateCard | null;
      messages: Array<{ text: string }>;
    };
    expect(readCtx.engineType).toBe('acp:codex');
    expect(readCtx.stateCard?.slot6_currentActiveFocus).toBe('Implementing OAuth PKCE');
    expect(readCtx.messages.some((m) => m.text.includes('Seed initial Codex turn'))).toBe(true);

    const sendResult = JSON.parse(parsedA.send) as {
      delivered: boolean;
      reply: string;
      peerHandoff: { direction: string; peerAgentId: string; peerEngineType: string; status: string };
    };
    expect(sendResult.delivered).toBe(true);
    expect(sendResult.reply).toContain('PEER_REPLY_FROM:codex-stdio');
    expect(sendResult.peerHandoff).toMatchObject({
      direction: 'outgoing',
      peerAgentId: codexAgent.agentId,
      peerEngineType: 'acp:codex',
      status: 'replied'
    });

    // Verify persisted history carries structured peerHandoff on sender & peerOrigin on receiver
    const claudeHistory = orchestrator.getAgentHistory(project.projectId, claudeAgent.agentId);
    const outgoingItem = claudeHistory.messages.find((m) => m.peerHandoff?.direction === 'outgoing');
    expect(outgoingItem?.peerHandoff).toMatchObject({
      direction: 'outgoing',
      peerAgentId: codexAgent.agentId,
      peerDisplayName: 'Codex Implementer',
      peerEngineType: 'acp:codex',
      status: 'replied'
    });
    expect(outgoingItem?.toolSteps?.some((s) => s.toolName === 'fugue_send_peer_message' && s.peerHandoff?.status === 'replied')).toBe(true);

    const codexHistory = orchestrator.getAgentHistory(project.projectId, codexAgent.agentId);
    const incomingItem = codexHistory.messages.find((m) => m.peerOrigin?.senderAgentId === claudeAgent.agentId);
    expect(incomingItem?.peerOrigin).toMatchObject({
      senderAgentId: claudeAgent.agentId,
      senderDisplayName: 'Claude Architect',
      senderEngineType: 'acp:claude-code',
      senderProjectId: project.projectId
    });
    expect(incomingItem?.peerHandoff).toMatchObject({
      direction: 'incoming',
      peerAgentId: claudeAgent.agentId,
      peerEngineType: 'acp:claude-code'
    });

    // Direction 2: Codex (Stdio --mcp-memory-bridge) -> Claude (HTTP MCP)
    const codexTurn = await host.runAgent({
      projectId: project.projectId,
      agentId: codexAgent.agentId,
      prompt: `CMD:LIST_READ_SEND:${claudeAgent.agentId}`
    });
    const parsedB = JSON.parse(getLastAssistantText(codexTurn.messages)) as { send: string };
    const reverseSend = JSON.parse(parsedB.send) as { delivered: boolean; reply: string };
    expect(reverseSend.delivered).toBe(true);
    expect(reverseSend.reply).toContain('PEER_REPLY_FROM:claude-http');
  });

  it('enforces cross-project human approval gate (decline blocks, approve unlocks)', async () => {
    const { orchestrator, host, workspaceA, workspaceB } = await setupCrossVendorHarness(true);
    const projA = await orchestrator.registerProject('ProjectA', workspaceA);
    const projB = await orchestrator.registerProject('ProjectB', workspaceB);
    const agentA = await orchestrator.createAgent({
      projectId: projA.projectId,
      displayName: 'Claude A',
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet'
    });
    const agentB = await orchestrator.createAgent({
      projectId: projB.projectId,
      displayName: 'Codex B',
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex'
    });

    // Decline cross-project approval requests automatically on first run
    let approvalEvents = 0;
    let shouldApprove = false;
    const unsub = orchestrator.onEvent((env) => {
      if (env.agentId !== agentA.agentId || env.payload.type !== 'tool.approval_required') return;
      approvalEvents += 1;
      void host.approveTool({
        projectId: env.projectId,
        agentId: env.agentId,
        runId: env.runId,
        callId: env.payload.callId,
        approved: shouldApprove,
        rememberForSession: shouldApprove
      });
    });
    cleanupFns.push(unsub);

    const deniedRun = await host.runAgent({
      projectId: projA.projectId,
      agentId: agentA.agentId,
      prompt: `CMD:LIST_READ_SEND:${agentB.agentId}`
    });
    const deniedParsed = JSON.parse(getLastAssistantText(deniedRun.messages)) as {
      read: string;
      send: string;
    };
    expect(approvalEvents).toBeGreaterThanOrEqual(1);
    expect(deniedParsed.read).toContain('PermissionDenied');
    expect(deniedParsed.send).toContain('PermissionDenied');
    expect(orchestrator.getAgentHistory(projB.projectId, agentB.agentId).messages.length).toBe(0);

    // Now approve cross-project access and verify delivery succeeds
    shouldApprove = true;
    const allowedRun = await host.runAgent({
      projectId: projA.projectId,
      agentId: agentA.agentId,
      prompt: `CMD:LIST_READ_SEND:${agentB.agentId}`
    });
    const allowedParsed = JSON.parse(getLastAssistantText(allowedRun.messages)) as { send: string };
    expect(JSON.parse(allowedParsed.send).delivered).toBe(true);
    expect(
      orchestrator.getAgentHistory(projB.projectId, agentB.agentId).messages.some(
        (m) => m.peerOrigin?.senderAgentId === agentA.agentId
      )
    ).toBe(true);
  });

  it('halts synchronous cycle deadlocks (A->B->A) and enforces maxDepth=3 recursion guard (A->B->C->D->E)', async () => {
    const { orchestrator, host, workspaceA } = await setupCrossVendorHarness(true);
    const project = await orchestrator.registerProject('DepthCheck', workspaceA);
    const agentA = await orchestrator.createAgent({
      projectId: project.projectId, displayName: 'Hop A', engineType: 'acp:claude-code', modelId: 'claude-sonnet'
    });
    const agentB = await orchestrator.createAgent({
      projectId: project.projectId, displayName: 'Hop B', engineType: 'acp:codex', modelId: 'gpt-5-codex'
    });
    const agentC = await orchestrator.createAgent({
      projectId: project.projectId, displayName: 'Hop C', engineType: 'acp:claude-code', modelId: 'claude-sonnet'
    });
    const agentD = await orchestrator.createAgent({
      projectId: project.projectId, displayName: 'Hop D', engineType: 'acp:codex', modelId: 'gpt-5-codex'
    });
    const agentE = await orchestrator.createAgent({
      projectId: project.projectId, displayName: 'Hop E', engineType: 'acp:claude-code', modelId: 'claude-sonnet'
    });

    // 1. Synchronous cycle A -> B -> A fails fast instead of deadlocking
    const cycleRun = await host.runAgent({
      projectId: project.projectId,
      agentId: agentA.agentId,
      prompt: `CMD:PINGPONG:${agentB.agentId}|${agentA.agentId}`
    });
    expect(getLastAssistantText(cycleRun.messages)).toContain('Peer communication cycle detected');

    // 2. Multi-hop chain A(0) -> B(1) -> C(2) -> D(3) -> E(4 > maxDepth=3) stops at maxDepth
    const chainRun = await host.runAgent({
      projectId: project.projectId,
      agentId: agentA.agentId,
      prompt: `CMD:CHAIN:${agentB.agentId},${agentC.agentId},${agentD.agentId},${agentE.agentId}`
    });
    expect(getLastAssistantText(chainRun.messages)).toContain('recursion depth limit exceeded');
    expect(orchestrator.getAgentHistory(project.projectId, agentE.agentId).messages.length).toBe(0);
  });

  it('immediately hides & rejects fugue_send_peer_message on warm sessions when allowPeerAgentCollaboration=false', async () => {
    const { orchestrator, host, runtimeSettings, started, workspaceA } = await setupCrossVendorHarness(true);
    const project = await orchestrator.registerProject('ToggleCheck', workspaceA);
    const agentA = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'Claude Toggle',
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet'
    });
    const agentB = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'Codex Toggle',
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex'
    });

    // Warm up session while collaboration is enabled
    const enabledRun = await host.runAgent({
      projectId: project.projectId,
      agentId: agentA.agentId,
      prompt: `CMD:CHECK_TOOLS_AND_SEND:${agentB.agentId}`
    });
    const enabledParsed = JSON.parse(getLastAssistantText(enabledRun.messages)) as {
      toolNames: string[];
      sendError: unknown;
      sendIsError: boolean;
    };
    expect(enabledParsed.toolNames).toContain('fugue_list_peer_agents');
    expect(enabledParsed.toolNames).toContain('fugue_read_peer_context');
    expect(enabledParsed.toolNames).toContain('fugue_send_peer_message');
    expect(enabledParsed.sendError).toBeNull();
    expect(enabledParsed.sendIsError).toBe(false);

    // Disable allowPeerAgentCollaboration via live RPC (without restarting warm ACP session!)
    const rpcRes = await fetch(`http://127.0.0.1:${started.port}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${started.token}`
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'preferences.update',
        params: { allowPeerAgentCollaboration: false }
      })
    });
    const rpcJson = (await rpcRes.json()) as { result: { preferences: GeneralUserPreferences } };
    expect(rpcJson.result.preferences.allowPeerAgentCollaboration).toBe(false);
    expect(runtimeSettings.getGeneralPreferences().allowPeerAgentCollaboration).toBe(false);

    // Same warm session MUST immediately see fugue_send_peer_message removed & rejected!
    const disabledRun = await host.runAgent({
      projectId: project.projectId,
      agentId: agentA.agentId,
      prompt: `CMD:CHECK_TOOLS_AND_SEND:${agentB.agentId}`
    });
    const disabledParsed = JSON.parse(getLastAssistantText(disabledRun.messages)) as {
      toolNames: string[];
      sendError: { code: number; message: string } | null;
    };
    expect(disabledParsed.toolNames).toContain('fugue_list_peer_agents');
    expect(disabledParsed.toolNames).toContain('fugue_read_peer_context');
    expect(disabledParsed.toolNames).not.toContain('fugue_send_peer_message');
    expect(disabledParsed.sendError?.message).toContain('allowPeerAgentCollaboration is false');

    // Native createPeerTools also omits send_peer_message when disabled
    const nativeTools = createPeerTools(orchestrator, host, {
      projectId: project.projectId,
      agentId: agentA.agentId,
      displayName: agentA.displayName,
      allowSendPeerMessage: () => false
    });
    expect(nativeTools.map((t) => t.definition.name)).toEqual([
      'list_peer_agents',
      'read_peer_context'
    ]);

    // Cloud sync validation accepts boolean allowPeerAgentCollaboration and rejects invalid types
    expect(extractStrictPreferencePatch('general', { allowPeerAgentCollaboration: false })).toEqual({
      subKey: 'general',
      generalPatch: { allowPeerAgentCollaboration: false }
    });
    expect(extractStrictPreferencePatch('general', { allowPeerAgentCollaboration: 'yes' })).toBeNull();
  });

  it('auto-injects read-only StateCard + recent turns for context_only engines and enforces cross-project guard', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-phase2-ctxonly-'));
    const wsA = path.join(tmpDir, 'ws-a');
    const wsB = path.join(tmpDir, 'ws-b');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });

    const dispatchedPrompts: string[] = [];
    const legacyBridge: SessionBridge = {
      engineType: 'bridge:codex',
      capabilities: {
        supportsInteractiveApproval: false,
        supportsSessionHistory: false,
        supportsMidRunModelSwitch: false,
        supportsTokenUsage: false,
        peerCollabCapability: 'context_only'
      },
      isAvailable: async () => true,
      async *dispatchPrompt(params): AsyncGenerator<EventEnvelope, void, void> {
        dispatchedPrompts.push(params.prompt);
        let seq = (params.initialSeq ?? 0) + 1;
        yield createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: seq++,
          payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Read-only ack.' }
        });
        yield createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: seq++,
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
          }
        });
      }
    };

    const orchestrator = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    const host = new AgentSessionHost({
      orchestrator,
      bridges: { 'bridge:codex': legacyBridge },
      enableBridgeFallbackToNative: false
    });
    cleanupFns.push(() => {
      host.close();
      orchestrator.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    expect(resolveEnginePeerCollabCapability('bridge:codex')).toBe('context_only');
    expect(resolveEnginePeerCollabCapability('acp:claude-code')).toBe('bidirectional');
    expect(resolveEnginePeerCollabCapability('acp:claude-code', { mcpSupported: false })).toBe('context_only');

    const projA = await orchestrator.registerProject('Alpha', wsA);
    const projB = await orchestrator.registerProject('Beta', wsB);
    const legacyAgent = await orchestrator.createAgent({
      projectId: projA.projectId,
      displayName: 'Legacy Codex',
      engineType: 'bridge:codex',
      modelId: 'codex-legacy'
    });
    const peerSame = await orchestrator.createAgent({
      projectId: projA.projectId,
      displayName: 'API Designer',
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet'
    });
    const peerOther = await orchestrator.createAgent({
      projectId: projB.projectId,
      displayName: 'Secret Ops',
      engineType: 'acp:claude-code',
      modelId: 'claude-sonnet'
    });
    expect(legacyAgent.peerCollabCapability).toBe('context_only');
    const bridgeStatus = await host.probeBridgeStatus('bridge:codex', false);
    expect(bridgeStatus.capabilities?.peerCollabCapability).toBe('context_only');

    await host.anchors.saveStateCard?.(
      projA.projectId,
      peerSame.agentId,
      makeStateCard('Finalizing /v2/orders schema', 'CONSTRAINT-ORDER-UUID')
    );
    orchestrator.store.appendOrUpdateAgentMessages({
      projectId: projA.projectId,
      agentId: peerSame.agentId,
      startIndex: 0,
      messages: [
        {
          id: 'peer_seed_1',
          role: 'assistant',
          turnIndex: 1,
          blocks: [{ type: 'text', text: 'Use UUIDv7 for order_id.' }],
          createdAt: Date.now()
        }
      ]
    });
    orchestrator.store.appendOrUpdateAgentMessages({
      projectId: projB.projectId,
      agentId: peerOther.agentId,
      startIndex: 0,
      messages: [
        {
          id: 'other_seed_1',
          role: 'assistant',
          turnIndex: 1,
          blocks: [{ type: 'text', text: 'TOP_SECRET_BETA_TOKEN' }],
          createdAt: Date.now()
        }
      ]
    });

    // Decline cross-project approval for peerOther
    const unsub = orchestrator.onEvent((env) => {
      if (env.agentId !== legacyAgent.agentId || env.payload.type !== 'tool.approval_required') return;
      void host.approveTool({
        projectId: env.projectId,
        agentId: env.agentId,
        runId: env.runId,
        callId: env.payload.callId,
        approved: false
      });
    });
    cleanupFns.push(unsub);

    // 1. Explicit referencedPeerAgentIds (same-project included, cross-project declined & blocked)
    await host.runAgent({
      projectId: projA.projectId,
      agentId: legacyAgent.agentId,
      prompt: 'Review the order schema please.',
      referencedPeerAgentIds: [peerSame.agentId, peerOther.agentId]
    });
    expect(dispatchedPrompts[0]).toContain('Read-Only Fallback');
    expect(dispatchedPrompts[0]).toContain('CONSTRAINT-ORDER-UUID');
    expect(dispatchedPrompts[0]).toContain('Use UUIDv7 for order_id.');
    expect(dispatchedPrompts[0]).toContain('Cross-project context skipped');
    expect(dispatchedPrompts[0]).not.toContain('TOP_SECRET_BETA_TOKEN');

    // Canonical user prompt persisted cleanly without injected fallback noise
    const history = orchestrator.getAgentHistory(projA.projectId, legacyAgent.agentId);
    expect(history.messages[0]?.text).toBe('Review the order schema please.');

    // 2. Implicit @DisplayName mention also triggers automatic read-only injection
    await host.runAgent({
      projectId: projA.projectId,
      agentId: legacyAgent.agentId,
      prompt: 'Check @API Designer status and summarize.'
    });
    expect(dispatchedPrompts[1]).toContain('Read-Only Fallback');
    expect(dispatchedPrompts[1]).toContain('Finalizing /v2/orders schema');
  });

  it('negotiates MCP 2025-11-25 (OpenCode 2.4.4 compatibility) and cleanly returns -32601 for server/discover', async () => {
    const orchestrator = new LocalWorkspaceOrchestrator({ dbPath: ':memory:' });
    cleanupFns.push(() => orchestrator.close());
    const scope = {
      projectId: 'p1',
      agentId: 'a1',
      workspaceRoot: '/tmp/ws',
      engineType: 'acp:opencode' as const,
      allowedClearanceTiers: ['public' as const, 'internal' as const],
      issuedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      lastUsedAt: Date.now()
    };
    const deps = {
      toolDeps: {
        orchestrator,
        getAgentMessages: () => [],
        loadStateCard: async () => undefined
      }
    };
    const disc = await handleMcpMemoryJsonRpc(
      { jsonrpc: '2.0', id: 'probe-1', method: 'server/discover', params: {} },
      scope,
      deps
    );
    expect(disc?.error?.code).toBe(-32601);
    const init = await handleMcpMemoryJsonRpc(
      { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
      scope,
      deps
    );
    expect((init?.result as { protocolVersion: string }).protocolVersion).toBe('2025-11-25');
  });
});
