import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { WorkspaceRunCommandRpcResult } from '@fugue/protocol';
import { clampInteger, runProcessWithCaps } from './process-runner.js';
import {
  DEFAULT_TERMINAL_MAX_OUTPUT_BYTES,
  DEFAULT_TERMINAL_TIMEOUT_MS,
  MAX_TERMINAL_TIMEOUT_MS,
  MIN_TERMINAL_TIMEOUT_MS,
  type RunWorkspaceTerminalCommandOptions
} from './types.js';

/**
 * Runs a non-interactive shell command inside `workspaceRoot` with an isolated
 * process group, bounded timeout (default 60s), and 64 KB output cap.
 */
export async function runWorkspaceTerminalCommand(
  workspaceRoot: string,
  command: string,
  options?: RunWorkspaceTerminalCommandOptions
): Promise<WorkspaceRunCommandRpcResult> {
  const trimmedCommand = command.trim();
  if (trimmedCommand.length === 0) {
    throw new Error('Command must not be empty.');
  }

  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot));
  const stat = await fs.stat(canonicalRoot);
  if (!stat.isDirectory()) {
    throw new Error(`Workspace root "${workspaceRoot}" is not a directory.`);
  }

  const timeoutMs = clampInteger(
    options?.timeoutMs,
    DEFAULT_TERMINAL_TIMEOUT_MS,
    MIN_TERMINAL_TIMEOUT_MS,
    MAX_TERMINAL_TIMEOUT_MS
  );
  const maxOutputBytes = clampInteger(
    options?.maxOutputBytes,
    DEFAULT_TERMINAL_MAX_OUTPUT_BYTES,
    1_024,
    512 * 1024
  );

  const isWindows = process.platform === 'win32';
  const executable = isWindows ? (process.env['COMSPEC'] ?? 'cmd.exe') : '/bin/sh';
  const args = isWindows ? ['/d', '/s', '/c', trimmedCommand] : ['-c', trimmedCommand];

  const outcome = await runProcessWithCaps({
    executable,
    args,
    cwd: canonicalRoot,
    timeoutMs,
    maxOutputBytes,
    ...(options?.signal !== undefined ? { signal: options.signal } : {})
  });

  return {
    cwd: canonicalRoot,
    exitCode: outcome.exitCode,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    durationMs: outcome.durationMs,
    timedOut: outcome.timedOut
  };
}
