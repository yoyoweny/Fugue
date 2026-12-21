import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '0.8.0',
    getPath: () => '/tmp',
    setName: () => undefined,
    setPath: () => undefined,
    commandLine: { appendSwitch: () => undefined }
  },
  safeStorage: {
    isEncryptionAvailable: () => {
      throw new Error('Production safeStorage must not be called in unit tests without explicit stub');
    },
    decryptString: () => {
      throw new Error('Production safeStorage must not be called in unit tests without explicit stub');
    },
    encryptString: () => {
      throw new Error('Production safeStorage must not be called in unit tests without explicit stub');
    }
  },
  shell: {
    openExternal: async () => undefined
  }
}));

vi.mock('electron-updater', () => ({
  autoUpdater: new EventEmitter()
}));

import { resolveOrCreateVaultKey, type SafeStorageLike } from '../electron/keychain';
import {
  configureMacMockKeychainIfUnsigned,
  hasDeveloperIdMacSignature,
  isDeveloperIdSignatureOutput,
  resolveMacAppBundlePath
} from '../electron/mac-codesign';
import { configureStableAppIdentity } from '../electron/paths';
import {
  ElectronUpdaterController,
  MANUAL_INSTALL_REQUIRED_PREFIX,
  type AutoUpdaterLike
} from '../electron/updater';
import {
  compareSemver,
  isNewerSemver,
  parseUpdaterError,
  type UpdaterClient
} from './services/updater-client';
import { createDemoWorkbenchSnapshot } from './state/demo-fixtures';
import { WorkbenchStore } from './state/workbench-store';

class FakeAutoUpdater extends EventEmitter implements AutoUpdaterLike {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  allowDowngrade = false;
  disableDifferentialDownload = false;
  channel: string | null = 'latest';
  allowPrerelease = false;

  checkCalls = 0;
  downloadCalls = 0;
  quitAndInstallCalls = 0;

  checkImpl: () => Promise<unknown> = async () => null;
  downloadImpl: () => Promise<unknown> = async () => [];

  async checkForUpdates(): Promise<unknown> {
    this.checkCalls += 1;
    return this.checkImpl();
  }

  async downloadUpdate(): Promise<unknown> {
    this.downloadCalls += 1;
    return this.downloadImpl();
  }

  quitAndInstall(): void {
    this.quitAndInstallCalls += 1;
  }
}

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('P0-1: macOS/Linux zero-keychain vault resolution & app identity', () => {
  it('never calls safeStorage on macOS or Linux and smoothly migrates legacy vault-key.bin + v2 encrypted credentials', () => {
    const dataDir = createTempDir('fugue-keychain-mac-');
    const keyPath = path.join(dataDir, 'vault-key.bin');
    const credsPath = path.join(dataDir, 'provider-credentials.json');
    const legacyKeyBytes = Buffer.from('legacy-macos-keychain-ciphertext');
    const legacyV2Json = JSON.stringify({
      version: 2,
      alg: 'aes-256-gcm',
      iv: 'aabbcc',
      tag: 'ddeeff',
      ciphertext: '112233'
    });
    writeFileSync(keyPath, legacyKeyBytes);
    writeFileSync(credsPath, legacyV2Json, 'utf8');

    const spyStorage: SafeStorageLike = {
      isEncryptionAvailable: vi.fn(() => true),
      decryptString: vi.fn(() => '0'.repeat(64)),
      encryptString: vi.fn(() => Buffer.from('enc'))
    };

    const macKey = resolveOrCreateVaultKey(dataDir, {
      platform: 'darwin',
      env: {},
      safeStorage: spyStorage
    });

    expect(macKey).toBeUndefined();
    expect(spyStorage.isEncryptionAvailable).not.toHaveBeenCalled();
    expect(spyStorage.decryptString).not.toHaveBeenCalled();
    expect(spyStorage.encryptString).not.toHaveBeenCalled();

    // Legacy files safely renamed with zero data destruction so daemon starts cleanly unlocked
    expect(existsSync(keyPath)).toBe(false);
    expect(existsSync(credsPath)).toBe(false);
    const keyBackup = path.join(dataDir, 'vault-key.legacy-keychain.bak');
    const credsBackup = path.join(dataDir, 'provider-credentials.legacy-keychain.bak');
    expect(existsSync(keyBackup)).toBe(true);
    expect(existsSync(credsBackup)).toBe(true);
    expect(readFileSync(keyBackup)).toEqual(legacyKeyBytes);
    expect(readFileSync(credsBackup, 'utf8')).toBe(legacyV2Json);
    expect(statSync(keyBackup).mode & 0o777).toBe(0o600);
    expect(statSync(credsBackup).mode & 0o777).toBe(0o600);

    // Plaintext v1 credentials on Linux/macOS are left untouched and safeStorage is never touched
    const v1Json = JSON.stringify({ openai: { apiKey: 'plain-v1-test' } });
    writeFileSync(credsPath, v1Json, { mode: 0o600 });
    const linuxKey = resolveOrCreateVaultKey(dataDir, {
      platform: 'linux',
      env: {},
      safeStorage: spyStorage
    });
    expect(linuxKey).toBeUndefined();
    expect(readFileSync(credsPath, 'utf8')).toBe(v1Json);
    expect(spyStorage.isEncryptionAvailable).not.toHaveBeenCalled();
  });

  it('honors explicit FUGUE_VAULT_KEY override without touching legacy files or safeStorage', () => {
    const dataDir = createTempDir('fugue-keychain-env-');
    const keyPath = path.join(dataDir, 'vault-key.bin');
    const credsPath = path.join(dataDir, 'provider-credentials.json');
    writeFileSync(keyPath, Buffer.from('keep-me'));
    writeFileSync(credsPath, JSON.stringify({ version: 2, ciphertext: 'keep' }), 'utf8');

    const explicitKey = 'ABCDEF0123456789'.repeat(4);
    const spyStorage: SafeStorageLike = {
      isEncryptionAvailable: vi.fn(() => true),
      decryptString: vi.fn(() => ''),
      encryptString: vi.fn(() => Buffer.alloc(0))
    };

    const resolved = resolveOrCreateVaultKey(dataDir, {
      platform: 'darwin',
      env: { FUGUE_VAULT_KEY: explicitKey },
      safeStorage: spyStorage
    });

    expect(resolved).toBe(explicitKey.toLowerCase());
    expect(existsSync(keyPath)).toBe(true);
    expect(existsSync(credsPath)).toBe(true);
    expect(spyStorage.isEncryptionAvailable).not.toHaveBeenCalled();
  });

  it('retains silent DPAPI safeStorage support on Windows', () => {
    const dataDir = createTempDir('fugue-keychain-win-');
    let storedPlain = '';
    const winStorage: SafeStorageLike = {
      isEncryptionAvailable: vi.fn(() => true),
      encryptString: vi.fn((plain: string) => {
        storedPlain = plain;
        return Buffer.from(`dpapi:${plain}`, 'utf8');
      }),
      decryptString: vi.fn((buf: Buffer) => buf.toString('utf8').replace(/^dpapi:/, ''))
    };

    const created = resolveOrCreateVaultKey(dataDir, {
      platform: 'win32',
      env: {},
      safeStorage: winStorage
    });
    expect(created).toMatch(/^[0-9a-f]{64}$/);
    expect(created).toBe(storedPlain);

    const reloaded = resolveOrCreateVaultKey(dataDir, {
      platform: 'win32',
      env: {},
      safeStorage: winStorage
    });
    expect(reloaded).toBe(created);
  });

  it('normalizes app name to Fugue while preserving legacy @fugue/desktop userData on upgrades', () => {
    const appDataDir = createTempDir('fugue-userdata-');
    const legacyDir = path.join(appDataDir, '@fugue', 'desktop');
    mkdirSync(legacyDir, { recursive: true });

    let appliedName = '';
    let appliedUserData = '';
    const mockApp = {
      getPath: (name: 'appData' | 'userData') => (name === 'appData' ? appDataDir : legacyDir),
      setName: (name: string) => {
        appliedName = name;
      },
      setPath: (_name: 'userData', value: string) => {
        appliedUserData = value;
      }
    };

    const upgradeUserData = configureStableAppIdentity(mockApp);
    expect(appliedName).toBe('Fugue');
    expect(upgradeUserData).toBe(legacyDir);
    expect(appliedUserData).toBe(legacyDir);

    // Fresh install with no legacy directory uses canonical `<appData>/Fugue`
    const freshAppData = createTempDir('fugue-userdata-fresh-');
    const freshUserData = configureStableAppIdentity({
      ...mockApp,
      getPath: () => freshAppData
    });
    expect(freshUserData).toBe(path.join(freshAppData, 'Fugue'));
  });

  it('detects Apple Developer ID macOS signatures and enables mock keychain only on unsigned macOS builds', () => {
    expect(resolveMacAppBundlePath('/Applications/Fugue.app/Contents/MacOS/Fugue')).toBe(
      '/Applications/Fugue.app'
    );
    expect(resolveMacAppBundlePath('/usr/local/bin/node')).toBeNull();
    expect(
      isDeveloperIdSignatureOutput('Executable=/Applications/Fugue.app\nSignature=adhoc\n')
    ).toBe(false);
    expect(
      isDeveloperIdSignatureOutput(
        'Executable=/Applications/Fugue.app\nAuthority=Developer ID Application: Fugue Labs (ABC123XYZ)\n'
      )
    ).toBe(true);

    const adhocSigned = hasDeveloperIdMacSignature({
      platform: 'darwin',
      isPackaged: true,
      execPath: '/Applications/Fugue.app/Contents/MacOS/Fugue',
      runCodesign: () => ({ status: 0, output: 'Signature=adhoc\n' })
    });
    expect(adhocSigned).toBe(false);

    const devIdSigned = hasDeveloperIdMacSignature({
      platform: 'darwin',
      isPackaged: true,
      execPath: '/Applications/Fugue.app/Contents/MacOS/Fugue',
      runCodesign: () => ({
        status: 0,
        output: 'Authority=Developer ID Application: Fugue Team (TEAMID)\n'
      })
    });
    expect(devIdSigned).toBe(true);

    const appendedSwitches: string[] = [];
    const didMock = configureMacMockKeychainIfUnsigned(
      {
        isPackaged: true,
        commandLine: { appendSwitch: (sw) => appendedSwitches.push(sw) }
      },
      {
        platform: 'darwin',
        isPackaged: true,
        execPath: '/Applications/Fugue.app/Contents/MacOS/Fugue',
        runCodesign: () => ({ status: 0, output: 'Signature=adhoc\n' })
      }
    );
    expect(didMock).toBe(true);
    expect(appendedSwitches).toEqual(['use-mock-keychain']);
  });
});

describe('P0-2: SemVer no-downgrade guard & hardened updater state machine', () => {
  it('enforces SemVer 2.0 precedence and strictly blocks downgrades', () => {
    expect(compareSemver('v0.7.0', 'v0.8.0')).toBe(-1);
    expect(isNewerSemver('v0.7.0', 'v0.8.0')).toBe(false);
    expect(isNewerSemver('0.8.0', '0.8.0')).toBe(false);
    expect(isNewerSemver('0.8.0-beta.1', '0.8.0')).toBe(false);
    expect(isNewerSemver('0.8.0', '0.8.0-beta.1')).toBe(true);
    expect(isNewerSemver('0.8.0-beta.10', '0.8.0-beta.2')).toBe(true);
    expect(isNewerSemver('0.8.1', '0.8.0')).toBe(true);
    expect(isNewerSemver('0.9.0-beta.1', '0.8.0')).toBe(true);
    expect(isNewerSemver('invalid', '0.8.0')).toBe(false);
  });

  it('rejects v0.7.0 downgrade on v0.8.0 and accepts 0.8.0-beta.1 -> 0.8.0 upgrade', async () => {
    const fakeUpdater = new FakeAutoUpdater();
    fakeUpdater.checkImpl = async () => {
      fakeUpdater.emit('update-available', { version: '0.7.0' });
      return { isUpdateAvailable: true, updateInfo: { version: '0.7.0' } };
    };

    const controller = new ElectronUpdaterController(async () => undefined, {
      app: { isPackaged: true, getVersion: () => '0.8.0' },
      autoUpdater: fakeUpdater,
      platform: 'win32',
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => undefined
    });

    // Must never throw when autoUpdater emits an out-of-band 'error' event
    expect(() => fakeUpdater.emit('error', new Error('Transient feed error'))).not.toThrow();

    // Downgrade 0.8.0 -> 0.7.0 is blocked (treated as up-to-date)
    expect(await controller.checkForUpdate()).toBeNull();

    // Upgrade 0.8.0-beta.1 -> 0.8.0 is accepted
    const betaController = new ElectronUpdaterController(async () => undefined, {
      app: { isPackaged: true, getVersion: () => '0.8.0-beta.1' },
      autoUpdater: fakeUpdater,
      platform: 'win32',
      readPersistedChannel: () => 'beta',
      writePersistedChannel: () => undefined
    });
    fakeUpdater.checkImpl = async () => {
      fakeUpdater.emit('update-available', { version: '0.8.0', releaseNotes: 'Stable release' });
      return { isUpdateAvailable: true, updateInfo: { version: '0.8.0' } };
    };
    const updateInfo = await betaController.checkForUpdate();
    expect(updateInfo).toEqual({
      version: '0.8.0',
      currentVersion: '0.8.0-beta.1',
      body: 'Stable release'
    });
  });

  it('never fakes ready state when update-downloaded is missing or errors, and only shuts down daemon after verified download', async () => {
    const fakeUpdater = new FakeAutoUpdater();
    const shutdownSpy = vi.fn(async () => undefined);

    const controller = new ElectronUpdaterController(shutdownSpy, {
      app: { isPackaged: true, getVersion: () => '0.8.0' },
      autoUpdater: fakeUpdater,
      platform: 'darwin',
      isReadOnlyMacVolume: () => false,
      isMacDeveloperIdSigned: () => true,
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => undefined,
      downloadConfirmTimeoutMs: 40
    });

    // 1. Silent Squirrel failure: downloadUpdate() resolves WITHOUT emitting 'update-downloaded'
    fakeUpdater.downloadImpl = async () => ['/tmp/fake.zip'];
    await expect(controller.downloadUpdate()).rejects.toThrow(/update-downloaded/i);

    // 2. Native error emitted during download -> rejects & never fakes ready
    fakeUpdater.downloadImpl = async () => {
      setTimeout(() => fakeUpdater.emit('error', new Error('Code signature verification failed')), 5);
      return ['/tmp/fake.zip'];
    };
    await expect(controller.downloadUpdate()).rejects.toThrow(/Code signature verification failed/);
    expect(shutdownSpy).not.toHaveBeenCalled();

    // 3. Genuine 'update-downloaded' event arrives asynchronously -> resolves -> installAndRestart shuts down daemon & restarts
    fakeUpdater.downloadImpl = async () => {
      setTimeout(() => fakeUpdater.emit('update-downloaded', { version: '0.9.0' }), 5);
      return ['/tmp/real.zip'];
    };
    await controller.downloadUpdate();
    await controller.installAndRestart();
    await new Promise((resolve) => setImmediate(resolve));

    expect(shutdownSpy).toHaveBeenCalledTimes(1);
    expect(fakeUpdater.quitAndInstallCalls).toBe(1);
  });

  it('never kills the local daemon on unsigned macOS preview builds and opens GitHub Releases instead', async () => {
    const fakeUpdater = new FakeAutoUpdater();
    const shutdownSpy = vi.fn(async () => undefined);
    const openedUrls: string[] = [];

    fakeUpdater.checkImpl = async () => {
      fakeUpdater.emit('update-available', { version: '0.9.0', releaseNotes: 'New release' });
      return { isUpdateAvailable: true, updateInfo: { version: '0.9.0' } };
    };

    const controller = new ElectronUpdaterController(shutdownSpy, {
      app: { isPackaged: true, getVersion: () => '0.8.0' },
      autoUpdater: fakeUpdater,
      openExternal: async (url) => {
        openedUrls.push(url);
      },
      platform: 'darwin',
      isReadOnlyMacVolume: () => false,
      isMacDeveloperIdSigned: () => false,
      readPersistedChannel: () => 'stable',
      writePersistedChannel: () => undefined
    });

    const info = await controller.checkForUpdate();
    expect(info).toEqual({
      version: '0.9.0',
      currentVersion: '0.8.0',
      body: 'New release',
      manualInstallRequired: true,
      releaseUrl: 'https://github.com/yoyoweny/Fugue/releases/tag/v0.9.0'
    });

    await expect(controller.downloadUpdate()).rejects.toThrow(MANUAL_INSTALL_REQUIRED_PREFIX);
    await expect(controller.installAndRestart()).rejects.toThrow(MANUAL_INSTALL_REQUIRED_PREFIX);

    expect(fakeUpdater.downloadCalls).toBe(0);
    expect(fakeUpdater.quitAndInstallCalls).toBe(0);
    expect(shutdownSpy).not.toHaveBeenCalled();
    expect(openedUrls).toEqual([
      'https://github.com/yoyoweny/Fugue/releases/tag/v0.9.0',
      'https://github.com/yoyoweny/Fugue/releases/tag/v0.9.0'
    ]);

    const parsed = parseUpdaterError(new Error(`${MANUAL_INSTALL_REQUIRED_PREFIX} Manual DMG required`));
    expect(parsed).toEqual({
      message: 'Manual DMG required',
      isReadOnlyVolume: false,
      isManualInstallRequired: true
    });
  });

  it('blocks downgrades and handles unsigned macOS manual download cleanly in WorkbenchStore', async () => {
    let downloadCalls = 0;
    let installCalls = 0;
    const openedUrls: string[] = [];

    const downgradeClient: UpdaterClient = {
      supported: true,
      getAppVersion: async () => '0.8.0',
      checkForUpdate: async () => ({
        version: '0.7.0',
        currentVersion: '0.8.0',
        body: 'Old release'
      }),
      downloadUpdate: async () => {
        downloadCalls += 1;
      },
      installAndRestart: async () => {
        installCalls += 1;
      }
    };

    const store = new WorkbenchStore(createDemoWorkbenchSnapshot(), {
      updaterClient: downgradeClient,
      openExternalUrl: async (url) => {
        openedUrls.push(url);
      }
    });

    await store.checkForUpdate({ silent: false, source: 'menu' });
    expect(store.getSnapshot().updateState.status).toBe('up-to-date');
    expect(store.getSnapshot().updateState.latestVersion).toBeUndefined();
    expect(store.getSnapshot().updateNotice?.kind).toBe('up-to-date');
    expect(downloadCalls).toBe(0);

    // Unsigned macOS newer release stays at 'available' with manualInstallRequired=true and opens Release URL on demand
    store.setUpdaterClient({
      ...downgradeClient,
      checkForUpdate: async () => ({
        version: '0.9.0',
        currentVersion: '0.8.0',
        manualInstallRequired: true,
        releaseUrl: 'https://github.com/yoyoweny/Fugue/releases/tag/v0.9.0'
      })
    });

    await store.checkForUpdate({ silent: false, source: 'menu' });
    const afterCheck = store.getSnapshot();
    expect(afterCheck.updateState.status).toBe('available');
    expect(afterCheck.updateState.manualInstallRequired).toBe(true);
    expect(afterCheck.updateNotice?.kind).toBe('manual-update');
    expect(downloadCalls).toBe(0);

    await store.downloadUpdate({ silent: false });
    await store.installAndRestartUpdate();
    expect(downloadCalls).toBe(0);
    expect(installCalls).toBe(0);
    expect(openedUrls).toEqual([
      'https://github.com/yoyoweny/Fugue/releases/tag/v0.9.0',
      'https://github.com/yoyoweny/Fugue/releases/tag/v0.9.0'
    ]);

    store.dispose();
  });
});
