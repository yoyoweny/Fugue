import { CodexBridge, type CodexBridgeOptions } from './codex-bridge.js';
import { OpenCodeBridge, type OpenCodeBridgeOptions } from './opencode-bridge.js';
import type { ExternalBridgeEngineType, ExternalRuntimeBridge } from './types.js';

export type CreateExternalBridgeInput =
  | ({ engineType: 'bridge:opencode' } & OpenCodeBridgeOptions)
  | ({ engineType: 'bridge:codex' } & CodexBridgeOptions);

/**
 * Factory creating the appropriate external runtime bridge (`OpenCodeBridge` or `CodexBridge`)
 * from an external `AgentEngineType`.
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
  options?: OpenCodeBridgeOptions | CodexBridgeOptions
): ExternalRuntimeBridge;
export function createExternalBridge(input: CreateExternalBridgeInput): ExternalRuntimeBridge;
export function createExternalBridge(
  engineTypeOrInput: ExternalBridgeEngineType | CreateExternalBridgeInput,
  maybeOptions?: OpenCodeBridgeOptions | CodexBridgeOptions
): ExternalRuntimeBridge {
  if (typeof engineTypeOrInput === 'string') {
    switch (engineTypeOrInput) {
      case 'bridge:opencode':
        return new OpenCodeBridge(maybeOptions as OpenCodeBridgeOptions | undefined);
      case 'bridge:codex':
        return new CodexBridge(maybeOptions as CodexBridgeOptions | undefined);
      default: {
        const unsupported: never = engineTypeOrInput;
        throw new Error(`Unsupported external bridge engineType: ${String(unsupported)}`);
      }
    }
  }

  switch (engineTypeOrInput.engineType) {
    case 'bridge:opencode':
      return new OpenCodeBridge(engineTypeOrInput);
    case 'bridge:codex':
      return new CodexBridge(engineTypeOrInput);
    default: {
      const unsupported: never = engineTypeOrInput;
      throw new Error(`Unsupported external bridge configuration: ${String(unsupported)}`);
    }
  }
}
