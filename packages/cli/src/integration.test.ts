import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NativeRuntimeKernel, type ApprovalRequest } from '@consumagent/core';
import type { EventEnvelope } from '@consumagent/protocol';
import {
  ApiKeyAuth,
  ModelRegistry,
  OpenAICompatAdapter,
  type FetchLike,
  type FetchRequestInit
} from '@consumagent/providers';
import { createCoreToolSet } from '@consumagent/tools';
import { FileTier0AnchorStore, JsonlTraceRecorder, REDACTED_VALUE } from '@consumagent/trace';
import { runCli } from './index.js';

const FAKE_TEST_BEARER_TOKEN = 'test-ephemeral-bearer-token-e2e-001';

function createSseResponse(dataPayloads: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const payload of dataPayloads) {
        controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    }
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8'
    }
  });
}

function buildToolCallSseFrames(params: {
  reasoning: string;
  callId: string;
  toolName: string;
  argsJson: string;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
}): string[] {
  const splitAt = Math.max(1, Math.floor(params.argsJson.length / 2));
  const firstPart = params.argsJson.slice(0, splitAt);
  const secondPart = params.argsJson.slice(splitAt);

  return [
    JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            reasoning_content: params.reasoning,
            tool_calls: [
              {
                index: 0,
                id: params.callId,
                type: 'function',
                function: {
                  name: params.toolName,
                  arguments: firstPart
                }
              }
            ]
          }
        }
      ]
    }),
    JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                function: {
                  arguments: secondPart
                }
              }
            ]
          }
        }
      ]
    }),
    JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: 'tool_calls'
        }
      ]
    }),
    JSON.stringify({
      choices: [],
      usage: {
        prompt_tokens: params.promptTokens,
        completion_tokens: params.completionTokens,
        prompt_tokens_details: {
          cached_tokens: params.cachedTokens
        },
        completion_tokens_details: {
          reasoning_tokens: 18
        }
      }
    })
  ];
}

interface CapturedRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

describe('ConsumAgent Stage 1 real end-to-end integration', () => {
  it('fixes a real workspace bug across 4 SSE turns using OpenAICompatAdapter, CoreToolSet, JsonlTraceRecorder, FileTier0AnchorStore, and NativeRuntimeKernel', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'consumagent-e2e-'));
    const workspaceRoot = path.join(tmpRoot, 'workspace');
    const traceRoot = path.join(tmpRoot, 'trace-data');

    try {
      const mathFilePath = path.join(workspaceRoot, 'math.mjs');
      const buggySource = [
        'export function add(a, b) {',
        '  return a - b;',
        '}',
        ''
      ].join('\n');

      await mkdir(workspaceRoot, { recursive: true });
      await writeFile(mathFilePath, buggySource, 'utf8');
      await writeFile(
        path.join(workspaceRoot, 'AGENTS.md'),
        '# Demo Rules\nAlways verify bug fixes by running tests.\n',
        'utf8'
      );

      const verifyCommand = `"${process.execPath}" --input-type=module -e "import { add } from './math.mjs'; const r = add(2, 3); if (r !== 5) process.exit(1); console.log('ADD_OK:' + r);"`;

      const capturedRequests: CapturedRequest[] = [];
      let turnCounter = 0;

      const fetchImpl: FetchLike = async (url: string, init?: FetchRequestInit) => {
        turnCounter += 1;
        const headers = init?.headers ?? {};
        const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
        capturedRequests.push({ url, headers, body });

        if (turnCounter === 1) {
          return createSseResponse(
            buildToolCallSseFrames({
              reasoning: 'Turn 1: Read math.mjs to diagnose the addition bug.',
              callId: 'call_e2e_read_1',
              toolName: 'read_file',
              argsJson: JSON.stringify({ path: 'math.mjs' }),
              promptTokens: 420,
              cachedTokens: 0,
              completionTokens: 44
            })
          );
        }

        if (turnCounter === 2) {
          return createSseResponse(
            buildToolCallSseFrames({
              reasoning: 'Turn 2: Replace "return a - b;" with "return a + b;" via edit_file.',
              callId: 'call_e2e_edit_2',
              toolName: 'edit_file',
              argsJson: JSON.stringify({
                path: 'math.mjs',
                target: '  return a - b;',
                replacement: '  return a + b;'
              }),
              promptTokens: 560,
              cachedTokens: 320,
              completionTokens: 52
            })
          );
        }

        if (turnCounter === 3) {
          return createSseResponse(
            buildToolCallSseFrames({
              reasoning: 'Turn 3: Verify add(2, 3) === 5 using run_shell.',
              callId: 'call_e2e_shell_3',
              toolName: 'run_shell',
              argsJson: JSON.stringify({ command: verifyCommand }),
              promptTokens: 690,
              cachedTokens: 480,
              completionTokens: 48
            })
          );
        }

        return createSseResponse([
          JSON.stringify({
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  content: 'Fixed the bug in math.mjs (changed `a - b` to `a + b`) '
                }
              }
            ]
          }),
          JSON.stringify({
            choices: [
              {
                index: 0,
                delta: {
                  content: 'and verified `add(2, 3) === 5` via Node execution.'
                }
              }
            ]
          }),
          JSON.stringify({
            choices: [
              {
                index: 0,
                delta: {},
                finish_reason: 'stop'
              }
            ]
          }),
          JSON.stringify({
            choices: [],
            usage: {
              prompt_tokens: 810,
              completion_tokens: 31,
              prompt_tokens_details: {
                cached_tokens: 610
              }
            }
          })
        ]);
      };

      const registry = new ModelRegistry();
      const model = registry.setEffectiveContextLimit('deepseek-reasoner', 65_536);
      expect(model.effectiveContextLimit).toBe(65_536);

      const auth = new ApiKeyAuth(FAKE_TEST_BEARER_TOKEN);
      const provider = new OpenAICompatAdapter({
        auth,
        baseUrl: 'https://mock-gateway.example.test/v1',
        fetchImpl
      });
      const tools = createCoreToolSet();
      const traceRecorder = new JsonlTraceRecorder({
        baseDir: path.join(traceRoot, 'traces')
      });
      const anchorStore = new FileTier0AnchorStore({
        baseDir: traceRoot
      });

      const approvalRequests: ApprovalRequest[] = [];
      const kernel = new NativeRuntimeKernel(
        {
          provider,
          tools,
          trace: traceRecorder,
          anchors: anchorStore
        },
        {
          approvalHandler: async (req) => {
            approvalRequests.push(req);
            return { approved: true };
          },
          resolveArtifactDir: (run) => path.join(traceRoot, 'artifacts', run.runId),
          resolveSnapshotDir: () => path.join(traceRoot, 'snapshots')
        }
      );

      const projectId = 'proj_e2e_math';
      const agentId = 'agent_e2e_fixer';
      const runId = 'run_e2e_001';

      const events: EventEnvelope[] = [];
      for await (const env of kernel.runTurnLoop({
        projectId,
        agentId,
        runId,
        workspaceRoot,
        model: { ...model, baseUrl: 'https://mock-gateway.example.test/v1' },
        userPrompt: 'Fix the bug in math.mjs and verify add(2, 3) returns 5.'
      })) {
        events.push(env);
      }

      // 1. All 4 turns executed and finished cleanly
      expect(capturedRequests.length).toBe(4);
      expect(capturedRequests[0]?.headers['Authorization']).toBe(
        `Bearer ${FAKE_TEST_BEARER_TOKEN}`
      );

      const terminal = events[events.length - 1]?.payload;
      expect(terminal?.type).toBe('run.finished');
      if (terminal?.type === 'run.finished') {
        expect(terminal.status).toBe('completed');
        expect(terminal.totalUsage.inputTokens).toBe(420 + 560 + 690 + 810);
        expect(terminal.totalUsage.cacheReadTokens).toBe(320 + 480 + 610);
        expect(terminal.totalUsage.outputTokens).toBe(44 + 52 + 48 + 31);
      }

      // 2. Real ask_user approval gate triggered for edit_file & run_shell (not read_file)
      expect(approvalRequests.map((r) => r.toolName)).toEqual(['edit_file', 'run_shell']);
      const approvalEvents = events.filter((e) => e.payload.type === 'tool.approval_required');
      expect(approvalEvents.length).toBe(2);

      // 3. Real math.mjs on disk was truly fixed
      const fixedContent = await readFile(mathFilePath, 'utf8');
      expect(fixedContent).toContain('return a + b;');
      expect(fixedContent).not.toContain('return a - b;');

      // 4. Real Copy-on-Write pre-edit snapshot exists and holds original buggy code
      const snapshotDir = path.join(traceRoot, 'snapshots', runId);
      const snapshotFiles = await readdir(snapshotDir);
      expect(snapshotFiles.length).toBe(1);
      const firstSnap = snapshotFiles[0];
      expect(firstSnap).toBeDefined();
      if (firstSnap) {
        const snapContent = await readFile(path.join(snapshotDir, firstSnap), 'utf8');
        expect(snapContent).toBe(buggySource);
      }

      // 5. Real run_shell verification result & DeepSeek reasoning_content round-trip flowed cleanly
      const turn2Messages = capturedRequests[1]?.body['messages'] as
        | Array<{ role?: string; reasoning_content?: string }>
        | undefined;
      const turn1AssistantSentToTurn2 = turn2Messages?.find((m) => m.role === 'assistant');
      expect(turn1AssistantSentToTurn2?.reasoning_content).toContain(
        'Read math.mjs to diagnose the addition bug'
      );

      const turn4Messages = capturedRequests[3]?.body['messages'] as
        | Array<{ role?: string; content?: string; tool_call_id?: string }>
        | undefined;
      const shellResultMsg = turn4Messages?.find(
        (m) => m.role === 'tool' && m.tool_call_id === 'call_e2e_shell_3'
      );
      expect(shellResultMsg?.content).toContain('ADD_OK:5');

      // 6. Real FileTier0AnchorStore persisted goal anchor & loaded AGENTS.md into system prompt
      const savedAnchor = await anchorStore.loadGoalAnchor(projectId, runId);
      expect(savedAnchor?.initialObjectiveVerbatim).toContain('Fix the bug in math.mjs');
      const turn1Messages = capturedRequests[0]?.body['messages'] as
        | Array<{ role?: string; content?: string }>
        | undefined;
      expect(turn1Messages?.[0]?.role).toBe('system');
      expect(turn1Messages?.[0]?.content).toContain('Always verify bug fixes');

      // 7. Real JsonlTraceRecorder persisted valid, Authorization-redacted .jsonl trace file
      const traceFilePath = traceRecorder.getTraceFilePath({ projectId, agentId, runId });
      const rawJsonl = await readFile(traceFilePath, 'utf8');
      expect(rawJsonl).not.toContain(FAKE_TEST_BEARER_TOKEN);

      const nonEmptyLines = rawJsonl
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      expect(nonEmptyLines.length).toBeGreaterThanOrEqual(events.length + 4);

      const parsedRecords = nonEmptyLines.map(
        (line) => JSON.parse(line) as Record<string, unknown>
      );
      const snapshots = parsedRecords.filter((rec) => rec['type'] === 'request_snapshot');
      expect(snapshots.length).toBe(4);
      for (const snap of snapshots) {
        const snapHeaders = snap['headers'] as Record<string, unknown> | undefined;
        expect(snapHeaders?.['Authorization']).toBe(REDACTED_VALUE);
      }
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('wires real CLI live flags (--model, --sweet-spot, --api-key-env, --trace-dir, --auto-approve) and denies mutating tools when --auto-approve is absent', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'consumagent-cli-live-'));
    const workspaceRoot = path.join(tmpRoot, 'workspace');
    const traceRoot = path.join(tmpRoot, 'traces');

    try {
      const mathFilePath = path.join(workspaceRoot, 'math.mjs');
      await mkdir(workspaceRoot, { recursive: true });
      await writeFile(mathFilePath, 'export const add = (a, b) => a - b;\n', 'utf8');

      const makeTwoTurnFetch = (): FetchLike => {
        let turn = 0;
        return async () => {
          turn += 1;
          if (turn === 1) {
            return createSseResponse(
              buildToolCallSseFrames({
                reasoning: 'Attempt to edit math.mjs.',
                callId: 'call_cli_edit_1',
                toolName: 'edit_file',
                argsJson: JSON.stringify({
                  path: 'math.mjs',
                  target: 'a - b',
                  replacement: 'a + b'
                }),
                promptTokens: 300,
                cachedTokens: 0,
                completionTokens: 35
              })
            );
          }
          return createSseResponse([
            JSON.stringify({
              choices: [
                {
                  index: 0,
                  delta: { role: 'assistant', content: 'Done.' },
                  finish_reason: 'stop'
                }
              ]
            }),
            JSON.stringify({
              choices: [],
              usage: { prompt_tokens: 380, completion_tokens: 10 }
            })
          ]);
        };
      };

      // Without --auto-approve: non-interactive CLI rejects edit_file; file remains unchanged
      const denyStdout: string[] = [];
      const denyStderr: string[] = [];
      const denyCode = await runCli(
        [
          '--workspace',
          workspaceRoot,
          '--prompt',
          'Fix math.mjs',
          '--model',
          'deepseek-chat',
          '--base-url',
          'https://mock-cli.example.test/v1',
          '--api-key-env',
          'CUSTOM_CLI_KEY',
          '--sweet-spot',
          '65536',
          '--trace-dir',
          traceRoot
        ],
        {
          stdout: (chunk) => denyStdout.push(chunk),
          stderr: (chunk) => denyStderr.push(chunk),
          env: { CUSTOM_CLI_KEY: FAKE_TEST_BEARER_TOKEN },
          fetchImpl: makeTwoTurnFetch(),
          runId: 'run_cli_deny_1'
        }
      );

      expect(denyCode).toBe(0);
      expect(denyStderr.join('')).toBe('');
      expect(denyStdout.join('')).toContain('sweetSpot=65536');
      expect(denyStdout.join('')).toContain('autoApprove=false');
      expect(await readFile(mathFilePath, 'utf8')).toContain('a - b');

      // With --auto-approve: edit_file executes and fixes math.mjs on disk
      const approveStdout: string[] = [];
      const approveStderr: string[] = [];
      const approveCode = await runCli(
        [
          '--workspace',
          workspaceRoot,
          '--prompt',
          'Fix math.mjs',
          '--model',
          'deepseek-chat',
          '--base-url',
          'https://mock-cli.example.test/v1',
          '--api-key-env',
          'CUSTOM_CLI_KEY',
          '--sweet-spot',
          '65536',
          '--trace-dir',
          traceRoot,
          '--auto-approve'
        ],
        {
          stdout: (chunk) => approveStdout.push(chunk),
          stderr: (chunk) => approveStderr.push(chunk),
          env: { CUSTOM_CLI_KEY: FAKE_TEST_BEARER_TOKEN },
          fetchImpl: makeTwoTurnFetch(),
          runId: 'run_cli_approve_2'
        }
      );

      expect(approveCode).toBe(0);
      expect(approveStderr.join('')).toBe('');
      expect(approveStdout.join('')).toContain('autoApprove=true');
      expect(await readFile(mathFilePath, 'utf8')).toContain('a + b');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
