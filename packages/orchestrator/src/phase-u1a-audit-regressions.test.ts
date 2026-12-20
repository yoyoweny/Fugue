import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AcpBridge } from '@fugue/bridges';
import {
  createEventEnvelope,
  type CanonicalMessage,
  type EventEnvelope,
  type InferenceRequest,
  type ModelProfile,
  type ModelProviderAdapter,
  type ProviderStreamChunk
} from '@fugue/protocol';
import { FileTier0AnchorStore } from '@fugue/trace';
import { CloudStateStore } from './cloud/state-store.js';
import { applyIncomingConversationEvent } from './cloud/delta-apply-events.js';
import { stripCanonicalMessagesForSync } from './cloud/e2ee-helpers.js';
import { GENERAL_WORKSPACE_PROJECT_ID, LocalWorkspaceOrchestrator } from './orchestrator.js';
import {
  AgentSessionHost,
  createRecallSessionHistoryTool,
  updateDeterministicStateCard,
  withStateCardLock,
  type SessionBridge
} from './session-host.js';
import { OrchestratorStore } from './store.js';

const TEST_MODEL: ModelProfile = {
  id: 'audit-test-model',
  displayName: 'Audit Test Model',
  provider: 'openai-compat',
  dialect: 'openai-standard',
  maxContextWindow: 128_000,
  effectiveContextLimit: 100_000,
  maxOutputTokens: 4_096,
  capabilities: { tools: true, thinking: false, vision: false, promptCaching: true }
};

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function makeSimpleNativeProvider(
  onRequest?: (req: InferenceRequest) => void,
  replyText = 'ok'
): ModelProviderAdapter {
  return {
    family: 'openai-compat',
    async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
      onRequest?.(req);
      yield { type: 'text_delta', delta: replyText };
      yield {
        type: 'usage',
        usage: { inputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 }
      };
      yield { type: 'done', stopReason: 'end_turn' };
    }
  };
}

function makeFakeBridge(
  engineType: SessionBridge['engineType'],
  runner: (
    params: Parameters<SessionBridge['dispatchPrompt']>[0]
  ) => AsyncIterable<EventEnvelope>
): SessionBridge {
  return {
    engineType,
    capabilities: {
      supportsInteractiveApproval: true,
      supportsSessionHistory: false,
      supportsMidRunModelSwitch: false,
      supportsTokenUsage: true
    },
    async isAvailable() {
      return true;
    },
    dispatchPrompt(params) {
      return runner(params);
    }
  };
}

describe('Phase U1 Blind-Audit Regressions (P0-1, P0-2, P1-2..P1-7, P2-2, P2-4)', () => {
  it('P0-1: FileTier0AnchorStore preserves coveredThroughTurn/topicCue so Native Turn 2 never injects Gen-0 StateCard into Segment 3', async () => {
    const tmpDir = await makeTempDir('fugue-p01-file-anchors-');
    const anchorDir = path.join(tmpDir, 'anchors');
    const workspaceDir = path.join(tmpDir, 'ws');
    await fs.mkdir(workspaceDir, { recursive: true });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const anchors = new FileTier0AnchorStore(anchorDir);
    const seenRequests: InferenceRequest[] = [];

    const host = new AgentSessionHost({
      orchestrator,
      anchors,
      provider: makeSimpleNativeProvider((req) => seenRequests.push(req), 'Done.'),
      modelRegistry: new Map([[TEST_MODEL.id, TEST_MODEL]])
    });

    try {
      const project = await orchestrator.registerProject('CacheProj', workspaceDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Native Cache Guard',
        engineType: 'native',
        modelId: TEST_MODEL.id
      });

      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Turn 1' });
      const persistedCard = await anchors.loadStateCard(project.projectId, agent.agentId);
      expect(persistedCard?.coveredThroughTurn).toBe(1);
      expect(persistedCard?.compactionGeneration).toBe(0);

      await host.runAgent({ projectId: project.projectId, agentId: agent.agentId, prompt: 'Turn 2' });
      expect(seenRequests).toHaveLength(2);
      const turn2Segments = seenRequests[1]?.systemSegments ?? [];
      expect(turn2Segments.some((seg) => seg.id === 'tier2_state_card')).toBe(false);
      // Prompt-cache prefix byte-identical across Turn 1 and Turn 2!
      expect(seenRequests[1]?.systemPrompt).toBe(seenRequests[0]?.systemPrompt);
    } finally {
      host.close();
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('P0-2: casual __general__ "hi" greeting saves neither Goal Anchor nor state-card.json under InMemory & FileTier0AnchorStore, while explicit session.compact succeeds', async () => {
    const tmpDir = await makeTempDir('fugue-p02-general-');
    const generalWs = path.join(tmpDir, 'general-ws');
    const anchorDir = path.join(tmpDir, 'anchors');
    await fs.mkdir(generalWs, { recursive: true });

    for (const mode of ['memory', 'file'] as const) {
      const store = new OrchestratorStore(':memory:');
      const orchestrator = new LocalWorkspaceOrchestrator({ store });
      const fileAnchors = mode === 'file' ? new FileTier0AnchorStore(anchorDir) : undefined;
      const host = new AgentSessionHost({
        orchestrator,
        ...(fileAnchors ? { anchors: fileAnchors } : {}),
        provider: makeSimpleNativeProvider(undefined, 'Hello there!'),
        modelRegistry: new Map([[TEST_MODEL.id, TEST_MODEL]])
      });

      try {
        await orchestrator.ensureGeneralWorkspace(generalWs);
        const agent = await orchestrator.createAgent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          displayName: 'Casual Chat',
          engineType: 'native',
          modelId: TEST_MODEL.id
        });

        await host.runAgent({
          projectId: GENERAL_WORKSPACE_PROJECT_ID,
          agentId: agent.agentId,
          prompt: 'hi'
        });

        await expect(
          host.anchors.loadGoalAnchor(GENERAL_WORKSPACE_PROJECT_ID, agent.agentId)
        ).resolves.toBeUndefined();
        await expect(
          host.anchors.loadStateCard?.(GENERAL_WORKSPACE_PROJECT_ID, agent.agentId)
        ).resolves.toBeUndefined();

        if (fileAnchors) {
          const cardPath = fileAnchors.getStateCardPath(GENERAL_WORKSPACE_PROJECT_ID, agent.agentId);
          await expect(fs.stat(cardPath)).rejects.toThrow();
        }

        // Explicit session.compact still works cleanly in __general__
        const compactHost = new AgentSessionHost({
          orchestrator,
          ...(fileAnchors ? { anchors: fileAnchors } : {})
        });
        try {
          const compactRes = await compactHost.compactSession({
            projectId: GENERAL_WORKSPACE_PROJECT_ID,
            agentId: agent.agentId,
            focus: 'Keep greeting context'
          });
          expect(compactRes.ok).toBe(true);
          expect(compactRes.compacted).toBe(true);
          const card = await compactHost.anchors.loadStateCard?.(
            GENERAL_WORKSPACE_PROJECT_ID,
            agent.agentId
          );
          expect(card?.compactionGeneration).toBe(1);
        } finally {
          compactHost.close();
        }
      } finally {
        host.close();
        store.close();
      }
    }

    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('P1-2 + P2-2: real AcpBridge archives > 4 KiB tool output + multi-file diffs into dataDir/artifacts (zero workspace .trace pollution) and recall_session_history retrieves it', async () => {
    const tmpDir = await makeTempDir('fugue-p12-real-acp-');
    const workspaceDir = path.join(tmpDir, 'user-repo');
    const dataDir = path.join(tmpDir, 'fugue-data');
    const artifactDir = path.join(dataDir, 'artifacts');
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });

    const mockAcpScript = path.join(tmpDir, 'mock-acp-agent.mjs');
    const bigPayloadLine = 'BIG_TOOL_PAYLOAD_LINE_0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    await fs.writeFile(
      mockAcpScript,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'real_acp_sess_1' } });
  } else if (msg.method === 'session/prompt') {
    const bigText = Array.from({ length: 100 }, (_, i) => '${bigPayloadLine}_' + i).join('\\n');
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'real_acp_sess_1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'acp_c1',
          title: 'apply_multi_patch',
          rawInput: { files: ['src/a.ts', 'src/b.ts'] }
        }
      }
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'real_acp_sess_1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'acp_c1',
          status: 'completed',
          content: [
            { type: 'content', content: { type: 'text', text: bigText } },
            { type: 'diff', path: 'src/a.ts', oldText: 'const a = 1;', newText: 'const a = 2;\\nexport { a };' },
            { type: 'diff', path: 'src/b.ts', oldText: 'const b = 1;', newText: 'const b = 9;' }
          ]
        }
      }
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'real_acp_sess_1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Patched both files.' }
        }
      }
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 50, outputTokens: 20 } } });
  }
});
`,
      'utf8'
    );

    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const acpBridge = new AcpBridge({
      engineType: 'acp:dsh',
      command: process.execPath,
      args: [mockAcpScript],
      timeoutMs: 15_000,
      initializeTimeoutMs: 10_000
    });
    const host = new AgentSessionHost({
      orchestrator,
      bridges: { 'acp:dsh': acpBridge },
      enableBridgeFallbackToNative: false,
      kernelOptions: { artifactDir }
    });

    try {
      const project = await orchestrator.registerProject('RealAcpRepo', workspaceDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Real ACP Agent',
        engineType: 'acp:dsh',
        modelId: 'deepseek-chat'
      });

      const summary = await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Apply multi-file patch'
      });

      // Zero .trace pollution inside user workspace
      await expect(fs.stat(path.join(workspaceDir, '.trace'))).rejects.toThrow();

      // SSE / event_log tool.finished stripped fullOutput & fileDiffs
      const toolFinEv = summary.events.find((e) => e.payload.type === 'tool.finished');
      expect(toolFinEv?.payload.type).toBe('tool.finished');
      if (toolFinEv?.payload.type === 'tool.finished') {
        expect(toolFinEv.payload.fullOutput).toBeUndefined();
        expect(toolFinEv.payload.fileDiffs).toBeUndefined();
        expect(toolFinEv.payload.outputPreview.length).toBeLessThanOrEqual(400);
      }

      // Canonical tool_result has [Tool Clue | ... artifact=<id>] + disk artifact in dataDir/artifacts
      const msgs = store.listAgentMessages(agent.agentId);
      const toolMsg = msgs.find((m) => m.role === 'tool');
      const resBlock = toolMsg?.blocks.find((b) => b.type === 'tool_result');
      expect(resBlock?.type).toBe('tool_result');
      if (resBlock?.type === 'tool_result') {
        expect(resBlock.content).toContain('[Tool Clue |');
        const idMatch = /artifact=([a-f0-9]+)/.exec(resBlock.content);
        expect(idMatch?.[1]).toBeTruthy();
        expect(resBlock.archivedArtifactPath?.startsWith(artifactDir)).toBe(true);

        // recall_session_history retrieves full archived payload including BOTH multi-file diffs!
        const recallTool = createRecallSessionHistoryTool({
          getMessages: () => msgs,
          getArtifactDirs: () => [artifactDir]
        });
        const recallRes = await recallTool.execute(
          { artifactId: idMatch![1]! },
          {
            projectId: project.projectId,
            agentId: agent.agentId,
            runId: 'recall_run',
            workspaceRoot: workspaceDir,
            artifactDir,
            snapshotDir: path.join(dataDir, 'snapshots')
          }
        );
        expect(recallRes.ok).toBe(true);
        expect(recallRes.output).toContain(`${bigPayloadLine}_99`);
        expect(recallRes.output).toContain('[file.diff | path=src/a.ts | +2/-1]');
        expect(recallRes.output).toContain('[file.diff | path=src/b.ts | +1/-1]');
      }

      // Deterministic StateCard tracked BOTH modified files + exact per-file diff stats
      const card = await host.anchors.loadStateCard?.(project.projectId, agent.agentId);
      const ledgerA = card?.slot3_modifiedFilesLedger.find((f) => f.path === 'src/a.ts');
      const ledgerB = card?.slot3_modifiedFilesLedger.find((f) => f.path === 'src/b.ts');
      expect(ledgerA?.changeSummary).toContain('+2/-1');
      expect(ledgerB?.changeSummary).toContain('+1/-1');
    } finally {
      host.close();
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1-3: executed ACP tool prevents bridge.fallback from wiping tool history on rate_limited error', async () => {
    const tmpDir = await makeTempDir('fugue-p13-fallback-');
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    let nativeInvocations = 0;

    const toolThenRateLimitBridge = makeFakeBridge('acp:claude-code', async function* (params) {
      let seq = params.initialSeq ?? 0;
      const next = <T extends EventEnvelope['payload']>(payload: T) =>
        createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: ++seq,
          payload
        });
      yield next({ type: 'run.started', modelId: 'claude-sonnet-4', workspaceRoot: params.workspaceRoot });
      yield next({ type: 'tool.started', callId: 'c_mut', toolName: 'edit_file', args: { path: 'x.ts' } });
      yield next({ type: 'tool.finished', callId: 'c_mut', toolName: 'edit_file', ok: true, outputPreview: 'edited', durationMs: 5 });
      // Zero text deltas, then rate_limited failure!
      yield next({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        error: 'HTTP 429 rate limit exceeded'
      });
    });

    const host = new AgentSessionHost({
      orchestrator,
      bridges: { 'acp:claude-code': toolThenRateLimitBridge },
      provider: makeSimpleNativeProvider(() => {
        nativeInvocations += 1;
      }, 'Should never run'),
      modelRegistry: new Map([[TEST_MODEL.id, TEST_MODEL]]),
      fallbackModelId: TEST_MODEL.id,
      enableBridgeFallbackToNative: true
    });

    try {
      const project = await orchestrator.registerProject('NoFallbackAfterTool', tmpDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Guarded ACP',
        engineType: 'acp:claude-code',
        modelId: 'claude-sonnet-4'
      });

      const res = await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Edit x.ts'
      });
      expect(nativeInvocations).toBe(0);
      expect(res.events.some((e) => e.payload.type === 'bridge.fallback')).toBe(false);
      const msgs = store.listAgentMessages(agent.agentId);
      expect(msgs.some((m) => m.role === 'tool')).toBe(true);
    } finally {
      host.close();
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1-4: preserves 2-round interleaved ACP ordering and records accurate failed/paused/EOF status on orphan tool_calls', async () => {
    const tmpDir = await makeTempDir('fugue-p14-rounds-');
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });

    const multiRoundBridge = makeFakeBridge('acp:dsh', async function* (params) {
      let seq = params.initialSeq ?? 0;
      const next = <T extends EventEnvelope['payload']>(payload: T) =>
        createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: ++seq,
          payload
        });
      yield next({ type: 'run.started', modelId: 'deepseek-chat', workspaceRoot: params.workspaceRoot });
      yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'Step 1 inspecting.' });
      yield next({ type: 'tool.started', callId: 'c1', toolName: 'read_file', args: { path: 'a.ts' } });
      yield next({ type: 'tool.finished', callId: 'c1', toolName: 'read_file', ok: true, outputPreview: 'content A', durationMs: 3 });
      yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'Step 2 editing.' });
      yield next({ type: 'tool.started', callId: 'c2', toolName: 'edit_file', args: { path: 'a.ts' } });
      yield next({ type: 'tool.finished', callId: 'c2', toolName: 'edit_file', ok: true, outputPreview: 'patched A', durationMs: 4 });
      yield next({ type: 'message.delta', turn: 1, channel: 'text', delta: 'All 2 rounds complete.' });
      yield next({
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 15 }
      });
    });

    const eofCrashBridge = makeFakeBridge('acp:codex', async function* (params) {
      let seq = params.initialSeq ?? 0;
      const next = <T extends EventEnvelope['payload']>(payload: T) =>
        createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: ++seq,
          payload
        });
      yield next({ type: 'run.started', modelId: 'codex', workspaceRoot: params.workspaceRoot });
      yield next({ type: 'tool.started', callId: 'c_eof', toolName: 'run_shell', args: { command: 'build' } });
      // Unexpected EOF: generator ends without run.finished or run.paused!
    });

    const throwBridge = makeFakeBridge('acp:gemini', async function* (params) {
      let seq = params.initialSeq ?? 0;
      const next = <T extends EventEnvelope['payload']>(payload: T) =>
        createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: ++seq,
          payload
        });
      yield next({ type: 'run.started', modelId: 'gemini-2.5-pro', workspaceRoot: params.workspaceRoot });
      yield next({ type: 'tool.started', callId: 'c_throw', toolName: 'run_shell', args: { command: 'crash' } });
      throw new Error('Transport EPIPE');
    });

    const pauseBridge = makeFakeBridge('acp:opencode', async function* (params) {
      let seq = params.initialSeq ?? 0;
      const next = <T extends EventEnvelope['payload']>(payload: T) =>
        createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: ++seq,
          payload
        });
      yield next({ type: 'run.started', modelId: 'opencode-default', workspaceRoot: params.workspaceRoot });
      yield next({ type: 'tool.started', callId: 'c_pause', toolName: 'run_shell', args: { command: 'wait' } });
      yield next({ type: 'run.paused', reason: 'user_requested', detail: 'Paused by user' });
    });

    const host = new AgentSessionHost({
      orchestrator,
      bridges: {
        'acp:dsh': multiRoundBridge,
        'acp:codex': eofCrashBridge,
        'acp:gemini': throwBridge,
        'acp:opencode': pauseBridge
      },
      enableBridgeFallbackToNative: false
    });

    try {
      const project = await orchestrator.registerProject('RoundsProj', tmpDir);
      const a1 = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'MultiRound',
        engineType: 'acp:dsh',
        modelId: 'deepseek-chat'
      });
      await host.runAgent({ projectId: project.projectId, agentId: a1.agentId, prompt: 'Do 2 rounds' });
      const rMsgs = store.listAgentMessages(a1.agentId);
      // Exact causal sequence: user, assistant(r0), tool(r0), assistant(r1), tool(r1), assistant(final)
      expect(rMsgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
      expect(rMsgs[1]?.blocks.find((b) => b.type === 'text')).toEqual({
        type: 'text',
        text: 'Step 1 inspecting.'
      });
      expect(rMsgs[3]?.blocks.find((b) => b.type === 'text')).toEqual({
        type: 'text',
        text: 'Step 2 editing.'
      });
      expect(rMsgs[5]?.blocks.find((b) => b.type === 'text')).toEqual({
        type: 'text',
        text: 'All 2 rounds complete.'
      });

      // Unexpected EOF emits run.finished(failed) and marks orphan tool_result as (failed)
      const a2 = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'EofAgent',
        engineType: 'acp:codex',
        modelId: 'codex'
      });
      const eofRes = await host.runAgent({
        projectId: project.projectId,
        agentId: a2.agentId,
        prompt: 'Run build'
      });
      const eofFinish = eofRes.events.find((e) => e.payload.type === 'run.finished');
      expect(eofFinish?.payload.type === 'run.finished' && eofFinish.payload.status).toBe('failed');
      const eofTool = store.listAgentMessages(a2.agentId).find((m) => m.role === 'tool');
      const eofBlock = eofTool?.blocks[0];
      expect(eofBlock?.type === 'tool_result' && eofBlock.content).toContain('(failed)');
      expect(eofBlock?.type === 'tool_result' && eofBlock.content).not.toContain('(completed)');

      // Thrown error mid-tool marks orphan tool_result as (failed), NEVER (completed)
      const a3 = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'ThrowAgent',
        engineType: 'acp:gemini',
        modelId: 'gemini-2.5-pro'
      });
      await expect(
        host.runAgent({ projectId: project.projectId, agentId: a3.agentId, prompt: 'Crash' })
      ).rejects.toThrow('Transport EPIPE');
      const throwTool = store.listAgentMessages(a3.agentId).find((m) => m.role === 'tool');
      const throwBlock = throwTool?.blocks[0];
      expect(throwBlock?.type === 'tool_result' && throwBlock.content).toContain('(failed)');
      expect(throwBlock?.type === 'tool_result' && throwBlock.content).not.toContain('(completed)');

      // Paused mid-tool marks orphan tool_result as (paused), NEVER (completed)
      const a4 = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'PauseAgent',
        engineType: 'acp:opencode',
        modelId: 'opencode-default'
      });
      const pauseRes = await host.runAgent({
        projectId: project.projectId,
        agentId: a4.agentId,
        prompt: 'Pause mid-tool'
      });
      expect(pauseRes.finalLifecycleState).toBe('PAUSED');
      const pauseTool = store.listAgentMessages(a4.agentId).find((m) => m.role === 'tool');
      const pauseBlock = pauseTool?.blocks[0];
      expect(pauseBlock?.type === 'tool_result' && pauseBlock.content).toContain('(paused)');
      expect(pauseBlock?.type === 'tool_result' && pauseBlock.content).not.toContain('(completed)');
    } finally {
      host.close();
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1-6 + P1-7 + P2-4: atomic worktree handle invalidation, partial rewind watermark=0, cross-turn error resolution, switch dedup, lock serialization, and CloudConnector attribution preservation', async () => {
    const tmpDir = await makeTempDir('fugue-p16-p17-p24-');
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const anchors = new FileTier0AnchorStore(path.join(tmpDir, 'anchors'));

    try {
      // P1-6: Atomic updateAgentWorktree clears acpSessionId, resets lastSyncedTurn, and syncs cwd
      const repoDir = path.join(tmpDir, 'repo');
      const generalDir = path.join(tmpDir, 'general');
      await fs.mkdir(repoDir, { recursive: true });
      await fs.mkdir(generalDir, { recursive: true });
      const project = await orchestrator.registerProject('WtProj', repoDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'WtAgent',
        engineType: 'acp:dsh',
        modelId: 'deepseek-chat'
      });
      store.upsertEngineHandle({
        agentId: agent.agentId,
        engineType: 'acp:dsh',
        acpSessionId: 'sess_old_cwd',
        cwd: project.workspaceRoot,
        lastSyncedTurn: 4
      });

      const wtDir = path.join(tmpDir, 'wt-branch');
      store.updateAgentWorktree(agent.agentId, {
        isolationMode: 'git_worktree',
        worktreePath: wtDir,
        worktreeBranch: 'fugue/wt'
      });
      const afterWt = store.getEngineHandle(agent.agentId, 'acp:dsh');
      expect(afterWt?.acpSessionId).toBeUndefined();
      expect(afterWt?.lastSyncedTurn).toBe(0);
      expect(afterWt?.cwd).toBe(wtDir);

      // Switching back to shared_tree syncs cwd back to project.workspaceRoot
      store.upsertEngineHandle({
        agentId: agent.agentId,
        engineType: 'acp:dsh',
        acpSessionId: 'sess_wt_zero',
        cwd: wtDir,
        lastSyncedTurn: 0
      });
      // Partial rewind (maxValidTurn=2) also invalidates active acp_session_id with lastSyncedTurn=0
      expect(store.invalidateEngineHandlesAfterTurn(agent.agentId, 2)).toBe(1);
      expect(store.getEngineHandle(agent.agentId, 'acp:dsh')?.acpSessionId).toBeUndefined();

      store.updateAgentWorktree(agent.agentId, {
        isolationMode: 'shared_tree',
        worktreePath: null,
        worktreeBranch: null
      });
      expect(store.getEngineHandle(agent.agentId, 'acp:dsh')?.cwd).toBe(project.workspaceRoot);

      // P1-6: Forked agent starts with clean engine handles (never shares source agent's ACP handle)
      store.upsertEngineHandle({
        agentId: agent.agentId,
        engineType: 'acp:dsh',
        acpSessionId: 'sess_parent_only',
        cwd: project.workspaceRoot,
        lastSyncedTurn: 3
      });
      const forkHost = new AgentSessionHost({ orchestrator, anchors });
      try {
        const forked = await forkHost.forkAgent({ agentId: agent.agentId, isolationMode: 'shared_tree' });
        expect(store.listAgentEngineHandles(forked.agentId)).toEqual([]);
        expect(store.getEngineHandle(agent.agentId, 'acp:dsh')?.acpSessionId).toBe('sess_parent_only');
      } finally {
        forkHost.close();
      }

      // P1-7: Cross-turn error resolution + duplicate engine-switch dedup + lock serialization
      const turn1Msgs: CanonicalMessage[] = [
        { id: 'u1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'Run test' }], createdAt: 1 },
        {
          id: 'a1',
          role: 'assistant',
          turnIndex: 1,
          originEngineType: 'acp:dsh',
          blocks: [{ type: 'tool_call', callId: 'c1', toolName: 'run_shell', args: { command: 'pnpm test' } }],
          createdAt: 2
        },
        {
          id: 't1',
          role: 'tool',
          turnIndex: 1,
          blocks: [{ type: 'tool_result', callId: 'c1', toolName: 'run_shell', content: 'Test failed', isError: true }],
          createdAt: 3
        }
      ];
      await updateDeterministicStateCard({
        projectId: project.projectId,
        agentId: agent.agentId,
        workspaceRoot: project.workspaceRoot,
        messages: turn1Msgs,
        anchors,
        currentEngineType: 'acp:dsh'
      });

      const turn2Msgs: CanonicalMessage[] = [
        ...turn1Msgs,
        { id: 'u2', role: 'user', turnIndex: 2, blocks: [{ type: 'text', text: 'Retry with Claude' }], createdAt: 4 },
        {
          id: 'a2',
          role: 'assistant',
          turnIndex: 2,
          originEngineType: 'acp:claude-code',
          originModelId: 'claude-sonnet-4',
          blocks: [{ type: 'tool_call', callId: 'c2', toolName: 'run_shell', args: { command: 'pnpm test' } }],
          createdAt: 5
        },
        {
          id: 't2',
          role: 'tool',
          turnIndex: 2,
          blocks: [{ type: 'tool_result', callId: 'c2', toolName: 'run_shell', content: 'All passed', isError: false }],
          createdAt: 6
        }
      ];
      const res2 = await updateDeterministicStateCard({
        projectId: project.projectId,
        agentId: agent.agentId,
        workspaceRoot: project.workspaceRoot,
        messages: turn2Msgs,
        anchors,
        previousEngineType: 'acp:dsh',
        currentEngineType: 'acp:claude-code',
        currentModelId: 'claude-sonnet-4'
      });
      expect(res2.stateCard?.slot4_ruledOutHypothesesAndFixes[0]?.rootCauseOrResolution).toContain(
        'Resolved on turn 2'
      );
      const switchEntries = (res2.stateCard?.slot2_architecturalConsensus ?? []).filter((s) =>
        s.startsWith('[Engine Switch @ turn 2]')
      );
      expect(switchEntries).toHaveLength(1);

      // Lock serialization executes overlapping tasks in strict FIFO order without interleaving
      const order: string[] = [];
      await Promise.all([
        withStateCardLock(project.projectId, agent.agentId, async () => {
          order.push('start_1');
          await new Promise((r) => setTimeout(r, 25));
          order.push('end_1');
        }),
        withStateCardLock(project.projectId, agent.agentId, async () => {
          order.push('start_2');
          order.push('end_2');
        })
      ]);
      expect(order).toEqual(['start_1', 'end_1', 'start_2', 'end_2']);

      // P2-4: CloudConnector preserves originEngineType & originModelId across strip & apply
      const stripped = stripCanonicalMessagesForSync([
        {
          id: 'sync_u1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: 'Hello cloud' }],
          createdAt: 100
        },
        {
          id: 'sync_a1',
          role: 'assistant',
          turnIndex: 1,
          originEngineType: 'acp:dsh',
          originModelId: 'deepseek-reasoner',
          blocks: [{ type: 'text', text: 'Synced answer' }],
          createdAt: 200
        }
      ]);
      expect(stripped[1]?.originEngineType).toBe('acp:dsh');
      expect(stripped[1]?.originModelId).toBe('deepseek-reasoner');

      await orchestrator.ensureGeneralWorkspace(path.join(tmpDir, 'general'));
      const cloudState = new CloudStateStore(
        path.join(tmpDir, 'cloud-meta.json'),
        'https://sync.fugue.example',
        () => 300
      );
      await applyIncomingConversationEvent(
        { orchestrator, stateStore: cloudState },
        {
          seq: 1,
          eventId: 'ev_remote_1',
          conversationId: 'conv_sync_1',
          eventType: 'message.assistant_result',
          calibratedTsMs: 300,
          deviceId: 'remote_dev_1',
          envelope: {
            version: 1,
            kdfSaltBase64: 'a',
            ivBase64: 'b',
            ciphertextBase64: 'c',
            authTagBase64: 'd',
            keyFingerprint: 'fp',
            revision: 1,
            updatedAt: 300,
            updatedByDeviceId: 'remote_dev_1'
          }
        },
        {
          messageId: 'msg_remote_1',
          conversationId: 'conv_sync_1',
          role: 'assistant',
          text: 'From remote DSH',
          modelId: 'deepseek-reasoner',
          originEngineType: 'acp:dsh',
          originModelId: 'deepseek-reasoner',
          calibratedTsMs: 300,
          sourceDeviceId: 'remote_dev_1'
        }
      );
      const syncedMsgs = store.listAgentMessages('conv_sync_1');
      expect(syncedMsgs[0]?.originEngineType).toBe('acp:dsh');
      expect(syncedMsgs[0]?.originModelId).toBe('deepseek-reasoner');
    } finally {
      store.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
