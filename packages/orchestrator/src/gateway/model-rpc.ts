import {
  inferProviderAccountId,
  validateSweetSpotConfig,
  type ModelListConfiguredRpcResult,
  type ModelListProfilesRpcResult,
  type ModelProfile,
  type ModelRemoveConfigRpcResult
} from '@fugue/protocol';
import { inferModelThinkingCapabilities, type ModelRegistry } from '@fugue/providers';
import { OrchestratorNotFoundError, OrchestratorValidationError } from '../orchestrator.js';
import { normalizeProviderId, requireProvider } from '../provider-vault.js';
import {
  readRpcOptionalFiniteNumber,
  readRpcOptionalString,
  readRpcRequiredString
} from '../rpc/rpc-utils.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { GatewaySessionController, RpcMethodHandler } from './types.js';

export interface ModelRpcContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  modelRegistry?: ModelRegistry;
  runtimeSettings?: RuntimeSettingsStore;
  sessionHost?: GatewaySessionController;
}

export function registerModelQueryRpcMethods(ctx: ModelRpcContext): void {
  const { registerMethod, modelRegistry, runtimeSettings } = ctx;

  if (modelRegistry) {
    registerMethod('model.listProfiles', (): ModelListProfilesRpcResult => ({
      models: modelRegistry.list()
    }));

    registerMethod('model.updateSweetSpot', async (params): Promise<ModelProfile> => {
      const modelId = readRpcRequiredString(params, 'modelId');
      const effectiveContextLimit = readRpcOptionalFiniteNumber(params, 'effectiveContextLimit');
      if (effectiveContextLimit === undefined) {
        throw new OrchestratorValidationError(
          'RPC parameter "effectiveContextLimit" must be a finite number.'
        );
      }
      const rawProvider = readRpcOptionalString(params, 'provider');
      const provider = rawProvider ? requireProvider(rawProvider) : undefined;
      const providerId = normalizeProviderId(params.providerId);
      const baseUrl = readRpcOptionalString(params, 'baseUrl')?.trim() || undefined;
      const hasScope =
        providerId !== undefined || baseUrl !== undefined || provider !== undefined;

      const existing = hasScope
        ? modelRegistry.getScoped({
            modelId,
            ...(providerId !== undefined ? { providerId } : {}),
            ...(provider !== undefined ? { provider } : {}),
            ...(baseUrl !== undefined ? { baseUrl } : {})
          })
        : modelRegistry.get(modelId);
      if (!existing) {
        throw new OrchestratorNotFoundError(`Unknown model profile: ${modelId}`);
      }
      validateSweetSpotConfig({
        ...existing,
        effectiveContextLimit
      });
      const updatedProfile = hasScope
        ? modelRegistry.setScopedEffectiveContextLimit(
            {
              modelId,
              ...(providerId !== undefined
                ? { providerId }
                : existing.providerId !== undefined
                  ? { providerId: existing.providerId }
                  : {}),
              provider: provider ?? existing.provider,
              dialect: existing.dialect,
              ...(baseUrl !== undefined
                ? { baseUrl }
                : existing.baseUrl !== undefined
                  ? { baseUrl: existing.baseUrl }
                  : {})
            },
            effectiveContextLimit
          )
        : modelRegistry.setEffectiveContextLimit(modelId, effectiveContextLimit);

      const existingCfg = hasScope
        ? runtimeSettings?.getConfiguredModel(modelId, {
            ...(providerId !== undefined ? { providerId } : {}),
            ...(provider !== undefined ? { provider } : {}),
            ...(baseUrl !== undefined ? { baseUrl } : {})
          })
        : runtimeSettings?.getConfiguredModel(modelId);
      if (existingCfg && runtimeSettings) {
        await runtimeSettings.upsertConfiguredModel({
          ...existingCfg,
          effectiveContextLimit: updatedProfile.effectiveContextLimit,
          effectiveContextLimitCustomized: true
        });
      }
      return updatedProfile;
    });
  }

  if (runtimeSettings) {
    registerMethod('model.listConfigured', (): ModelListConfiguredRpcResult => ({
      models: runtimeSettings.listConfiguredModels().map((item) => {
        const providerId = inferProviderAccountId({
          provider: item.provider,
          providerId: item.providerId,
          dialect: item.dialect,
          baseUrl: item.baseUrl,
          modelId: item.modelId
        });
        if (item.thinkingSupport !== undefined) {
          return item.providerId === providerId ? item : { ...item, providerId };
        }
        const profile =
          modelRegistry?.getScoped({
            modelId: item.modelId,
            providerId,
            provider: item.provider,
            dialect: item.dialect,
            baseUrl: item.baseUrl
          }) ?? modelRegistry?.get(item.modelId);
        const inferred = inferModelThinkingCapabilities(item.modelId, item.provider, item.dialect);
        const thinkingSupport =
          profile?.capabilities.thinkingSupport ?? inferred.thinkingSupport;
        const supportedReasoningEfforts =
          thinkingSupport === 'effort_levels'
            ? profile?.capabilities.supportedReasoningEfforts
              ? [...profile.capabilities.supportedReasoningEfforts]
              : inferred.supportedReasoningEfforts
            : undefined;
        const defaultReasoningEffort =
          thinkingSupport === 'effort_levels'
            ? (profile?.capabilities.defaultReasoningEffort ?? inferred.defaultReasoningEffort)
            : undefined;
        return {
          ...item,
          providerId,
          thinkingSupport,
          ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
          ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {})
        };
      })
    }));

    registerMethod(
      'model.removeConfig',
      async (params): Promise<ModelRemoveConfigRpcResult> => {
        const modelId = readRpcRequiredString(params, 'modelId').trim();
        const providerId = normalizeProviderId(params.providerId);
        const rawProvider = readRpcOptionalString(params, 'provider');
        const provider = rawProvider ? requireProvider(rawProvider) : undefined;
        const baseUrl = readRpcOptionalString(params, 'baseUrl')?.trim() || undefined;
        const hasScope =
          providerId !== undefined || provider !== undefined || baseUrl !== undefined;
        const scopeObj = hasScope
          ? {
              ...(providerId !== undefined ? { providerId } : {}),
              ...(provider !== undefined ? { provider } : {}),
              ...(baseUrl !== undefined ? { baseUrl } : {})
            }
          : undefined;
        const removed = await runtimeSettings.removeConfiguredModel(modelId, scopeObj);
        modelRegistry?.remove(modelId, scopeObj ? { modelId, ...scopeObj } : undefined);
        await ctx.sessionHost?.invalidateModelClearance?.(modelId);
        return { ok: removed, modelId };
      }
    );
  }
}
