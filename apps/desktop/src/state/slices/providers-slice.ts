import {
  inferProviderAccountId,
  type ProviderCredentialStatus,
  type ProviderFamily,
  type ProviderModelConfigItem,
  type ProviderVaultState
} from '@fugue/protocol';
import { maskApiKey } from '../helpers/interaction-and-utils';
import { cloneGeneralPreferences, clonePermissionPolicy } from '../helpers/preferences-storage';
import {
  defaultCloudConnectionStatus,
  deriveAccountsFromFamilyCredentials
} from '../helpers/provider-defaults';
import { deriveAcpHealthMap } from './acp-slice';
import type { WorkbenchStoreContext } from './context';

export {
  fetchProviderModels,
  removeModelConfig,
  updateModelSweetSpot
} from './providers-fetch-models';
export {
  createKbCollection,
  deleteKbDocument,
  ingestKbDocument,
  ingestKbFile,
  loadCitationExcerpt,
  refreshKbEmbeddingConfig,
  refreshProjectKnowledge,
  updateKbEmbeddingConfig
} from './providers-kb';
export { updateModelConfig } from './providers-model-config';
export {
  exportRedactedDiagnosticsBundle,
  removeMcpServer,
  testMcpServer,
  updateGeneralPreferences,
  updatePermissionPolicy,
  upsertMcpServer
} from './providers-policy-mcp';
export {
  deleteSkill,
  getSkill,
  importExternalSkills,
  loadSkills,
  toggleSkill,
  updateMemory,
  upsertSkill
} from './providers-skills-memory';

export function listEnabledModels(ctx: WorkbenchStoreContext): ProviderModelConfigItem[] {
  return ctx.getState().configuredModels.filter((model) => model.enabled);
}

export function hasAnyActiveModel(ctx: WorkbenchStoreContext): boolean {
  const state = ctx.getState();
  const hasOnlineRemoteHost =
    state.cloudStatus.loggedIn &&
    state.cloudStatus.devices.some(
      (d) => d.online && d.isHostNode && d.deviceId !== state.cloudStatus.deviceId
    );
  return (
    state.configuredModels.some((model) => model.enabled) ||
    state.acpAgents.some((agent) => agent.enabled && agent.available) ||
    state.bridgeStatuses.some((bridge) => bridge.enabled && bridge.available) ||
    hasOnlineRemoteHost
  );
}

export async function setProviderCredential(
  ctx: WorkbenchStoreContext,
  provider: ProviderFamily,
  apiKey: string,
  baseUrl?: string,
  providerId?: string
): Promise<void> {
  const cleanKey = apiKey.trim();
  const cleanBaseUrl = baseUrl?.trim() || undefined;
  const cleanProviderId = providerId?.trim().toLowerCase() || undefined;
  if (!cleanKey) {
    throw new Error('API key must be non-empty.');
  }
  const accountId =
    cleanProviderId ?? inferProviderAccountId({ provider, baseUrl: cleanBaseUrl });

  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    await client.setProviderCredential({
      provider,
      ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
      apiKey: cleanKey,
      ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) return;
    await refreshRuntimeSettings(ctx);
    if (ctx.isDisposed() || ctx.getClient() !== client) return;
    ctx.setState((prev) => ({
      ...prev,
      statusBanner: `Saved ${accountId} API credential to local encrypted storage.`
    }));
    return;
  }

  const maskedHint = maskApiKey(cleanKey);
  const updatedFamilyStatus: ProviderCredentialStatus = {
    provider,
    configured: true,
    source: 'vault',
    maskedHint,
    ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {})
  };
  const updatedAccountStatus: ProviderCredentialStatus = {
    ...updatedFamilyStatus,
    providerId: accountId
  };

  ctx.setState((prev) => {
    const shouldUpdateFamily = provider !== 'openai-compat' || !cleanProviderId;
    const nextCreds = shouldUpdateFamily
      ? prev.providerCredentials.some((c) => c.provider === provider)
        ? prev.providerCredentials.map((c) => (c.provider === provider ? updatedFamilyStatus : c))
        : [...prev.providerCredentials, updatedFamilyStatus]
      : prev.providerCredentials;

    const accountExists = prev.providerAccounts.some((a) => a.providerId === accountId);
    const nextAccounts = accountExists
      ? prev.providerAccounts.map((a) => (a.providerId === accountId ? updatedAccountStatus : a))
      : [...prev.providerAccounts, updatedAccountStatus];

    return {
      ...prev,
      providerCredentials: nextCreds,
      providerAccounts: nextAccounts,
      statusBanner: `Updated ${accountId} credential (${maskedHint}) in preview mode.`
    };
  });
}

export async function updateProviderBaseUrl(
  ctx: WorkbenchStoreContext,
  provider: ProviderFamily,
  baseUrl: string | undefined,
  providerId?: string
): Promise<void> {
  const cleanBaseUrl = baseUrl?.trim();
  const cleanProviderId = providerId?.trim().toLowerCase() || undefined;
  const accountId =
    cleanProviderId ?? inferProviderAccountId({ provider, baseUrl: cleanBaseUrl });

  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    await client.setProviderCredential({
      provider,
      ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
      baseUrl: cleanBaseUrl ?? ''
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) return;
    await refreshRuntimeSettings(ctx);
    if (ctx.isDisposed() || ctx.getClient() !== client) return;
    ctx.setState((prev) => ({
      ...prev,
      statusBanner: `Updated ${accountId} API base URL.`
    }));
    return;
  }

  ctx.setState((prev) => ({
    ...prev,
    providerAccounts: prev.providerAccounts.map((a) =>
      a.providerId === accountId
        ? {
            ...a,
            ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : { baseUrl: undefined })
          }
        : a
    ),
    providerCredentials:
      provider !== 'openai-compat' || !cleanProviderId
        ? prev.providerCredentials.map((c) =>
            c.provider === provider
              ? {
                  ...c,
                  ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : { baseUrl: undefined })
                }
              : c
          )
        : prev.providerCredentials,
    statusBanner: `Updated ${accountId} API base URL.`
  }));
}

export async function clearProviderCredential(
  ctx: WorkbenchStoreContext,
  provider: ProviderFamily,
  providerId?: string
): Promise<void> {
  const cleanProviderId = providerId?.trim().toLowerCase() || undefined;
  const state = ctx.getState();
  const client = ctx.getClient();

  if (state.connectionMode === 'live' && client) {
    await client.clearProviderCredential({
      provider,
      ...(cleanProviderId ? { providerId: cleanProviderId } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) return;
    await refreshRuntimeSettings(ctx);
    if (ctx.isDisposed() || ctx.getClient() !== client) return;
    ctx.setState((prev) => ({
      ...prev,
      statusBanner: `Cleared ${cleanProviderId ?? provider} credential from local encrypted storage.`
    }));
    return;
  }

  ctx.setState((prev) => {
    const legacyFamilyCred = prev.providerCredentials.find((c) => c.provider === provider);
    const inferredLegacyAccount = legacyFamilyCred?.configured
      ? inferProviderAccountId({
          provider: legacyFamilyCred.provider,
          providerId: legacyFamilyCred.providerId,
          baseUrl: legacyFamilyCred.baseUrl
        })
      : undefined;

    const targetAccountId =
      cleanProviderId ?? (provider !== 'openai-compat' ? provider : inferredLegacyAccount);

    const shouldClearFamily =
      !cleanProviderId ||
      provider !== 'openai-compat' ||
      inferredLegacyAccount === cleanProviderId;

    const nextCreds = shouldClearFamily
      ? prev.providerCredentials.map((c) =>
          c.provider === provider ? { provider, configured: false, source: 'none' as const } : c
        )
      : prev.providerCredentials;

    const nextAccounts = targetAccountId
      ? prev.providerAccounts.map((a) =>
          a.providerId === targetAccountId
            ? { provider, providerId: targetAccountId, configured: false, source: 'none' as const }
            : a
        )
      : prev.providerAccounts;

    return {
      ...prev,
      providerCredentials: nextCreds,
      providerAccounts: nextAccounts,
      statusBanner: `Cleared ${cleanProviderId ?? provider} credential in preview mode.`
    };
  });
}

export async function refreshRuntimeSettings(ctx: WorkbenchStoreContext): Promise<void> {
  if (ctx.isDisposed()) return;
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode !== 'live' || !client) {
    return;
  }
  const startAcpEpoch = ctx.getAcpMutationEpoch();
  const [
    credRes,
    bridgeRes,
    acpRes,
    cloudRes,
    modelRes,
    configuredRes,
    permissionRes,
    generalPrefsRes,
    mcpServersRes
  ] = await Promise.all([
    client.listProviderCredentials().catch(() => undefined),
    client.listBridgeStatus().catch(() => undefined),
    client.listAcpAgents({ probeNow: false }).catch(() => undefined),
    client.getCloudStatus().catch(() => undefined),
    client.listModelProfiles().catch(() => undefined),
    client.listConfiguredModels().catch(() => undefined),
    client.getPermissionPolicy().catch(() => undefined),
    client.getGeneralPreferences().catch(() => undefined),
    client.listMcpServers().catch(() => undefined)
  ]);
  if (ctx.isDisposed() || ctx.getClient() !== client) return;

  ctx.setState((prev) => {
    const providerCredentials = credRes?.credentials ?? prev.providerCredentials;
    const providerAccounts = credRes
      ? credRes.accounts && credRes.accounts.length > 0
        ? credRes.accounts
        : deriveAccountsFromFamilyCredentials(providerCredentials)
      : prev.providerAccounts;
    const vaultState: ProviderVaultState = credRes
      ? (credRes.vaultState ??
        providerAccounts.find((a) => a.vaultState)?.vaultState ??
        providerCredentials.find((c) => c.vaultState)?.vaultState ??
        'ready')
      : prev.vaultState;
    const vaultError = credRes ? credRes.vaultError : prev.vaultError;
    const acpFresh = ctx.getAcpMutationEpoch() === startAcpEpoch;
    const nextAcpAgents =
      acpFresh && Array.isArray(acpRes?.agents) && acpRes.agents.length > 0
        ? acpRes.agents
        : prev.acpAgents;
    return {
      ...prev,
      providerCredentials,
      providerAccounts,
      vaultState,
      vaultError,
      bridgeStatuses:
        bridgeRes && bridgeRes.bridges.length > 0 ? bridgeRes.bridges : prev.bridgeStatuses,
      acpAgents: nextAcpAgents,
      acpHealthById: deriveAcpHealthMap(nextAcpAgents),
      cloudStatus:
        cloudRes?.status && typeof cloudRes.status === 'object'
          ? {
              ...defaultCloudConnectionStatus(),
              ...cloudRes.status,
              devices: Array.isArray(cloudRes.status.devices) ? cloudRes.status.devices : [],
              availableOAuthProviders: Array.isArray(cloudRes.status.availableOAuthProviders)
                ? cloudRes.status.availableOAuthProviders
                : defaultCloudConnectionStatus().availableOAuthProviders
            }
          : prev.cloudStatus,
      models: modelRes && modelRes.models.length > 0 ? modelRes.models : prev.models,
      configuredModels: configuredRes?.models ?? prev.configuredModels,
      permissionPolicy: permissionRes
        ? clonePermissionPolicy(permissionRes.policy)
        : prev.permissionPolicy,
      generalPreferences: generalPrefsRes
        ? cloneGeneralPreferences(generalPrefsRes.preferences)
        : prev.generalPreferences,
      mcpServers: mcpServersRes ? mcpServersRes.servers : prev.mcpServers,
      mcpStatuses: mcpServersRes ? mcpServersRes.statuses : prev.mcpStatuses
    };
  });
}
