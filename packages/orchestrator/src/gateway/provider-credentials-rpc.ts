import { DIAGNOSTIC_EVENTS, emitRuntimeEvent } from '@fugue/client-core';
import {
  inferProviderAccountId,
  type ProviderCredentialStatus,
  type ProviderListCredentialsRpcResult,
  type ProviderModelConfigItem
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
import { readRpcRequiredString } from '../rpc/rpc-utils.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { RpcMethodHandler } from './types.js';

export interface ProviderCredentialsRpcContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault?: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  modelRegistry?: ModelRegistry;
  fetchProviderModelsImpl: typeof fetchProviderModels;
}

export function registerProviderCredentialsRpcMethods(ctx: ProviderCredentialsRpcContext): void {
  const vault = ctx.providerVault;
  if (!vault) {
    return;
  }

  const checkVaultLocation = () => {
    for (const project of ctx.orchestrator.store.listProjects()) {
      vault.assertOutsideWorkspace(project.workspaceRoot);
      for (const agent of ctx.orchestrator.store.listProjectAgents(project.projectId)) {
        if (agent.worktreePath) vault.assertOutsideWorkspace(agent.worktreePath);
      }
    }
  };

  const buildVaultStatusResult = (): ProviderListCredentialsRpcResult => {
    const vaultError = vault.getVaultError();
    return {
      credentials: vault.listStatuses(),
      accounts: vault.listAccountStatuses(),
      vaultState: vault.getVaultState(),
      ...(vaultError !== undefined ? { vaultError } : {})
    };
  };

  ctx.registerMethod('provider.listCredentials', buildVaultStatusResult);
  ctx.registerMethod('provider.credentialsStatus', buildVaultStatusResult);
  ctx.registerMethod('provider.accounts', buildVaultStatusResult);

  ctx.registerMethod(
    'provider.setCredential',
    async (params): Promise<ProviderCredentialStatus> => {
      const provider = requireProvider(params.provider);
      const providerId = normalizeProviderId(params.providerId);
      const apiKey =
        params.apiKey !== undefined ? readRpcRequiredString(params, 'apiKey') : undefined;
      let baseUrl: string | undefined;
      const hasExplicitBaseUrl = params.baseUrl !== undefined;
      if (params.baseUrl !== undefined && params.baseUrl !== null) {
        if (typeof params.baseUrl !== 'string') {
          throw new OrchestratorValidationError('RPC parameter "baseUrl" must be a string.');
        }
        const trimmed = params.baseUrl.trim();
        if (trimmed.length > 0) {
          baseUrl = trimmed;
        }
      }
      const verify = params.verify === true;
      checkVaultLocation();

      let status: ProviderCredentialStatus;
      if (apiKey === undefined) {
        status = await vault.updateAccountBaseUrl(provider, baseUrl, providerId);
      } else {
        status = await vault.setCredential({
          provider,
          ...(providerId ? { providerId } : {}),
          apiKey,
          ...(baseUrl !== undefined ? { baseUrl } : {})
        });
        emitRuntimeEvent(DIAGNOSTIC_EVENTS.ONBOARDING_MODEL_CONFIGURED, {
          providerCategory: provider
        });
      }

      const effectiveProviderId =
        providerId ??
        inferProviderAccountId({
          provider,
          ...(status.baseUrl !== undefined ? { baseUrl: status.baseUrl } : {})
        });

      if (hasExplicitBaseUrl && ctx.runtimeSettings && ctx.modelRegistry) {
        for (const cfg of ctx.runtimeSettings.listConfiguredModels()) {
          if (cfg.provider !== provider) {
            continue;
          }
          const cfgAccountId = inferProviderAccountId({
            provider: cfg.provider,
            providerId: cfg.providerId,
            dialect: cfg.dialect,
            baseUrl: cfg.baseUrl,
            modelId: cfg.modelId
          });
          if (cfgAccountId !== effectiveProviderId) {
            continue;
          }
          if ((cfg.baseUrl ?? undefined) === status.baseUrl) {
            continue;
          }
          const { baseUrl: prevBaseUrl, ...restCfg } = cfg;
          const nextCfg: ProviderModelConfigItem = {
            ...restCfg,
            providerId: cfgAccountId,
            ...(status.baseUrl !== undefined ? { baseUrl: status.baseUrl } : {})
          };
          await ctx.runtimeSettings.removeConfiguredModel(cfg.modelId, {
            providerId: cfgAccountId,
            provider: cfg.provider,
            dialect: cfg.dialect,
            ...(prevBaseUrl !== undefined ? { baseUrl: prevBaseUrl } : {})
          });
          await ctx.runtimeSettings.upsertConfiguredModel(nextCfg);
          const existingProfile =
            ctx.modelRegistry.getScoped({
              modelId: cfg.modelId,
              providerId: cfgAccountId,
              provider: cfg.provider,
              dialect: cfg.dialect,
              baseUrl: prevBaseUrl
            }) ?? ctx.modelRegistry.get(cfg.modelId);
          if (existingProfile) {
            const { baseUrl: _prevProfileUrl, ...restProfile } = existingProfile;
            try {
              ctx.modelRegistry.registerScoped({
                ...restProfile,
                providerId: cfgAccountId,
                ...(status.baseUrl !== undefined ? { baseUrl: status.baseUrl } : {})
              });
            } catch {
              // Keep existing valid profile if bounds cannot be updated.
            }
          }
        }
      }

      if (verify) {
        const resolvedCred =
          apiKey !== undefined
            ? { apiKey, baseUrl: status.baseUrl }
            : providerId
              ? vault.resolveRawCredential(provider, providerId)
              : vault.resolveRawCredential(provider);
        if (resolvedCred?.apiKey) {
          try {
            const check = await ctx.fetchProviderModelsImpl({
              provider,
              providerId: effectiveProviderId,
              apiKey: resolvedCred.apiKey,
              ...(status.baseUrl !== undefined ? { baseUrl: status.baseUrl } : {})
            });
            if (check.source === 'remote') {
              await vault.markAccountVerified(provider, providerId ?? effectiveProviderId);
            }
          } catch (err) {
            const statusCode = err instanceof ProviderHttpError ? err.statusCode : undefined;
            const scrubbed = redactKeyFragments(
              err instanceof Error ? err.message : String(err)
            );
            if (statusCode === 401 || statusCode === 403) {
              await vault.markAccountInvalid(
                provider,
                scrubbed,
                providerId ?? effectiveProviderId
              );
            }
            if (err instanceof Error && scrubbed !== err.message) {
              err.message = scrubbed;
            }
            throw err;
          }
          const refreshed = providerId
            ? vault.listAccountStatuses().find((entry) => entry.providerId === providerId)
            : vault.listStatuses().find((entry) => entry.provider === provider);
          if (refreshed) {
            status = refreshed;
          }
        }
      }

      return status;
    }
  );

  ctx.registerMethod('provider.clearCredential', (params) => {
    const provider = requireProvider(params.provider);
    const providerId = normalizeProviderId(params.providerId);
    checkVaultLocation();
    return vault.clearCredential(provider, providerId);
  });
}
