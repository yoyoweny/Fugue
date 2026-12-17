import path from 'node:path';
import { computeTriggerThreshold } from '@fugue/protocol';
import { CliUsageError, type CliArgs } from './types.js';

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
