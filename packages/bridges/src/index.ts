export type { BridgeRuntimeCapabilities, ReasoningEffortLevel } from '@fugue/protocol';
export type {
  BridgeDispatchParams,
  BridgeFailureReason,
  BridgeFetchLike,
  BridgeFetchRequestInit,
  ExternalBridgeEngineType,
  ExternalRuntimeBridge
} from './types.js';

export {
  classifyBridgeFailureReason,
  formatBridgeErrorWithFallbackTag,
  sanitizeBridgeChildEnv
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
  killBridgeProcessGroup,
  MACOS_CHATGPT_CODEX_BINARY_PATH,
  resolveCodexBinaryPath,
  selectDynamicReasoningEffort,
  type CodexApprovalPolicy,
  type CodexBridgeOptions,
  type CodexReasoningEffort,
  type CodexSandboxMode,
  type ProcessGroupKiller,
  type ResolveCodexBinaryOptions,
  type SpawnLike
} from './codex-bridge.js';
export {
  createExternalBridge,
  type CreateExternalBridgeInput
} from './factory.js';
