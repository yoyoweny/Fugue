import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ACP_PRESETS,
  detectAcpAuthRequiredSignal,
  diagnoseAcpAgentHealth,
  diagnoseAllAcpPresets,
  discoverAcpBinary,
  getWellKnownAcpSearchDirs,
  MACOS_CHATGPT_CODEX_BINARY_PATH,
  type AcpProbeRunner
} from './index.js';
import {
  diagnoseAcpAgentHealth as diagnoseFromBarrel,
  discoverAcpBinary as discoverFromBarrel
} from './acp-bridge.js';

describe('ACP binary discovery & structured health diagnostics (Upgrade 4)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function createExecutableFile(filePath: string, content = '#!/bin/sh\necho ok\n'): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
    if (process.platform !== 'win32') {
      await fs.chmod(filePath, 0o755);
    }
  }

  it('re-exports discovery and diagnostic APIs identically from index and acp-bridge barrel', () => {
    expect(discoverFromBarrel).toBe(discoverAcpBinary);
    expect(diagnoseFromBarrel).toBe(diagnoseAcpAgentHealth);
  });

  it('discovers executables across PATH, $HOME/nodejs/bin (including symlinks), and extraSearchDirs with zero false positives', async () => {
    const syntheticHome = await makeTempDir('fugue-home-');
    const pathBinDir = await makeTempDir('fugue-path-bin-');
    const extraDir = await makeTempDir('fugue-extra-bin-');

    // 1. Binary on PATH
    const pathBinary = path.join(pathBinDir, 'fugue-path-tool');
    await createExecutableFile(pathBinary);
    expect(
      discoverAcpBinary('fugue-path-tool', {
        env: { PATH: pathBinDir },
        homeDir: syntheticHome
      })
    ).toBe(pathBinary);

    // 2. Symlinked binary under $HOME/nodejs/bin when PATH is empty (Finder-launched app scenario)
    const realTarget = path.join(syntheticHome, 'nodejs', 'lib', 'opencode-target');
    const nodeBinLink = path.join(syntheticHome, 'nodejs', 'bin', 'fugue-opencode-sim');
    await createExecutableFile(realTarget);
    await fs.mkdir(path.dirname(nodeBinLink), { recursive: true });
    await fs.symlink(realTarget, nodeBinLink);

    expect(
      discoverAcpBinary('fugue-opencode-sim', {
        env: { PATH: '' },
        homeDir: syntheticHome
      })
    ).toBe(nodeBinLink);

    // 3. Binary in extraSearchDirs
    const extraBinary = path.join(extraDir, 'fugue-extra-tool');
    await createExecutableFile(extraBinary);
    expect(
      discoverAcpBinary('fugue-extra-tool', {
        env: { PATH: '' },
        homeDir: syntheticHome,
        extraSearchDirs: [extraDir]
      })
    ).toBe(extraBinary);

    // 4. Non-executable file on POSIX and directories must NOT produce false positives
    if (process.platform !== 'win32') {
      const nonExecFile = path.join(pathBinDir, 'fugue-non-exec');
      await fs.writeFile(nonExecFile, 'plain text', 'utf8');
      await fs.chmod(nonExecFile, 0o644);
      expect(
        discoverAcpBinary('fugue-non-exec', {
          env: { PATH: pathBinDir },
          homeDir: syntheticHome
        })
      ).toBeUndefined();
    }

    const dirNamedLikeBin = path.join(pathBinDir, 'fugue-dir-only');
    await fs.mkdir(dirNamedLikeBin, { recursive: true });
    expect(
      discoverAcpBinary('fugue-dir-only', {
        env: { PATH: pathBinDir },
        homeDir: syntheticHome
      })
    ).toBeUndefined();

    // 5. Missing binary and missing explicit path return undefined
    expect(
      discoverAcpBinary('definitely-nonexistent-acp-cli-xyz', {
        env: { PATH: pathBinDir },
        homeDir: syntheticHome
      })
    ).toBeUndefined();
    expect(
      discoverAcpBinary(path.join(pathBinDir, 'missing-explicit-cli'), {
        env: { PATH: pathBinDir },
        homeDir: syntheticHome
      })
    ).toBeUndefined();
    expect(discoverAcpBinary('   ')).toBeUndefined();
  });

  it('supports cross-platform Windows PATHEXT discovery and macOS ChatGPT.app Codex fallback', () => {
    const winHome = 'C:\\Users\\demo-dev';
    const winNpmCmd = 'C:\\Users\\demo-dev\\AppData\\Roaming\\npm\\opencode.CMD';
    const winDirs = getWellKnownAcpSearchDirs({
      platform: 'win32',
      homeDir: winHome,
      env: { APPDATA: 'C:\\Users\\demo-dev\\AppData\\Roaming' }
    });
    expect(winDirs).toContain('C:\\Users\\demo-dev\\AppData\\Roaming\\npm');

    const discoveredWin = discoverAcpBinary('opencode', {
      platform: 'win32',
      homeDir: winHome,
      env: {
        Path: 'C:\\Windows\\System32',
        APPDATA: 'C:\\Users\\demo-dev\\AppData\\Roaming',
        PATHEXT: '.EXE;.CMD;.BAT'
      },
      isExecutable: (candidate) => candidate === winNpmCmd
    });
    expect(discoveredWin).toBe(winNpmCmd);

    const discoveredCodexMac = discoverAcpBinary('codex', {
      platform: 'darwin',
      homeDir: '/home/synthetic',
      env: { PATH: '' },
      isExecutable: (candidate) => candidate === MACOS_CHATGPT_CODEX_BINARY_PATH
    });
    expect(discoveredCodexMac).toBe(MACOS_CHATGPT_CODEX_BINARY_PATH);
  });

  it('reports missing_binary with actionable installHint across all 5 built-in ACP presets', async () => {
    let probeCalls = 0;
    const probeSpy: AcpProbeRunner = async () => {
      probeCalls += 1;
      return { exitCode: 0, stdout: '1.0.0', stderr: '' };
    };

    const diagnostics = await diagnoseAllAcpPresets({
      env: { PATH: '' },
      homeDir: '/synthetic/nonexistent-home',
      isExecutable: () => false,
      runProbe: probeSpy
    });

    expect(diagnostics.map((d) => d.presetId)).toEqual([
      'claude-code',
      'codex',
      'gemini',
      'dsh',
      'opencode'
    ]);
    // Missing binaries must not trigger subprocess probes
    expect(probeCalls).toBe(0);

    for (const diag of diagnostics) {
      expect(diag.status).toBe('missing_binary');
      expect(diag.resolvedBinaryPath).toBeUndefined();
      expect(diag.installHint).toBeTruthy();
      expect(diag.detail).toContain(diag.command);
    }

    expect(diagnostics.find((d) => d.presetId === 'claude-code')?.installHint).toContain(
      '@anthropic-ai/claude-code'
    );
    expect(diagnostics.find((d) => d.presetId === 'codex')?.installHint).toContain('@openai/codex');
    expect(diagnostics.find((d) => d.presetId === 'gemini')?.installHint).toContain(
      '@google/gemini-cli'
    );
    expect(diagnostics.find((d) => d.presetId === 'opencode')?.installHint).toContain('opencode');
    expect(diagnostics.find((d) => d.presetId === 'dsh')?.installHint).toContain('dsh');
  });

  it('reports available with version and respects zero-unsolicited-probing when probe is omitted', async () => {
    const binByCommand: Record<string, string> = {
      claude: '/synthetic/bin/claude',
      codex: '/synthetic/bin/codex',
      gemini: '/synthetic/bin/gemini',
      dsh: '/synthetic/bin/dsh',
      opencode: '/synthetic/home/nodejs/bin/opencode'
    };
    const allPaths = new Set(Object.values(binByCommand));

    // Passive mode (probe omitted, no runProbe): discovers without spawning
    const passive = await diagnoseAllAcpPresets({
      env: { PATH: '/synthetic/bin' },
      homeDir: '/synthetic/home',
      platform: 'linux',
      isExecutable: (p) => allPaths.has(p)
    });
    for (const diag of passive) {
      expect(diag.status).toBe('available');
      expect(diag.resolvedBinaryPath).toBe(binByCommand[diag.command]);
      expect(diag.version).toBeUndefined();
    }

    // Active mode with deterministic probe runner
    const versions: Record<string, string> = {
      '/synthetic/bin/claude': 'claude 1.2.3',
      '/synthetic/bin/codex': 'codex-cli 0.42.0',
      '/synthetic/bin/gemini': 'gemini 0.9.1',
      '/synthetic/bin/dsh': 'dsh 0.4.0',
      '/synthetic/home/nodejs/bin/opencode': 'opencode v2.4.4'
    };

    const active = await diagnoseAllAcpPresets({
      env: { PATH: '/synthetic/bin' },
      homeDir: '/synthetic/home',
      platform: 'linux',
      isExecutable: (p) => allPaths.has(p),
      runProbe: async (binaryPath) => ({
        exitCode: 0,
        stdout: `${versions[binaryPath] ?? '1.0.0'}\n`,
        stderr: ''
      })
    });

    for (const diag of active) {
      expect(diag.status).toBe('available');
      expect(diag.resolvedBinaryPath).toBe(binByCommand[diag.command]);
      expect(diag.version).toBe(versions[diag.resolvedBinaryPath!]);
      expect(diag.detail).toContain(diag.version!);
    }
  });

  it('detects auth_required signals and returns actionable authHint across all 5 presets', async () => {
    expect(detectAcpAuthRequiredSignal('Error: not logged in. Please login first.')).toBe(true);
    expect(detectAcpAuthRequiredSignal('401 Unauthorized: API key not set')).toBe(true);
    expect(detectAcpAuthRequiredSignal('Authentication required to continue')).toBe(true);
    expect(detectAcpAuthRequiredSignal('opencode v2.4.4')).toBe(false);

    const authErrors: Record<string, string> = {
      claude: 'Error: Not logged in. Please run `claude login`.',
      codex: '401 Unauthorized: login required',
      gemini: 'Authentication required: API key not set',
      dsh: 'Error: missing credentials, authentication failed',
      opencode: 'Not logged in: please sign in to continue'
    };

    const expectedHints: Record<string, string> = {
      'claude-code': 'claude login',
      codex: 'codex login',
      gemini: 'gemini auth',
      dsh: 'dsh login',
      opencode: 'opencode auth login'
    };

    for (const preset of Object.values(ACP_PRESETS)) {
      const binPath = `/synthetic/bin/${preset.command}`;
      const diag = await diagnoseAcpAgentHealth(preset.presetId, {
        env: { PATH: '/synthetic/bin' },
        homeDir: '/synthetic/home',
        platform: 'linux',
        isExecutable: (p) => p === binPath,
        runProbe: async () => ({
          exitCode: 1,
          stdout: '',
          stderr: authErrors[preset.command] ?? 'login required'
        })
      });

      expect(diag.status).toBe('auth_required');
      expect(diag.resolvedBinaryPath).toBe(binPath);
      expect(diag.authHint).toBe(expectedHints[preset.presetId]);
      expect(diag.detail).toContain('requires authentication');
    }
  });

  it('classifies probe timeouts, non-auth failures, and opt-in secondary checkAuth probes accurately', async () => {
    const binPath = '/synthetic/bin/opencode';

    const timeoutDiag = await diagnoseAcpAgentHealth('acp:opencode', {
      env: { PATH: '/synthetic/bin' },
      homeDir: '/synthetic/home',
      platform: 'linux',
      probeTimeoutMs: 250,
      isExecutable: (p) => p === binPath,
      runProbe: async () => ({
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: true
      })
    });
    expect(timeoutDiag.status).toBe('error');
    expect(timeoutDiag.detail).toContain('timed out');

    const crashDiag = await diagnoseAcpAgentHealth('opencode', {
      env: { PATH: '/synthetic/bin' },
      homeDir: '/synthetic/home',
      platform: 'linux',
      isExecutable: (p) => p === binPath,
      runProbe: async () => ({
        exitCode: 2,
        stdout: '',
        stderr: 'segmentation fault'
      })
    });
    expect(crashDiag.status).toBe('error');
    expect(crashDiag.detail).toContain('segmentation fault');

    const customAuthDiag = await diagnoseAcpAgentHealth(
      {
        presetId: 'opencode',
        command: 'opencode',
        authCheckArgs: ['auth', 'status']
      },
      {
        env: { PATH: '/synthetic/bin' },
        homeDir: '/synthetic/home',
        platform: 'linux',
        checkAuth: true,
        isExecutable: (p) => p === binPath,
        runProbe: async (_bin, args) => {
          if (args[0] === '--version') {
            return { exitCode: 0, stdout: 'opencode v2.4.4\n', stderr: '' };
          }
          return { exitCode: 1, stdout: '', stderr: 'not logged in' };
        }
      }
    );
    expect(customAuthDiag.status).toBe('auth_required');
    expect(customAuthDiag.version).toBe('opencode v2.4.4');
    expect(customAuthDiag.authHint).toBe('opencode auth login');
  });
});
