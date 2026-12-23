import { spawn, type ChildProcess } from 'node:child_process';
import { formatErrorMessage, sanitizeBridgeChildEnv, truncatePreview } from '../bridge-utils.js';
import { CODEX_NON_INTERACTIVE_ENV, killBridgeProcessGroup } from '../codex/index.js';
import { spawnBridgeProcess } from '../win32-spawn.js';
import {
  discoverAcpBinary,
  getWellKnownAcpSearchDirs,
  probeAcpBinaryVersion,
  type DiscoverAcpBinaryOptions
} from './binary-discovery.js';
import {
  getAcpPresetSpec,
  listAcpPresetSpecs,
  type AcpPresetSpec
} from './presets-registry.js';

export {
  discoverAcpBinary,
  getWellKnownAcpSearchDirs,
  probeAcpBinaryVersion,
  type DiscoverAcpBinaryOptions
};

export type AcpHealthStatus = 'available' | 'missing_binary' | 'auth_required' | 'error';

export interface AcpHealthDiagnostic {
  presetId: string;
  displayName: string;
  status: AcpHealthStatus;
  command: string;
  resolvedBinaryPath?: string;
  version?: string;
  detail: string;
  installHint?: string;
  authHint?: string;
}

export interface AcpProbeResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error?: string;
  timedOut?: boolean;
}

export type AcpProbeRunner = (
  binaryPath: string,
  args: readonly string[],
  options: { timeoutMs: number; env: NodeJS.ProcessEnv }
) => Promise<AcpProbeResult>;

export interface AcpDiagnosticTarget {
  presetId?: string;
  displayName?: string;
  command: string;
  installHint?: string;
  authHint?: string;
  versionArgs?: readonly string[];
  authCheckArgs?: readonly string[];
}

export interface DiagnoseAcpHealthOptions extends DiscoverAcpBinaryOptions {
  /**
   * Opt-in active CLI probe (`--version` / auth check). Defaults to `false` unless `runProbe`
   * is provided, preserving zero-unsolicited-probing until explicitly requested by the user.
   */
  probe?: boolean;
  /** Optional secondary auth-status probe when `authCheckArgs` is configured on the target. */
  checkAuth?: boolean;
  /** Per-probe timeout in milliseconds (default: 4_000). */
  probeTimeoutMs?: number;
  /** Injectable probe runner for deterministic offline testing. */
  runProbe?: AcpProbeRunner;
  /** Strictly opt-in: preserves `ELECTRON_RUN_AS_NODE=1` when probing a Fugue-managed JS entrypoint via Electron host. */
  preserveElectronRunAsNode?: boolean;
}

const DEFAULT_DIAGNOSTIC_PROBE_TIMEOUT_MS = 4_000;
const MAX_PROBE_OUTPUT_CHARS = 4_096;

const AUTH_REQUIRED_PATTERNS: readonly RegExp[] = [
  /not\s+logged\s+in/i,
  /login\s+required/i,
  /please\s+(?:log\s*in|sign\s+in|authenticate)/i,
  /requires\s+authentication/i,
  /\bunauthorized\b/i,
  /\bunauthenticated\b/i,
  /(?:http|status|error)\s*:?\s*(?:401|403)\b/i,
  /api[\s_-]?key\s+(?:is\s+)?(?:not\s+set|missing|required|invalid)/i,
  /(?:missing|invalid|no)\s+(?:api[\s_-]?key|auth(?:entication)?|credentials?)/i,
  /authentication\s+(?:required|failed|error)/i,
  /auth\s+(?:required|expired|failed)/i,
  /run\s+`?(?:claude|codex|gemini|opencode|dsh)\s+(?:auth|login)/i,
  /未登录|需要登录|请先登录|认证失败|未配置\s*API\s*Key/i
];

export function detectAcpAuthRequiredSignal(output: string): boolean {
  if (!output || output.trim().length === 0) {
    return false;
  }
  return AUTH_REQUIRED_PATTERNS.some((pattern) => pattern.test(output));
}

export function defaultAcpProbeRunner(
  binaryPath: string,
  args: readonly string[],
  options: { timeoutMs: number; env: NodeJS.ProcessEnv }
): Promise<AcpProbeResult> {
  const isWindows = process.platform === 'win32';
  return new Promise<AcpProbeResult>((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let child: ChildProcess | undefined;

    const finish = (result: AcpProbeResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      killBridgeProcessGroup(child?.pid);
      finish({ exitCode: null, stdout, stderr, timedOut: true });
    }, options.timeoutMs);

    try {
      child = spawnBridgeProcess(
        (cmd, spawnArgs, spawnOpts) => spawn(cmd, spawnArgs, spawnOpts),
        binaryPath,
        [...args],
        {
          env: options.env,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: !isWindows,
          windowsHide: true
        }
      );
    } catch (err) {
      finish({ exitCode: null, stdout: '', stderr: '', error: formatErrorMessage(err) });
      return;
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (stdout.length >= MAX_PROBE_OUTPUT_CHARS) return;
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stdout += text.slice(0, MAX_PROBE_OUTPUT_CHARS - stdout.length);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (stderr.length >= MAX_PROBE_OUTPUT_CHARS) return;
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stderr += text.slice(0, MAX_PROBE_OUTPUT_CHARS - stderr.length);
    });
    child.once('error', (err) => {
      finish({ exitCode: null, stdout, stderr, error: formatErrorMessage(err) });
    });
    child.once('close', (code) => {
      finish({ exitCode: code, stdout, stderr });
    });
  });
}

function extractVersionString(stdout: string, stderr: string): string | undefined {
  const primary = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const candidate =
    primary ??
    stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => /\bv?\d+\.\d+/.test(line));
  return candidate ? truncatePreview(candidate, 120) : undefined;
}

function resolveDiagnosticTarget(
  specOrPresetId: string | AcpPresetSpec | AcpDiagnosticTarget
): AcpDiagnosticTarget & { presetId: string; displayName: string } {
  if (typeof specOrPresetId === 'string') {
    const preset = getAcpPresetSpec(specOrPresetId);
    if (preset) {
      return {
        presetId: preset.presetId,
        displayName: preset.displayName,
        command: preset.command,
        ...(preset.installHint !== undefined ? { installHint: preset.installHint } : {}),
        ...(preset.authHint !== undefined ? { authHint: preset.authHint } : {})
      };
    }
    const clean = specOrPresetId.trim();
    return {
      presetId: clean || 'custom',
      displayName: clean || 'Custom ACP Agent',
      command: clean
    };
  }

  const preset =
    specOrPresetId.presetId !== undefined ? getAcpPresetSpec(specOrPresetId.presetId) : undefined;
  const installHint = specOrPresetId.installHint ?? preset?.installHint;
  const authHint = specOrPresetId.authHint ?? preset?.authHint;
  const versionArgs =
    'versionArgs' in specOrPresetId ? specOrPresetId.versionArgs : undefined;
  const authCheckArgs =
    'authCheckArgs' in specOrPresetId ? specOrPresetId.authCheckArgs : undefined;
  return {
    presetId: specOrPresetId.presetId ?? preset?.presetId ?? 'custom',
    displayName: specOrPresetId.displayName ?? preset?.displayName ?? specOrPresetId.command,
    command: specOrPresetId.command,
    ...(installHint !== undefined ? { installHint } : {}),
    ...(authHint !== undefined ? { authHint } : {}),
    ...(versionArgs !== undefined ? { versionArgs } : {}),
    ...(authCheckArgs !== undefined ? { authCheckArgs } : {})
  };
}

/**
 * Produces an actionable structured health diagnostic (`available`, `missing_binary`,
 * `auth_required`, or `error`) for a built-in ACP preset or custom ACP target.
 * Active CLI probing is strictly opt-in (`probe: true` or injected `runProbe`).
 */
export async function diagnoseAcpAgentHealth(
  specOrPresetId: string | AcpPresetSpec | AcpDiagnosticTarget,
  options: DiagnoseAcpHealthOptions = {}
): Promise<AcpHealthDiagnostic> {
  const target = resolveDiagnosticTarget(specOrPresetId);
  const resolvedBinaryPath = discoverAcpBinary(target.command, options);

  if (!resolvedBinaryPath) {
    return {
      presetId: target.presetId,
      displayName: target.displayName,
      status: 'missing_binary',
      command: target.command,
      detail: `${target.displayName} binary "${target.command}" was not found on PATH or standard install directories.`,
      ...(target.installHint !== undefined ? { installHint: target.installHint } : {})
    };
  }

  const shouldProbe = options.probe ?? options.runProbe !== undefined;
  if (!shouldProbe) {
    return {
      presetId: target.presetId,
      displayName: target.displayName,
      status: 'available',
      command: target.command,
      resolvedBinaryPath,
      detail: `${target.displayName} binary found at ${resolvedBinaryPath}.`
    };
  }

  const probeRunner = options.runProbe ?? defaultAcpProbeRunner;
  const timeoutMs = options.probeTimeoutMs ?? DEFAULT_DIAGNOSTIC_PROBE_TIMEOUT_MS;
  const probeEnv: NodeJS.ProcessEnv = {
    ...sanitizeBridgeChildEnv(options.env ?? process.env, {
      preserveElectronRunAsNode: options.preserveElectronRunAsNode === true
    }),
    ...(options.preserveElectronRunAsNode === true ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    ...CODEX_NON_INTERACTIVE_ENV
  };

  const versionArgs = target.versionArgs ?? ['--version'];
  const versionProbe = await probeRunner(resolvedBinaryPath, versionArgs, {
    timeoutMs,
    env: probeEnv
  });
  const combined = [versionProbe.stdout, versionProbe.stderr, versionProbe.error ?? '']
    .filter((part) => part.trim().length > 0)
    .join('\n');

  if (versionProbe.exitCode !== 0 && detectAcpAuthRequiredSignal(combined)) {
    return {
      presetId: target.presetId,
      displayName: target.displayName,
      status: 'auth_required',
      command: target.command,
      resolvedBinaryPath,
      detail: `${target.displayName} requires authentication: ${truncatePreview(combined.trim(), 240)}`,
      ...(target.authHint !== undefined ? { authHint: target.authHint } : {})
    };
  }

  if (versionProbe.error && /\bENOENT\b/i.test(versionProbe.error)) {
    return {
      presetId: target.presetId,
      displayName: target.displayName,
      status: 'missing_binary',
      command: target.command,
      detail: `${target.displayName} binary "${target.command}" could not be executed (${versionProbe.error}).`,
      ...(target.installHint !== undefined ? { installHint: target.installHint } : {})
    };
  }

  if (versionProbe.timedOut) {
    return {
      presetId: target.presetId,
      displayName: target.displayName,
      status: 'error',
      command: target.command,
      resolvedBinaryPath,
      detail: `${target.displayName} health probe timed out after ${timeoutMs}ms.`
    };
  }

  if (versionProbe.error || (versionProbe.exitCode !== null && versionProbe.exitCode !== 0)) {
    const reason =
      versionProbe.error ??
      (versionProbe.stderr.trim().length > 0
        ? truncatePreview(versionProbe.stderr.trim(), 240)
        : `exit code ${versionProbe.exitCode}`);
    return {
      presetId: target.presetId,
      displayName: target.displayName,
      status: 'error',
      command: target.command,
      resolvedBinaryPath,
      detail: `${target.displayName} probe failed: ${reason}`
    };
  }

  const version = extractVersionString(versionProbe.stdout, versionProbe.stderr);

  if (options.checkAuth === true && target.authCheckArgs && target.authCheckArgs.length > 0) {
    const authProbe = await probeRunner(resolvedBinaryPath, target.authCheckArgs, {
      timeoutMs,
      env: probeEnv
    });
    const authCombined = [authProbe.stdout, authProbe.stderr, authProbe.error ?? '']
      .filter((part) => part.trim().length > 0)
      .join('\n');
    if (detectAcpAuthRequiredSignal(authCombined)) {
      return {
        presetId: target.presetId,
        displayName: target.displayName,
        status: 'auth_required',
        command: target.command,
        resolvedBinaryPath,
        ...(version !== undefined ? { version } : {}),
        detail: `${target.displayName} requires authentication: ${truncatePreview(authCombined.trim(), 240)}`,
        ...(target.authHint !== undefined ? { authHint: target.authHint } : {})
      };
    }
  }

  return {
    presetId: target.presetId,
    displayName: target.displayName,
    status: 'available',
    command: target.command,
    resolvedBinaryPath,
    ...(version !== undefined ? { version } : {}),
    detail: version
      ? `${target.displayName} ready (${version}).`
      : `${target.displayName} ready at ${resolvedBinaryPath}.`
  };
}

/**
 * Runs structured health diagnostics across all 5 built-in ACP presets
 * (`claude-code`, `codex`, `gemini`, `dsh`, `opencode`).
 */
export async function diagnoseAllAcpPresets(
  options: DiagnoseAcpHealthOptions = {}
): Promise<AcpHealthDiagnostic[]> {
  return Promise.all(listAcpPresetSpecs().map((spec) => diagnoseAcpAgentHealth(spec, options)));
}
