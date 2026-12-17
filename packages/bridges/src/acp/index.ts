export { AcpBridge, type AcpBridgeOptions } from './bridge.js';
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
