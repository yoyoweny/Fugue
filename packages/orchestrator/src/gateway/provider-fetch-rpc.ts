import {
  computeDefaultEffectiveContextLimit,
  computeOutputReserve,
  inferProviderAccountId,
  validateSweetSpotConfig,
  type ModelProfile,
  type ProviderFetchModelsRpcResult,
  type ProviderModelConfigItem,
  type ThinkingMetadataSource
} from '@fugue/protocol';
import {
  ProviderHttpError,
  redactKeyFragments,
  type fetchProviderModels,
  type ModelRegistry
} from '@fugue/providers';
import {
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  normalizeProviderId,
  requireProvider,
  type LocalProviderVault
} from '../provider-vault.js';
import { readRpcOptionalString } from '../rpc/rpc-utils.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { RpcMethodHandler } from './types.js';

export interface ProviderFetchRpcContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault?: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  modelRegistry?: ModelRegistry;
  fetchProviderModelsImpl: typeof fetchProviderModels;
}

export function registerProviderFetchRpcMethod(ctx: ProviderFetchRpcContext): void {
  ctx.registerMethod(
    'provider.fetchModels',
    async (params): Promise<ProviderFetchModelsRpcResult> => {
      const provider = requireProvider(params.provider);
      const providerId = normalizeProviderId(params.providerId);
      const rawKey = readRpcOptionalString(params, 'apiKey')?.trim();
      const rawBaseUrl = readRpcOptionalString(params, 'baseUrl')?.trim();
      const fallbackCred = providerId
        ? ctx.providerVault?.resolveRawCredential(provider, providerId)
        : ctx.providerVault?.resolveRawCredential(provider);
      const apiKey = rawKey && rawKey.length > 0 ? rawKey : fallbackCred?.apiKey;
      if (!apiKey) {
        throw new OrchestratorValidationError(
          `No API key provided or saved for provider "${providerId ?? provider}".`
        );
      }
      const baseUrl = rawBaseUrl && rawBaseUrl.length > 0 ? rawBaseUrl : fallbackCred?.baseUrl;
      const effectiveProviderId =
        providerId ??
        inferProviderAccountId({
          provider,
          ...(baseUrl !== undefined ? { baseUrl } : {})
        });

      let fetchedResult: ProviderFetchModelsRpcResult;
      try {
        fetchedResult = await ctx.fetchProviderModelsImpl({
          provider,
          providerId: effectiveProviderId,
          apiKey,
          ...(baseUrl !== undefined ? { baseUrl } : {})
        });
      } catch (err) {
        const statusCode = err instanceof ProviderHttpError ? err.statusCode : undefined;
        const rawMsg = err instanceof Error ? err.message : String(err);
        const scrubbedMsg = redactKeyFragments(rawMsg);
        if ((statusCode === 401 || statusCode === 403) && ctx.providerVault) {
          await ctx.providerVault
            .markAccountInvalid(provider, scrubbedMsg, providerId ?? effectiveProviderId)
            .catch(() => {});
        }
        if (err instanceof Error && scrubbedMsg !== err.message) {
          err.message = scrubbedMsg;
        }
        throw err;
      }

      const stampedModels = fetchedResult.models.map((item) => ({
        ...item,
        providerId: effectiveProviderId
      }));
      const stampedResult: ProviderFetchModelsRpcResult = {
        ...fetchedResult,
        providerId: effectiveProviderId,
        models: stampedModels
      };

      if (fetchedResult.source === 'remote' && ctx.providerVault) {
        try {
          if (rawKey && rawKey.length > 0) {
            for (const project of ctx.orchestrator.store.listProjects()) {
              ctx.providerVault.assertOutsideWorkspace(project.workspaceRoot);
              for (const agent of ctx.orchestrator.store.listProjectAgents(project.projectId)) {
                if (agent.worktreePath) {
                  ctx.providerVault.assertOutsideWorkspace(agent.worktreePath);
                }
              }
            }
            await ctx.providerVault.setCredential(
              {
                provider,
                ...(providerId ? { providerId } : {}),
                apiKey: rawKey,
                ...(baseUrl !== undefined ? { baseUrl } : {})
              },
              { verificationStatus: 'verified' }
            );
          } else {
            await ctx.providerVault.markAccountVerified(
              provider,
              providerId ?? effectiveProviderId
            );
          }
        } catch {
          // Do not fail model listing if vault is locked/corrupt or outside-workspace check fails.
        }
      }

      if (ctx.runtimeSettings && ctx.modelRegistry) {
        for (const fetched of stampedModels) {
          const existingCfg = ctx.runtimeSettings.getConfiguredModel(fetched.id, {
            providerId: effectiveProviderId,
            provider: fetched.provider,
            dialect: fetched.dialect,
            ...(baseUrl !== undefined ? { baseUrl } : {})
          });
          if (!existingCfg || existingCfg.provider !== fetched.provider) {
            continue;
          }
          const existingProviderId = inferProviderAccountId({
            provider: existingCfg.provider,
            providerId: existingCfg.providerId,
            dialect: existingCfg.dialect,
            baseUrl: existingCfg.baseUrl,
            modelId: existingCfg.modelId
          });
          if (existingProviderId !== effectiveProviderId) {
            continue;
          }
          const nextMaxContext = fetched.maxContextWindow;
          const nextMaxOutput = fetched.maxOutputTokens;
          const outputReserve = computeOutputReserve({ maxOutputTokens: nextMaxOutput });
          const minValidEffective = Math.min(nextMaxContext, outputReserve + 4_096);
          const shouldRecomputeEffective =
            nextMaxContext > existingCfg.maxContextWindow ||
            (existingCfg.effectiveContextLimitCustomized !== true &&
              existingCfg.effectiveContextLimit < fetched.effectiveContextLimit);
          const rawNextEffective = shouldRecomputeEffective
            ? computeDefaultEffectiveContextLimit(nextMaxContext, nextMaxOutput)
            : existingCfg.effectiveContextLimit;
          const nextEffective = Math.min(
            nextMaxContext,
            Math.max(minValidEffective, rawNextEffective)
          );
          const preserveManualThinking = existingCfg.thinkingMetadataSource === 'manual';
          const nextThinkingSupport = preserveManualThinking
            ? existingCfg.thinkingSupport
            : (fetched.thinkingSupport ?? existingCfg.thinkingSupport);
          const nextSupportedEfforts = preserveManualThinking
            ? existingCfg.supportedReasoningEfforts
            : nextThinkingSupport === 'effort_levels'
              ? (fetched.supportedReasoningEfforts ?? existingCfg.supportedReasoningEfforts)
              : undefined;
          const nextDefaultEffort = preserveManualThinking
            ? existingCfg.defaultReasoningEffort
            : nextThinkingSupport === 'effort_levels'
              ? (fetched.defaultReasoningEffort ?? existingCfg.defaultReasoningEffort)
              : undefined;
          const nextThinkingMetadataSource: ThinkingMetadataSource | undefined =
            preserveManualThinking
              ? 'manual'
              : (fetched.thinkingMetadataSource ?? existingCfg.thinkingMetadataSource);

          const refreshedItem: ProviderModelConfigItem = {
            ...existingCfg,
            providerId: existingProviderId,
            displayName: fetched.displayName || existingCfg.displayName,
            dialect: fetched.dialect,
            maxContextWindow: nextMaxContext,
            effectiveContextLimit: nextEffective,
            maxOutputTokens: nextMaxOutput,
            ...(nextThinkingSupport !== undefined ? { thinkingSupport: nextThinkingSupport } : {}),
            ...(nextSupportedEfforts !== undefined
              ? { supportedReasoningEfforts: [...nextSupportedEfforts] }
              : { supportedReasoningEfforts: undefined }),
            ...(nextDefaultEffort !== undefined
              ? { defaultReasoningEffort: nextDefaultEffort }
              : { defaultReasoningEffort: undefined }),
            ...(nextThinkingMetadataSource !== undefined
              ? { thinkingMetadataSource: nextThinkingMetadataSource }
              : {})
          };

          const existingProfile =
            ctx.modelRegistry.getScoped({
              modelId: fetched.id,
              providerId: existingProviderId,
              provider: refreshedItem.provider,
              dialect: refreshedItem.dialect,
              baseUrl: refreshedItem.baseUrl
            }) ?? ctx.modelRegistry.get(fetched.id);
          const refreshedProfile: ModelProfile = {
            id: refreshedItem.modelId,
            displayName: refreshedItem.displayName,
            provider: refreshedItem.provider,
            providerId: existingProviderId,
            dialect: refreshedItem.dialect,
            maxContextWindow: refreshedItem.maxContextWindow,
            effectiveContextLimit: refreshedItem.effectiveContextLimit,
            maxOutputTokens: refreshedItem.maxOutputTokens,
            capabilities: {
              tools: existingProfile?.capabilities.tools ?? true,
              thinking: (nextThinkingSupport ?? 'none') !== 'none',
              vision:
                existingProfile?.capabilities.vision ??
                (refreshedItem.provider === 'anthropic' || refreshedItem.provider === 'gemini'),
              promptCaching: existingProfile?.capabilities.promptCaching ?? true,
              ...(nextThinkingSupport !== undefined
                ? { thinkingSupport: nextThinkingSupport }
                : {}),
              ...(nextSupportedEfforts !== undefined
                ? { supportedReasoningEfforts: [...nextSupportedEfforts] }
                : {}),
              ...(nextDefaultEffort !== undefined
                ? { defaultReasoningEffort: nextDefaultEffort }
                : {})
            },
            ...(existingProfile?.pricingPerMillion
              ? { pricingPerMillion: existingProfile.pricingPerMillion }
              : {}),
            trustDomain: refreshedItem.trustDomain,
            ...(refreshedItem.baseUrl !== undefined ? { baseUrl: refreshedItem.baseUrl } : {})
          };

          try {
            validateSweetSpotConfig(refreshedProfile);
            await ctx.runtimeSettings.upsertConfiguredModel(refreshedItem);
            const currentPrimary = ctx.modelRegistry.get(refreshedProfile.id);
            const primaryAccountId = currentPrimary
              ? inferProviderAccountId({
                  provider: currentPrimary.provider,
                  providerId: currentPrimary.providerId,
                  dialect: currentPrimary.dialect,
                  baseUrl: currentPrimary.baseUrl,
                  modelId: currentPrimary.id
                })
              : undefined;
            if (!currentPrimary || primaryAccountId === existingProviderId) {
              ctx.modelRegistry.register(refreshedProfile);
            } else {
              ctx.modelRegistry.registerScoped(refreshedProfile);
            }
          } catch {
            // Keep existing valid persisted model if newly fetched bounds are inconsistent.
          }
        }
      }

      return stampedResult;
    }
  );
}
