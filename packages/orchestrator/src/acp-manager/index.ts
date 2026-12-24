export {
  DEFAULT_ORPHAN_SWEEP_MIN_AGE_MS,
  runManagedNpmInstall,
  sanitizeInstallLogLine,
  sweepOrphanManagedStagingDirs,
  verifyRealManagedBinaryNotStub,
  type InstallManagedAgentOutcome,
  type InstallManagedAgentParams
} from './installer.js';
export {
  detectAgentInstallState,
  detectAgentInstallStateAsync,
  getManagedAgentDir,
  getManagedAgentsRootDir,
  invalidateManagedDirSizeCache,
  MANAGED_AGENTS_DIR_NAME,
  MANAGED_RECEIPT_FILENAME,
  readInstalledNpmPackageMeta,
  readManagedAgentReceipt,
  resolveManagedBinPath,
  resolveManagedJsEntrypoint,
  type DetectedAgentInstallInfo,
  type ManagedAgentReceipt
} from './managed-detection.js';
export {
  ALLOWED_OFFICIAL_CONFIG_PATHS,
  computePathSizeBytes,
  computePathSizeBytesAsync,
  isSafeRemovableHomeDescendant,
  removeSafeOfficialConfigPaths,
  removeSafeOfficialConfigPathsAsync,
  resolveSafeRemovableConfigPaths,
  selectPlatformOfficialConfigRelPaths,
  validateOfficialConfigRelPath
} from './path-safety.js';
export {
  AcpManifestStore,
  BUILTIN_ACP_MANIFEST,
  getBuiltinManifestEntry,
  isManifestEntryInstallable,
  normalizeRegistryMirror,
  parseRemoteManifest,
  REGISTRY_MIRROR_URLS,
  resolveRegistryMirrorUrl,
  VALID_REGISTRY_MIRRORS
} from './registry-manifest.js';
export {
  ensureNpmRuntime,
  ensurePortableNodeShimDir,
  ensurePortableNpmShim,
  extractTarGzSafe,
  extractTarGzSafeAsync,
  MANAGED_RUNTIME_DIR_NAME,
  prependPathEnv,
  verifyTarballIntegrity,
  type EnsureNpmRuntimeOptions,
  type ResolvedNpmRuntime
} from './runtime-bootstrap.js';
export {
  resolveManagedAcpLaunch,
  type ManagedAcpLaunchResolution
} from './managed-launch.js';
export {
  ManagedAcpLifecycleService,
  type ManagedAcpLifecycleCallbacks,
  type ManagedAcpLifecycleServiceOptions
} from './service.js';
export {
  runManagedAgentUninstall,
  type UninstallManagedAgentOutcome,
  type UninstallManagedAgentParams
} from './uninstaller.js';
export {
  AcpUpdateChecker,
  compareSemver,
  isNewerVersion,
  type AgentUpdateCheckEntry
} from './updater.js';
