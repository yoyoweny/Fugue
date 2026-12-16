import { isAcpEngineType } from '@fugue/protocol';
import { AcpBridge, type AcpBridgeOptions } from './acp-bridge.js';
import { CodexBridge, type CodexBridgeOptions } from './codex-bridge.js';
import { OpenCodeBridge, type OpenCodeBridgeOptions } from './opencode-bridge.js';
import type { ExternalBridgeEngineType, ExternalRuntimeBridge } from './types.js';

export type CreateExternalBridgeInput =
  | ({ engineType: 'bridge:opencode' } & OpenCodeBridgeOptions)
  | ({ engineType: 'bridge:codex' } & CodexBridgeOptions)
  | AcpBridgeOptions;

/**
 * Factory creating the appropriate external runtime bridge (`OpenCodeBridge`, `CodexBridge`,
 * or Universal `AcpBridge`) from an external `AgentEngineType`.
 */
export function createExternalBridge(
  engineType: 'bridge:opencode',
  options?: OpenCodeBridgeOptions
): OpenCodeBridge;
export function createExternalBridge(
  engineType: 'bridge:codex',
  options?: CodexBridgeOptions
): CodexBridge;
export function createExternalBridge(
  engineType: ExternalBridgeEngineType,
  options?: OpenCodeBridgeOptions | CodexBridgeOptions | Omit<AcpBridgeOptions, 'engineType'>
): ExternalRuntimeBridge;
export function createExternalBridge(input: CreateExternalBridgeInput): ExternalRuntimeBridge;
export function createExternalBridge(
  engineTypeOrInput: ExternalBridgeEngineType | CreateExternalBridgeInput,
  maybeOptions?: OpenCodeBridgeOptions | CodexBridgeOptions | Omit<AcpBridgeOptions, 'engineType'>
): ExternalRuntimeBridge {
  if (typeof engineTypeOrInput === 'string') {
    if (engineTypeOrInput === 'bridge:opencode') {
      return new OpenCodeBridge(maybeOptions as OpenCodeBridgeOptions | undefined);
    }
    if (engineTypeOrInput === 'bridge:codex') {
      return new CodexBridge(maybeOptions as CodexBridgeOptions | undefined);
    }
    if (isAcpEngineType(engineTypeOrInput)) {
      return new AcpBridge({
        ...(maybeOptions as Omit<AcpBridgeOptions, 'engineType'> | undefined),
        engineType: engineTypeOrInput
      });
    }
    throw new Error(`Unsupported external bridge engineType: ${String(engineTypeOrInput)}`);
  }

  if (engineTypeOrInput.engineType === 'bridge:opencode') {
    return new OpenCodeBridge(engineTypeOrInput as OpenCodeBridgeOptions);
  }
  if (engineTypeOrInput.engineType === 'bridge:codex') {
    return new CodexBridge(engineTypeOrInput as CodexBridgeOptions);
  }
  if (isAcpEngineType(engineTypeOrInput.engineType)) {
    return new AcpBridge(engineTypeOrInput as AcpBridgeOptions);
  }
  throw new Error(
    `Unsupported external bridge configuration: ${String(engineTypeOrInput.engineType)}`
  );
}
