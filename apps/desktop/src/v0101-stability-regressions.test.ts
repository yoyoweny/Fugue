import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '0.10.0',
    getPath: () => '/var/tmp',
    setName: () => undefined,
    setPath: () => undefined,
    commandLine: { appendSwitch: () => undefined }
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    decryptString: () => '',
    encryptString: () => Buffer.alloc(0)
  },
  shell: {
    openExternal: async () => undefined
  }
}));

vi.mock('electron-updater', () => ({
  autoUpdater: new EventEmitter()
}));

import { ElectronDaemonHost } from '../electron/daemon-host';
import {
  clearLastVaultRecoveryNotice,
  getLastVaultRecoveryNotice,
  resolveOrCreateVaultKeyWithNotice,
  type SafeStorageLike,
  type VaultRecoveryNotice
} from '../electron/keychain';
import { isAllowedAppNavigation } from '../electron/paths';
import { createOutputRingBuffer, spawnFallbackPtySession } from '../electron/pty-fallback';
import {
  ElectronUpdaterController,
  type AutoUpdaterLike
} from '../electron/updater';
import {
  formatDaemonRecoveryFailedBanner,
  formatVaultRecoveryNotice,
  StatusBannerBar
} from './app/StatusBannerBar';
import { AcpLifecycleProgressStrip } from './components/settings/providers/AcpLifecycleSections';
import {
  executeUninstallModalConfirm,
  invokeUninstallConfirmClick,
  UninstallManagedAgentModal
} from './components/settings/providers/UninstallManagedAgentModal';
import { getMessages } from './i18n';
import {
  computeSseReconnectDelayMs,
  MAX_SSE_RECONNECT_DELAY_MS,
  openSseSubscription
} from './services/daemon/sse-stream';
import { DaemonGatewayClient } from './services/daemon-client';
import type { UpdaterClient } from './services/updater-client';
import { createDemoWorkbenchSnapshot } from './state/demo-fixtures';
import {
  applyAcpLifecycleProgressEvent,
  uninstallAcpAgent,
  updateAcpAgent
} from './state/slices/acp-lifecycle-ops';
import { scheduleConvergentAcpRefresh } from './state/slices/acp-slice';
import type { WorkbenchStoreContext } from './state/slices/context';
import { hydrateLiveSession } from './state/slices/bootstrap-slice';
import { hydrateAgentHistory } from './state/slices/stream-events-slice';
import { WorkbenchStore } from './state/workbench-store';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearLastVaultRecoveryNotice();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

class FakeAutoUpdater extends EventEmitter implements AutoUpdaterLike {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  allowDowngrade = false;
  disableDifferentialDownload = false;
  channel: string | null = 'latest';
  allowPrerelease = false;
  failQuitAndInstall = false;

  async checkForUpdates(): Promise<unknown> {
    return null;
  }
  async downloadUpdate(): Promise<unknown> {
    this.emit('update-downloaded', { version: '0.10.1' });
    return [];
  }
  quitAndInstall(): void {
    if (this.failQuitAndInstall) {
      throw new Error('NSIS installer launch failed');
    }
  }
}

describe('v0.10.1 desktop & Electron stability regressions', () => {
  it('QA-P1-11: SSE stream applies capped exponential backoff and deduplicates repeated onError callbacks (no double-emit on HTTP 500)', async () => {
    expect(computeSseReconnectDelayMs(1_000, 1)).toBeGreaterThanOrEqual(1_000);
    expect(computeSseReconnectDelayMs(1_000, 1)).toBeLessThanOrEqual(1_400);
    expect(computeSseReconnectDelayMs(1_000, 4)).toBeGreaterThanOrEqual(8_000);
    expect(computeSseReconnectDelayMs(1_000, 10)).toBeLessThanOrEqual(MAX_SSE_RECONNECT_DELAY_MS);

    const errors: Error[] = [];
    let fetchCalls = 0;
    const sub = openSseSubscription(
      {
        baseUrl: 'http://127.0.0.1:4312',
        clientId: 'client-1',
        daemonToken: 'tok',
        defaultReconnectDelayMs: 5,
        defaultMaxReconnectAttempts: 3,
        defaultSseStaleTimeoutMs: 5_000,
        fetchImpl: async () => {
          fetchCalls += 1;
          return new Response(JSON.stringify({ message: 'Daemon restarting' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        }
      },
      {
        scope: 'all',
        onEnvelope: () => {},
        onError: (err) => errors.push(err),
        maxReconnectAttempts: 3,
        reconnectDelayMs: 5
      }
    );

    await sub.done;
    expect(fetchCalls).toBe(4);
    // Identical 503 error across 4 attempts (which previously emitted 8x!) must deduplicate to 1!
    expect(errors.length).toBe(1);
  });

  it('QA-P1-13: keychain records VaultRecoveryNotice & creates 0600 backup on legacy v2 POSIX migration and Windows DPAPI decrypt failure', () => {
    // 1. POSIX legacy v2 encrypted provider-credentials.json migration produces user-facing recovery notice
    const posixDir = makeTempDir('fugue-kc-posix-');
    writeFileSync(path.join(posixDir, 'vault-key.bin'), Buffer.from('legacy-key-bytes'));
    writeFileSync(
      path.join(posixDir, 'provider-credentials.json'),
      JSON.stringify({ version: 2, encrypted: 'deadbeef' }),
      'utf8'
    );
    const posixRes = resolveOrCreateVaultKeyWithNotice(posixDir, { platform: 'darwin', env: {} });
    expect(posixRes.vaultKey).toBeUndefined();
    expect(posixRes.recoveryNotice?.kind).toBe('legacy_v2_migrated');
    expect(posixRes.recoveryNotice?.backupFiles).toContain('provider-credentials.legacy-keychain.bak');
    expect(getLastVaultRecoveryNotice()?.kind).toBe('legacy_v2_migrated');

    // P2-4: Subsequent clean POSIX call (notice === null) MUST reset module-level lastVaultRecoveryNotice to null!
    const posixCleanRes = resolveOrCreateVaultKeyWithNotice(posixDir, { platform: 'darwin', env: {} });
    expect(posixCleanRes.recoveryNotice).toBeNull();
    expect(getLastVaultRecoveryNotice()).toBeNull();

    // 2. Windows DPAPI decrypt failure preserves vault-key.bin, writes safety backup, and records recovery notice
    const winDir = makeTempDir('fugue-kc-win-');
    const originalBytes = Buffer.from('encrypted-dpapi-blob-original');
    writeFileSync(path.join(winDir, 'vault-key.bin'), originalBytes);
    const failingStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      decryptString: () => {
        throw new Error('DPAPI access denied');
      },
      encryptString: () => Buffer.from('x')
    };
    const winRes = resolveOrCreateVaultKeyWithNotice(winDir, {
      platform: 'win32',
      env: {},
      safeStorage: failingStorage
    });
    expect(winRes.vaultKey).toBeUndefined();
    expect(winRes.recoveryNotice?.kind).toBe('dpapi_decrypt_failed');
    expect(winRes.recoveryNotice?.backupFiles.length).toBe(1);
    expect(existsSync(path.join(winDir, 'vault-key.bin'))).toBe(true);
    expect(readFileSync(path.join(winDir, 'vault-key.bin'))).toEqual(originalBytes);
    expect(readdirSync(winDir).some((f) => f.startsWith('vault-key.decrypt-failed'))).toBe(true);

    // P2-2: Repeated Windows DPAPI decrypt failures on unchanged vault-key.bin MUST NOT pile up duplicate .bak files!
    const winRes2 = resolveOrCreateVaultKeyWithNotice(winDir, {
      platform: 'win32',
      env: {},
      safeStorage: failingStorage
    });
    const winRes3 = resolveOrCreateVaultKeyWithNotice(winDir, {
      platform: 'win32',
      env: {},
      safeStorage: failingStorage
    });
    expect(winRes2.recoveryNotice?.backupFiles).toEqual(winRes.recoveryNotice?.backupFiles);
    expect(winRes3.recoveryNotice?.backupFiles).toEqual(winRes.recoveryNotice?.backupFiles);
    const decryptFailedBackups = readdirSync(winDir).filter((f) =>
      f.startsWith('vault-key.decrypt-failed')
    );
    expect(decryptFailedBackups.length).toBe(1);
  });

  it('QA-P1-03 UI: UninstallManagedAgentModal defaults purgeOfficialConfig to unchecked with warning when externalBinaryPath coexists', () => {
    const htmlWithExternal = renderToStaticMarkup(
      createElement(UninstallManagedAgentModal, {
        open: true,
        locale: 'en',
        displayName: 'OpenCode',
        managedSizeBytes: 5 * 1024 * 1024,
        externalBinaryPath: '/usr/local/bin/opencode',
        removableConfigPaths: ['/var/tmp/home/.opencode'],
        busy: false,
        onCancel: () => {},
        onConfirm: () => {}
      })
    );
    expect(htmlWithExternal).toContain('/usr/local/bin/opencode');
    expect(htmlWithExternal).toContain('Unchecked by default');
    expect(htmlWithExternal).not.toContain('checked=""');

    const htmlManagedOnly = renderToStaticMarkup(
      createElement(UninstallManagedAgentModal, {
        open: true,
        locale: 'en',
        displayName: 'OpenCode',
        managedSizeBytes: 5 * 1024 * 1024,
        removableConfigPaths: ['/var/tmp/home/.opencode'],
        busy: false,
        onCancel: () => {},
        onConfirm: () => {}
      })
    );
    expect(htmlManagedOnly).toContain('checked=""');
  });

  it('QA-P2-01 & QA-P2-02: ElectronUpdaterController recovers cleanly on quitAndInstall failure and channel switch resets ready state', async () => {
    const fakeUpdater = new FakeAutoUpdater();
    fakeUpdater.failQuitAndInstall = true;
    const recovered = vi.fn(async () => {});
    const controller = new ElectronUpdaterController(async () => {}, {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: fakeUpdater,
      platform: 'linux',
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => {},
      onInstallFailedRecovery: recovered
    });

    await controller.downloadUpdate();
    await expect(controller.installAndRestart()).rejects.toThrow(/NSIS installer launch failed/);
    expect(recovered).toHaveBeenCalledTimes(1);

    // Channel switch resets WorkbenchStore ready updateState so next checkForUpdate runs!
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    let checkCalls = 0;
    const mockUpdater: UpdaterClient = {
      supported: true,
      getAppVersion: async () => '0.10.0',
      checkForUpdate: async () => {
        checkCalls += 1;
        return { version: '0.10.1-beta.1', currentVersion: '0.10.0' };
      },
      downloadUpdate: async () => {},
      installAndRestart: async () => {}
    };
    store.setUpdaterClient(mockUpdater);
    store.setAutoDownloadUpdates(true);
    store.resetUpdateStateForChannelSwitch('beta');
    await store.checkForUpdate({ silent: false, source: 'settings' });
    expect(store.getSnapshot().updateState.status).toBe('ready');

    // Without reset, checkForUpdate is blocked by ready status
    await store.checkForUpdate({ silent: false, source: 'settings' });
    expect(checkCalls).toBe(1);

    // Switching channel resets updateState to idle, unblocking next check!
    store.resetUpdateStateForChannelSwitch('stable');
    expect(store.getSnapshot().updateState.status).toBe('idle');
    await store.checkForUpdate({ silent: false, source: 'settings' });
    expect(checkCalls).toBe(2);
    expect(store.getSnapshot().updateState.status).toBe('up-to-date');
    store.dispose();
  });

  it('QA-P2-03: hydrateAgentHistory surfaces errors in statusBanner instead of silently swallowing', async () => {
    let banner: string | undefined;
    const fakeClient = {
      getSessionHistory: vi.fn(async () => {
        throw new Error('SQLite disk I/O error');
      })
    };
    const fakeCtx = {
      getClient: () => fakeClient,
      getState: () => ({ connectionMode: 'live', statusBanner: banner }),
      isDisposed: () => false,
      preferChineseLocale: () => false,
      hydratedAgents: new Set<string>(),
      setState: (updater: (prev: { statusBanner?: string }) => { statusBanner?: string }) => {
        banner = updater({ statusBanner: banner }).statusBanner;
      }
    };

    await hydrateAgentHistory(fakeCtx as never, 'proj-1', 'agent-1');
    expect(banner).toContain('Failed to load conversation history');
    expect(banner).toContain('SQLite disk I/O error');
  });

  it('Blind-Audit P1-1 & P2-1: daemon host recovers cleanly after stopForUpdate or terminate on quitAndInstall failure, refreshes vault notice unconditionally, and surfaces recovery failures', async () => {
    const dataDir = makeTempDir('fugue-daemon-recovery-');
    let spawnCount = 0;
    let nextSpawnFails = false;
    const vaultNotices: Array<VaultRecoveryNotice | null> = [
      {
        kind: 'legacy_v2_migrated',
        message: 'migrated',
        backupFiles: ['provider-credentials.legacy-keychain.bak'],
        detectedAt: 1_000
      },
      null,
      null
    ];

    const fakeSpawn = (() => {
      spawnCount += 1;
      const port = 44_100 + spawnCount;
      const child = new EventEmitter() as unknown as ChildProcess & {
        stdout: PassThrough;
        stderr: PassThrough;
        exitCode: number | null;
        signalCode: NodeJS.Signals | null;
        kill: (sig?: NodeJS.Signals | number) => boolean;
      };
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.exitCode = null;
      child.signalCode = null;
      child.kill = () => {
        if (child.exitCode === null) {
          child.exitCode = 0;
          setImmediate(() => {
            child.emit('exit', 0, null);
            child.emit('close', 0, null);
          });
        }
        return true;
      };
      if (nextSpawnFails) {
        setImmediate(() => child.emit('error', new Error('spawn ENOENT')));
      } else {
        setImmediate(() => {
          child.stdout.write(`${JSON.stringify({ port, status: 'ready' })}\n`);
        });
      }
      return child;
    }) as unknown as typeof import('node:child_process').spawn;

    const host = new ElectronDaemonHost({
      spawnImpl: fakeSpawn,
      resolveScriptPath: () => path.join(dataDir, 'daemon.mjs'),
      resolveDataDir: () => dataDir,
      resolveVaultKey: () => ({ recoveryNotice: vaultNotices.shift() ?? null }),
      getAppVersion: () => '0.10.1',
      isPackaged: () => true,
      handshakeTimeoutMs: 2_000
    });

    const firstConn = await host.ensureStarted();
    expect(firstConn.port).toBe(44_101);
    expect(host.getVaultRecoveryNotice()?.kind).toBe('legacy_v2_migrated');

    // Simulate quitAndInstall throwing after stopForUpdate() -> recovery restarts daemon & clears stale vault notice (P2-1)
    const fakeUpdater = new FakeAutoUpdater();
    fakeUpdater.failQuitAndInstall = true;
    const updater = new ElectronUpdaterController(() => host.stopForUpdate(), {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: fakeUpdater,
      platform: 'linux',
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => {},
      onInstallFailedRecovery: async () => {
        await host.resumeAfterAbortedShutdown();
      }
    });

    await updater.downloadUpdate();
    await expect(updater.installAndRestart()).rejects.toThrow(/NSIS installer launch failed/);

    const recoveredConn = await host.getConnection();
    expect(recoveredConn.port).toBe(44_102);
    expect(host.getVaultRecoveryNotice()).toBeNull();

    // Even after hard terminate() (exiting = true), resumeAfterAbortedShutdown() resets exiting and restarts!
    await host.terminate();
    await expect(host.getConnection()).rejects.toThrow(/shutting down/i);
    const revivedConn = await host.resumeAfterAbortedShutdown();
    expect(revivedConn.port).toBe(44_103);

    // If recovery itself fails, updater MUST NOT swallow it with .catch(() => undefined)
    nextSpawnFails = true;
    await updater.downloadUpdate();
    await expect(updater.installAndRestart()).rejects.toThrow(/Local daemon recovery also failed.*ENOENT/);
    await host.terminate();
  });

  it('Blind-Audit P1-1 & P1-2: StatusBannerBar renders only high-priority systemAlerts with kind-specific actions, never routine statusBanner', () => {
    const notice: VaultRecoveryNotice = {
      kind: 'dpapi_decrypt_failed',
      message: 'raw english fallback',
      backupFiles: ['vault-key.decrypt-failed.bak'],
      detectedAt: 1_000
    };
    const zhText = formatVaultRecoveryNotice(notice, 'zh-CN');
    const enText = formatVaultRecoveryNotice(notice, 'en');
    expect(zhText).toContain('未能解锁本地凭证密钥库');
    expect(zhText).toContain('vault-key.decrypt-failed.bak');
    expect(enText).toContain('Could not unlock the local credential vault key');
    expect(enText).toContain('vault-key.decrypt-failed.bak');
    expect(formatDaemonRecoveryFailedBanner('boom', 'zh-CN')).toContain('本地服务恢复失败：boom');

    // Routine statusBanner writes MUST NOT populate systemAlerts or overwrite vault-recovery alert!
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    store.setStatusBanner('Created New Chat');
    expect(store.getSnapshot().systemAlerts).toEqual([]);
    store.upsertSystemAlert({
      id: 'vault-recovery',
      kind: 'vault-recovery',
      noticeKind: 'dpapi_decrypt_failed',
      backupFiles: ['vault-key.decrypt-failed.bak'],
      createdAt: 1_000
    });
    store.setStatusBanner('Switched model');
    expect(store.getSnapshot().systemAlerts.length).toBe(1);
    expect(store.getSnapshot().systemAlerts[0]!.kind).toBe('vault-recovery');

    // Priority order: daemon-recovery outranks vault-recovery outranks history-error
    store.upsertSystemAlert({
      id: 'history-error',
      kind: 'history-error',
      projectId: 'p1',
      agentId: 'a1',
      detail: 'DB busy',
      createdAt: 2_000
    });
    store.upsertSystemAlert({
      id: 'daemon-recovery',
      kind: 'daemon-recovery',
      detail: 'spawn ENOENT',
      createdAt: 3_000
    });
    expect(store.getSnapshot().systemAlerts.map((a) => a.kind)).toEqual([
      'daemon-recovery',
      'vault-recovery',
      'history-error'
    ]);

    // Kind-specific buttons: vault-recovery -> Open Settings + Close ONLY
    const htmlVault = renderToStaticMarkup(
      createElement(StatusBannerBar, {
        alerts: [store.getSnapshot().systemAlerts[1]!],
        locale: 'zh-CN',
        m: getMessages('zh-CN'),
        onOpenSettings: () => {},
        onRestartDaemon: () => {},
        onRetryHistory: () => {},
        onDismiss: () => {}
      })
    );
    expect(htmlVault).toContain('data-testid="global-status-banner"');
    expect(htmlVault).toContain('data-alert-kind="vault-recovery"');
    expect(htmlVault).toContain('data-testid="alert-action-open-settings"');
    expect(htmlVault).not.toContain('alert-action-restart-daemon');
    expect(htmlVault).not.toContain('alert-action-retry-history');

    // daemon-recovery -> Retry Restart Service + Close ONLY
    const htmlDaemon = renderToStaticMarkup(
      createElement(StatusBannerBar, {
        alerts: [store.getSnapshot().systemAlerts[0]!],
        locale: 'zh-CN',
        m: getMessages('zh-CN'),
        onOpenSettings: () => {},
        onRestartDaemon: () => {},
        onRetryHistory: () => {},
        onDismiss: () => {}
      })
    );
    expect(htmlDaemon).toContain('data-alert-kind="daemon-recovery"');
    expect(htmlDaemon).toContain('data-testid="alert-action-restart-daemon"');
    expect(htmlDaemon).not.toContain('alert-action-open-settings');
    expect(htmlDaemon).not.toContain('alert-action-retry-history');

    // history-error -> Retry Load + Close ONLY
    const htmlHistory = renderToStaticMarkup(
      createElement(StatusBannerBar, {
        alerts: [store.getSnapshot().systemAlerts[2]!],
        locale: 'zh-CN',
        m: getMessages('zh-CN'),
        onOpenSettings: () => {},
        onRestartDaemon: () => {},
        onRetryHistory: () => {},
        onDismiss: () => {}
      })
    );
    expect(htmlHistory).toContain('data-alert-kind="history-error"');
    expect(htmlHistory).toContain('data-testid="alert-action-retry-history"');
    expect(htmlHistory).not.toContain('alert-action-open-settings');
    expect(htmlHistory).not.toContain('alert-action-restart-daemon');

    // Empty alerts renders nothing
    const htmlEmpty = renderToStaticMarkup(
      createElement(StatusBannerBar, {
        alerts: [],
        locale: 'en',
        m: getMessages('en'),
        onOpenSettings: () => {},
        onRestartDaemon: () => {},
        onRetryHistory: () => {},
        onDismiss: () => {}
      })
    );
    expect(htmlEmpty).toBe('');
    store.dispose();
  });

  it('Blind-Audit P0-1: rebindDaemonConnection rebinds client & SSE to new ephemeral port/token while preserving drafts and dismissing daemon-recovery alert', async () => {
    const receivedAuthHeaders: Array<string | undefined> = [];
    let sseRequests = 0;
    const server = createServer((req, res) => {
      receivedAuthHeaders.push(req.headers.authorization);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'POST' && url.pathname === '/rpc') {
        let body = '';
        req.on('data', (c) => {
          body += String(c);
        });
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { id?: number | string };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: parsed.id ?? 1,
              result: { ok: true, status: 'ready', timestamp: Date.now() }
            })
          );
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/events') {
        sseRequests += 1;
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        });
        res.write(': connected\n\n');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock daemon');
    const newConn = {
      port: addr.port,
      daemonToken: 'tok_rebound_new_port',
      baseUrl: `http://127.0.0.1:${addr.port}`
    };

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    store.setComposerDraft('agent:agent-1', 'Unsent draft text preserved across daemon restart');
    store.upsertSystemAlert({
      id: 'daemon-recovery',
      kind: 'daemon-recovery',
      detail: 'old error',
      createdAt: 1_000
    });

    try {
      await store.rebindDaemonConnection(newConn);
      await new Promise((r) => setTimeout(r, 40));

      const snap = store.getSnapshot();
      expect(snap.connectionMode).toBe('live');
      expect(snap.daemonInfo).toEqual(newConn);
      expect(snap.draftsByKey['agent:agent-1']).toBe(
        'Unsent draft text preserved across daemon restart'
      );
      expect(snap.systemAlerts.some((a) => a.id === 'daemon-recovery')).toBe(false);
      expect(receivedAuthHeaders).toContain('Bearer tok_rebound_new_port');
      expect(sseRequests).toBeGreaterThanOrEqual(1);
    } finally {
      store.dispose();
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    }
  });

  it('Blind-Audit P2-3 (Electron): ElectronUpdaterController channelEpoch discards stale-channel update-downloaded and blocks prerelease on stable', async () => {
    let resolveDownload!: () => void;
    const controlledUpdater = new FakeAutoUpdater();
    controlledUpdater.downloadUpdate = () =>
      new Promise<unknown>((res) => {
        resolveDownload = () => res([]);
      });
    const controller = new ElectronUpdaterController(async () => {}, {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: controlledUpdater,
      platform: 'linux',
      readPersistedChannel: () => 'beta',
      writePersistedChannel: () => {}
    });

    const dlP = controller.downloadUpdate();
    // User switches channel beta -> stable while beta download is in flight
    controller.setChannel('stable');
    controlledUpdater.emit('update-downloaded', { version: '0.11.0-beta.1' });
    resolveDownload();
    await expect(dlP).rejects.toThrow(/channel changed/i);

    // Prerelease package emitted on stable channel must also be rejected!
    const stableUpdater = new FakeAutoUpdater();
    stableUpdater.downloadUpdate = async () => {
      stableUpdater.emit('update-downloaded', { version: '0.11.0-beta.2' });
      return [];
    };
    const stableCtrl = new ElectronUpdaterController(async () => {}, {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: stableUpdater,
      platform: 'linux',
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => {}
    });
    await expect(stableCtrl.downloadUpdate()).rejects.toThrow(/prerelease.*stable/i);
  });

  it('Blind-Audit P2-3: settings-updater channelEpoch prevents stale in-flight checkForUpdate and downloadUpdate from overwriting state after channel switch', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    let resolveStaleCheck!: (val: { version: string; currentVersion: string } | null) => void;
    let resolveStaleDownload!: () => void;
    const mockUpdater: UpdaterClient = {
      supported: true,
      getAppVersion: async () => '0.10.0',
      checkForUpdate: () =>
        new Promise((res) => {
          resolveStaleCheck = res;
        }),
      downloadUpdate: () =>
        new Promise((res) => {
          resolveStaleDownload = res;
        }),
      installAndRestart: async () => {}
    };
    store.setUpdaterClient(mockUpdater);

    // 1. Stale checkForUpdate resolves AFTER channel switch -> must NOT overwrite idle state
    const checkP = store.checkForUpdate({ silent: false, source: 'settings' });
    expect(store.getSnapshot().updateState.status).toBe('checking');
    store.resetUpdateStateForChannelSwitch();
    expect(store.getSnapshot().updateState.status).toBe('idle');
    resolveStaleCheck({ version: '0.99.0-beta.1', currentVersion: '0.10.0' });
    await checkP;
    expect(store.getSnapshot().updateState.status).toBe('idle');
    expect(store.getSnapshot().updateState.latestVersion).toBeUndefined();

    // 2. Stale downloadUpdate resolves AFTER channel switch -> must NOT overwrite idle state to ready
    const downloadP = store.downloadUpdate({ silent: false });
    expect(store.getSnapshot().updateState.status).toBe('downloading');
    store.resetUpdateStateForChannelSwitch();
    expect(store.getSnapshot().updateState.status).toBe('idle');
    resolveStaleDownload();
    await downloadP;
    expect(store.getSnapshot().updateState.status).toBe('idle');
    store.dispose();
  });

  it('Blind-Audit P2-5: fallback PTY child binds stdin error listener preventing uncaught async EPIPE', () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = new EventEmitter() as unknown as ChildProcess & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      exitCode: number | null;
      signalCode: NodeJS.Signals | null;
      kill: () => boolean;
    };
    child.stdin = stdin;
    child.stdout = stdout;
    child.stderr = stderr;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => true;

    const outputs: string[] = [];
    const exits: Array<number | null> = [];
    const session = spawnFallbackPtySession({
      sessionId: 'pty-epipe-test',
      shell: '/bin/sh',
      args: [],
      cwd: '/var/tmp',
      env: {},
      ring: createOutputRingBuffer(),
      emitOutput: (data) => outputs.push(data),
      emitExit: (code) => exits.push(code),
      spawnImpl: (() => child) as unknown as typeof import('node:child_process').spawn
    });

    // Must have attached an error listener on stdin so async EPIPE never throws uncaught!
    expect(stdin.listenerCount('error')).toBeGreaterThan(0);
    expect(() => stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).not.toThrow();
    stdin.destroy();
    expect(() => session.write('echo hello\n')).not.toThrow();

    // P1-3: child 'error' (e.g. spawn ENOENT) MUST NOT crash main process and emits readable output + single exit!
    expect(child.listenerCount('error')).toBeGreaterThan(0);
    expect(() => child.emit('error', Object.assign(new Error('spawn /bin/sh ENOENT'), { code: 'ENOENT' }))).not.toThrow();
    expect(session.alive).toBe(false);
    expect(outputs.join('')).toContain('ENOENT');
    expect(exits).toEqual([null]);
    // Subsequent exit event must not double-emit
    child.emit('exit', 1);
    expect(exits).toEqual([null]);
    session.kill();
  });

  it('Final Blind-Audit P1-1 & P1-2: async updater error after quitAndInstall triggers idempotent recovery & resets installingUpdate, and hydrateLiveSession clears transient alerts while keeping vault-recovery', async () => {
    // 1) P1-1: quitAndInstall() returns cleanly without throwing, then native updater asynchronously emits 'error'
    const asyncErrUpdater = new FakeAutoUpdater();
    let recoveryRuns = 0;
    const asyncCtrl = new ElectronUpdaterController(async () => {}, {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: asyncErrUpdater,
      platform: 'darwin',
      isMacDeveloperIdSigned: () => true,
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => {},
      onInstallFailedRecovery: async () => {
        recoveryRuns += 1;
      }
    });

    await asyncCtrl.downloadUpdate();
    await asyncCtrl.installAndRestart();
    // Simulate Squirrel.Mac / NSIS async failure AFTER quitAndInstall returned
    asyncErrUpdater.emit('error', new Error('Squirrel.Mac shipit failed asynchronously'));
    asyncErrUpdater.emit('error', new Error('duplicate error event'));
    await new Promise((r) => setTimeout(r, 20));
    expect(recoveryRuns).toBe(1);

    // installingUpdate MUST have been reset so a subsequent install attempt proceeds!
    await asyncCtrl.downloadUpdate();
    asyncErrUpdater.failQuitAndInstall = true;
    await expect(asyncCtrl.installAndRestart()).rejects.toThrow(/NSIS installer launch failed/);
    expect(recoveryRuns).toBe(2);

    // 2) P1-2: hydrateLiveSession() clears daemon-recovery & history-error while preserving vault-recovery
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'POST' && url.pathname === '/rpc') {
        let body = '';
        req.on('data', (c) => {
          body += String(c);
        });
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { id?: number | string; method?: string };
          let result: unknown = {};
          if (parsed.method === 'gateway.ping') {
            result = { ok: true, status: 'ready', timestamp: Date.now() };
          } else if (parsed.method === 'project.list' || parsed.method === 'agent.list') {
            result = [];
          } else {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'unsupported in minimal mock' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 1, result }));
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(': connected\n\n');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock daemon');

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    store.upsertSystemAlert({
      id: 'daemon-recovery',
      kind: 'daemon-recovery',
      detail: 'down',
      createdAt: 1_000
    });
    store.upsertSystemAlert({
      id: 'vault-recovery',
      kind: 'vault-recovery',
      noticeKind: 'legacy_v2_migrated',
      backupFiles: ['provider-credentials.legacy-keychain.bak'],
      createdAt: 1_000
    });
    store.upsertSystemAlert({
      id: 'history-error',
      kind: 'history-error',
      projectId: 'p1',
      agentId: 'a1',
      detail: 'err',
      createdAt: 1_000
    });
    expect(store.getSnapshot().systemAlerts.length).toBe(3);

    try {
      const conn = {
        port: addr.port,
        daemonToken: 'tok_live_hydrate',
        baseUrl: `http://127.0.0.1:${addr.port}`
      };
      const client = new DaemonGatewayClient({
        baseUrl: conn.baseUrl,
        daemonToken: conn.daemonToken
      });
      await hydrateLiveSession(
        (store as unknown as { ctx: Parameters<typeof hydrateLiveSession>[0] }).ctx,
        client,
        conn,
        'desktop-ipc'
      );
      const snap = store.getSnapshot();
      expect(snap.connectionMode).toBe('live');
      expect(snap.systemAlerts.map((a) => a.id)).toEqual(['vault-recovery']);
    } finally {
      store.dispose();
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    }
  });

  it('Final P1-1 & P1-2: packaged will-navigate ignores FUGUE_DEV_URL, emit(error)+throw shares single recovery promise, and async error updates renderer updateState', async () => {
    // 1) P1-1: isAllowedAppNavigation strictly ignores devUrl when isPackaged === true and blocks prefix-bypass origins
    expect(
      isAllowedAppNavigation('https://evil.example/app', {
        isPackaged: true,
        devUrl: 'https://evil.example'
      })
    ).toBe(false);
    expect(
      isAllowedAppNavigation('fugue://app/index.html', {
        isPackaged: true,
        devUrl: 'https://evil.example'
      })
    ).toBe(true);
    expect(isAllowedAppNavigation('fugue://app.evil.com/', { isPackaged: true })).toBe(false);
    expect(
      isAllowedAppNavigation('http://127.0.0.1:1420/chat', {
        isPackaged: false,
        devUrl: 'http://127.0.0.1:1420'
      })
    ).toBe(true);
    expect(
      isAllowedAppNavigation('http://127.0.0.1:14209/', {
        isPackaged: false,
        devUrl: 'http://127.0.0.1:1420'
      })
    ).toBe(false);

    // 2) P1-2a: emit('error') BEFORE sync throw inside quitAndInstall() awaits the SAME single-flight recovery promise
    const dualFailUpdater = new FakeAutoUpdater();
    dualFailUpdater.quitAndInstall = () => {
      dualFailUpdater.emit('error', new Error('Squirrel error emitted before throw'));
      throw new Error('quitAndInstall sync throw');
    };
    let recoveryCount = 0;
    let recoveryCompleted = false;
    const asyncErrorsOnDual: string[] = [];
    const dualCtrl = new ElectronUpdaterController(async () => {}, {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: dualFailUpdater,
      platform: 'darwin',
      isMacDeveloperIdSigned: () => true,
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => {},
      onInstallFailedRecovery: async () => {
        recoveryCount += 1;
        await new Promise((r) => setTimeout(r, 35));
        recoveryCompleted = true;
      },
      onAsyncInstallError: (msg) => asyncErrorsOnDual.push(msg)
    });

    await dualCtrl.downloadUpdate();
    await expect(dualCtrl.installAndRestart()).rejects.toThrow(/Squirrel error emitted before throw/);
    // Must NOT return before in-flight recovery finishes, and recovery runs strictly ONCE!
    expect(recoveryCompleted).toBe(true);
    expect(recoveryCount).toBe(1);
    expect(asyncErrorsOnDual).toEqual([]);

    // 3) P1-2b: async post-return emit('error') notifies onAsyncInstallError & transitions store updateState to error
    const postReturnUpdater = new FakeAutoUpdater();
    const asyncMessages: string[] = [];
    const postCtrl = new ElectronUpdaterController(async () => {}, {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: postReturnUpdater,
      platform: 'darwin',
      isMacDeveloperIdSigned: () => true,
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => {},
      onInstallFailedRecovery: async () => {},
      onAsyncInstallError: (msg) => asyncMessages.push(msg)
    });
    await postCtrl.downloadUpdate();
    await postCtrl.installAndRestart();
    postReturnUpdater.emit('error', new Error('Async NSIS helper crashed'));
    await new Promise((r) => setTimeout(r, 25));
    expect(asyncMessages.length).toBe(1);
    expect(asyncMessages[0]).toContain('Async NSIS helper crashed');

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    store.reportAsyncInstallError(asyncMessages[0]!);
    expect(store.getSnapshot().updateState.status).toBe('error');
    expect(store.getSnapshot().updateState.error).toContain('Async NSIS helper crashed');
    store.dispose();
  });

  it('Final Gate P1-2: quitAndInstall sync emit(error) without throw & error during beforeInstallShutdown both run ordered recovery and reject', async () => {
    // 1) quitAndInstall synchronously emits 'error' WITHOUT throwing
    const emitOnlyUpdater = new FakeAutoUpdater();
    emitOnlyUpdater.quitAndInstall = () => {
      emitOnlyUpdater.emit('error', new Error('Squirrel sync emit without throw'));
    };
    let emitOnlyRecoveries = 0;
    let emitOnlyRecoveryDone = false;
    const emitOnlyAsyncErrors: string[] = [];
    const emitOnlyCtrl = new ElectronUpdaterController(async () => {}, {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: emitOnlyUpdater,
      platform: 'darwin',
      isMacDeveloperIdSigned: () => true,
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => {},
      onInstallFailedRecovery: async () => {
        emitOnlyRecoveries += 1;
        await new Promise((r) => setTimeout(r, 25));
        emitOnlyRecoveryDone = true;
      },
      onAsyncInstallError: (msg) => emitOnlyAsyncErrors.push(msg)
    });
    await emitOnlyCtrl.downloadUpdate();
    await expect(emitOnlyCtrl.installAndRestart()).rejects.toThrow(/Squirrel sync emit without throw/);
    expect(emitOnlyRecoveryDone).toBe(true);
    expect(emitOnlyRecoveries).toBe(1);
    expect(emitOnlyAsyncErrors).toEqual([]);

    // 2) 'error' emitted during beforeInstallShutdown() must NOT race recovery against shutdown, and must skip quitAndInstall
    const duringShutdownUpdater = new FakeAutoUpdater();
    let quitCalled = false;
    duringShutdownUpdater.quitAndInstall = () => {
      quitCalled = true;
    };
    let shutdownFinished = false;
    let shutdownDoneBeforeRecovery = false;
    let duringShutdownRecoveries = 0;
    const duringShutdownCtrl = new ElectronUpdaterController(
      async () => {
        duringShutdownUpdater.emit('error', new Error('Updater errored mid-shutdown'));
        await new Promise((r) => setTimeout(r, 25));
        shutdownFinished = true;
      },
      {
        app: { isPackaged: true, getVersion: () => '0.10.0' },
        autoUpdater: duringShutdownUpdater,
        platform: 'darwin',
        isMacDeveloperIdSigned: () => true,
        readPersistedChannel: () => 'stable',
        writePersistedChannel: () => {},
        onInstallFailedRecovery: async () => {
          shutdownDoneBeforeRecovery = shutdownFinished;
          duringShutdownRecoveries += 1;
        }
      }
    );
    await duringShutdownCtrl.downloadUpdate();
    await expect(duringShutdownCtrl.installAndRestart()).rejects.toThrow(
      /Updater errored mid-shutdown/
    );
    expect(shutdownDoneBeforeRecovery).toBe(true);
    expect(duringShutdownRecoveries).toBe(1);
    expect(quitCalled).toBe(false);
  });

  it('Final Gate P1-2b: stable channel filters 0.11.0-beta.1 prerelease and concurrent channel-switch checks avoid EventEmitter cross-talk', async () => {
    // 1) stable channel must never advertise prerelease versions like 0.11.0-beta.1
    const prereleaseUpdater = new FakeAutoUpdater();
    prereleaseUpdater.checkForUpdates = async () => {
      const info = { version: '0.11.0-beta.1' };
      prereleaseUpdater.emit('update-available', info);
      return { isUpdateAvailable: true, updateInfo: info };
    };
    const stableCtrl = new ElectronUpdaterController(async () => {}, {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: prereleaseUpdater,
      platform: 'darwin',
      isMacDeveloperIdSigned: () => true,
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => {}
    });
    expect(await stableCtrl.checkForUpdate()).toBeNull();

    // 2) Concurrent channel switch: old beta check emitting update-available must not pollute new stable check
    const raceUpdater = new FakeAutoUpdater();
    let callIdx = 0;
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let secondStarted!: () => void;
    const secondStartedP = new Promise<void>((res) => {
      secondStarted = res;
    });
    raceUpdater.checkForUpdates = async () => {
      const idx = ++callIdx;
      if (idx === 1) {
        await new Promise<void>((res) => {
          releaseFirst = res;
        });
        const leakedInfo = { version: '0.10.9' };
        raceUpdater.emit('update-available', leakedInfo);
        return { isUpdateAvailable: true, updateInfo: leakedInfo };
      }
      secondStarted();
      await new Promise<void>((res) => {
        releaseSecond = res;
      });
      return { isUpdateAvailable: false, updateInfo: { version: '0.10.0' } };
    };

    const raceCtrl = new ElectronUpdaterController(async () => {}, {
      app: { isPackaged: true, getVersion: () => '0.10.0' },
      autoUpdater: raceUpdater,
      platform: 'darwin',
      isMacDeveloperIdSigned: () => true,
      readPersistedChannel: () => 'beta',
      writePersistedChannel: () => {}
    });
    const firstCheckP = raceCtrl.checkForUpdate();
    raceCtrl.setChannel('stable');
    const secondCheckP = raceCtrl.checkForUpdate();
    await secondStartedP;
    releaseFirst();
    await new Promise((r) => setTimeout(r, 10));
    releaseSecond();

    expect(await firstCheckP).toBeNull();
    expect(await secondCheckP).toBeNull();
  });

  it('Final Gate P1-3: renderer settings-updater filters 0.11.0-beta.1 on stable channel, allows 0.10.2+build-1 metadata, and accepts beta after channel switch', async () => {
    let nextCandidate = { version: '0.11.0-beta.1', currentVersion: '0.10.0' };
    const stubUpdater: UpdaterClient = {
      supported: true,
      getAppVersion: async () => '0.10.0',
      getUpdateChannel: async () => 'stable',
      checkForUpdate: async () => nextCandidate,
      downloadUpdate: async () => {},
      installAndRestart: async () => {}
    };

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    try {
      store.setAutoDownloadUpdates(false);
      store.setUpdaterClient(stubUpdater);
      store.resetUpdateStateForChannelSwitch('stable');
      expect(store.getSnapshot().updateState.channel).toBe('stable');

      // 1) stable channel filters out prerelease 0.11.0-beta.1
      await store.checkForUpdate({ silent: false, source: 'settings' });
      expect(store.getSnapshot().updateState.status).toBe('up-to-date');
      expect(store.getSnapshot().updateState.latestVersion).toBeUndefined();

      // 2) stable channel accepts SemVer build metadata containing hyphen (0.10.2+build-1)
      nextCandidate = { version: '0.10.2+build-1', currentVersion: '0.10.0' };
      await store.checkForUpdate({ silent: false, source: 'settings', force: true });
      expect(store.getSnapshot().updateState.status).toBe('available');
      expect(store.getSnapshot().updateState.latestVersion).toBe('0.10.2+build-1');

      // 3) switching to beta channel records channel & accepts 0.11.0-beta.1
      store.resetUpdateStateForChannelSwitch('beta');
      expect(store.getSnapshot().updateState.channel).toBe('beta');
      nextCandidate = { version: '0.11.0-beta.1', currentVersion: '0.10.0' };
      await store.checkForUpdate({ silent: false, source: 'settings', force: true });
      expect(store.getSnapshot().updateState.status).toBe('available');
      expect(store.getSnapshot().updateState.latestVersion).toBe('0.11.0-beta.1');
    } finally {
      store.dispose();
    }
  });

  it('Final Gate ACP P1-1 & P1-2: updateAcpAgent cancel clears installProgress without failed phase, and late scheduleConvergentAcpRefresh is discarded by convergentRefreshSeq', async () => {
    const store = new WorkbenchStore(createDemoWorkbenchSnapshot());
    try {
      const ctx = (store as unknown as { ctx: WorkbenchStoreContext }).ctx;
      const baseAgent = store.getSnapshot().acpAgents[0]!;
      let listCallIdx = 0;
      let resolveFirstList!: (val: { agents: typeof store.getSnapshot extends () => { acpAgents: infer A } ? A : never }) => void;
      let resolveSecondList!: (val: { agents: typeof store.getSnapshot extends () => { acpAgents: infer A } ? A : never }) => void;
      const uninstallPayloads: unknown[] = [];

      const mockClient = {
        updateAcpAgent: async () => {
          throw new Error('Operation cancelled by user.');
        },
        uninstallAcpAgent: async (payload: unknown) => {
          uninstallPayloads.push(payload);
          return {
            ok: true,
            agent: { ...baseAgent, installState: 'not_installed' as const },
            removedPaths: [],
            freedBytes: 0
          };
        },
        listAcpAgents: async () => {
          listCallIdx += 1;
          if (listCallIdx === 1) {
            return new Promise((res) => {
              resolveFirstList = res as typeof resolveFirstList;
            });
          }
          return new Promise((res) => {
            resolveSecondList = res as typeof resolveSecondList;
          });
        }
      };

      ctx.setClient(mockClient as unknown as DaemonGatewayClient);
      ctx.setState((prev) => ({
        ...prev,
        connectionMode: 'live',
        acpAgents: [{ ...baseAgent, installState: 'installed_managed' }]
      }));

      // 1) P1-2: cancelling updateAcpAgent MUST clear installProgress (NEVER emit phase: 'failed')
      await expect(updateAcpAgent(ctx, { id: baseAgent.id })).rejects.toThrow(/cancelled/i);
      const afterCancel = store.getSnapshot().acpAgents.find((a) => a.id === baseAgent.id);
      expect(afterCancel?.installState).toBe('installed_managed');
      expect(afterCancel?.installProgress).toBeUndefined();

      // 2) P2-1: done progress transitions install -> installed_managed and uninstall -> not_installed immediately
      applyAcpLifecycleProgressEvent(ctx, {
        agentId: baseAgent.id,
        operation: 'install',
        phase: 'done',
        percent: 100,
        updatedAt: Date.now()
      });
      expect(store.getSnapshot().acpAgents.find((a) => a.id === baseAgent.id)?.installState).toBe(
        'installed_managed'
      );

      // 3) P2-2: uninstallAcpAgent omits purgeOfficialConfig when caller did not specify it
      await uninstallAcpAgent(ctx, { id: baseAgent.id });
      expect(uninstallPayloads).toEqual([{ id: baseAgent.id }]);

      // 4) P1-1: concurrent scheduleConvergentAcpRefresh — late seq 1 returning 'installing' MUST be discarded!
      listCallIdx = 0;
      scheduleConvergentAcpRefresh(ctx);
      scheduleConvergentAcpRefresh(ctx);
      expect(listCallIdx).toBe(2);

      // Second (fresher) refresh resolves FIRST with 'not_installed'
      resolveSecondList({ agents: [{ ...baseAgent, installState: 'not_installed' }] });
      await new Promise((r) => setTimeout(r, 15));
      expect(store.getSnapshot().acpAgents.find((a) => a.id === baseAgent.id)?.installState).toBe(
        'not_installed'
      );

      // First (stale) refresh resolves LATE with 'installing' -> MUST be discarded by convergentRefreshSeq!
      resolveFirstList({ agents: [{ ...baseAgent, installState: 'installing' }] });
      await new Promise((r) => setTimeout(r, 15));
      expect(store.getSnapshot().acpAgents.find((a) => a.id === baseAgent.id)?.installState).toBe(
        'not_installed'
      );

      // 5) Final Gate P1-2 & P2-1/P2-2: uninstall modal reject closes modal without unhandled rejection,
      //    uninstallAcpAgent failure rolls back optimistic 'uninstalling', and progress strip hides mirror switch on uninstall failure!
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      try {
        let modalOpen = true;
        let modalBusy = false;
        invokeUninstallConfirmClick(
          (purge) =>
            executeUninstallModalConfirm({
              onUninstallAgent: async () => {
                throw new Error('EACCES: file locked');
              },
              purgeOfficialConfig: purge,
              busy: modalBusy,
              setBusy: (v) => {
                modalBusy = v;
              },
              setOpen: (v) => {
                modalOpen = v;
              }
            }),
          true
        );
        // Also verify direct rejecting onConfirm callback does not emit unhandledRejection
        invokeUninstallConfirmClick(async () => {
          throw new Error('direct reject');
        }, false);
        await new Promise((r) => setTimeout(r, 25));
        expect(modalOpen).toBe(false);
        expect(modalBusy).toBe(false);
        expect(unhandled).toEqual([]);
      } finally {
        process.removeListener('unhandledRejection', onUnhandled);
      }

      // uninstallAcpAgent failure rolls back optimistic 'uninstalling' -> 'installed_managed' + phase:'failed'
      const failingClient = {
        ...mockClient,
        uninstallAcpAgent: async () => {
          throw new Error('disk busy');
        },
        listAcpAgents: async () => ({ agents: [] })
      };
      ctx.setClient(failingClient as unknown as DaemonGatewayClient);
      ctx.setState((prev) => ({
        ...prev,
        acpAgents: [{ ...baseAgent, installState: 'installed_managed' }]
      }));
      await expect(uninstallAcpAgent(ctx, { id: baseAgent.id })).rejects.toThrow(/disk busy/);
      const afterUninstallFail = store.getSnapshot().acpAgents.find((a) => a.id === baseAgent.id);
      expect(afterUninstallFail?.installState).toBe('installed_managed');
      expect(afterUninstallFail?.installProgress?.phase).toBe('failed');

      // Uninstall failure progress strip hides mirror retry button while retaining Retry button
      const uninstallFailHtml = renderToStaticMarkup(
        createElement(AcpLifecycleProgressStrip, {
          locale: 'zh-CN',
          mirror: 'official',
          progress: {
            agentId: baseAgent.id,
            operation: 'uninstall',
            phase: 'failed',
            percent: 0,
            error: 'disk busy',
            updatedAt: Date.now()
          },
          onRetry: () => {}
        })
      );
      expect(uninstallFailHtml).toContain('acp-retry-btn');
      expect(uninstallFailHtml).not.toContain('acp-retry-mirror-btn');
    } finally {
      store.dispose();
    }
  });

  it('Final Gate Updater P1-1: quitAndInstall emitting error via process.nextTick or Promise microtask runs single-flight recovery, rejects IPC, and unlocks installingUpdate', async () => {
    for (const mode of ['nextTick', 'microtask'] as const) {
      const updater = new FakeAutoUpdater();
      updater.quitAndInstall = () => {
        const err = new Error(`Squirrel error via ${mode}`);
        if (mode === 'nextTick') {
          process.nextTick(() => updater.emit('error', err));
        } else {
          void Promise.resolve().then(() => updater.emit('error', err));
        }
      };
      let recoveryCount = 0;
      let recoveryDone = false;
      const asyncErrors: string[] = [];
      const ctrl = new ElectronUpdaterController(async () => {}, {
        app: { isPackaged: true, getVersion: () => '0.10.0' },
        autoUpdater: updater,
        platform: 'darwin',
        isMacDeveloperIdSigned: () => true,
        readPersistedChannel: () => 'stable',
        writePersistedChannel: () => {},
        onInstallFailedRecovery: async () => {
          recoveryCount += 1;
          await new Promise((r) => setTimeout(r, 20));
          recoveryDone = true;
        },
        onAsyncInstallError: (msg) => asyncErrors.push(msg)
      });

      await ctrl.downloadUpdate();
      await expect(ctrl.installAndRestart()).rejects.toThrow(`Squirrel error via ${mode}`);
      expect(recoveryDone).toBe(true);
      expect(recoveryCount).toBe(1);
      expect(asyncErrors).toEqual([]);

      // installingUpdate MUST have been reset so a subsequent install attempt is NOT permanently deadlocked!
      await ctrl.downloadUpdate();
      updater.quitAndInstall = () => {};
      await expect(ctrl.installAndRestart()).resolves.toBeUndefined();
    }
  });
});
