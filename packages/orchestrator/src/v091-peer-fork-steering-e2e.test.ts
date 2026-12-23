import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CanonicalMessage,
  InferenceRequest,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk
} from '@fugue/protocol';
import { executeMcpPeerTool } from './mcp-memory/peer-tool-handlers.js';
import { MCP_PEER_LIST_TOOL_NAME, MCP_PEER_READ_TOOL_NAME } from './mcp-memory/peer-tool-schemas.js';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import {
  collectReadablePeerTurns,
  createPeerTools,
  extractLatestPeerPreview,
  MAX_PEER_TOTAL_CHARS,
  type PeerToolsHostBridge
} from './peer-tools/index.js';
import { registerAgentRpcMethods } from './rpc/project-agent-rpc.js';
import { AgentSessionHost, type SessionBridge } from './session-host.js';
import { resolveAgentModelProfile } from './session/model-helpers.js';
import { buildPeerContextPrefixForBridge } from './session/peer-context-injection.js';
import { OrchestratorStore } from './store.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

const TEST_MODEL: ModelProfile = {
  id: 'gpt-4.1',
  displayName: 'GPT-4.1',
  provider: 'openai-compat',
  providerId: 'openai',
  dialect: 'openai-standard',
  maxContextWindow: 128_000,
  effectiveContextLimit: 100_000,
  maxOutputTokens: 8_192,
  capabilities: {
    tools: true,
    thinking: false,
    vision: true,
    promptCaching: false
  }
};

describe('v0.9.1 Orchestrator E2E: Peer drag/mention chain, Fork metadata/tools, Bridge files & providerId', () => {
  it('runs live E2E peer mention -> dynamic tail pointer -> read_peer_context + send_peer_message (>600c reply) -> SQLite reload preserves referencedPeers & PeerCollabCard', async () => {
    const dir = await makeTempDir('fugue-v091-peer-e2e-');
    const ws = path.join(dir, 'repo');
    await fs.mkdir(ws, { recursive: true });
    const dbPath = path.join(dir, 'orchestrator.db');

    const store = new OrchestratorStore(dbPath);
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const project = await orchestrator.registerProject('PeerE2E', ws);

    const lead = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'LeadAgent',
      engineType: 'native',
      modelId: 'gpt-4.1'
    });
    const reviewer = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'ArchReviewer',
      engineType: 'native',
      modelId: 'gpt-4.1'
    });

    // Seed reviewer history so read_peer_context has real context
    store.replaceAgentMessages({
      projectId: project.projectId,
      agentId: reviewer.agentId,
      messages: [
        {
          id: 'rev-u1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: 'Audit SQLite persistence layer' }],
          createdAt: 100
        },
        {
          id: 'rev-a1',
          role: 'assistant',
          turnIndex: 1,
          blocks: [{ type: 'text', text: 'SQLite WAL & incremental vacuum look solid.' }],
          createdAt: 120
        }
      ]
    });

    const longReviewerReply = `Detailed Architecture Review:\n${'A'.repeat(640)}\nEND_OF_LONG_PEER_REPLY`;
    const capturedLeadSystemPrompts: string[] = [];
    const capturedLeadRequests: InferenceRequest[] = [];
    let leadStep = 0;

    const providerResolver = (agent: { agentId: string }): ModelProviderAdapter => ({
      family: 'openai-compat',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        if (agent.agentId === reviewer.agentId) {
          yield { type: 'text_delta', delta: longReviewerReply };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }
        const combinedSystem = [
          req.systemPrompt ?? '',
          ...(req.systemSegments ?? []).map((seg) => seg.content)
        ].join('\n');
        capturedLeadSystemPrompts.push(combinedSystem);
        capturedLeadRequests.push(req);
        leadStep += 1;
        if (leadStep === 1) {
          yield {
            type: 'tool_call_start',
            index: 0,
            callId: 'call-read-peer',
            toolName: 'read_peer_context'
          };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({ targetAgentId: reviewer.agentId })
          };
          yield { type: 'tool_call_end', index: 0 };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        if (leadStep === 2) {
          yield {
            type: 'tool_call_start',
            index: 0,
            callId: 'call-send-peer',
            toolName: 'send_peer_message'
          };
          yield {
            type: 'tool_call_args_delta',
            index: 0,
            argsDelta: JSON.stringify({
              targetAgentId: reviewer.agentId,
              message: 'Please provide your full architecture sign-off.'
            })
          };
          yield { type: 'tool_call_end', index: 0 };
          yield { type: 'done', stopReason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', delta: 'ArchReviewer confirmed and signed off.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    });

    const host = new AgentSessionHost({
      orchestrator,
      modelRegistry: { [TEST_MODEL.id]: TEST_MODEL },
      provider: providerResolver,
      getGeneralPreferences: () => ({
        customInstructions: '',
        defaultExpandThinking: false,
        desktopNotifications: false,
        allowPeerAgentCollaboration: true
      })
    });

    try {
      // Simulate dragging ArchReviewer with empty prose (pure peer chip send!)
      await host.runAgent({
        projectId: project.projectId,
        agentId: lead.agentId,
        prompt: '',
        referencedPeerAgentIds: [reviewer.agentId]
      });

      // 1. Peer reference XML is projected inside the user message (NOT msg[0] system prompt!)
      expect(capturedLeadSystemPrompts[0]).not.toContain('<referenced_peer_agents>');
      expect(capturedLeadSystemPrompts[0]).not.toContain(reviewer.agentId);
      expect(capturedLeadSystemPrompts[0]).not.toContain('read_peer_context');
      const wireUserMsg = capturedLeadRequests[0]?.messages.find((m) => m.role === 'user');
      const wireUserText = (wireUserMsg?.blocks ?? [])
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      expect(wireUserText).toContain('<referenced_peer_agents>');
      expect(wireUserText).toContain('ArchReviewer');
      expect(wireUserText).toContain(reviewer.agentId);
      expect(wireUserText).toContain('read_peer_context');
      expect(wireUserText).toContain('send_peer_message');

      // 2. message.user event carries referencedPeers snapshot
      const emittedEvents = orchestrator.store.listEventsSince(project.projectId, 0);
      const userEvent = emittedEvents.find(
        (ev) => ev.agentId === lead.agentId && ev.payload.type === 'message.user'
      );
      expect(userEvent?.payload.type).toBe('message.user');
      if (userEvent?.payload.type === 'message.user') {
        expect(userEvent.payload.referencedPeers).toEqual([
          {
            agentId: reviewer.agentId,
            displayName: 'ArchReviewer',
            engineType: 'native',
            projectId: project.projectId,
            projectName: 'PeerE2E'
          }
        ]);
      }

      // 3. BOTH read_peer_context AND send_peer_message tool.finished carry structured peerHandoff (NOT truncated at 500 chars!)
      const toolFinished = emittedEvents.filter(
        (ev) => ev.agentId === lead.agentId && ev.payload.type === 'tool.finished'
      );
      const readFinish = toolFinished.find(
        (ev) => ev.payload.type === 'tool.finished' && ev.payload.toolName === 'read_peer_context'
      );
      const sendFinish = toolFinished.find(
        (ev) => ev.payload.type === 'tool.finished' && ev.payload.toolName === 'send_peer_message'
      );
      expect(
        readFinish?.payload.type === 'tool.finished' && readFinish.payload.peerHandoff?.peerAgentId
      ).toBe(reviewer.agentId);
      expect(
        sendFinish?.payload.type === 'tool.finished' && sendFinish.payload.peerHandoff?.summary
      ).toContain('END_OF_LONG_PEER_REPLY');
      expect(
        sendFinish?.payload.type === 'tool.finished' &&
          (sendFinish.payload.peerHandoff?.summary?.length ?? 0)
      ).toBeGreaterThan(600);
    } finally {
      host.close();
      orchestrator.close();
    }

    // 4. Cold reload from SQLite: verify referencedPeers, PeerCollabCard toolSteps, AND reviewer peerOrigin survive restart!
    const reloadedStore = new OrchestratorStore(dbPath);
    const reloadedOrch = new LocalWorkspaceOrchestrator({ store: reloadedStore });
    try {
      const leadHistory = reloadedOrch.getAgentHistory(project.projectId, lead.agentId);
      const userItem = leadHistory.messages.find((m) => m.role === 'user');
      expect(userItem?.referencedPeers).toEqual([
        {
          agentId: reviewer.agentId,
          displayName: 'ArchReviewer',
          engineType: 'native',
          projectId: project.projectId,
          projectName: 'PeerE2E'
        }
      ]);
      const allToolSteps = leadHistory.messages.flatMap((m) => m.toolSteps ?? []);
      const readStep = allToolSteps.find((s) => s.toolName === 'read_peer_context');
      const sendStep = allToolSteps.find((s) => s.toolName === 'send_peer_message');
      expect(readStep?.peerHandoff?.peerAgentId).toBe(reviewer.agentId);
      expect(sendStep?.peerHandoff?.summary).toContain('END_OF_LONG_PEER_REPLY');

      const reviewerHistory = reloadedOrch.getAgentHistory(project.projectId, reviewer.agentId);
      const delegatedMsg = reviewerHistory.messages.find((m) => m.role === 'user' && m.peerOrigin);
      expect(delegatedMsg?.peerOrigin?.senderAgentId).toBe(lead.agentId);
      expect(delegatedMsg?.peerOrigin?.senderDisplayName).toBe('LeadAgent');
    } finally {
      reloadedOrch.close();
    }
  });

  it('preserves distinct per-turn runIds, metadata, referencedPeers, peerOrigin, and synthesized toolSteps across forkAgent', async () => {
    const dir = await makeTempDir('fugue-v091-fork-');
    const ws = path.join(dir, 'repo');
    await fs.mkdir(ws, { recursive: true });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const host = new AgentSessionHost({
      orchestrator,
      modelRegistry: { [TEST_MODEL.id]: TEST_MODEL }
    });
    try {
      const project = await orchestrator.registerProject('ForkProj', ws);
      const source = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'SourceThread',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });

      store.replaceAgentMessages({
        projectId: project.projectId,
        agentId: source.agentId,
        messages: [
          {
            id: 'run1_msg_user_1',
            role: 'user',
            turnIndex: 1,
            blocks: [{ type: 'text', text: 'Inspect README' }],
            referencedPeers: [
              { agentId: 'peer-1', displayName: 'PeerOne', engineType: 'acp:codex' }
            ],
            createdAt: 100
          },
          {
            id: 'run1_msg_assistant_1_call',
            role: 'assistant',
            turnIndex: 1,
            originEngineType: 'acp:codex',
            originModelId: 'gpt-5.3-codex',
            blocks: [
              { type: 'tool_call', callId: 'tc-1', toolName: 'read_file', args: { path: 'README.md' } }
            ],
            createdAt: 140
          },
          {
            id: 'run1_msg_tool_1',
            role: 'tool',
            turnIndex: 1,
            blocks: [
              {
                type: 'tool_result',
                callId: 'tc-1',
                toolName: 'read_file',
                isError: false,
                content: 'hello readme'
              }
            ],
            createdAt: 145
          },
          {
            id: 'run1_msg_assistant_1',
            role: 'assistant',
            turnIndex: 1,
            originEngineType: 'acp:codex',
            originModelId: 'gpt-5.3-codex',
            blocks: [{ type: 'text', text: 'Read README successfully.' }],
            createdAt: 150
          },
          {
            id: 'run2_msg_user_2',
            role: 'user',
            turnIndex: 2,
            blocks: [{ type: 'text', text: 'Follow up turn' }],
            peerOrigin: {
              senderAgentId: 'peer-1',
              senderDisplayName: 'PeerOne',
              senderEngineType: 'acp:codex'
            },
            createdAt: 200
          },
          {
            id: 'run2_msg_assistant_2',
            role: 'assistant',
            turnIndex: 2,
            originEngineType: 'direct',
            originModelId: 'gpt-4.1',
            blocks: [{ type: 'text', text: 'Turn 2 answer.' }],
            createdAt: 250
          }
        ]
      });

      const forked = await host.forkAgent({ agentId: source.agentId });
      const history = orchestrator.getAgentHistory(project.projectId, forked.agentId);
      expect(history.messages).toHaveLength(4);
      const turn1User = history.messages[0]!;
      const turn1Assistant = history.messages[1]!;
      const turn2User = history.messages[2]!;
      const turn2Assistant = history.messages[3]!;

      // Distinct per-turn runIds (never one shared runId across all turns!)
      expect(turn1User.runId).toBe(turn1Assistant.runId);
      expect(turn2User.runId).toBe(turn2Assistant.runId);
      expect(turn1User.runId).not.toBe(turn2User.runId);

      // Metadata + synthesized tool steps preserved without event_log entries!
      expect(turn1User.referencedPeers).toEqual([
        { agentId: 'peer-1', displayName: 'PeerOne', engineType: 'acp:codex' }
      ]);
      expect(turn1Assistant.originEngineType).toBe('acp:codex');
      expect(turn1Assistant.modelId).toBe('gpt-5.3-codex');
      expect(turn1Assistant.toolSteps).toHaveLength(1);
      expect(turn1Assistant.toolSteps?.[0]?.callId).toBe('tc-1');
      expect(turn1Assistant.toolSteps?.[0]?.toolName).toBe('read_file');
      expect(turn1Assistant.toolSteps?.[0]?.ok).toBe(true);
      expect(turn2User.peerOrigin?.senderAgentId).toBe('peer-1');
      expect(turn2Assistant.originEngineType).toBe('direct');
    } finally {
      host.close();
      orchestrator.close();
    }
  });

  it('forwards fileAttachments and image attachments to ACP/Bridge dispatches and disambiguates providerId on colliding modelIds', async () => {
    const dir = await makeTempDir('fugue-v091-bridge-provider-');
    const ws = path.join(dir, 'repo');
    await fs.mkdir(ws, { recursive: true });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const project = await orchestrator.registerProject('BridgeFiles', ws);
    const agent = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'BridgeAgent',
      engineType: 'acp:codex',
      modelId: 'acp:codex'
    });

    let capturedPrompt = '';
    let capturedAttachmentCount = 0;
    const mockBridge: SessionBridge = {
      engineType: 'acp:codex',
      isAvailable: async () => true,
      async *dispatchPrompt(params) {
        capturedPrompt = params.prompt;
        capturedAttachmentCount = params.attachments?.length ?? 0;
        yield {
          seq: 1,
          timestamp: Date.now(),
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Bridge got files.' }
        };
      }
    };

    const host = new AgentSessionHost({
      orchestrator,
      modelRegistry: { [TEST_MODEL.id]: TEST_MODEL }
    });
    host.registerBridge(mockBridge);

    try {
      await host.runAgent({
        projectId: project.projectId,
        agentId: agent.agentId,
        prompt: 'Analyze attached spec and screenshot',
        fileAttachments: [
          {
            id: 'file-1',
            fileName: 'spec.md',
            format: 'markdown',
            textContent: '# Spec\nImportant invariant ALPHA_99'
          }
        ],
        attachments: [
          {
            id: 'img-1',
            mimeType: 'image/png',
            dataBase64: 'AAAA',
            fileName: 'shot.png'
          }
        ]
      });

      expect(capturedPrompt).toContain('spec.md');
      expect(capturedPrompt).toContain('Important invariant ALPHA_99');
      expect(capturedAttachmentCount).toBe(1);

      // Verify providerId persistence & getScoped disambiguation on colliding model IDs
      const nativeAgent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'DualProvider',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const updated = orchestrator.updateAgentConfig({
        agentId: nativeAgent.agentId,
        engineType: 'native',
        modelId: 'gpt-4.1',
        providerId: 'custom-proxy'
      });
      expect(updated.providerId).toBe('custom-proxy');

      const customModel: ModelProfile = {
        ...TEST_MODEL,
        providerId: 'custom-proxy',
        baseUrl: 'https://proxy.example.com/v1',
        displayName: 'GPT-4.1 (Proxy)'
      };
      const resolved = await resolveAgentModelProfile({
        agent: updated,
        agentModelOverrides: new Map(),
        modelRegistry: new Map([[TEST_MODEL.id, TEST_MODEL]]),
        externalModelRegistry: {
          get: () => TEST_MODEL,
          getScoped: (lookup) =>
            lookup.modelId === 'gpt-4.1' && lookup.providerId === 'custom-proxy'
              ? customModel
              : undefined
        }
      });
      expect(resolved.providerId).toBe('custom-proxy');
      expect(resolved.baseUrl).toBe('https://proxy.example.com/v1');
    } finally {
      host.close();
      orchestrator.close();
    }
  });

  it('excludes tool-only assistant turns and preserves full 8,080+ char final reports across Native, MCP, and read-only bridge peer readers', async () => {
    const dir = await makeTempDir('fugue-v091-peer-long-report-');
    const ws = path.join(dir, 'repo');
    await fs.mkdir(ws, { recursive: true });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });

    try {
      const project = await orchestrator.registerProject('RealDataAudit', ws);
      const caller = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'CallerAgent',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const worker = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'DeepAuditWorker',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      const toolOnlyPeer = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'MidRunToolPeer',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });

      const userPromptText = 'Please audit the full payment architecture and produce a complete report.';
      const finalReportBody = `REPORT_START_MARKER\n${'Payment architecture finding detail. '.repeat(220)}\nREPORT_END_MARKER`;
      expect(finalReportBody.length).toBeGreaterThan(8_080);

      // Replicate real founder SQLite session: 1 user + 100 tool-only assistant + 100 tool results + 1 final 8,080+ char report
      const seededMessages: CanonicalMessage[] = [
        {
          id: 'msg-u-1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: userPromptText }],
          createdAt: 1_000
        }
      ];
      for (let i = 1; i <= 100; i += 1) {
        seededMessages.push({
          id: `msg-a-tool-${i}`,
          role: 'assistant',
          turnIndex: i,
          blocks: [
            {
              type: 'tool_call',
              callId: `tc-${i}`,
              toolName: i % 2 === 0 ? 'run_shell' : 'read_file',
              args: { step: i }
            }
          ],
          createdAt: 1_000 + i * 10
        });
        seededMessages.push({
          id: `msg-t-res-${i}`,
          role: 'tool',
          turnIndex: i,
          blocks: [
            {
              type: 'tool_result',
              callId: `tc-${i}`,
              toolName: i % 2 === 0 ? 'run_shell' : 'read_file',
              isError: false,
              content: `ok step ${i}`
            }
          ],
          createdAt: 1_000 + i * 10 + 5
        });
      }
      seededMessages.push({
        id: 'msg-a-final',
        role: 'assistant',
        turnIndex: 101,
        blocks: [{ type: 'text', text: finalReportBody }],
        createdAt: 5_000
      });

      store.replaceAgentMessages({
        projectId: project.projectId,
        agentId: worker.agentId,
        messages: seededMessages
      });
      store.replaceAgentMessages({
        projectId: project.projectId,
        agentId: toolOnlyPeer.agentId,
        messages: [
          {
            id: 'tool-only-1',
            role: 'assistant',
            turnIndex: 1,
            blocks: [{ type: 'tool_call', callId: 'tc-solo', toolName: 'run_shell', args: {} }],
            createdAt: 2_000
          }
        ]
      });

      const peerBridge: PeerToolsHostBridge = {
        getAgentMessages: (agentId) => store.listAgentMessages(agentId),
        getActivePeerDepth: () => 0,
        sendPeerMessage: async () => ({
          delivered: true,
          targetAgentId: worker.agentId,
          targetName: worker.displayName,
          status: 'completed'
        })
      };

      // Path 1: Native read_peer_context + list_peer_agents
      const nativeTools = createPeerTools(orchestrator, peerBridge, {
        projectId: project.projectId,
        agentId: caller.agentId,
        displayName: caller.displayName,
        engineType: 'native',
        workspaceRoot: ws
      });
      const listTool = nativeTools.find((t) => t.definition.name === 'list_peer_agents')!;
      const readTool = nativeTools.find((t) => t.definition.name === 'read_peer_context')!;

      const toolCtx = {
        projectId: project.projectId,
        agentId: caller.agentId,
        runId: 'run-1',
        workspaceRoot: ws,
        artifactDir: path.join(dir, 'artifacts'),
        snapshotDir: path.join(dir, 'snapshots')
      };
      const nativeListRes = await listTool.execute({}, toolCtx);
      expect(nativeListRes.ok).toBe(true);
      const nativeListParsed = JSON.parse(nativeListRes.output) as {
        agents: Array<{ agentId: string; lastMessagePreview: string }>;
      };
      const workerPreview = nativeListParsed.agents.find((a) => a.agentId === worker.agentId);
      expect(workerPreview?.lastMessagePreview).toContain('REPORT_START_MARKER');
      expect(workerPreview?.lastMessagePreview).not.toContain('[Called tools:');
      const toolOnlyPreview = nativeListParsed.agents.find((a) => a.agentId === toolOnlyPeer.agentId);
      expect(toolOnlyPreview?.lastMessagePreview).toBe('[Called tools: run_shell]');

      const nativeReadRes = await readTool.execute(
        { targetAgentId: worker.agentId, limit: 20 },
        toolCtx
      );
      expect(nativeReadRes.ok).toBe(true);
      const nativeReadParsed = JSON.parse(nativeReadRes.output) as {
        totalMessages: number;
        skippedToolOnlyTurns?: number;
        messages: Array<{ role: string; text: string }>;
      };
      expect(nativeReadParsed.totalMessages).toBe(2);
      expect(nativeReadParsed.skippedToolOnlyTurns).toBe(100);
      expect(nativeReadParsed.messages).toHaveLength(2);
      expect(nativeReadParsed.messages[0]?.role).toBe('user');
      expect(nativeReadParsed.messages[0]?.text).toBe(userPromptText);
      expect(nativeReadParsed.messages[1]?.role).toBe('assistant');
      expect(nativeReadParsed.messages[1]?.text).toBe(finalReportBody);
      expect(nativeReadParsed.messages[1]?.text).toContain('REPORT_START_MARKER');
      expect(nativeReadParsed.messages[1]?.text).toContain('REPORT_END_MARKER');
      expect(nativeReadRes.output).not.toContain('[Called tools:');

      // Path 2: MCP fugue_read_peer_context + fugue_list_peer_agents (must NOT truncate JSON at 12,000 chars!)
      const mcpDeps = {
        orchestrator,
        loadStateCard: async () => undefined,
        getAgentMessages: (agentId: string) => store.listAgentMessages(agentId),
        peer: { peerBridge }
      };
      const mcpScope = {
        projectId: project.projectId,
        agentId: caller.agentId,
        allowedClearanceTiers: ['public', 'internal', 'confidential'] as const,
        workspaceRoot: ws,
        engineType: 'acp:codex' as const,
        memoryAllowed: true,
        issuedAt: Date.now(),
        expiresAt: Date.now() + 60_000
      };
      const loadClearanceContext = async () => ({
        allowedTiers: ['public', 'internal', 'confidential'] as const,
        docClearances: new Map(),
        lineageClearances: new Map()
      });

      const mcpListRes = await executeMcpPeerTool({
        deps: mcpDeps,
        scope: mcpScope,
        toolName: MCP_PEER_LIST_TOOL_NAME,
        rawArgs: {},
        loadClearanceContext
      });
      expect(mcpListRes.isError).toBeFalsy();
      const mcpListParsed = JSON.parse(mcpListRes.text) as {
        agents: Array<{ agentId: string; lastMessagePreview: string }>;
      };
      expect(
        mcpListParsed.agents.find((a) => a.agentId === worker.agentId)?.lastMessagePreview
      ).toContain('REPORT_START_MARKER');

      const mcpReadRes = await executeMcpPeerTool({
        deps: mcpDeps,
        scope: mcpScope,
        toolName: MCP_PEER_READ_TOOL_NAME,
        rawArgs: { targetAgentId: worker.agentId, limit: 20 },
        loadClearanceContext
      });
      expect(mcpReadRes.isError).toBeFalsy();
      const mcpReadParsed = JSON.parse(mcpReadRes.text) as {
        totalMessages: number;
        skippedToolOnlyTurns?: number;
        messages: Array<{ role: string; text: string }>;
      };
      expect(mcpReadParsed.totalMessages).toBe(2);
      expect(mcpReadParsed.skippedToolOnlyTurns).toBe(100);
      expect(mcpReadParsed.messages).toHaveLength(2);
      expect(mcpReadParsed.messages[0]?.text).toBe(userPromptText);
      expect(mcpReadParsed.messages[1]?.text).toBe(finalReportBody);
      expect(mcpReadRes.text).not.toContain('[Called tools:');

      // Path 3: Read-only bridge fallback injection
      const injectedPrefix = await buildPeerContextPrefixForBridge({
        orchestrator,
        project,
        agent: caller,
        engineType: 'bridge:opencode',
        workspaceRoot: ws,
        runId: 'run-ro-1',
        prompt: 'Summarize what @DeepAuditWorker found',
        referencedPeerAgentIds: [worker.agentId],
        peerCollabCapability: 'context_only',
        getAgentMessages: (agentId) => store.listAgentMessages(agentId),
        loadStateCard: async () => undefined,
        sanitizeForTarget: async (messages, stateCard) => ({
          messages: [...messages],
          ...(stateCard ? { stateCard } : {})
        })
      });
      expect(injectedPrefix).toBeDefined();
      expect(injectedPrefix).toContain(userPromptText);
      expect(injectedPrefix).toContain('REPORT_START_MARKER');
      expect(injectedPrefix).toContain('REPORT_END_MARKER');
      expect(injectedPrefix).not.toContain('[Called tools:');

      // Edge Case A: Pure tool-only session still surfaces tool activity when zero text turns exist
      const fallbackCollected = collectReadablePeerTurns({
        messages: store.listAgentMessages(toolOnlyPeer.agentId),
        limit: 8
      });
      expect(fallbackCollected.messages).toHaveLength(1);
      expect(fallbackCollected.messages[0]?.text).toBe('[Called tools: run_shell]');
      expect(
        extractLatestPeerPreview({ messages: store.listAgentMessages(toolOnlyPeer.agentId) })
      ).toBe('[Called tools: run_shell]');

      // Edge Case B: Total response budget (24,000 chars) keeps newest final report full-length while capping total size
      const multiLongMessages: CanonicalMessage[] = Array.from({ length: 8 }, (_, idx) => ({
        id: `long-${idx}`,
        role: idx % 2 === 0 ? 'user' : 'assistant',
        turnIndex: Math.floor(idx / 2) + 1,
        blocks: [
          {
            type: 'text',
            text:
              idx === 7
                ? `FINAL_LATEST_START_${'Z'.repeat(8_060)}_FINAL_LATEST_END`
                : `TURN_${idx}_START_${'M'.repeat(5_950)}_TURN_${idx}_END`
          }
        ],
        createdAt: 100 + idx
      }));
      const budgeted = collectReadablePeerTurns({
        messages: multiLongMessages,
        limit: 8
      });
      const combinedChars = budgeted.messages.reduce((sum, m) => sum + m.text.length, 0);
      expect(combinedChars).toBeLessThanOrEqual(MAX_PEER_TOTAL_CHARS);
      expect(budgeted.messages[7]?.text).toContain('FINAL_LATEST_START_');
      expect(budgeted.messages[7]?.text).toContain('_FINAL_LATEST_END');
      expect(budgeted.messages[0]?.text).toContain('TURN_0_START_');
    } finally {
      orchestrator.close();
    }
  });

  it('wires providerId through agent.create, chat.createStandalone & forkAgent, and pre-persists steered messages before run.finished', async () => {
    const dir = await makeTempDir('fugue-v091-audit-fixes-');
    const ws = path.join(dir, 'repo');
    const generalWs = path.join(dir, 'general');
    await fs.mkdir(ws, { recursive: true });
    await fs.mkdir(generalWs, { recursive: true });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const host = new AgentSessionHost({
      orchestrator,
      modelRegistry: { [TEST_MODEL.id]: TEST_MODEL }
    });

    try {
      const project = await orchestrator.registerProject('ProviderAndSteer', ws);

      // 1. Verify RPC agent.create + chat.createStandalone + forkAgent preserve providerId end-to-end
      const rpcHandlers = new Map<string, (params: Record<string, unknown>) => Promise<unknown>>();
      registerAgentRpcMethods({
        registerMethod: (name, fn) => {
          rpcHandlers.set(name, fn as (params: Record<string, unknown>) => Promise<unknown>);
        },
        orchestrator,
        worktreeManager: undefined as never,
        sessionHost: host,
        generalWorkspaceRoot: generalWs
      });

      const createdViaRpc = (await rpcHandlers.get('agent.create')!({
        projectId: project.projectId,
        displayName: 'ProxyAgent',
        engineType: 'native',
        modelId: 'gpt-4.1',
        providerId: 'Custom-Proxy',
        isolationMode: 'shared_tree'
      })) as { agentId: string; providerId?: string };
      expect(createdViaRpc.providerId).toBe('custom-proxy');
      expect(store.getAgent(createdViaRpc.agentId)?.providerId).toBe('custom-proxy');

      const standaloneViaRpc = (await rpcHandlers.get('chat.createStandalone')!({
        displayName: 'StandaloneProxy',
        engineType: 'native',
        modelId: 'gpt-4.1',
        providerId: 'OpenRouter'
      })) as { agentId: string; providerId?: string };
      expect(standaloneViaRpc.providerId).toBe('openrouter');
      expect(store.getAgent(standaloneViaRpc.agentId)?.providerId).toBe('openrouter');

      const forked = await host.forkAgent({ agentId: createdViaRpc.agentId });
      expect(forked.providerId).toBe('custom-proxy');
      expect(store.getAgent(forked.agentId)?.providerId).toBe('custom-proxy');

      // 2. Verify mid-run steering pre-persists steered message BEFORE Run 1 emits run.finished (hasPendingSteer: true)
      const bridgeAgent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'SteerBridgeAgent',
        engineType: 'acp:codex',
        modelId: 'acp:codex'
      });

      let releaseRun1!: () => void;
      const run1Gate = new Promise<void>((resolve) => {
        releaseRun1 = resolve;
      });
      let run1Started!: () => void;
      const run1StartedPromise = new Promise<void>((resolve) => {
        run1Started = resolve;
      });
      let run2Done!: () => void;
      const run2DonePromise = new Promise<void>((resolve) => {
        run2Done = resolve;
      });

      let dispatchCount = 0;
      const mockBridge: SessionBridge = {
        engineType: 'acp:codex',
        isAvailable: async () => true,
        async *dispatchPrompt(params) {
          dispatchCount += 1;
          const callNo = dispatchCount;
          if (callNo === 1) {
            run1Started();
            yield {
              seq: 1,
              timestamp: Date.now(),
              projectId: params.projectId,
              agentId: params.agentId,
              runId: params.runId,
              payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Run 1 reply.' }
            };
            await run1Gate;
            yield {
              seq: 2,
              timestamp: Date.now(),
              projectId: params.projectId,
              agentId: params.agentId,
              runId: params.runId,
              payload: {
                type: 'run.finished',
                status: 'completed',
                totalUsage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
              }
            };
            return;
          }
          yield {
            seq: 1,
            timestamp: Date.now(),
            projectId: params.projectId,
            agentId: params.agentId,
            runId: params.runId,
            payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Run 2 steered reply.' }
          };
          yield {
            seq: 2,
            timestamp: Date.now(),
            projectId: params.projectId,
            agentId: params.agentId,
            runId: params.runId,
            payload: {
              type: 'run.finished',
              status: 'completed',
              totalUsage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
            }
          };
        }
      };
      host.registerBridge(mockBridge);

      let historyAtRun1Finish: string[] | undefined;
      let run1HasPendingSteer: boolean | undefined;
      let finishCount = 0;
      const unsub = orchestrator.onEvent((ev) => {
        if (
          ev.projectId === project.projectId &&
          ev.agentId === bridgeAgent.agentId &&
          ev.payload.type === 'run.finished'
        ) {
          finishCount += 1;
          if (finishCount === 1) {
            run1HasPendingSteer = ev.payload.hasPendingSteer;
            // Simulate Desktop calling hydrateAgentHistory() IMMEDIATELY on Run 1's run.finished!
            const snap = orchestrator.getAgentHistory(project.projectId, bridgeAgent.agentId);
            historyAtRun1Finish = snap.messages.map((m) => `${m.role}:${m.text}`);
          } else if (finishCount === 2) {
            run2Done();
          }
        }
      });

      await host.sendPrompt({
        projectId: project.projectId,
        agentId: bridgeAgent.agentId,
        prompt: 'Initial task'
      });
      await run1StartedPromise;

      // Enqueue mid-run steering message while Run 1 is active
      const steerRes = await host.sendPrompt({
        projectId: project.projectId,
        agentId: bridgeAgent.agentId,
        prompt: 'Switch to Postgres instead',
        clientMessageId: 'steer-msg-1'
      });
      expect(steerRes.queued).toBe(true);

      releaseRun1();
      await run2DonePromise;
      // Wait briefly for Run 2 finalize to settle
      await new Promise((r) => setTimeout(r, 40));
      unsub();

      // At the EXACT moment Run 1 emitted run.finished (before Run 2 started!), SQLite ALREADY had the steered prompt!
      expect(run1HasPendingSteer).toBe(true);
      expect(historyAtRun1Finish).toEqual([
        'user:Initial task',
        'assistant:Run 1 reply.',
        'user:Switch to Postgres instead'
      ]);

      // Final SQLite history has Run 1 + Run 2 cleanly with ZERO duplicate steered user bubbles!
      const finalHistory = orchestrator.getAgentHistory(project.projectId, bridgeAgent.agentId);
      expect(finalHistory.messages.map((m) => `${m.role}:${m.text}`)).toEqual([
        'user:Initial task',
        'assistant:Run 1 reply.',
        'user:Switch to Postgres instead',
        'assistant:Run 2 steered reply.'
      ]);
    } finally {
      host.close();
      orchestrator.close();
    }
  });

  it('v0.9.2 hotfix: keeps msg[0] system prompt byte-identical (KV cache intact), projects <referenced_peer_agents> into user turn wire message only, and auto-grants dragged cross-project read_peer_context while still gating unprompted reads & sends', async () => {
    const dir = await makeTempDir('fugue-v092-peer-kv-autogrant-');
    const ws = path.join(dir, 'changan');
    const generalWs = path.join(dir, 'general');
    await fs.mkdir(ws, { recursive: true });
    await fs.mkdir(generalWs, { recursive: true });
    const store = new OrchestratorStore(':memory:');
    const orchestrator = new LocalWorkspaceOrchestrator({ store });

    const project = await orchestrator.registerProject('changan', ws);
    const generalProject = await orchestrator.ensureGeneralWorkspace(generalWs);

    const changanAgent = await orchestrator.createAgent({
      projectId: project.projectId,
      displayName: 'ChanganLead',
      engineType: 'native',
      modelId: 'gpt-4.1',
      permissionMode: 'auto'
    });
    const draggedYoutubePeer = await orchestrator.createAgent({
      projectId: generalProject.projectId,
      displayName: '帮我在浏览器里打开youtobe',
      engineType: 'native',
      modelId: 'gpt-4.1'
    });
    const unpromptedStandalonePeer = await orchestrator.createAgent({
      projectId: generalProject.projectId,
      displayName: 'PrivateStandaloneChat',
      engineType: 'native',
      modelId: 'gpt-4.1'
    });

    store.replaceAgentMessages({
      projectId: generalProject.projectId,
      agentId: draggedYoutubePeer.agentId,
      messages: [
        {
          id: 'yt-u1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: '帮我在浏览器里打开YouTube' }],
          createdAt: 100
        },
        {
          id: 'yt-a1',
          role: 'assistant',
          turnIndex: 1,
          blocks: [{ type: 'text', text: '已为你打开 https://www.youtube.com 。' }],
          createdAt: 120
        }
      ]
    });
    store.replaceAgentMessages({
      projectId: generalProject.projectId,
      agentId: unpromptedStandalonePeer.agentId,
      messages: [
        {
          id: 'priv-u1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: 'Top secret note' }],
          createdAt: 100
        }
      ]
    });

    const capturedRequests: InferenceRequest[] = [];
    let turn2Step = 0;
    let currentPhase = 1;

    const providerResolver = (agent: { agentId: string }): ModelProviderAdapter => ({
      family: 'openai-compat',
      async *streamInference(req: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
        if (agent.agentId !== changanAgent.agentId) {
          yield { type: 'text_delta', delta: 'Peer ack.' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }
        capturedRequests.push(req);
        if (currentPhase === 1) {
          yield { type: 'text_delta', delta: 'Earlier ChangAn audit discussion.' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }
        if (currentPhase === 2) {
          turn2Step += 1;
          if (turn2Step === 1) {
            // Step 1: Read explicitly dragged cross-project Standalone peer (MUST auto-grant with 0 approvals!)
            yield {
              type: 'tool_call_start',
              index: 0,
              callId: 'call-read-dragged',
              toolName: 'read_peer_context'
            };
            yield {
              type: 'tool_call_args_delta',
              index: 0,
              argsDelta: JSON.stringify({ targetAgentId: draggedYoutubePeer.agentId })
            };
            yield { type: 'tool_call_end', index: 0 };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          if (turn2Step === 2) {
            // Step 2: Unprompted read of another cross-project peer (MUST prompt for approval!)
            yield {
              type: 'tool_call_start',
              index: 0,
              callId: 'call-read-unprompted',
              toolName: 'read_peer_context'
            };
            yield {
              type: 'tool_call_args_delta',
              index: 0,
              argsDelta: JSON.stringify({ targetAgentId: unpromptedStandalonePeer.agentId })
            };
            yield { type: 'tool_call_end', index: 0 };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          if (turn2Step === 3) {
            // Step 3: Cross-project send_peer_message even to dragged peer (MUST still prompt for approval!)
            yield {
              type: 'tool_call_start',
              index: 0,
              callId: 'call-send-dragged',
              toolName: 'send_peer_message'
            };
            yield {
              type: 'tool_call_args_delta',
              index: 0,
              argsDelta: JSON.stringify({
                targetAgentId: draggedYoutubePeer.agentId,
                message: 'Check status'
              })
            };
            yield { type: 'tool_call_end', index: 0 };
            yield { type: 'done', stopReason: 'tool_calls' };
            return;
          }
          yield { type: 'text_delta', delta: '那个聊天是在让你打开 YouTube。' };
          yield { type: 'done', stopReason: 'end_turn' };
          return;
        }
        yield { type: 'text_delta', delta: 'Turn 3 ok.' };
        yield { type: 'done', stopReason: 'end_turn' };
      }
    });

    const host = new AgentSessionHost({
      orchestrator,
      modelRegistry: { [TEST_MODEL.id]: TEST_MODEL },
      provider: providerResolver,
      getGeneralPreferences: () => ({
        customInstructions: '',
        defaultExpandThinking: false,
        desktopNotifications: false,
        allowPeerAgentCollaboration: true
      })
    });

    const promptedApprovals: Array<{ toolName: string; targetAgentId?: string }> = [];
    const unsub = orchestrator.onEvent((ev) => {
      if (ev.agentId === changanAgent.agentId && ev.payload.type === 'tool.approval_required') {
        const targetId =
          typeof ev.payload.args['targetAgentId'] === 'string'
            ? ev.payload.args['targetAgentId']
            : undefined;
        promptedApprovals.push({
          toolName: ev.payload.toolName,
          ...(targetId !== undefined ? { targetAgentId: targetId } : {})
        });
        // Reject unprompted read & cross-project send so run completes cleanly without modifying grants
        void host.resolveToolApproval({
          projectId: ev.projectId,
          agentId: ev.agentId,
          runId: ev.runId,
          callId: ev.payload.callId,
          approved: false,
          feedback: 'Blocked by test gate'
        });
      }
    });

    try {
      // Turn 1: baseline turn (no referenced peers)
      currentPhase = 1;
      await host.runAgent({
        projectId: project.projectId,
        agentId: changanAgent.agentId,
        prompt: '先总结一下长安审计结论'
      });

      // Turn 2: drag Standalone peer across projects into changan thread!
      currentPhase = 2;
      await host.runAgent({
        projectId: project.projectId,
        agentId: changanAgent.agentId,
        prompt: '看下这个聊天，在说啥？',
        referencedPeerAgentIds: [draggedYoutubePeer.agentId]
      });

      // Turn 3: follow-up turn without peer drag — Turn 2's wire projection must stay byte-identical!
      currentPhase = 3;
      await host.runAgent({
        projectId: project.projectId,
        agentId: changanAgent.agentId,
        prompt: '好的知道了'
      });

      const turn1Req = capturedRequests[0]!;
      const turn2Req = capturedRequests[1]!;
      const turn3Req = capturedRequests.at(-1)!;

      // 1. ZERO KV cache bust: msg[0] systemPrompt & systemSegments are BYTE-IDENTICAL across Turns 1, 2, and 3!
      expect(turn2Req.systemPrompt).toBe(turn1Req.systemPrompt);
      expect(turn3Req.systemPrompt).toBe(turn1Req.systemPrompt);
      expect(turn2Req.systemSegments).toEqual(turn1Req.systemSegments);
      expect(turn3Req.systemSegments).toEqual(turn1Req.systemSegments);
      expect(turn2Req.systemPrompt).not.toContain('<referenced_peer_agents>');
      expect(turn2Req.systemPrompt).not.toContain(draggedYoutubePeer.agentId);

      // 2. Wire user message on Turn 2 carries <referenced_peer_agents> directly above the user prose (0-token distance!)
      const turn2LastUser = turn2Req.messages.at(-1)!;
      expect(turn2LastUser.role).toBe('user');
      const turn2UserTexts = turn2LastUser.blocks
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text);
      expect(turn2UserTexts[0]).toContain('<referenced_peer_agents>');
      expect(turn2UserTexts[0]).toContain('帮我在浏览器里打开youtobe');
      expect(turn2UserTexts[0]).toContain(draggedYoutubePeer.agentId);
      expect(turn2UserTexts[0]).toContain('project: "Standalone Chats"');
      expect(turn2UserTexts[0]).toContain('NOT earlier turns in this conversation');
      expect(turn2UserTexts[1]).toBe('看下这个聊天，在说啥？');

      // 3. Turn 3 projects Turn 2 identically (KV cache remains warm on subsequent turns!)
      const turn2InTurn3 = turn3Req.messages.find((m) => m.id === turn2LastUser.id);
      expect(turn2InTurn3?.blocks).toEqual(turn2LastUser.blocks);

      // 4. Persisted CanonicalMessage & UI history keep PURE clean prose (no XML pollution!)
      const persistedCanonical = store.listAgentMessages(changanAgent.agentId);
      const persistedTurn2User = persistedCanonical.find((m) => m.id === turn2LastUser.id);
      expect(
        persistedTurn2User?.blocks.every(
          (b) => b.type !== 'text' || !b.text.includes('<referenced_peer_agents>')
        )
      ).toBe(true);
      const history = orchestrator.getAgentHistory(project.projectId, changanAgent.agentId);
      const turn2UiItem = history.messages.find((m) => m.id === turn2LastUser.id);
      expect(turn2UiItem?.text).toBe('看下这个聊天，在说啥？');
      expect(turn2UiItem?.referencedPeers?.[0]?.projectName).toBe('Standalone Chats');

      // 5. Auto-grant security boundary:
      //    - Dragged peer read_peer_context succeeded with 0 approvals!
      //    - Unprompted cross-project read_peer_context triggered approval!
      //    - Cross-project send_peer_message (even to dragged peer) STILL triggered approval!
      expect(promptedApprovals).toEqual([
        { toolName: 'read_peer_context', targetAgentId: unpromptedStandalonePeer.agentId },
        { toolName: 'send_peer_message', targetAgentId: draggedYoutubePeer.agentId }
      ]);
      const draggedReadResult = persistedCanonical
        .flatMap((m) => m.blocks)
        .find((b) => b.type === 'tool_result' && b.callId === 'call-read-dragged');
      expect(draggedReadResult?.type === 'tool_result' && draggedReadResult.isError).toBe(false);
      expect(draggedReadResult?.type === 'tool_result' && draggedReadResult.content).toContain(
        'https://www.youtube.com'
      );

      // 6. Strengthened ACP/Bridge bidirectional prefix wording
      const bridgePrefix = await buildPeerContextPrefixForBridge({
        orchestrator,
        project,
        agent: changanAgent,
        engineType: 'acp:codex',
        workspaceRoot: ws,
        runId: 'run-acp-1',
        prompt: '看下这个聊天，在说啥？',
        referencedPeerAgentIds: [draggedYoutubePeer.agentId],
        peerCollabCapability: 'bidirectional',
        getAgentMessages: (id) => store.listAgentMessages(id),
        loadStateCard: async () => undefined,
        sanitizeForTarget: async (messages) => ({ messages: [...messages] })
      });
      expect(bridgePrefix).toContain('<referenced_peer_agents>');
      expect(bridgePrefix).toContain('NOT earlier turns in this conversation');
      expect(bridgePrefix).toContain(`fugue_read_peer_context({ targetAgentId: "${draggedYoutubePeer.agentId}" })`);
    } finally {
      unsub();
      host.close();
      orchestrator.close();
    }
  });
});
