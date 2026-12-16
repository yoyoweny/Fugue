import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createEventEnvelope,
  type AnchoredStateCard,
  type CanonicalMessage,
  type EventEnvelope
} from '@fugue/protocol';
import {
  ACP_BRIDGE_CAPABILITIES,
  ACP_PRESETS,
  AcpBridge,
  applyCrossEngineHandoffToPrompt,
  buildCrossEngineHandoffPrompt,
  createExternalBridge,
  listAcpPresetSpecs,
  resolveSandboxedAcpPath,
  type ExternalRuntimeBridge,
  type SpawnLike
} from './index.js';

interface MockAcpChildHandle {
  child: ChildProcess;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  sentFrames: Array<Record<string, unknown>>;
  sendToHost: (frame: Record<string, unknown>) => void;
  emitClose: (code: number | null, signal?: NodeJS.Signals | null) => void;
  emitError: (err: Error) => void;
}

function createMockAcpChild(
  onHostFrame?: (frame: Record<string, unknown>, handle: MockAcpChildHandle) => void,
  pid = 51515
): MockAcpChildHandle {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sentFrames: Array<Record<string, unknown>> = [];

  let closed = false;
  let stdinBuf = '';

  const mock = Object.assign(emitter, {
    pid,
    stdin,
    stdout,
    stderr,
    stdio: [stdin, stdout, stderr, null, null],
    killed: false,
    kill: () => {
      mock.killed = true;
      return true;
    }
  });

  const handle: MockAcpChildHandle = {
    child: mock as unknown as ChildProcess,
    stdin,
    stdout,
    stderr,
    sentFrames,
    sendToHost: (frame) => {
      if (!closed) {
        stdout.write(`${JSON.stringify(frame)}\n`);
      }
    },
    emitClose: (code, signal = null) => {
      if (closed) return;
      closed = true;
      stdout.end();
      stderr.end();
      emitter.emit('close', code, signal);
    },
    emitError: (err) => {
      if (closed) return;
      closed = true;
      emitter.emit('error', err);
    }
  };

  stdin.on('data', (chunk: Buffer | string) => {
    stdinBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let nl = stdinBuf.indexOf('\n');
    while (nl !== -1) {
      const line = stdinBuf.slice(0, nl).trim();
      stdinBuf = stdinBuf.slice(nl + 1);
      if (line.length > 0) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        sentFrames.push(parsed);
        onHostFrame?.(parsed, handle);
      }
      nl = stdinBuf.indexOf('\n');
    }
  });

  return handle;
}

async function collectEvents(iter: AsyncIterable<EventEnvelope>): Promise<EventEnvelope[]> {
  const out: EventEnvelope[] = [];
  for await (const env of iter) {
    out.push(env);
  }
  return out;
}

describe('Universal AcpBridge & Cross-Engine Handoff (v0.7.0)', () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function makeWorkspace(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fugue-acp-test-'));
    tmpDirs.push(dir);
    return dir;
  }

  it('exposes zero-cold-probe built-in presets and factory construction', () => {
    const presets = listAcpPresetSpecs();
    expect(presets.map((p) => p.engineType)).toEqual([
      'acp:claude-code',
      'acp:codex',
      'acp:gemini',
      'acp:dsh',
      'acp:opencode'
    ]);
    expect(ACP_PRESETS['claude-code'].command).toBe('claude');
    expect(ACP_PRESETS.dsh.args).toEqual(['--profile', 'acp']);
    expect(ACP_PRESETS.opencode.args).toEqual(['acp']);

    let spawnCalls = 0;
    const spawnSpy: SpawnLike = () => {
      spawnCalls += 1;
      return createMockAcpChild().child;
    };

    const claudeBridge = createExternalBridge('acp:claude-code', { spawnImpl: spawnSpy });
    const customBridge = createExternalBridge({
      engineType: 'acp:custom:my-bot',
      command: 'my-bot-acp',
      args: ['--stdio'],
      spawnImpl: spawnSpy
    });
    expect(claudeBridge.engineType).toBe('acp:claude-code');
    expect(claudeBridge.capabilities).toEqual(ACP_BRIDGE_CAPABILITIES);
    expect(customBridge.engineType).toBe('acp:custom:my-bot');
    // Strictly zero cold-start probing during construction
    expect(spawnCalls).toBe(0);
  });

  it('streams ACP thinking/text/tool/plan updates, forwards interactive permissions, sandboxes fs callbacks, and strips sensitive env vars', async () => {
    const workspaceRoot = await makeWorkspace();
    await fs.writeFile(path.join(workspaceRoot, 'notes.txt'), 'line1\nline2\nline3\n', 'utf8');

    const prevVaultKey = process.env.FUGUE_VAULT_KEY;
    process.env.FUGUE_VAULT_KEY = 'must-not-leak-to-acp';

    let capturedSpawnOpts: SpawnOptions | undefined;
    let permResponseReceived: Record<string, unknown> | undefined;
    let readOkResponse: Record<string, unknown> | undefined;
    let readEscapeResponse: Record<string, unknown> | undefined;
    let writeOkResponse: Record<string, unknown> | undefined;
    let promptParamsSeen: Record<string, unknown> | undefined;
    let activeHandle: MockAcpChildHandle | undefined;

    try {
      const bridge = new AcpBridge({
        engineType: 'acp:claude-code',
        killProcessGroupImpl: () => {
          activeHandle?.emitClose(0);
        },
        spawnImpl: (_cmd, _args, opts) => {
          capturedSpawnOpts = opts;
          activeHandle = createMockAcpChild((frame, h) => {
            const method = frame['method'];
            const id = frame['id'] as number | undefined;

            if (method === 'initialize' && id !== undefined) {
              h.sendToHost({
                jsonrpc: '2.0',
                id,
                result: { protocolVersion: 1, agentInfo: { name: 'mock-claude-acp' } }
              });
              return;
            }
            if (method === 'session/new' && id !== undefined) {
              h.sendToHost({
                jsonrpc: '2.0',
                id,
                result: { sessionId: 'acp_sess_001' }
              });
              return;
            }
            if (method === 'session/prompt' && id !== undefined) {
              promptParamsSeen = frame['params'] as Record<string, unknown>;
              // Emit plan, thought, tool_call, interactive permission, and fs read/write + escape test
              h.sendToHost({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'acp_sess_001',
                  update: {
                    sessionUpdate: 'plan',
                    entries: [
                      { content: 'Read notes', status: 'completed' },
                      { content: 'Write summary', status: 'in_progress' }
                    ]
                  }
                }
              });
              h.sendToHost({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'acp_sess_001',
                  update: {
                    sessionUpdate: 'agent_thought_chunk',
                    content: { type: 'text', text: 'Inspecting notes.txt first.' }
                  }
                }
              });
              h.sendToHost({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'acp_sess_001',
                  update: {
                    sessionUpdate: 'tool_call',
                    toolCallId: 'tc_1',
                    title: 'edit_file',
                    kind: 'edit',
                    status: 'in_progress',
                    rawInput: { path: 'summary.md' }
                  }
                }
              });
              // Ask host for permission (server-initiated request id 901)
              h.sendToHost({
                jsonrpc: '2.0',
                id: 901,
                method: 'session/request_permission',
                params: {
                  sessionId: 'acp_sess_001',
                  toolCall: { toolCallId: 'tc_1', title: 'edit_file', rawInput: { path: 'summary.md' } },
                  options: [
                    { optionId: 'opt_once', name: 'Allow once', kind: 'allow_once' },
                    { optionId: 'opt_always', name: 'Always allow', kind: 'allow_always' },
                    { optionId: 'opt_reject', name: 'Reject', kind: 'reject_once' }
                  ]
                }
              });
              return;
            }

            // Handle host responses to server-initiated requests (901 -> 902 -> 903 -> 904 -> finish prompt id 3)
            if (id === 901 && 'result' in frame) {
              permResponseReceived = frame;
              h.sendToHost({
                jsonrpc: '2.0',
                id: 902,
                method: 'fs/read_text_file',
                params: { sessionId: 'acp_sess_001', path: 'notes.txt', line: 2, limit: 1 }
              });
              return;
            }
            if (id === 902 && 'result' in frame) {
              readOkResponse = frame;
              // Attempt sandbox escape
              h.sendToHost({
                jsonrpc: '2.0',
                id: 903,
                method: 'fs/read_text_file',
                params: { sessionId: 'acp_sess_001', path: '../../etc/passwd' }
              });
              return;
            }
            if (id === 903 && 'error' in frame) {
              readEscapeResponse = frame;
              h.sendToHost({
                jsonrpc: '2.0',
                id: 904,
                method: 'fs/write_text_file',
                params: { sessionId: 'acp_sess_001', path: 'out/summary.md', content: '# Done\n' }
              });
              return;
            }
            if (id === 904 && 'result' in frame) {
              writeOkResponse = frame;
              h.sendToHost({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'acp_sess_001',
                  update: {
                    sessionUpdate: 'tool_call_update',
                    toolCallId: 'tc_1',
                    status: 'completed',
                    content: [{ type: 'diff', path: 'out/summary.md', oldText: '', newText: '# Done' }]
                  }
                }
              });
              h.sendToHost({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'acp_sess_001',
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: 'Summary written.' }
                  }
                }
              });
              h.sendToHost({
                jsonrpc: '2.0',
                id: 3,
                result: {
                  stopReason: 'end_turn',
                  usage: { inputTokens: 120, outputTokens: 45 }
                }
              });
            }
          });
          return activeHandle.child;
        }
      });

      const handoff = buildCrossEngineHandoffPrompt(
        [
          {
            id: 'm1',
            role: 'user',
            turnIndex: 1,
            createdAt: 1,
            blocks: [{ type: 'text', text: 'Previous DeepSeek turn' }]
          }
        ],
        'acp:claude-code',
        { fromEngine: 'native' }
      );

      const events = await collectEvents(
        bridge.dispatchPrompt({
          projectId: 'proj_acp',
          agentId: 'agent_acp',
          runId: 'run_acp_1',
          workspaceRoot,
          prompt: 'Write summary.md',
          contextHandoff: handoff,
          approvalHandler: async () => ({ approved: true, rememberForSession: true })
        })
      );

      // Verify secret env stripping
      expect(capturedSpawnOpts?.env?.FUGUE_VAULT_KEY).toBeUndefined();

      // Verify context handoff prepended into session/prompt
      const promptBlocks = (promptParamsSeen?.prompt as Array<{ text?: string }>) ?? [];
      expect(promptBlocks[0]?.text).toContain('Cross-Engine Context Handoff: native -> acp:claude-code');
      expect(promptBlocks[0]?.text).toContain('Write summary.md');

      // Verify interactive permission selected allow_always
      expect(permResponseReceived?.result).toEqual({
        outcome: { outcome: 'selected', optionId: 'opt_always' }
      });

      // Verify sandboxed fs/read_text_file, escape rejection, and fs/write_text_file
      expect(readOkResponse?.result).toEqual({ content: 'line2' });
      expect((readEscapeResponse?.error as { code?: number; message?: string })?.code).toBe(-32602);
      expect((readEscapeResponse?.error as { message?: string })?.message).toContain('SANDBOX_VIOLATION');
      expect(writeOkResponse?.result).toEqual({});
      expect(await fs.readFile(path.join(workspaceRoot, 'out/summary.md'), 'utf8')).toBe('# Done\n');

      // Verify unified EventEnvelope stream
      const types = events.map((e) => e.payload.type);
      expect(types).toContain('run.started');
      expect(types).toContain('plan.updated');
      expect(types).toContain('tool.started');
      expect(types).toContain('tool.approval_required');
      expect(types).toContain('tool.approval_resolved');
      expect(types).toContain('tool.finished');
      expect(types).toContain('turn.llm_response');
      const finished = events.at(-1)?.payload;
      expect(finished?.type).toBe('run.finished');
      if (finished?.type === 'run.finished') {
        expect(finished.status).toBe('completed');
        expect(finished.totalUsage.inputTokens).toBe(120);
        expect(finished.totalUsage.outputTokens).toBe(45);
      }
    } finally {
      if (prevVaultKey === undefined) {
        delete process.env.FUGUE_VAULT_KEY;
      } else {
        process.env.FUGUE_VAULT_KEY = prevVaultKey;
      }
    }
  });

  it('falls back from primary launcher ENOENT to secondary launcher and delegates acp:codex to CodexBridge when --acp is unsupported', async () => {
    const workspaceRoot = await makeWorkspace();

    // 1. acp:claude-code falls back from `claude --acp` ENOENT -> `npx -y @zed-industries/claude-code-acp`
    const spawnedCommands: string[] = [];
    let claudeHandle: MockAcpChildHandle | undefined;
    const claudeBridge = new AcpBridge({
      engineType: 'acp:claude-code',
      killProcessGroupImpl: () => claudeHandle?.emitClose(0),
      spawnImpl: (cmd, args) => {
        spawnedCommands.push(`${cmd} ${args.join(' ')}`);
        if (cmd === 'claude') {
          const failHandle = createMockAcpChild();
          queueMicrotask(() => {
            const err = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
            failHandle.emitError(err);
          });
          return failHandle.child;
        }
        claudeHandle = createMockAcpChild((frame, h) => {
          const id = frame['id'] as number | undefined;
          if (frame['method'] === 'initialize' && id !== undefined) {
            h.sendToHost({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } });
          } else if (frame['method'] === 'session/new' && id !== undefined) {
            h.sendToHost({ jsonrpc: '2.0', id, result: { sessionId: 'npx_s1' } });
          } else if (frame['method'] === 'session/prompt' && id !== undefined) {
            h.sendToHost({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'npx_s1',
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'via npx fallback' }
                }
              }
            });
            h.sendToHost({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
          }
        });
        return claudeHandle.child;
      }
    });

    const claudeEvents = await collectEvents(
      claudeBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r_fb_1',
        workspaceRoot,
        prompt: 'Hi'
      })
    );
    expect(spawnedCommands).toEqual([
      'claude --acp',
      'npx -y @zed-industries/claude-code-acp'
    ]);
    expect(claudeEvents.at(-1)?.payload.type).toBe('run.finished');

    // 2. acp:codex rejects `--acp` -> seamlessly delegates to CodexBridge with zero duplicate run.started!
    let codexFallbackCalled = 0;
    const mockCodexFallback: ExternalRuntimeBridge = {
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
      async *dispatchPrompt(params) {
        codexFallbackCalled += 1;
        yield createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: (params.initialSeq ?? 0) + 1,
          payload: { type: 'run.started', modelId: 'codex-exec-fallback', workspaceRoot: params.workspaceRoot }
        });
        yield createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: (params.initialSeq ?? 0) + 2,
          payload: { type: 'message.delta', turn: 1, channel: 'text', delta: 'Codex JSONL fallback ok' }
        });
        yield createEventEnvelope({
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId,
          seq: (params.initialSeq ?? 0) + 3,
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }
          }
        });
      }
    };

    const codexAcpBridge = new AcpBridge({
      engineType: 'acp:codex',
      command: 'codex',
      codexFallbackBridge: mockCodexFallback,
      killProcessGroupImpl: () => undefined,
      spawnImpl: () => {
        const h = createMockAcpChild();
        queueMicrotask(() => {
          h.stderr.write("error: unexpected argument '--acp' found\n");
          h.emitClose(2);
        });
        return h.child;
      }
    });

    const codexEvents = await collectEvents(
      codexAcpBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a2',
        runId: 'r_codex_fb',
        workspaceRoot,
        prompt: 'Fix lint'
      })
    );
    expect(codexFallbackCalled).toBe(1);
    expect(codexEvents.filter((e) => e.payload.type === 'run.started')).toHaveLength(1);
    expect(codexEvents.at(-1)?.payload.type).toBe('run.finished');
  });

  it('sends session/cancel on abort and classifies quota exhaustion for automatic fallback', async () => {
    const workspaceRoot = await makeWorkspace();
    let killedPid: number | undefined;
    let cancelReceived = false;
    let abortHandle: MockAcpChildHandle | undefined;
    const ac = new AbortController();

    const abortBridge = new AcpBridge({
      engineType: 'acp:gemini',
      killProcessGroupImpl: (pid) => {
        killedPid = pid;
        abortHandle?.emitClose(null, 'SIGTERM');
      },
      spawnImpl: () => {
        abortHandle = createMockAcpChild((frame, h) => {
          const id = frame['id'] as number | undefined;
          if (frame['method'] === 'initialize' && id !== undefined) {
            h.sendToHost({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } });
          } else if (frame['method'] === 'session/new' && id !== undefined) {
            h.sendToHost({ jsonrpc: '2.0', id, result: { sessionId: 'gem_abort_1' } });
          } else if (frame['method'] === 'session/prompt') {
            queueMicrotask(() => ac.abort());
          } else if (frame['method'] === 'session/cancel') {
            cancelReceived = true;
          }
        }, 77889);
        return abortHandle.child;
      }
    });

    const abortEvents = await collectEvents(
      abortBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a3',
        runId: 'r_abort',
        workspaceRoot,
        prompt: 'Long running task',
        signal: ac.signal
      })
    );
    expect(cancelReceived).toBe(true);
    expect(killedPid).toBe(77889);
    const abortTerminal = abortEvents.at(-1)?.payload;
    expect(abortTerminal?.type).toBe('run.finished');
    if (abortTerminal?.type === 'run.finished') {
      expect(abortTerminal.status).toBe('aborted');
    }

    // Quota exhaustion tagging + fast-fail until resetQuotaStatus()
    let quotaHandle: MockAcpChildHandle | undefined;
    const quotaBridge = new AcpBridge({
      engineType: 'acp:dsh',
      killProcessGroupImpl: () => quotaHandle?.emitClose(0),
      spawnImpl: () => {
        quotaHandle = createMockAcpChild((frame, h) => {
          const id = frame['id'] as number | undefined;
          if (frame['method'] === 'initialize' && id !== undefined) {
            h.sendToHost({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } });
          } else if (frame['method'] === 'session/new' && id !== undefined) {
            h.sendToHost({ jsonrpc: '2.0', id, result: { sessionId: 'dsh_q1' } });
          } else if (frame['method'] === 'session/prompt' && id !== undefined) {
            h.sendToHost({
              jsonrpc: '2.0',
              id,
              error: { code: -32000, message: 'Weekly usage limit reached; try again in 4 hours.' }
            });
          }
        });
        return quotaHandle.child;
      }
    });

    const quotaEvents = await collectEvents(
      quotaBridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a4',
        runId: 'r_quota',
        workspaceRoot,
        prompt: 'Audit repo'
      })
    );
    expect(quotaBridge.isQuotaExhausted()).toBe(true);
    const quotaTerminal = quotaEvents.at(-1)?.payload;
    expect(quotaTerminal?.type).toBe('run.finished');
    if (quotaTerminal?.type === 'run.finished') {
      expect(quotaTerminal.status).toBe('failed');
      expect(quotaTerminal.error).toContain('[BRIDGE_FALLBACK:quota_exhausted]');
    }
    quotaBridge.resetQuotaStatus();
    expect(quotaBridge.isQuotaExhausted()).toBe(false);
  });

  it('buildCrossEngineHandoffPrompt formats AnchoredStateCard + recent turns cleanly and resolveSandboxedAcpPath blocks escapes', async () => {
    const workspaceRoot = await makeWorkspace();
    const stateCard: AnchoredStateCard = {
      compactionGeneration: 2,
      slot1_goalAndHardConstraintsRef: ['Ship Universal ACP cleanly'],
      slot2_architecturalConsensus: ['Use newline-delimited JSON-RPC 2.0 over stdio'],
      slot3_modifiedFilesLedger: [
        { path: 'packages/bridges/src/acp-bridge.ts', symbolsChanged: ['AcpBridge'], changeSummary: 'Added ACP host' }
      ],
      slot4_ruledOutHypothesesAndFixes: [],
      slot5_keyUserDirectivesVerbatim: [],
      slot6_currentActiveFocus: 'Verify Windows & macOS paths',
      slot7_pendingNextSteps: ['Wire orchestrator ACP RPCs']
    };
    const history: CanonicalMessage[] = [
      {
        id: 'u1',
        role: 'user',
        turnIndex: 1,
        createdAt: 1,
        blocks: [{ type: 'text', text: 'Implement AcpBridge' }]
      },
      {
        id: 'a1',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 2,
        blocks: [
          { type: 'thinking', thinking: 'Internal chain omitted from handoff' },
          { type: 'text', text: 'Implemented AcpBridge with presets.' }
        ]
      }
    ];

    const handoff = buildCrossEngineHandoffPrompt(history, 'acp:gemini', {
      fromEngine: 'acp:claude-code',
      stateCard
    });
    expect(handoff.recentTurnCount).toBe(2);
    expect(handoff.summaryMarkdown).toContain('acp:claude-code -> acp:gemini');
    expect(handoff.summaryMarkdown).toContain('Ship Universal ACP cleanly');
    expect(handoff.summaryMarkdown).toContain('packages/bridges/src/acp-bridge.ts');
    expect(handoff.summaryMarkdown).not.toContain('Internal chain omitted from handoff');
    expect(applyCrossEngineHandoffToPrompt('Now run tests', handoff)).toContain('Now run tests');

    const emptyHandoff = buildCrossEngineHandoffPrompt([], 'native');
    expect(emptyHandoff.summaryMarkdown).toBe('');
    expect(applyCrossEngineHandoffToPrompt('Hello', emptyHandoff)).toBe('Hello');

    const insidePath = await resolveSandboxedAcpPath(workspaceRoot, 'nested/file.txt');
    expect(insidePath.startsWith(await fs.realpath(workspaceRoot))).toBe(true);
    await expect(resolveSandboxedAcpPath(workspaceRoot, '../escape.txt')).rejects.toThrow(
      'SANDBOX_VIOLATION'
    );
  });
});
