import {
  buildRedactedDiagnosticBundle,
  getRecentDiagnosticErrors,
  getRecentDiagnosticEvents,
  hasExternalRuntimeObserver
} from '@fugue/client-core';
import {
  normalizeExecutionPermissionMode,
  type DiagnosticsExportBundleRpcResult,
  type ExecutionPermissionPolicy,
  type McpServerConfigItem,
  type McpServerRuntimeStatus,
  type McpTestServerRpcParams,
  type McpTestServerRpcResult,
  type McpUpsertServerRpcParams,
  type PermissionsUpdatePolicyRpcParams,
  type PreferencesUpdateRpcParams
} from '@fugue/protocol';
import {
  syncDesktopDiagnosticsEnabled
} from '../../services/desktop-diagnostics';
import { generateClientId } from '../helpers/interaction-and-utils';
import {
  cloneGeneralPreferences,
  clonePermissionPolicy,
  sanitizeStringList
} from '../helpers/preferences-storage';
import type { WorkbenchStoreContext } from './context';

export async function updatePermissionPolicy(
  ctx: WorkbenchStoreContext,
  patch: PermissionsUpdatePolicyRpcParams
): Promise<void> {
  const state = ctx.getState();
  const current = state.permissionPolicy;
  const optimistic: ExecutionPermissionPolicy = {
    mode:
      patch.mode !== undefined
        ? (normalizeExecutionPermissionMode(patch.mode) ?? current.mode)
        : current.mode,
    workspaceWritePolicy:
      patch.workspaceWritePolicy !== undefined
        ? patch.workspaceWritePolicy === 'ask'
          ? 'ask'
          : 'auto'
        : current.workspaceWritePolicy,
    allowSafeReadOnlyShell:
      patch.allowSafeReadOnlyShell !== undefined
        ? Boolean(patch.allowSafeReadOnlyShell)
        : current.allowSafeReadOnlyShell,
    allowedCommandPrefixes:
      patch.allowedCommandPrefixes !== undefined
        ? sanitizeStringList(patch.allowedCommandPrefixes)
        : [...current.allowedCommandPrefixes],
    deniedCommandPatterns:
      patch.deniedCommandPatterns !== undefined
        ? sanitizeStringList(patch.deniedCommandPatterns)
        : [...current.deniedCommandPatterns]
  };

  ctx.setState((prev) => ({
    ...prev,
    permissionPolicy: optimistic
  }));

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.updatePermissionPolicy(patch);
    if (ctx.isDisposed() || ctx.getClient() !== client) return;
    ctx.setState((prev) => ({
      ...prev,
      permissionPolicy: clonePermissionPolicy(res.policy)
    }));
  }
}

export async function updateGeneralPreferences(
  ctx: WorkbenchStoreContext,
  patch: PreferencesUpdateRpcParams
): Promise<void> {
  const state = ctx.getState();
  const previous = state.generalPreferences;
  const optimistic = cloneGeneralPreferences({
    ...previous,
    ...patch
  });
  ctx.setState((prev) => ({
    ...prev,
    generalPreferences: optimistic
  }));
  if (typeof patch.anonymousDiagnosticsEnabled === 'boolean') {
    syncDesktopDiagnosticsEnabled(patch.anonymousDiagnosticsEnabled);
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    try {
      const res = await client.updateGeneralPreferences(patch);
      if (ctx.isDisposed() || ctx.getClient() !== client) return;
      const persisted = cloneGeneralPreferences(res.preferences);
      ctx.setState((prev) => ({
        ...prev,
        generalPreferences: persisted
      }));
      if (typeof persisted.anonymousDiagnosticsEnabled === 'boolean') {
        syncDesktopDiagnosticsEnabled(persisted.anonymousDiagnosticsEnabled);
      }
    } catch (err) {
      if (ctx.isDisposed() || ctx.getClient() !== client) throw err;
      ctx.setState((prev) => ({
        ...prev,
        generalPreferences: previous
      }));
      if (typeof previous.anonymousDiagnosticsEnabled === 'boolean') {
        syncDesktopDiagnosticsEnabled(previous.anonymousDiagnosticsEnabled);
      }
      throw err;
    }
  }
}

export async function exportRedactedDiagnosticsBundle(
  ctx: WorkbenchStoreContext,
  note?: string
): Promise<DiagnosticsExportBundleRpcResult> {
  const state = ctx.getState();
  const client = ctx.getClient();
  const clientEvents = getRecentDiagnosticEvents();
  const clientErrors = getRecentDiagnosticErrors();

  if (state.connectionMode === 'live' && client) {
    try {
      const res = await client.exportDiagnosticsBundle({
        runtime: 'desktop',
        clientEvents,
        clientErrors,
        ...(note ? { note } : {})
      });
      return {
        ...res,
        externalObserverAttached: res.externalObserverAttached || hasExternalRuntimeObserver()
      };
    } catch {
      // Fall back to local renderer diagnostics bundle if daemon is unavailable.
    }
  }

  const activeProviderCategories = state.providerCredentials
    .filter((c) => c.configured)
    .map((c) => c.provider);
  const activeAcpCategories = state.acpAgents
    .filter((a) => a.enabled)
    .map((a) => a.presetId ?? a.id);
  const enabled = state.generalPreferences.anonymousDiagnosticsEnabled ?? true;

  const built = buildRedactedDiagnosticBundle({
    appVersion: state.updateState.currentVersion || '0.10.0',
    runtime: 'desktop',
    platform: typeof navigator !== 'undefined' ? navigator.platform || 'unknown' : 'unknown',
    arch: 'unknown',
    activeProviderCategories,
    activeAcpCategories,
    featureFlags: {
      externalObserverAttached: hasExternalRuntimeObserver(),
      anonymousDiagnosticsEnabled: enabled
    },
    ...(note ? { note } : {})
  });
  return {
    bundle: built.bundle,
    json: built.json,
    summary: built.summary,
    externalObserverAttached: hasExternalRuntimeObserver(),
    anonymousDiagnosticsEnabled: enabled
  };
}

export async function upsertMcpServer(
  ctx: WorkbenchStoreContext,
  server: McpUpsertServerRpcParams
): Promise<McpServerConfigItem> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.upsertMcpServer(server);
    const saved = res.server;
    if (ctx.isDisposed() || ctx.getClient() !== client) return saved;
    ctx.setState((prev) => {
      const exists = prev.mcpServers.some((item) => item.id === saved.id);
      const nextServers = exists
        ? prev.mcpServers.map((item) => (item.id === saved.id ? saved : item))
        : [...prev.mcpServers, saved];
      const nextStatuses = res.status
        ? [...prev.mcpStatuses.filter((st) => st.id !== res.status!.id), res.status]
        : prev.mcpStatuses;
      return {
        ...prev,
        mcpServers: nextServers,
        mcpStatuses: nextStatuses
      };
    });
    return saved;
  }

  const id = server.id?.trim() || generateClientId('mcp');
  const saved: McpServerConfigItem = {
    id,
    name: server.name.trim() || id,
    transport: server.transport,
    enabled: server.enabled ?? true,
    ...(server.command !== undefined ? { command: server.command.trim() } : {}),
    ...(server.args !== undefined ? { args: [...server.args] } : {}),
    ...(server.url !== undefined ? { url: server.url.trim() } : {}),
    ...(server.headers !== undefined ? { headers: { ...server.headers } } : {})
  };
  ctx.setState((prev) => {
    const exists = prev.mcpServers.some((item) => item.id === saved.id);
    return {
      ...prev,
      mcpServers: exists
        ? prev.mcpServers.map((item) => (item.id === saved.id ? saved : item))
        : [...prev.mcpServers, saved]
    };
  });
  return saved;
}

export async function removeMcpServer(ctx: WorkbenchStoreContext, id: string): Promise<void> {
  const cleanId = id.trim();
  if (!cleanId) {
    return;
  }
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    await client.removeMcpServer({ id: cleanId });
    if (ctx.isDisposed() || ctx.getClient() !== client) return;
  }
  ctx.setState((prev) => ({
    ...prev,
    mcpServers: prev.mcpServers.filter((item) => item.id !== cleanId),
    mcpStatuses: prev.mcpStatuses.filter((st) => st.id !== cleanId)
  }));
}

export async function testMcpServer(
  ctx: WorkbenchStoreContext,
  idOrParams: string | McpTestServerRpcParams
): Promise<McpTestServerRpcResult> {
  const params: McpTestServerRpcParams =
    typeof idOrParams === 'string' ? { id: idOrParams } : idOrParams;

  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.testMcpServer(params);
    if (ctx.isDisposed() || ctx.getClient() !== client) return res;
    ctx.setState((prev) => ({
      ...prev,
      mcpStatuses: [...prev.mcpStatuses.filter((st) => st.id !== res.status.id), res.status]
    }));
    return res;
  }

  const targetId = params.id ?? params.server?.id ?? 'demo-mcp';
  const demoStatus: McpServerRuntimeStatus = {
    id: targetId,
    connected: true,
    toolCount: 2,
    toolNames: ['demo_search', 'demo_fetch']
  };
  ctx.setState((prev) => ({
    ...prev,
    mcpStatuses: [...prev.mcpStatuses.filter((st) => st.id !== demoStatus.id), demoStatus]
  }));
  return { ok: true, status: demoStatus };
}
