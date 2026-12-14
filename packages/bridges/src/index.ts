export type {
  BridgeDispatchParams,
  BridgeFetchLike,
  BridgeFetchRequestInit,
  ExternalBridgeEngineType,
  ExternalRuntimeBridge
} from './types.js';

export { OpenCodeBridge, type OpenCodeBridgeOptions } from './opencode-bridge.js';
export {
  CODEX_NON_INTERACTIVE_ENV,
  CodexBridge,
  killBridgeProcessGroup,
  type CodexBridgeOptions,
  type ProcessGroupKiller,
  type SpawnLike
} from './codex-bridge.js';
export {
  createExternalBridge,
  type CreateExternalBridgeInput
} from './factory.js';
