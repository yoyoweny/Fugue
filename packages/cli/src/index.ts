#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  NativeRuntimeKernel,
  type AgentRunInput,
  type AgentRuntime,
  type ApprovalHandler,
  type RuntimeKernelDependencies,
  type RuntimeKernelOptions
} from '@fugue/core';
import {
  computeTriggerThreshold,
  type EventEnvelope,
  type PostToolVerificationHook,
  type SystemPromptSegment
} from '@fugue/protocol';
import type { FetchLike } from '@fugue/providers';
import { createLiveRuntime } from './live-runtime.js';
import { createMockRuntimeDependencies } from './mock-demo.js';

export {
  createMockRuntimeDependencies,
  DEFAULT_MOCK_MODEL,
  type MockRuntimeBundle
} from './mock-demo.js';

export {
  createLiveRuntime,
  createProviderAdapterForModel,
  DEFAULT_LIVE_MODEL_ID,
  getCandidateApiKeyEnvVars,
  resolveApiKeyFromEnv,
  type LiveRuntimeBundle,
  type LiveRuntimeConfig
} from './live-runtime.js';

export interface CliArgs {
  workspace: string;
  prompt?: string;
  mock: boolean;
  modelId?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  sweetSpot?: number;
  traceDir?: string;
  compactFocus?: string;
  autoApprove: boolean;
  help: boolean;
}

export interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

export interface RunCliOptions extends Partial<CliIo> {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: FetchLike;
  approvalHandler?: ApprovalHandler;
  verificationHooks?: PostToolVerificationHook[];
  projectId?: string;
  agentId?: string;
  runId?: string;
}

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export function getCliBanner(): string {
  const sampleThreshold = computeTriggerThreshold({
    maxContextWindow: 1_000_000,
    effectiveContextLimit: 512_000,
    maxOutputTokens: 16_384
  });
  return `Fugue CLI v0.1.0 (default 512K sweet-spot trigger: ${sampleThreshold} tokens)`;
}

export function getCliUsage(): string {
  return [
    getCliBanner(),
    '',
    'Usage:',
    '  fugue --mock [--workspace <dir>] [--prompt <text>] [--model <id>]',
    '  fugue --workspace <dir> --prompt <text> [--model <id>] [--base-url <url>] [--api-key-env <VAR>] [--sweet-spot <tokens>] [--trace-dir <dir>] [--auto-approve]',
    '',
    'Options:',
    '  -w, --workspace <dir>       Target workspace directory (defaults to current working directory)',
    '  -p, --prompt <text>         User prompt to execute in the agent runtime loop',
    '      --model <id>            Model ID from ModelRegistry (default: gpt-4.1)',
    '      --base-url <url>        Optional OpenAI-compatible API base URL override',
    '      --api-key-env <VAR>     Environment variable name holding the API key (auto-detected by vendor if omitted)',
    '      --sweet-spot <tokens>   Effective context sweet-spot limit (calls registry.setEffectiveContextLimit)',
    '      --trace-dir <dir>       Directory for JSONL traces, Tier-0 anchors, artifacts, and snapshots',
    '      --compact-focus <text>  Focus directive forwarded to Tier-2 incremental state-card compaction',
    '      --auto-approve          Automatically approve ask_user tools in non-interactive mode',
    '      --mock                  Run offline end-to-end multi-step mock tool streaming demo',
    '  -h, --help                  Show this help message'
  ].join('\n');
}

function parsePositiveIntegerOption(rawValue: string, optionName: string): number {
  if (!/^\d+$/.test(rawValue.trim())) {
    throw new CliUsageError(`Option ${optionName} requires a positive integer, got "${rawValue}".`);
  }
  const parsed = Number.parseInt(rawValue.trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CliUsageError(`Option ${optionName} requires a positive integer, got "${rawValue}".`);
  }
  return parsed;
}

export function parseCliArgs(argv: readonly string[], cwd: string = process.cwd()): CliArgs {
  let workspace = cwd;
  let prompt: string | undefined;
  let mock = false;
  let modelId: string | undefined;
  let baseUrl: string | undefined;
  let apiKeyEnv: string | undefined;
  let sweetSpot: number | undefined;
  let traceDir: string | undefined;
  let compactFocus: string | undefined;
  let autoApprove = false;
  let help = false;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === '--') {
      for (let j = i + 1; j < argv.length; j += 1) {
        const rest = argv[j];
        if (rest !== undefined) {
          positional.push(rest);
        }
      }
      break;
    }

    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }

    if (arg === '--mock') {
      mock = true;
      continue;
    }

    if (arg === '--auto-approve') {
      autoApprove = true;
      continue;
    }

    if (arg === '-w' || arg === '--workspace') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliUsageError(`Option ${arg} requires a workspace path value.`);
      }
      workspace = path.resolve(cwd, value);
      i += 1;
      continue;
    }
    if (arg.startsWith('--workspace=')) {
      const value = arg.slice('--workspace='.length);
      if (value.length === 0) {
        throw new CliUsageError('Option --workspace= requires a non-empty workspace path.');
      }
      workspace = path.resolve(cwd, value);
      continue;
    }

    if (arg === '-p' || arg === '--prompt') {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new CliUsageError(`Option ${arg} requires a prompt string.`);
      }
      prompt = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('--prompt=')) {
      prompt = arg.slice('--prompt='.length);
      continue;
    }

    if (arg === '--model') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliUsageError('Option --model requires a model identifier.');
      }
      modelId = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('--model=')) {
      const value = arg.slice('--model='.length);
      if (value.length === 0) {
        throw new CliUsageError('Option --model= requires a non-empty model identifier.');
      }
      modelId = value;
      continue;
    }

    if (arg === '--base-url') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliUsageError('Option --base-url requires a URL value.');
      }
      baseUrl = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('--base-url=')) {
      const value = arg.slice('--base-url='.length);
      if (value.length === 0) {
        throw new CliUsageError('Option --base-url= requires a non-empty URL.');
      }
      baseUrl = value;
      continue;
    }

    if (arg === '--api-key-env') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliUsageError('Option --api-key-env requires an environment variable name.');
      }
      apiKeyEnv = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('--api-key-env=')) {
      const value = arg.slice('--api-key-env='.length);
      if (value.length === 0) {
        throw new CliUsageError('Option --api-key-env= requires a non-empty variable name.');
      }
      apiKeyEnv = value;
      continue;
    }

    if (arg === '--sweet-spot') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliUsageError('Option --sweet-spot requires a positive integer token limit.');
      }
      sweetSpot = parsePositiveIntegerOption(value, '--sweet-spot');
      i += 1;
      continue;
    }
    if (arg.startsWith('--sweet-spot=')) {
      const value = arg.slice('--sweet-spot='.length);
      sweetSpot = parsePositiveIntegerOption(value, '--sweet-spot=');
      continue;
    }

    if (arg === '--trace-dir') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new CliUsageError('Option --trace-dir requires a directory path.');
      }
      traceDir = path.resolve(cwd, value);
      i += 1;
      continue;
    }
    if (arg.startsWith('--trace-dir=')) {
      const value = arg.slice('--trace-dir='.length);
      if (value.length === 0) {
        throw new CliUsageError('Option --trace-dir= requires a non-empty directory path.');
      }
      traceDir = path.resolve(cwd, value);
      continue;
    }

    if (arg === '--compact-focus') {
      const value = argv[i + 1];
      if (value === undefined || value.trim().length === 0) {
        throw new CliUsageError('Option --compact-focus requires a focus directive string.');
      }
      compactFocus = value.trim();
      i += 1;
      continue;
    }
    if (arg.startsWith('--compact-focus=')) {
      const value = arg.slice('--compact-focus='.length).trim();
      if (value.length === 0) {
        throw new CliUsageError('Option --compact-focus= requires a non-empty focus directive.');
      }
      compactFocus = value;
      continue;
    }

    if (arg.startsWith('-')) {
      throw new CliUsageError(`Unknown option: ${arg}`);
    }

    positional.push(arg);
  }

  if (prompt === undefined && positional.length > 0) {
    prompt = positional.join(' ');
  }

  return {
    workspace,
    ...(prompt !== undefined ? { prompt } : {}),
    mock,
    ...(modelId !== undefined ? { modelId } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}),
    ...(sweetSpot !== undefined ? { sweetSpot } : {}),
    ...(traceDir !== undefined ? { traceDir } : {}),
    ...(compactFocus !== undefined ? { compactFocus } : {}),
    autoApprove,
    help
  };
}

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
 * Formats byte-aligned `SystemPromptSegment[]` into a concise single-line cacheability summary.
 */
export function formatSystemSegmentsSummary(segments: readonly SystemPromptSegment[]): string {
  if (segments.length === 0) {
    return 'systemSegments=[]';
  }
  const parts = segments.map(
    (seg) => `${seg.id}(${seg.cacheable ? 'cacheable' : 'volatile'},${seg.content.length}c)`
  );
  return `systemSegments=[${parts.join(', ')}]`;
}

/**
 * Formats an EventEnvelope into a single transparent diagnostic line for CLI streaming output.
 */
export function formatEventLine(envelope: EventEnvelope): string {
  const prefix = `[seq=${envelope.seq}]`;
  const payload = envelope.payload;

  switch (payload.type) {
    case 'run.started':
      return `${prefix} run.started model=${payload.modelId} workspace=${payload.workspaceRoot}`;
    case 'message.user':
      return `${prefix} message.user turn=${payload.turn} id=${payload.messageId}${payload.source ? ` source=${payload.source}` : ''}${payload.attachments && payload.attachments.length > 0 ? ` attachments=${payload.attachments.length}` : ''} text=${JSON.stringify(payload.text)}`;
    case 'turn.llm_request':
      return `${prefix} turn.llm_request turn=${payload.turn} estInputTokens=${payload.estimatedInputTokens} alpha=${payload.calibrationFactor.toFixed(3)} cacheSegments=${payload.cacheBreakpoints.length} cacheBreakpoints=[${payload.cacheBreakpoints.join(',')}]`;
    case 'message.delta':
      return `${prefix} message.delta turn=${payload.turn} channel=${payload.channel} delta=${JSON.stringify(payload.delta)}`;
    case 'turn.llm_response':
      return `${prefix} turn.llm_response turn=${payload.turn} stop=${payload.stopReason} tokens(in=${payload.usage.inputTokens}, cacheRead=${payload.usage.cacheReadTokens}, cacheWrite=${payload.usage.cacheWriteTokens}, out=${payload.usage.outputTokens}${payload.usage.reasoningTokens !== undefined ? `, reasoning=${payload.usage.reasoningTokens}` : ''}) ttft=${payload.ttftMs}ms latency=${payload.totalLatencyMs}ms`;
    case 'tool.approval_required':
      return `${prefix} tool.approval_required callId=${payload.callId} tool=${payload.toolName} args=${JSON.stringify(payload.args)}`;
    case 'tool.approval_resolved':
      return `${prefix} tool.approval_resolved callId=${payload.callId} tool=${payload.toolName} approved=${payload.approved}${payload.feedback ? ` feedback=${JSON.stringify(payload.feedback)}` : ''}`;
    case 'tool.started':
      return `${prefix} tool.started callId=${payload.callId} tool=${payload.toolName} args=${JSON.stringify(payload.args)}`;
    case 'tool.finished':
      return `${prefix} tool.finished callId=${payload.callId} tool=${payload.toolName} ok=${payload.ok} duration=${payload.durationMs}ms preview=${JSON.stringify(payload.outputPreview)}`;
    case 'context.archived':
      return `${prefix} context.archived calls=${payload.archivedCallIds.length} reclaimedChars=${payload.reclaimedChars}`;
    case 'context.compacted': {
      const savedTokens = Math.max(0, payload.beforeTokens - payload.afterTokens);
      const reductionPct =
        payload.beforeTokens > 0
          ? Math.round((savedTokens / payload.beforeTokens) * 100)
          : 0;
      return `${prefix} context.compacted gen=${payload.stateCard.compactionGeneration} tokens=${payload.beforeTokens}->${payload.afterTokens} (saved=${savedTokens}, -${reductionPct}%) ledgerFiles=${payload.stateCard.slot3_modifiedFilesLedger.length} ruledOut=${payload.stateCard.slot4_ruledOutHypothesesAndFixes.length}`;
    }
    case 'context.healed':
      return `${prefix} context.healed turn=${payload.turn} detail=${payload.recoveryDetail}`;
    case 'run.paused':
      return `${prefix} run.paused reason=${payload.reason} detail=${payload.detail}`;
    case 'run.finished':
      return `${prefix} run.finished status=${payload.status} totalTokens(in=${payload.totalUsage.inputTokens}, cacheRead=${payload.totalUsage.cacheReadTokens}, cacheWrite=${payload.totalUsage.cacheWriteTokens}, out=${payload.totalUsage.outputTokens}${payload.totalUsage.reasoningTokens !== undefined ? `, reasoning=${payload.totalUsage.reasoningTokens}` : ''})${payload.error ? ` error=${payload.error}` : ''}`;
    case 'collab.board_posted':
      return `${prefix} collab.board_posted group=${payload.groupId} msgSeq=${payload.message.msgSeq}`;
    case 'collab.task_updated':
      return `${prefix} collab.task_updated group=${payload.groupId} task=${payload.task.taskId} status=${payload.task.status}`;
    case 'bridge.fallback':
      return `${prefix} bridge.fallback from=${payload.fromEngine} to=${payload.toModelId} reason=${payload.reason} detail=${JSON.stringify(payload.detail)}`;
    case 'interaction.choice_requested':
      return `${prefix} interaction.choice_requested callId=${payload.callId} question=${JSON.stringify(payload.question)} options=${payload.options.length}`;
    case 'interaction.choice_resolved':
      return `${prefix} interaction.choice_resolved callId=${payload.callId} selected=[${payload.selectedOptionIds.join(',')}]${payload.cancelled ? ' cancelled=true' : ''}`;
    case 'ui.open_url':
      return `${prefix} ui.open_url target=${payload.target} url=${JSON.stringify(payload.url)}`;
    case 'swarm.updated':
      return `${prefix} swarm.updated swarmId=${payload.swarm.swarmId} status=${payload.swarm.status} workers=${payload.swarm.workers.length} board=${payload.swarm.boardMessages.length}`;
    case 'session.rewound':
      return `${prefix} session.rewound target=${payload.targetMessageId} removed=${payload.removedCount} remaining=${payload.remainingCount}`;
    case 'plan.updated': {
      const completed = payload.plan.steps.filter((s) => s.status === 'completed').length;
      return `${prefix} plan.updated steps=${completed}/${payload.plan.steps.length}${payload.plan.awaitingApproval ? ' awaitingApproval=true' : ''}${payload.plan.title ? ` title=${JSON.stringify(payload.plan.title)}` : ''}`;
    }
  }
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

const entryScript = process.argv[1];
if (
  entryScript !== undefined &&
  pathToFileURL(path.resolve(entryScript)).href === import.meta.url
) {
  runCli(process.argv.slice(2))
    .then((exitCode) => {
      if (exitCode !== 0) {
        process.exitCode = exitCode;
      }
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Fatal error: ${message}\n`);
      process.exitCode = 1;
    });
}
