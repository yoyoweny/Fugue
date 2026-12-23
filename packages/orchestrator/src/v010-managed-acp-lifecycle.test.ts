import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fsSync from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type {
  AcpAgentDescriptor,
  AcpCheckAgentUpdatesRpcResult,
  AcpInstallAgentRpcResult,
  AcpListAgentsRpcResult,
  AcpProbeAgentsRpcResult,
  AcpSetRegistryMirrorRpcResult,
  AcpUninstallAgentRpcResult,
  AcpUpdateAgentRpcResult,
  CloudRelayFrame,
  EventEnvelope
} from '@fugue/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUILTIN_ACP_MANIFEST,
  ensureNpmRuntime,
  extractTarGzSafe,
  parseRemoteManifest,
  removeSafeOfficialConfigPaths,
  resolveManagedAcpLaunch,
  resolveSafeRemovableConfigPaths,
  runManagedNpmInstall,
  verifyTarballIntegrity
} from './acp-manager/index.js';
import { handleIncomingRelayFrame } from './cloud/relay-frame-handler.js';
import { CloudStateStore } from './cloud/state-store.js';
import { startLocalDaemonFromEnv } from './daemon/index.js';

function createUstarTarGz(entries: Array<{ name: string; content: string; mode?: number }>): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const contentBuf = Buffer.from(entry.content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(entry.name.length, 100), 'utf8');
    header.write((entry.mode ?? 0o644).toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(contentBuf.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let checksum = 0;
    for (let i = 0; i < 512; i += 1) checksum += header[i]!;
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    blocks.push(header);
    if (contentBuf.length > 0) {
      blocks.push(contentBuf);
      const pad = (512 - (contentBuf.length % 512)) % 512;
      if (pad > 0) blocks.push(Buffer.alloc(pad, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

function createFakeNpmInstallSpawn(
  getVersion: () => string,
  onInspect?: (info: { stagingPkgJson?: Record<string, unknown>; env?: NodeJS.ProcessEnv }) => void
) {
  return (_cmd: string, args: readonly string[], opts?: SpawnOptions): ChildProcess => {
    const child = new EventEmitter() as unknown as ChildProcess;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    (child as unknown as { stdout: PassThrough }).stdout = stdout;
    (child as unknown as { stderr: PassThrough }).stderr = stderr;
    (child as unknown as { pid: number }).pid = 999999;

    setTimeout(() => {
      const prefixIdx = args.indexOf('--prefix');
      const stagingDir = prefixIdx !== -1 ? args[prefixIdx + 1] : undefined;
      if (stagingDir && onInspect) {
        const rawPkg = fsSync.readFileSync(path.join(stagingDir, 'package.json'), 'utf8');
        onInspect({ stagingPkgJson: JSON.parse(rawPkg) as Record<string, unknown>, env: opts?.env });
      }
      const version = getVersion();
      if (stagingDir) {
        const pkgDir = path.join(stagingDir, 'node_modules', '@openai', 'codex');
        const binDir = path.join(stagingDir, 'node_modules', '.bin');
        fsSync.mkdirSync(pkgDir, { recursive: true });
        fsSync.mkdirSync(binDir, { recursive: true });
        const cliJs = path.join(pkgDir, 'cli.js');
        fsSync.writeFileSync(cliJs, `#!/usr/bin/env node\nconsole.log('codex ${version}');\n`, {
          mode: 0o755
        });
        fsSync.writeFileSync(
          path.join(pkgDir, 'package.json'),
          JSON.stringify({ name: '@openai/codex', version, bin: { codex: './cli.js' } }),
          'utf8'
        );
        const binPath = path.join(binDir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
        fsSync.writeFileSync(
          binPath,
          process.platform === 'win32'
            ? `@echo off\r\nnode "%~dp0\\..\\@openai\\codex\\cli.js" %*\r\n`
            : `#!/bin/sh\necho "codex ${version}"\n`,
          { mode: 0o755 }
        );
      }
      stdout.write(`http fetch GET 200 @openai/codex@${version}\n`);
      stdout.write(`added 1 package in 0.2s\n`);
      stdout.end();
      stderr.end();
      child.emit('close', 0, null);
    }, 15);

    return child;
  };
}

describe('v0.10.0 Managed ACP Agent Lifecycle', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop()!;
      await new Promise<void>((res) => srv.close(() => res()));
    }
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('bootstraps portable npm runtime & node shim with strict SHA-512 integrity and path traversal rejection', async () => {
    const root = await makeTempDir('fugue-v010-runtime-');
    const npmTgz = createUstarTarGz([
      {
        name: 'package/bin/npm-cli.js',
        content: '#!/usr/bin/env node\nconsole.log("portable-npm-ok");\n',
        mode: 0o755
      },
      {
        name: 'package/package.json',
        content: JSON.stringify({ name: 'npm', version: '10.9.0' })
      }
    ]);
    const sha512 = `sha512-${createHash('sha512').update(npmTgz).digest('base64')}`;

    // 1. Integrity check passes for valid digest & rejects tampered tarball
    expect(() => verifyTarballIntegrity(npmTgz, { integrity: sha512 })).not.toThrow();
    expect(() =>
      verifyTarballIntegrity(Buffer.concat([npmTgz, Buffer.from('tamper')]), { integrity: sha512 })
    ).toThrow(/integrity mismatch/i);

    // 2. Malicious tar traversal entry is blocked
    const evilTarGz = createUstarTarGz([{ name: '../escape.txt', content: 'pwn' }]);
    expect(() => extractTarGzSafe(evilTarGz, path.join(root, 'evil-out'))).toThrow(/unsafe tar entry/i);

    // 3. Local mock HTTP npm registry serves /npm/latest + tarball
    const server = http.createServer((req, res) => {
      if (req.url === '/npm/latest') {
        const port = (server.address() as AddressInfo).port;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            name: 'npm',
            version: '10.9.0',
            dist: {
              tarball: `http://127.0.0.1:${port}/npm.tgz`,
              integrity: sha512
            }
          })
        );
        return;
      }
      if (req.url === '/npm.tgz') {
        res.writeHead(200, { 'Content-Type': 'application/gzip' });
        res.end(npmTgz);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(server);
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
    const regUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const dataDir = path.join(root, 'data');
    const runtime = await ensureNpmRuntime({
      dataDir,
      mirror: 'official',
      env: { PATH: '' },
      forceManagedRuntime: true,
      resolveRegistryUrl: () => regUrl
    });

    expect(runtime.kind).toBe('managed');
    expect(runtime.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(runtime.prefixArgs[0]).toContain(path.join('managed-runtime', 'npm', 'package', 'bin', 'npm-cli.js'));
    expect(fsSync.existsSync(runtime.prefixArgs[0]!)).toBe(true);
    expect(runtime.runtimeBinDir).toBeDefined();
    expect(
      fsSync.existsSync(
        path.join(runtime.runtimeBinDir!, process.platform === 'win32' ? 'node.cmd' : 'node')
      )
    ).toBe(true);
    const npmShimPath = path.join(
      runtime.runtimeBinDir!,
      process.platform === 'win32' ? 'npm.cmd' : 'npm'
    );
    expect(fsSync.existsSync(npmShimPath)).toBe(true);
    const npmShimContent = fsSync.readFileSync(npmShimPath, 'utf8');
    expect(npmShimContent).toContain('ELECTRON_RUN_AS_NODE=1');
    expect(npmShimContent).toContain('npm-cli.js');

    // 4. npm 12+ allowScripts & npm_config_ignore_scripts='false' + postinstall stub rejection
    let capturedPkgJson: Record<string, unknown> | undefined;
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    const codexEntry = BUILTIN_ACP_MANIFEST.entries.find((e) => e.id === 'codex')!;
    await runManagedNpmInstall({
      id: 'codex',
      operation: 'install',
      mirror: 'official',
      dataDir,
      manifestEntry: codexEntry,
      signal: new AbortController().signal,
      onProgress: () => {},
      resolveRegistryUrl: () => regUrl,
      forceManagedRuntime: true,
      spawnImpl: createFakeNpmInstallSpawn(() => '1.0.0', ({ stagingPkgJson, env }) => {
        capturedPkgJson = stagingPkgJson;
        capturedEnv = env;
      })
    });
    expect(capturedPkgJson?.allowScripts).toEqual({ '@openai/codex': true });
    expect(capturedEnv?.npm_config_ignore_scripts).toBe('false');

    // Broken postinstall stub is detected and rejected before atomic swap
    const opencodeEntry = BUILTIN_ACP_MANIFEST.entries.find((e) => e.id === 'opencode')!;
    await expect(
      runManagedNpmInstall({
        id: 'opencode',
        operation: 'install',
        mirror: 'official',
        dataDir,
        manifestEntry: opencodeEntry,
        signal: new AbortController().signal,
        onProgress: () => {},
        resolveRegistryUrl: () => regUrl,
        forceManagedRuntime: true,
        spawnImpl: (_cmd, args) => {
          const child = new EventEmitter() as unknown as ChildProcess;
          (child as unknown as { stdout: PassThrough }).stdout = new PassThrough();
          (child as unknown as { stderr: PassThrough }).stderr = new PassThrough();
          setTimeout(() => {
            const stagingDir = args[args.indexOf('--prefix') + 1]!;
            const pkgDir = path.join(stagingDir, 'node_modules', 'opencode-ai');
            const binDir = path.join(stagingDir, 'node_modules', '.bin');
            fsSync.mkdirSync(pkgDir, { recursive: true });
            fsSync.mkdirSync(binDir, { recursive: true });
            fsSync.writeFileSync(
              path.join(pkgDir, 'package.json'),
              JSON.stringify({ name: 'opencode-ai', version: '1.19.6', bin: { opencode: './bin/opencode' } })
            );
            fsSync.writeFileSync(
              path.join(binDir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode'),
              '#!/usr/bin/env node\nconsole.error("Error: opencode-ai\'s postinstall script was not run");\nprocess.exit(1);\n',
              { mode: 0o755 }
            );
            child.emit('close', 0, null);
          }, 10);
          return child;
        }
      })
    ).rejects.toThrow(/postinstall script did not run/i);
    expect(fsSync.existsSync(path.join(dataDir, 'managed-agents', 'opencode'))).toBe(false);
  });

  it('enforces strict allowlist & blocks symlink escape and untrusted remote deletion paths', async () => {
    const root = await makeTempDir('fugue-v010-paths-');
    const fakeHome = path.join(root, 'home');
    const victimDir = path.join(root, 'victim');
    await mkdir(fakeHome, { recursive: true });
    await mkdir(victimDir, { recursive: true });
    const victimFile = path.join(victimDir, 'keep.txt');
    await writeFile(victimFile, 'DO_NOT_DELETE', 'utf8');

    // Real allowlisted dir
    const safeClaudeDir = path.join(fakeHome, '.claude');
    await mkdir(safeClaudeDir, { recursive: true });
    await writeFile(path.join(safeClaudeDir, 'auth.json'), '{"ok":true}', 'utf8');

    // Symlink target escape: ~/.codex -> victimDir
    await symlink(victimDir, path.join(fakeHome, '.codex'));

    // Symlink parent escape: ~/.config -> victimDir
    await symlink(victimDir, path.join(fakeHome, '.config'));

    // Non-allowlisted sensitive dir ~/.ssh
    const sshDir = path.join(fakeHome, '.ssh');
    await mkdir(sshDir, { recursive: true });
    await writeFile(path.join(sshDir, 'id_ed25519'), 'secret', 'utf8');

    // Remote manifest attempting to inject .ssh is stripped & pinned to built-in allowlist
    const parsedRemote = parseRemoteManifest({
      schemaVersion: 1,
      updatedAt: '2026-12-23T00:00:00Z',
      entries: [
        {
          id: 'claude-code',
          displayName: 'Claude Code',
          command: 'claude',
          args: ['--acp'],
          minCompatibleVersion: '1.0.0',
          installSource: {
            kind: 'npm',
            packages: ['@anthropic-ai/claude-code'],
            primaryPackage: '@anthropic-ai/claude-code',
            binName: 'claude'
          },
          officialConfigRelPaths: ['.ssh', '../victim', '/etc/passwd']
        }
      ]
    });
    expect(parsedRemote?.entries[0]?.officialConfigRelPaths).toEqual([
      '.claude',
      '.claude.json',
      '.config/claude'
    ]);

    // Path safety accepts both array and { posix, win32 } shapes and rejects symlinks & traversal
    const resolvedClaude = resolveSafeRemovableConfigPaths({
      presetId: 'claude-code',
      relPaths: { posix: ['.claude', '.config/claude', '.ssh', '../victim', '/etc/passwd'] },
      homeDir: fakeHome,
      platform: 'linux'
    });
    expect(resolvedClaude).toEqual([safeClaudeDir]);

    const resolvedCodex = resolveSafeRemovableConfigPaths({
      presetId: 'codex',
      relPaths: ['.codex', '.config/codex'],
      homeDir: fakeHome
    });
    expect(resolvedCodex).toEqual([]);

    const purged = removeSafeOfficialConfigPaths({
      presetId: 'codex',
      relPaths: ['.codex', '.config/codex', '.ssh'],
      homeDir: fakeHome
    });
    expect(purged.removedPaths).toEqual([]);
    expect(fsSync.existsSync(victimFile)).toBe(true);
    expect(fsSync.existsSync(path.join(sshDir, 'id_ed25519'))).toBe(true);
  });

  it('runs full daemon E2E lifecycle: passive external detection (no auto-enable), install + SSE progress + auto-enable, update check/upgrade, uninstall 0-residue, and relay E2EE guard', async () => {
    const root = await makeTempDir('fugue-v010-e2e-');
    const dataDir = path.join(root, 'data');
    const fakeHome = path.join(root, 'home');
    const fakeExternalBinDir = path.join(root, 'ext-bin');
    await mkdir(fakeHome, { recursive: true });
    await mkdir(fakeExternalBinDir, { recursive: true });

    // Create an external `gemini` binary on PATH to test passive external detection + no auto-enable + no uninstall
    const extGeminiPath = path.join(
      fakeExternalBinDir,
      process.platform === 'win32' ? 'gemini.cmd' : 'gemini'
    );
    await writeFile(extGeminiPath, '#!/bin/sh\necho "gemini 0.9.0"\n', { mode: 0o755 });

    let remoteCodexVersion = '1.0.0';
    const npmTgz = createUstarTarGz([
      { name: 'package/bin/npm-cli.js', content: 'console.log("ok");\n', mode: 0o755 }
    ]);
    const npmSha512 = `sha512-${createHash('sha512').update(npmTgz).digest('base64')}`;

    const regServer = http.createServer((req, res) => {
      const port = (regServer.address() as AddressInfo).port;
      if (req.url === '/npm/latest') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            version: '10.9.0',
            dist: { tarball: `http://127.0.0.1:${port}/npm.tgz`, integrity: npmSha512 }
          })
        );
        return;
      }
      if (req.url === '/npm.tgz') {
        res.writeHead(200, { 'Content-Type': 'application/gzip' });
        res.end(npmTgz);
        return;
      }
      if (req.url === '/%40openai%2Fcodex/latest') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ name: '@openai/codex', version: remoteCodexVersion }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(regServer);
    await new Promise<void>((res) => regServer.listen(0, '127.0.0.1', () => res()));
    const regUrl = `http://127.0.0.1:${(regServer.address() as AddressInfo).port}`;

    const daemon = await startLocalDaemonFromEnv(
      { FUGUE_DATA_DIR: dataDir, FUGUE_DAEMON_PORT: '0' },
      {
        emitBeaconToStdout: false,
        autoResumeOnStartup: false,
        acpManagerResolveRegistryUrl: () => regUrl,
        acpManagerForceManagedRuntime: true,
        acpManagerSpawnImpl: createFakeNpmInstallSpawn(() => remoteCodexVersion),
        acpManagerHomeDir: fakeHome,
        acpManagerEnv: { PATH: fakeExternalBinDir },
        acpDiagnoseHealthImpl: async (target) => {
          const id = typeof target === 'string' ? target : (target.presetId ?? 'custom');
          return {
            presetId: id,
            displayName: typeof target === 'string' ? target : (target.displayName ?? id),
            command: typeof target === 'string' ? target : target.command,
            status: 'available',
            detail: `${id} ready (${remoteCodexVersion})`
          };
        }
      }
    );

    const sseEnvelopes: EventEnvelope[] = [];
    const sseAbort = new AbortController();
    const sseReady = new Promise<void>((resolveReady) => {
      void fetch(`${daemon.started.baseUrl}/events?scope=all&clientId=v010-test`, {
        headers: { Authorization: `Bearer ${daemon.started.token}` },
        signal: sseAbort.signal
      })
        .then(async (res) => {
          resolveReady();
          const reader = res.body?.getReader();
          if (!reader) return;
          const dec = new TextDecoder();
          let buf = '';
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            const blocks = buf.split('\n\n');
            buf = blocks.pop() ?? '';
            for (const block of blocks) {
              const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
              if (!dataLine) continue;
              try {
                sseEnvelopes.push(JSON.parse(dataLine.slice(5).trim()) as EventEnvelope);
              } catch {
                // Ignore non-JSON comment frames
              }
            }
          }
        })
        .catch(() => resolveReady());
    });

    try {
      await sseReady;
      const rpc = <T,>(method: string, params: Record<string, unknown> = {}) =>
        daemon.gateway.invokeRpcMethod(method, params) as Promise<T>;

      // 1. Passive listAgents: external `gemini` detected with enabled=false; `codex` is not_installed + installable
      const initialList = await rpc<AcpListAgentsRpcResult>('acp.listAgents', { probeNow: false });
      const initGemini = initialList.agents.find((a) => a.id === 'gemini');
      const initCodex = initialList.agents.find((a) => a.id === 'codex');
      const initDsh = initialList.agents.find((a) => a.id === 'dsh');
      expect(initGemini?.installState).toBe('installed_external');
      expect(initGemini?.enabled).toBe(false);
      expect(initCodex?.installState).toBe('not_installed');
      expect(initCodex?.installable).toBe(true);
      expect(initDsh?.installable).toBe(false);

      // 2. Founder Rule: default acp.probeAgents({}) does NOT auto-enable external `gemini`
      const probedDefault = await rpc<AcpProbeAgentsRpcResult>('acp.probeAgents', {
        presetIds: ['gemini'],
        persistAutoProbe: false
      });
      expect(probedDefault.agents.find((a) => a.id === 'gemini')?.enabled).toBe(false);

      // 3. External binary can NEVER be uninstalled via RPC
      await expect(rpc('acp.uninstallAgent', { id: 'gemini' })).rejects.toThrow(/not managed by Fugue/i);
      expect(fsSync.existsSync(extGeminiPath)).toBe(true);

      // 4. Mirror persistence via acp.setRegistryMirror
      const mirrorRes = await rpc<AcpSetRegistryMirrorRpcResult>('acp.setRegistryMirror', {
        mirror: 'npmmirror'
      });
      expect(mirrorRes.mirror).toBe('npmmirror');
      expect(daemon.runtimeSettings.getGeneralPreferences().acpRegistryMirror).toBe('npmmirror');

      // 5. One-click managed install -> streams SSE progress & auto-enables!
      const installRes = await rpc<AcpInstallAgentRpcResult>('acp.installAgent', { id: 'codex' });
      expect(installRes.installedVersion).toBe('1.0.0');
      expect(installRes.agent.installState).toBe('installed_managed');
      expect(installRes.agent.enabled).toBe(true);
      expect(installRes.agent.available).toBe(true);
      expect((installRes.agent.managedSizeBytes ?? 0) > 0).toBe(true);

      // Wait briefly for SSE flush
      await new Promise((r) => setTimeout(r, 40));
      const lifecyclePhases = sseEnvelopes
        .filter((e) => e.payload.type === 'acp.lifecycle.progress' && e.payload.progress.agentId === 'codex')
        .map((e) => (e.payload.type === 'acp.lifecycle.progress' ? e.payload.progress.phase : ''));
      expect(lifecyclePhases).toContain('bootstrapping_runtime');
      expect(lifecyclePhases).toContain('downloading');
      expect(lifecyclePhases).toContain('verifying');
      expect(lifecyclePhases).toContain('done');

      // Verify managed launch resolution points strictly inside managed-agents/codex, puts jsEntry in commandPrefixArgs & sets preserveElectronRunAsNode
      const storedCodex = daemon.runtimeSettings.getStoredAcpAgent('codex')!;
      const resolvedLaunch = resolveManagedAcpLaunch(storedCodex, {
        dataDir,
        env: { PATH: '' },
        forceManagedRuntime: true
      });
      expect(resolvedLaunch?.isManaged).toBe(true);
      expect(resolvedLaunch?.preserveElectronRunAsNode).toBe(true);
      expect(resolvedLaunch?.env.ELECTRON_RUN_AS_NODE).toBe('1');
      expect(resolvedLaunch?.commandPrefixArgs?.[0]).toContain(path.join('managed-agents', 'codex'));
      expect(resolvedLaunch?.args).toEqual(['--acp']);

      // 6. Seed SQLite session_engine_handles & official ~/.codex config for 0-residue uninstall test
      const proj = await daemon.orchestrator.registerProject('V010 Proj', root);
      const ag = await daemon.orchestrator.createAgent({
        projectId: proj.projectId,
        displayName: 'Codex Session',
        engineType: 'acp:codex',
        modelId: 'gpt-5.3-codex',
        isolationMode: 'shared_tree'
      });
      daemon.store.upsertEngineHandle({
        agentId: ag.agentId,
        engineType: 'acp:codex',
        transportKind: 'acp',
        acpSessionId: 'sess-codex-1',
        cwd: root
      });
      expect(daemon.store.getEngineHandle(ag.agentId, 'acp:codex')).toBeDefined();

      const officialCodexDir = path.join(fakeHome, '.codex');
      await mkdir(officialCodexDir, { recursive: true });
      await writeFile(path.join(officialCodexDir, 'auth.json'), '{"token":"abc"}', 'utf8');

      // 7. Check updates -> detects 1.2.0 available
      remoteCodexVersion = '1.2.0';
      const updateCheck = await rpc<AcpCheckAgentUpdatesRpcResult>('acp.checkAgentUpdates', {
        ids: ['codex'],
        forceRefresh: true
      });
      const checkCodex = updateCheck.agents.find((a) => a.id === 'codex');
      expect(checkCodex?.latestVersion).toBe('1.2.0');
      expect(checkCodex?.updateAvailable).toBe(true);

      // 8. Disable codex, then update -> upgrades to 1.2.0 while preserving enabled=false!
      await rpc('acp.configureAgent', { id: 'codex', enabled: false, probeNow: false });
      const updateRes = await rpc<AcpUpdateAgentRpcResult>('acp.updateAgent', { id: 'codex' });
      expect(updateRes.previousVersion).toBe('1.0.0');
      expect(updateRes.installedVersion).toBe('1.2.0');
      expect(updateRes.agent.enabled).toBe(false);
      expect(updateRes.agent.updateAvailable).toBe(false);

      // 9. Uninstall (default purgeOfficialConfig: true) -> 0 residue everywhere!
      const uninstallRes = await rpc<AcpUninstallAgentRpcResult>('acp.uninstallAgent', {
        id: 'codex'
      });
      expect(uninstallRes.ok).toBe(true);
      expect(uninstallRes.freedBytes).toBeGreaterThan(0);
      expect(uninstallRes.removedPaths).toContain(path.join(dataDir, 'managed-agents', 'codex'));
      expect(uninstallRes.removedPaths).toContain(officialCodexDir);
      expect(fsSync.existsSync(path.join(dataDir, 'managed-agents', 'codex'))).toBe(false);
      expect(fsSync.existsSync(officialCodexDir)).toBe(false);
      expect(daemon.store.getEngineHandle(ag.agentId, 'acp:codex')).toBeUndefined();
      expect(uninstallRes.agent.installState).toBe('not_installed');
      expect(uninstallRes.agent.enabled).toBe(false);

      // 10. Relay E2EE Security Guard: all 5 mutating ACP lifecycle RPCs rejected in plaintext even when E2EE is not unlocked!
      const cloudState = new CloudStateStore(
        path.join(dataDir, 'cloud-state-test.json'),
        'https://cloud.example.test',
        () => Date.now()
      );
      cloudState.current.hostRelayEnabled = true;
      const sentResponses: CloudRelayFrame[] = [];
      let localDispatchCalls = 0;
      const mutatingMethods = [
        'acp.installAgent',
        'acp.updateAgent',
        'acp.uninstallAgent',
        'acp.cancelAgentTask',
        'acp.setRegistryMirror'
      ];
      for (const method of mutatingMethods) {
        await handleIncomingRelayFrame(
          {
            stateStore: cloudState,
            nowFn: () => Date.now(),
            getUnlockedE2ee: () => undefined,
            sendRelayFrame: (f) => sentResponses.push(f),
            setRemoteDevices: () => {},
            handleSyncDeltaFrame: () => {},
            pendingRemoteRpcs: new Map(),
            getDispatchLocalRpc: () => async () => {
              localDispatchCalls += 1;
              return { ok: true };
            }
          },
          JSON.stringify({
            type: 'relay.rpc_request',
            requestId: `req-${method}`,
            sourceDeviceId: 'mobile-1',
            targetDeviceId: cloudState.getDeviceId(),
            method,
            params: { id: 'codex', mirror: 'npmmirror' }
          })
        );
      }
      expect(localDispatchCalls).toBe(0);
      expect(sentResponses).toHaveLength(5);
      for (const frame of sentResponses) {
        expect(frame.type).toBe('relay.rpc_response');
        if (frame.type === 'relay.rpc_response') {
          expect(frame.ok).toBe(false);
          expect(frame.error?.code).toBe(-32004);
          expect(frame.error?.message).toContain('E2EE_REQUIRED');
        }
      }
      // 11. Cloud Relay forwarding: acp.lifecycle.progress emitted during install reaches active /v1/relay WebSocket
      const relayFrames: CloudRelayFrame[] = [];
      const relayDataDir = path.join(root, 'relay-data');
      await mkdir(relayDataDir, { recursive: true });
      const daemonRelay = await startLocalDaemonFromEnv(
        { FUGUE_DATA_DIR: relayDataDir, FUGUE_DAEMON_PORT: '0' },
        {
          emitBeaconToStdout: false,
          autoResumeOnStartup: false,
          cloudServerUrl: 'https://cloud.example.test',
          cloudWebSocketFactory: () => {
            const ws = {
              readyState: 1,
              send: (raw: string) => {
                relayFrames.push(JSON.parse(raw) as CloudRelayFrame);
              },
              close: () => {},
              onopen: null as ((ev: unknown) => void) | null,
              onmessage: null as ((ev: { data?: unknown }) => void) | null,
              onclose: null as ((ev: unknown) => void) | null,
              onerror: null as ((ev: unknown) => void) | null
            };
            queueMicrotask(() => ws.onopen?.({}));
            return ws;
          },
          acpManagerResolveRegistryUrl: () => regUrl,
          acpManagerForceManagedRuntime: true,
          acpManagerSpawnImpl: createFakeNpmInstallSpawn(() => '1.0.0'),
          acpManagerHomeDir: fakeHome,
          acpManagerEnv: { PATH: '' },
          acpDiagnoseHealthImpl: async (target) => ({
            presetId: typeof target === 'string' ? target : (target.presetId ?? 'custom'),
            displayName: typeof target === 'string' ? target : (target.displayName ?? 'Codex'),
            command: typeof target === 'string' ? target : target.command,
            status: 'available',
            detail: 'ready'
          })
        }
      );
      try {
        await daemonRelay.providerVault.setCloudSession({
          serverUrl: 'https://cloud.example.test',
          accessToken: 'tok-relay',
          refreshToken: 'ref-relay',
          expiresAt: Date.now() + 3_600_000,
          user: {
            userId: 'u-relay',
            email: 'relay@example.test',
            displayName: 'Relay',
            providers: ['email'],
            createdAt: Date.now()
          }
        });
        await daemonRelay.cloudConnector.setHostRelay({ enabled: true });
        await daemonRelay.gateway.invokeRpcMethod('acp.installAgent', { id: 'codex' });
        const relayedProgress = relayFrames.filter(
          (f) => f.type === 'relay.event' && f.envelope?.payload.type === 'acp.lifecycle.progress'
        );
        expect(relayedProgress.length).toBeGreaterThanOrEqual(3);
      } finally {
        await daemonRelay.shutdown();
      }
    } finally {
      sseAbort.abort();
      await daemon.shutdown();
    }
  });
});
