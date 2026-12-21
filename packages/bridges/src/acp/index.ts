export {
  AcpProcessPool,
  DEFAULT_ACP_CANCEL_GRACE_MS,
  DEFAULT_ACP_POOL_IDLE_TTL_MS,
  buildAcpPoolKey,
  computeDefaultAcpPoolMaxProcesses,
  type AcpPoolEntryRemovedInfo,
  type AcpPoolSpawnEpoch,
  type AcpProcessPoolOptions,
  type AcpProcessPoolStats,
  type PooledAcpProcessEntry
} from './process-pool.js';
export { AcpBridge, type AcpBridgeOptions } from './bridge.js';
export {
  DEFAULT_ACP_METADATA_PROBE_TIMEOUT_MS,
  probeAcpSessionMetadata,
  type ProbeAcpSessionMetadataOptions
} from './metadata-probe.js';
export { resolveSandboxedAcpPath } from './diff-tracker.js';
export {
  defaultAcpProbeRunner,
  detectAcpAuthRequiredSignal,
  diagnoseAcpAgentHealth,
  diagnoseAllAcpPresets,
  discoverAcpBinary,
  getWellKnownAcpSearchDirs,
  type AcpDiagnosticTarget,
  type AcpHealthDiagnostic,
  type AcpHealthStatus,
  type AcpProbeResult,
  type AcpProbeRunner,
  type DiagnoseAcpHealthOptions,
  type DiscoverAcpBinaryOptions
} from './discovery.js';
export {
  ACP_BRIDGE_CAPABILITIES,
  ACP_PRESETS,
  ACP_PROTOCOL_VERSION,
  applyCrossEngineHandoffToPrompt,
  buildCrossEngineHandoffPrompt,
  getAcpPresetSpec,
  listAcpPresetSpecs,
  type AcpLauncherCommand,
  type AcpPresetSpec,
  type BuildCrossEngineHandoffOptions
} from './presets-registry.js';
