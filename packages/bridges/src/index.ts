export type { BridgeRuntimeCapabilities, ReasoningEffortLevel } from '@fugue/protocol';
export type {
  AcpBridgeDiscoveredMetadata,
  AcpBridgeSessionDispatchHint,
  AcpBridgeSessionStateUpdate,
  BridgeApprovalHandler,
  BridgeDispatchParams,
  BridgeFailureReason,
  BridgeFetchLike,
  BridgeFetchRequestInit,
  BridgePermissionDecision,
  ExternalBridgeEngineType,
  ExternalRuntimeBridge
} from './types.js';

export {
  ACP_BRIDGE_CAPABILITIES,
  ACP_PRESETS,
  ACP_PROTOCOL_VERSION,
  AcpBridge,
  AcpProcessPool,
  DEFAULT_ACP_CANCEL_GRACE_MS,
  DEFAULT_ACP_METADATA_PROBE_TIMEOUT_MS,
  DEFAULT_ACP_POOL_IDLE_TTL_MS,
  applyCrossEngineHandoffToPrompt,
  buildAcpPoolKey,
  buildCrossEngineHandoffPrompt,
  computeDefaultAcpPoolMaxProcesses,
  defaultAcpProbeRunner,
  detectAcpAuthRequiredSignal,
  diagnoseAcpAgentHealth,
  diagnoseAllAcpPresets,
  discoverAcpBinary,
  getAcpPresetSpec,
  getWellKnownAcpSearchDirs,
  listAcpPresetSpecs,
  probeAcpSessionMetadata,
  resolveSandboxedAcpPath,
  type AcpBridgeOptions,
  type AcpDiagnosticTarget,
  type AcpHealthDiagnostic,
  type AcpHealthStatus,
  type AcpLauncherCommand,
  type AcpPoolEntryRemovedInfo,
  type AcpPresetSpec,
  type AcpProbeResult,
  type AcpProbeRunner,
  type AcpProcessPoolOptions,
  type AcpProcessPoolStats,
  type BuildCrossEngineHandoffOptions,
  type DiagnoseAcpHealthOptions,
  type DiscoverAcpBinaryOptions,
  type PooledAcpProcessEntry,
  type ProbeAcpSessionMetadataOptions
} from './acp-bridge.js';

export {
  classifyBridgeFailureReason,
  formatBridgeErrorWithFallbackTag,
  sanitizeBridgeChildEnv,
  type SanitizeBridgeChildEnvOptions
} from './bridge-utils.js';
export {
  OPENCODE_BRIDGE_CAPABILITIES,
  OpenCodeBridge,
  type OpenCodeBridgeOptions
} from './opencode-bridge.js';
export {
  CODEX_BRIDGE_CAPABILITIES,
  CODEX_NON_INTERACTIVE_ENV,
  CodexBridge,
  DEFAULT_CODEX_MODEL,
  isCodexGenericModelAlias,
  killBridgeProcessGroup,
  MACOS_CHATGPT_CODEX_BINARY_PATH,
  readCodexLocalModelCatalog,
  resolveCodexBinaryPath,
  resolveSafeCodexExecModel,
  selectDynamicReasoningEffort,
  type CodexApprovalPolicy,
  type CodexBridgeOptions,
  type CodexLocalCatalogResult,
  type CodexReasoningEffort,
  type CodexSandboxMode,
  type ProcessGroupKiller,
  type ReadCodexCatalogOptions,
  type ResolveCodexBinaryOptions,
  type SpawnLike
} from './codex-bridge.js';
export {
  createExternalBridge,
  type CreateExternalBridgeInput
} from './factory.js';
export {
  escapeWindowsCmdArg,
  escapeWindowsCmdExecutable,
  isWindowsBatchCommand,
  prepareBridgeSpawnInvocation,
  resolveWindowsNodeShim,
  spawnBridgeProcess,
  type PreparedSpawnInvocation,
  type ResolvedWindowsNodeShim,
  type WindowsShimFsHooks
} from './win32-spawn.js';
