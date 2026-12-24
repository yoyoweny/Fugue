import * as os from 'node:os';
import type { ProcessGroupKiller, SpawnLike } from '@fugue/bridges';
import type {
  AcpAgentDescriptor,
  AcpAgentInstallProgress,
  AcpAgentInstallState,
  AcpCheckAgentUpdatesRpcParams,
  AcpCheckAgentUpdatesRpcResult,
  AcpInstallAgentRpcParams,
  AcpInstallAgentRpcResult,
  AcpRegistryMirrorId,
  AcpRemoteManifestEntry,
  AcpUninstallAgentRpcParams,
  AcpUninstallAgentRpcResult,
  AcpUpdateAgentRpcParams,
  AcpUpdateAgentRpcResult
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  resolveCanonicalAcpAgentId,
  type RuntimeSettingsStore,
  type StoredAcpAgentConfig
} from '../runtime-config.js';
import {
  runManagedNpmInstall,
  sweepOrphanManagedStagingDirs,
  type InstallManagedAgentOutcome
} from './installer.js';
import {
  detectAgentInstallState,
  detectAgentInstallStateAsync,
  readManagedAgentReceipt,
  type DetectedAgentInstallInfo
} from './managed-detection.js';
import {
  resolveManagedAcpLaunch,
  type ManagedAcpLaunchResolution
} from './managed-launch.js';
import {
  AcpManifestStore,
  isManifestEntryInstallable,
  normalizeRegistryMirror,
  VALID_REGISTRY_MIRRORS
} from './registry-manifest.js';
import { runManagedAgentUninstall } from './uninstaller.js';
import { AcpUpdateChecker, isNewerVersion } from './updater.js';

export type { ManagedAcpLaunchResolution };

export interface ManagedAcpLifecycleCallbacks {
  getDescriptor: (id: string) => Promise<AcpAgentDescriptor>;
  listDescriptors: () => Promise<AcpAgentDescriptor[]>;
  unregisterBridge?: (cfg: StoredAcpAgentConfig) => Promise<void>;
  evictRunning: (cfg: StoredAcpAgentConfig) => Promise<void>;
  onInstallCompleteEnable: (id: string, enableOnComplete: boolean) => Promise<AcpAgentDescriptor>;
  onUpdateCompleteRefresh: (id: string, wasEnabled: boolean) => Promise<AcpAgentDescriptor>;
  deleteEngineHandles?: (engineType: StoredAcpAgentConfig['engineType']) => void;
  onCapabilitiesChanged: () => void;
  onProgress?: (progress: AcpAgentInstallProgress) => void;
}

export interface ManagedAcpLifecycleServiceOptions {
  dataDir: string;
  runtimeSettings: RuntimeSettingsStore;
  cloudBaseUrl?: () => string | undefined;
  fetchImpl?: typeof fetch;
  resolveRegistryUrl?: (mirror: AcpRegistryMirrorId) => string;
  forceManagedRuntime?: boolean;
  spawnImpl?: SpawnLike;
  killProcessGroupImpl?: ProcessGroupKiller;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
  execPath?: string;
  now?: () => number;
}

interface ActiveLifecycleTask {
  operation: 'install' | 'update' | 'uninstall';
  controller: AbortController;
  progress: AcpAgentInstallProgress;
}

export class ManagedAcpLifecycleService {
  private readonly manifestStore: AcpManifestStore;
  private readonly updateChecker: AcpUpdateChecker;
  private readonly activeTasks = new Map<string, ActiveLifecycleTask>();
  private readonly terminalProgress = new Map<string, AcpAgentInstallProgress>();
  private readonly cachedLatestById = new Map<string, string>();
  private readonly startupSweepPromise: Promise<number>;

  constructor(private readonly options: ManagedAcpLifecycleServiceOptions) {
    this.manifestStore = new AcpManifestStore({
      ...(options.cloudBaseUrl ? { cloudBaseUrl: options.cloudBaseUrl } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.now ? { now: options.now } : {})
    });
    this.updateChecker = new AcpUpdateChecker({
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.resolveRegistryUrl ? { resolveRegistryUrl: options.resolveRegistryUrl } : {}),
      ...(options.now ? { now: options.now } : {})
    });
    const nowMs = options.now ? options.now() : Date.now();
    this.startupSweepPromise = sweepOrphanManagedStagingDirs(options.dataDir, { nowMs }).catch(
      () => 0
    );
  }

  getRegistryMirror(): AcpRegistryMirrorId {
    return normalizeRegistryMirror(
      this.options.runtimeSettings.getGeneralPreferences().acpRegistryMirror
    );
  }

  async setRegistryMirror(mirror: AcpRegistryMirrorId): Promise<AcpRegistryMirrorId> {
    if (!VALID_REGISTRY_MIRRORS.has(mirror)) {
      throw new OrchestratorValidationError(
        `Unsupported ACP registry mirror "${String(mirror)}". Expected "official" or "npmmirror".`
      );
    }
    await this.options.runtimeSettings.updateGeneralPreferences({ acpRegistryMirror: mirror });
    return mirror;
  }

  resolveManagedLaunch(cfg: StoredAcpAgentConfig): ManagedAcpLaunchResolution | undefined {
    return resolveManagedAcpLaunch(cfg, {
      dataDir: this.options.dataDir,
      ...(this.options.env ? { env: this.options.env } : {}),
      ...(this.options.platform ? { platform: this.options.platform } : {}),
      ...(this.options.execPath ? { execPath: this.options.execPath } : {}),
      ...(this.options.forceManagedRuntime !== undefined
        ? { forceManagedRuntime: this.options.forceManagedRuntime }
        : {})
    });
  }

  private buildDetectParams(id: string, command: string, manifestEntry?: AcpRemoteManifestEntry) {
    return {
      id,
      command,
      dataDir: this.options.dataDir,
      ...(manifestEntry ? { manifestEntry } : {}),
      ...(this.options.env ? { env: this.options.env } : {}),
      ...(this.options.homeDir ? { homeDir: this.options.homeDir } : {}),
      ...(this.options.platform ? { platform: this.options.platform } : {})
    };
  }

  private mergeDetectedDescriptor(
    base: AcpAgentDescriptor,
    detected: DetectedAgentInstallInfo,
    mirror: AcpRegistryMirrorId,
    manifestEntry: AcpRemoteManifestEntry | undefined
  ): AcpAgentDescriptor {
    const activeTask = this.activeTasks.get(base.id);
    const installState: AcpAgentInstallState = activeTask
      ? activeTask.operation === 'install' ? 'installing' : activeTask.operation === 'update' ? 'updating' : 'uninstalling'
      : detected.installState;
    const latestVersion =
      this.cachedLatestById.get(base.id) ??
      (manifestEntry?.installSource.kind === 'npm'
        ? this.updateChecker.getCachedLatestVersion(manifestEntry.installSource.primaryPackage, mirror)
        : undefined);
    const updateAvailable =
      detected.installState === 'installed_managed' &&
      isNewerVersion(latestVersion, detected.installedVersion);
    const progress = activeTask?.progress ?? this.terminalProgress.get(base.id);
    return {
      ...base,
      installState,
      installable: detected.installable,
      ...(detected.installedVersion !== undefined ? { installedVersion: detected.installedVersion } : {}),
      ...(latestVersion !== undefined ? { latestVersion } : {}),
      updateAvailable,
      ...(detected.managedDir !== undefined ? { managedDir: detected.managedDir } : {}),
      ...(detected.managedSizeBytes !== undefined ? { managedSizeBytes: detected.managedSizeBytes } : {}),
      ...(detected.resolvedBinaryPath !== undefined ? { resolvedBinaryPath: detected.resolvedBinaryPath } : {}),
      ...(detected.externalBinaryPath !== undefined ? { externalBinaryPath: detected.externalBinaryPath } : {}),
      removableConfigPaths: detected.removableConfigPaths,
      ...(progress !== undefined ? { installProgress: progress } : {}),
      registryMirror: mirror
    };
  }

  enrichDescriptor(base: AcpAgentDescriptor): AcpAgentDescriptor {
    const mirror = this.getRegistryMirror();
    const manifestEntry = this.manifestStore.getEntry(base.id);
    const detected = detectAgentInstallState(this.buildDetectParams(base.id, base.command, manifestEntry));
    return this.mergeDetectedDescriptor(base, detected, mirror, manifestEntry);
  }

  async enrichDescriptorAsync(base: AcpAgentDescriptor): Promise<AcpAgentDescriptor> {
    const mirror = this.getRegistryMirror();
    const manifestEntry = this.manifestStore.getEntry(base.id);
    const detected = await detectAgentInstallStateAsync(this.buildDetectParams(base.id, base.command, manifestEntry));
    return this.mergeDetectedDescriptor(base, detected, mirror, manifestEntry);
  }

  cancelAgentTask(rawId: string): { ok: boolean; id: string; cancelled: boolean } {
    const id = resolveCanonicalAcpAgentId(rawId) ?? rawId.trim();
    const task = this.activeTasks.get(id);
    if (!task) return { ok: true, id, cancelled: false };
    task.controller.abort();
    return { ok: true, id, cancelled: true };
  }

  private assertNotBusy(id: string): void {
    const active = this.activeTasks.get(id);
    if (active) {
      throw new OrchestratorValidationError(
        `ACP agent "${id}" already has an active ${active.operation} operation in progress.`
      );
    }
  }

  private resolveTargetAgent(rawId: string): StoredAcpAgentConfig {
    const canonical = resolveCanonicalAcpAgentId(rawId) ?? rawId.trim();
    const cfg = this.options.runtimeSettings.getStoredAcpAgent(canonical);
    if (!cfg) throw new OrchestratorValidationError(`Unknown ACP agent "${rawId}".`);
    return cfg;
  }

  private beginTask(
    id: string,
    operation: 'install' | 'update' | 'uninstall',
    initialMessage: string,
    onProgress?: (progress: AcpAgentInstallProgress) => void
  ): { controller: AbortController; forwardProgress: (p: AcpAgentInstallProgress) => void } {
    const controller = new AbortController();
    const nowFn = this.options.now ?? Date.now;
    const initial: AcpAgentInstallProgress = {
      agentId: id,
      operation,
      phase: operation === 'uninstall' ? 'stopping' : 'bootstrapping_runtime',
      percent: operation === 'uninstall' ? 10 : 5,
      message: initialMessage,
      updatedAt: nowFn()
    };
    this.terminalProgress.delete(id);
    this.activeTasks.set(id, { operation, controller, progress: initial });
    let terminalEmitted = false;
    const forwardProgress = (progress: AcpAgentInstallProgress): void => {
      const current = this.activeTasks.get(id);
      if (terminalEmitted || current?.controller !== controller) return;
      current.progress = progress;
      if (progress.phase === 'failed') { terminalEmitted = true; this.terminalProgress.set(id, progress); }
      else if (progress.phase === 'done' || progress.phase === 'cancelled') {
        terminalEmitted = true;
        this.terminalProgress.delete(id);
      }
      onProgress?.(progress);
    };
    return { controller, forwardProgress };
  }

  private async runReservedInstallOrUpdate(params: {
    id: string;
    operation: 'install' | 'update';
    registryMirror?: AcpRegistryMirrorId;
    entry: AcpRemoteManifestEntry;
    controller: AbortController;
    forwardProgress: (p: AcpAgentInstallProgress) => void;
    beforeSwap: () => Promise<void>;
  }): Promise<InstallManagedAgentOutcome> {
    const cancelIfAborted = (): void => {
      if (!params.controller.signal.aborted) return;
      params.forwardProgress({
        agentId: params.id, operation: params.operation, phase: 'cancelled', percent: 0,
        message: 'Cancelled by user.', updatedAt: (this.options.now ?? Date.now)()
      });
      throw new Error('Operation cancelled by user.');
    };
    await this.startupSweepPromise;
    cancelIfAborted();
    const mirror = params.registryMirror
      ? await this.setRegistryMirror(params.registryMirror)
      : this.getRegistryMirror();
    cancelIfAborted();
    return runManagedNpmInstall({
      id: params.id,
      operation: params.operation,
      mirror,
      dataDir: this.options.dataDir,
      manifestEntry: params.entry,
      beforeSwap: params.beforeSwap,
      onProgress: params.forwardProgress,
      signal: params.controller.signal,
      ...(this.options.env ? { env: this.options.env } : {}),
      ...(this.options.homeDir ? { homeDir: this.options.homeDir } : {}),
      ...(this.options.platform ? { platform: this.options.platform } : {}),
      ...(this.options.execPath ? { execPath: this.options.execPath } : {}),
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
      ...(this.options.resolveRegistryUrl ? { resolveRegistryUrl: this.options.resolveRegistryUrl } : {}),
      ...(this.options.forceManagedRuntime !== undefined ? { forceManagedRuntime: this.options.forceManagedRuntime } : {}),
      ...(this.options.spawnImpl ? { spawnImpl: this.options.spawnImpl } : {}),
      ...(this.options.killProcessGroupImpl ? { killProcessGroupImpl: this.options.killProcessGroupImpl } : {}),
      ...(this.options.now ? { now: this.options.now } : {})
    });
  }

  async installAgent(
    params: AcpInstallAgentRpcParams,
    callbacks: ManagedAcpLifecycleCallbacks
  ): Promise<AcpInstallAgentRpcResult> {
    const cfg = this.resolveTargetAgent(params.id);
    this.assertNotBusy(cfg.id);
    const entry = this.manifestStore.getEntry(cfg.id);
    if (!entry || !isManifestEntryInstallable(entry)) {
      throw new OrchestratorValidationError(`ACP agent "${cfg.displayName}" does not support one-click managed installation.`);
    }
    const { controller, forwardProgress } = this.beginTask(cfg.id, 'install', `Starting installation for ${entry.displayName}...`, callbacks.onProgress);
    void this.manifestStore.refreshIfNeeded(false);
    let outcome: InstallManagedAgentOutcome;
    try {
      outcome = await this.runReservedInstallOrUpdate({
        id: cfg.id, operation: 'install', ...(params.registryMirror ? { registryMirror: params.registryMirror } : {}),
        entry, controller, forwardProgress, beforeSwap: () => callbacks.evictRunning(cfg)
      });
    } finally { this.activeTasks.delete(cfg.id); }
    this.terminalProgress.delete(cfg.id);
    const agent = await callbacks.onInstallCompleteEnable(cfg.id, params.enableOnComplete !== false);
    callbacks.onCapabilitiesChanged();
    return { agent: await this.enrichDescriptorAsync(agent), installedVersion: outcome.version };
  }

  async updateAgent(params: AcpUpdateAgentRpcParams, callbacks: ManagedAcpLifecycleCallbacks): Promise<AcpUpdateAgentRpcResult> {
    const cfg = this.resolveTargetAgent(params.id);
    this.assertNotBusy(cfg.id);
    if (!readManagedAgentReceipt(this.options.dataDir, cfg.id)) {
      throw new OrchestratorValidationError(`ACP agent "${cfg.displayName}" is not managed by Fugue and cannot be updated here.`);
    }
    const entry = this.manifestStore.getEntry(cfg.id);
    if (!entry || !isManifestEntryInstallable(entry)) {
      throw new OrchestratorValidationError(`ACP agent "${cfg.displayName}" does not support managed updates.`);
    }
    const wasEnabled = cfg.enabled;
    const { controller, forwardProgress } = this.beginTask(cfg.id, 'update', `Starting update for ${entry.displayName}...`, callbacks.onProgress);
    let outcome: InstallManagedAgentOutcome;
    try {
      outcome = await this.runReservedInstallOrUpdate({
        id: cfg.id, operation: 'update', ...(params.registryMirror ? { registryMirror: params.registryMirror } : {}),
        entry, controller, forwardProgress, beforeSwap: () => callbacks.evictRunning(cfg)
      });
    } finally { this.activeTasks.delete(cfg.id); }
    this.terminalProgress.delete(cfg.id);
    const agent = await callbacks.onUpdateCompleteRefresh(cfg.id, wasEnabled);
    callbacks.onCapabilitiesChanged();
    return {
      agent: await this.enrichDescriptorAsync(agent),
      ...(outcome.previousVersion !== undefined ? { previousVersion: outcome.previousVersion } : {}),
      installedVersion: outcome.version
    };
  }

  async uninstallAgent(
    params: AcpUninstallAgentRpcParams,
    callbacks: ManagedAcpLifecycleCallbacks
  ): Promise<AcpUninstallAgentRpcResult> {
    const cfg = this.resolveTargetAgent(params.id);
    this.assertNotBusy(cfg.id);
    if (!readManagedAgentReceipt(this.options.dataDir, cfg.id)) {
      throw new OrchestratorValidationError(
        `ACP agent "${cfg.displayName}" is not managed by Fugue; external installations are never uninstalled.`
      );
    }
    const entry = this.manifestStore.getEntry(cfg.id);
    const detected = detectAgentInstallState(this.buildDetectParams(cfg.id, cfg.command, entry));
    const effectivePurgeOfficialConfig =
      params.purgeOfficialConfig !== undefined
        ? params.purgeOfficialConfig
        : !detected.externalBinaryPath;
    const { controller, forwardProgress } = this.beginTask(
      cfg.id,
      'uninstall',
      `Uninstalling ${cfg.displayName}...`,
      callbacks.onProgress
    );

    try {
      const outcome = await runManagedAgentUninstall({
        id: cfg.id,
        dataDir: this.options.dataDir,
        ...(entry ? { manifestEntry: entry } : {}),
        purgeOfficialConfig: effectivePurgeOfficialConfig,
        beforeDelete: () => callbacks.evictRunning(cfg),
        clearFugueState: async () => {
          await callbacks.unregisterBridge?.(cfg);
          await this.options.runtimeSettings.resetStoredAcpAgent(cfg.id);
          callbacks.deleteEngineHandles?.(cfg.engineType);
        },
        onProgress: forwardProgress,
        signal: controller.signal,
        homeDir: this.options.homeDir ?? os.homedir(),
        platform: this.options.platform ?? process.platform,
        now: this.options.now ?? Date.now
      });
      this.activeTasks.delete(cfg.id);
      this.terminalProgress.delete(cfg.id);
      callbacks.onCapabilitiesChanged();
      const updated = await callbacks.getDescriptor(cfg.id);
      return {
        ok: outcome.ok,
        agent: await this.enrichDescriptorAsync(updated),
        removedPaths: outcome.removedPaths,
        freedBytes: outcome.freedBytes
      };
    } catch (err) {
      this.activeTasks.delete(cfg.id);
      throw err;
    }
  }

  async checkAgentUpdates(
    params: AcpCheckAgentUpdatesRpcParams | undefined,
    callbacks: ManagedAcpLifecycleCallbacks
  ): Promise<AcpCheckAgentUpdatesRpcResult> {
    const mirror = this.getRegistryMirror();
    await this.manifestStore.refreshIfNeeded(params?.forceRefresh === true);

    const filterIds =
      Array.isArray(params?.ids) && params.ids.length > 0 ? new Set(params.ids) : undefined;
    const entries = this.manifestStore
      .listEntries()
      .filter((e) => !filterIds || filterIds.has(e.id));

    const installedVersions = new Map<string, string>();
    for (const entry of entries) {
      const receipt = readManagedAgentReceipt(this.options.dataDir, entry.id);
      if (receipt) installedVersions.set(entry.id, receipt.version);
    }

    const checked = await this.updateChecker.checkEntries({
      entries,
      installedVersionsById: installedVersions,
      mirror,
      ...(params?.forceRefresh !== undefined ? { forceRefresh: params.forceRefresh } : {})
    });
    for (const [id, info] of checked.entries()) {
      if (info.latestVersion) this.cachedLatestById.set(id, info.latestVersion);
    }

    const baseDescriptors = await callbacks.listDescriptors();
    return {
      agents: await Promise.all(baseDescriptors.map((d) => this.enrichDescriptorAsync(d))),
      checkedAt: (this.options.now ?? Date.now)(),
      registryMirror: mirror
    };
  }
}
