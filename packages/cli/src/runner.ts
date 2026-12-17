import { randomUUID } from 'node:crypto';
import {
  NativeRuntimeKernel,
  type AgentRunInput,
  type AgentRuntime,
  type RuntimeKernelDependencies,
  type RuntimeKernelOptions
} from '@fugue/core';
import { computeTriggerThreshold, type EventEnvelope } from '@fugue/protocol';
import { getCliBanner, getCliUsage, parseCliArgs } from './arg-parser.js';
import { formatEventLine } from './event-renderer.js';
import { createLiveRuntime } from './live-runtime.js';
import { createMockRuntimeDependencies } from './mock-demo.js';
import type { CliArgs, CliIo, RunCliOptions } from './types.js';

/**
 * Factory for wiring real Layer 3 dependencies (`providers`, `tools`, `trace`, `anchors`)
 * into a headless `NativeRuntimeKernel`.
 */
export function createHeadlessRuntime(
  deps: RuntimeKernelDependencies,
  options?: RuntimeKernelOptions
): NativeRuntimeKernel {
  return new NativeRuntimeKernel(deps, options);
}

/**
 * Executes an AgentRuntime loop and renders both live streaming deltas and structured event lines.
 */
export async function runHeadlessSession(params: {
  runtime: AgentRuntime;
  input: AgentRunInput;
  io?: Partial<CliIo>;
}): Promise<EventEnvelope[]> {
  const stdout = params.io?.stdout ?? ((text: string) => process.stdout.write(text));
  const events: EventEnvelope[] = [];
  let activeStreamChannel: 'text' | 'thinking' | undefined;

  const flushStreamLine = (): void => {
    if (activeStreamChannel !== undefined) {
      stdout('\n');
      activeStreamChannel = undefined;
    }
  };

  for await (const envelope of params.runtime.runTurnLoop(params.input)) {
    events.push(envelope);

    if (envelope.payload.type === 'message.delta') {
      if (activeStreamChannel !== envelope.payload.channel) {
        flushStreamLine();
        const tag = envelope.payload.channel === 'thinking' ? '[thinking] ' : '[assistant] ';
        stdout(tag);
        activeStreamChannel = envelope.payload.channel;
      }
      stdout(envelope.payload.delta);
      continue;
    }

    flushStreamLine();
    stdout(`${formatEventLine(envelope)}\n`);
  }

  flushStreamLine();
  return events;
}

export async function runCli(
  argv: readonly string[],
  options?: RunCliOptions
): Promise<number> {
  const stdout = options?.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = options?.stderr ?? ((text: string) => process.stderr.write(text));

  let parsed: CliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    stderr(`Error: ${message}\n\n${getCliUsage()}\n`);
    return 2;
  }

  if (parsed.help) {
    stdout(`${getCliUsage()}\n`);
    return 0;
  }

  if (parsed.mock) {
    stdout(`${getCliBanner()}\n`);
    const prompt =
      parsed.prompt && parsed.prompt.trim().length > 0
        ? parsed.prompt
        : 'Inspect workspace packages and summarize architecture status.';
    const mockBundle = createMockRuntimeDependencies({
      workspaceRoot: parsed.workspace,
      ...(parsed.modelId !== undefined ? { modelId: parsed.modelId } : {})
    });

    const runtime = createHeadlessRuntime(mockBundle.deps, {
      approvalHandler:
        options?.approvalHandler ??
        (async (req) => {
          stdout(`[mock-approval] Auto-approving ${req.toolName} (${req.callId})\n`);
          return { approved: true };
        })
    });

    const events = await runHeadlessSession({
      runtime,
      input: {
        projectId: options?.projectId ?? 'proj_cli_mock',
        agentId: options?.agentId ?? 'agent_cli_mock',
        runId: options?.runId ?? 'run_cli_mock_001',
        workspaceRoot: parsed.workspace,
        model: mockBundle.model,
        userPrompt: prompt,
        ...(parsed.compactFocus !== undefined ? { compactFocus: parsed.compactFocus } : {})
      },
      io: { stdout, stderr }
    });

    const lastEvent = events[events.length - 1];
    if (lastEvent?.payload.type === 'run.finished' && lastEvent.payload.status === 'failed') {
      return 1;
    }
    return 0;
  }

  if (!parsed.prompt || parsed.prompt.trim().length === 0) {
    stdout(`${getCliUsage()}\n`);
    return 0;
  }

  try {
    const liveBundle = createLiveRuntime({
      workspaceRoot: parsed.workspace,
      ...(parsed.modelId !== undefined ? { modelId: parsed.modelId } : {}),
      ...(parsed.baseUrl !== undefined ? { baseUrl: parsed.baseUrl } : {}),
      ...(parsed.apiKeyEnv !== undefined ? { apiKeyEnv: parsed.apiKeyEnv } : {}),
      ...(parsed.sweetSpot !== undefined ? { sweetSpotTokens: parsed.sweetSpot } : {}),
      ...(parsed.traceDir !== undefined ? { traceDir: parsed.traceDir } : {}),
      autoApprove: parsed.autoApprove,
      ...(options?.approvalHandler !== undefined
        ? { approvalHandler: options.approvalHandler }
        : {}),
      ...(options?.verificationHooks !== undefined
        ? { verificationHooks: options.verificationHooks }
        : {}),
      ...(options?.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
      ...(options?.env !== undefined ? { env: options.env } : {})
    });

    const projectId = options?.projectId ?? 'proj_cli';
    const agentId = options?.agentId ?? 'agent_cli';
    const runId = options?.runId ?? `run_${randomUUID().slice(0, 8)}`;

    stdout(`${getCliBanner()}\n`);
    const triggerThreshold = computeTriggerThreshold(liveBundle.model);
    stdout(
      `[config] model=${liveBundle.model.id} sweetSpot=${liveBundle.model.effectiveContextLimit} trigger=${triggerThreshold} autoApprove=${parsed.autoApprove}${parsed.compactFocus !== undefined ? ` compactFocus=${JSON.stringify(parsed.compactFocus)}` : ''}\n`
    );

    const events = await runHeadlessSession({
      runtime: liveBundle.runtime,
      input: {
        projectId,
        agentId,
        runId,
        workspaceRoot: parsed.workspace,
        model: liveBundle.model,
        userPrompt: parsed.prompt,
        ...(parsed.compactFocus !== undefined ? { compactFocus: parsed.compactFocus } : {})
      },
      io: { stdout, stderr }
    });

    await liveBundle.traceRecorder.flush();

    const traceFilePath = liveBundle.traceRecorder.getTraceFilePath({
      projectId,
      agentId,
      runId
    });
    stdout(`[trace] ${traceFilePath}\n`);

    const lastEvent = events[events.length - 1];
    if (lastEvent?.payload.type === 'run.finished' && lastEvent.payload.status !== 'completed') {
      return 1;
    }
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    stderr(`Error: ${message}\n`);
    return 1;
  }
}
