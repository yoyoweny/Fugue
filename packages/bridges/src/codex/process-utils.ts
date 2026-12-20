import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { ExecutionPermissionMode } from '@fugue/protocol';
import {
  DEFAULT_CODEX_BINARY_FALLBACK,
  MACOS_CHATGPT_CODEX_BINARY_PATH,
  type CodexApprovalPolicy,
  type CodexSandboxMode,
  type ResolveCodexBinaryOptions
} from './types.js';

const MAX_COMPLEXITY_PATTERNS: readonly RegExp[] = [
  /\b(?:architect(?:ure|ural)?|deadlock|race\s+condition|concurren(?:cy|t)|major\s+refactor|full\s+refactor|large[\s-]scale\s+refactor|red[\s-]?team|security\s+audit|deep\s+audit|code\s+audit|notariz(?:e|ation)|cross[\s-]layer|distributed|migration\s+plan|root\s+cause|memory\s+leak)\b/i,
  /架构设计|系统架构|重构整个|大重构|全面重构|深度审计|安全审计|红队|并发死锁|死锁|竞态|跨层协议|内存泄漏|公证签名|打包调试|根因分析/
];

const MEDIUM_SIMPLE_PATTERNS: readonly RegExp[] = [
  /\b(?:typo|rename|comment|docstring|format|lint|bump\s+version|fix\s+import|missing\s+import|add\s+export|one[\s-]line|single[\s-]line|small\s+(?:fix|tweak|change|edit)|quick\s+(?:fix|check)|tweak|copy\s+change)\b/i,
  /错别字|重命名|改名|补注释|加注释|格式化|微调|小改|单点修改|改一下文案|改文案|改个变量名|补个导出|导出类型|顺手改|改一行/
];

const HIGH_WORK_PATTERNS: readonly RegExp[] = [
  /\b(?:implement|build|create|design|refactor|debug|investigate|integrate|adapter|pipeline|multi[\s-]file|protocol|patch|test|tests|feature|endpoint)\b/i,
  /实现|开发|重构|设计|排查|调试|集成|适配器|多文件|协议|修复|新增|测试|功能/
];

export function resolveCodexPermissionFlags(
  permissionMode: ExecutionPermissionMode | undefined,
  defaultSandbox: CodexSandboxMode,
  defaultApproval: CodexApprovalPolicy
): { sandboxMode: CodexSandboxMode; approvalPolicy: CodexApprovalPolicy } {
  if (permissionMode === 'ask') {
    // Non-interactive `codex exec --json` cannot prompt mid-run; map `ask` safely to read-only + on-request.
    return {
      sandboxMode: 'read-only',
      approvalPolicy: 'on-request'
    };
  }
  if (permissionMode === 'auto') {
    return {
      sandboxMode: 'workspace-write',
      approvalPolicy: 'never'
    };
  }
  if (permissionMode === 'full_auto') {
    return {
      sandboxMode: 'danger-full-access',
      approvalPolicy: 'never'
    };
  }
  return {
    sandboxMode: defaultSandbox,
    approvalPolicy: defaultApproval
  };
}

/**
 * Selects dynamic Codex reasoning effort (`medium` | `high` | `max`) based on task complexity:
 * - `medium`: short, localized, single-point fixes/renames/typos
 * - `high`: standard feature implementation, bug fixes, and multi-file work
 * - `max`: architecture design, concurrency/deadlock analysis, major refactors, deep audits
 */
export function selectDynamicReasoningEffort(prompt: string): 'medium' | 'high' | 'max' {
  const trimmed = prompt.trim();
  if (trimmed.length === 0) {
    return 'medium';
  }

  if (
    trimmed.length >= 1_200 ||
    MAX_COMPLEXITY_PATTERNS.some((pattern) => pattern.test(trimmed))
  ) {
    return 'max';
  }

  if (
    trimmed.length <= 240 &&
    MEDIUM_SIMPLE_PATTERNS.some((pattern) => pattern.test(trimmed)) &&
    !/\b(?:multi[\s-]file|refactor|architect(?:ure)?)\b|多文件|重构|架构/i.test(trimmed)
  ) {
    return 'medium';
  }

  if (trimmed.length <= 50 && !HIGH_WORK_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return 'medium';
  }

  return 'high';
}

/**
 * Resolves the Codex CLI executable path with Finder-safe macOS auto-detection:
 * 1. Explicit `binaryPath` option
 * 2. `FUGUE_CODEX_BIN` environment variable
 * 3. Bundled macOS ChatGPT.app binary when `platform === 'darwin'` and the file exists
 * 4. Fallback to `'codex'` on `PATH`
 */
export function resolveCodexBinaryPath(options: ResolveCodexBinaryOptions = {}): string {
  const explicit = options.binaryPath?.trim();
  if (explicit && explicit.length > 0) {
    return explicit;
  }

  const sourceEnv = options.env ?? process.env;
  const envBin = sourceEnv.FUGUE_CODEX_BIN?.trim();
  if (envBin && envBin.length > 0) {
    return envBin;
  }

  const platform = options.platform ?? process.platform;
  const checkExists = options.existsSyncImpl ?? existsSync;
  if (platform === 'darwin' && checkExists(MACOS_CHATGPT_CODEX_BINARY_PATH)) {
    return MACOS_CHATGPT_CODEX_BINARY_PATH;
  }

  return DEFAULT_CODEX_BINARY_FALLBACK;
}

/**
 * Terminates a detached child process together with its entire POSIX process group
 * (`process.kill(-pid, 'SIGKILL')`) or Windows process tree (`taskkill /t /f`)
 * to guarantee zero orphaned subprocesses on abort or timeout.
 */
export function killBridgeProcessGroup(pid: number | undefined): void {
  if (pid === undefined || pid <= 0) {
    return;
  }

  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
        stdio: 'ignore',
        windowsHide: true
      });
      killer.on('error', () => {});
      killer.unref?.();
    } catch {
      // Ignore cleanup failures if process already exited.
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH') {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ignore cleanup failures if process already exited.
      }
    }
  }
}

export class AsyncLineChannel implements AsyncIterable<string> {
  private readonly buffer: string[] = [];
  private readonly waiters: Array<(result: IteratorResult<string>) => void> = [];
  private closed = false;

  push(line: string): void {
    if (this.closed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: line, done: false });
      return;
    }
    this.buffer.push(line);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: (): Promise<IteratorResult<string>> => {
        const queued = this.buffer.shift();
        if (queued !== undefined) {
          return Promise.resolve({ value: queued, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<string>>((resolve) => {
          this.waiters.push(resolve);
        });
      }
    };
  }
}
