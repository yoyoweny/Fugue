import { ACP_BRIDGE_CAPABILITIES, diagnoseAcpAgentHealth, getAcpPresetSpec, type AcpHealthDiagnostic } from '@fugue/bridges';
import {
  resolveEnginePeerCollabCapability,
  type AcpAgentDescriptor,
  type AcpAgentHealthStatus,
  type AcpAgentInstallProgress,
  type AcpConfigureAgentRpcParams,
  type AcpListAgentsRpcParams,
  type AcpProbeAgentsRpcParams,
  type AcpProbeAgentsRpcResult,
  type AcpRemoveCustomAgentRpcResult
} from '@fugue/protocol';
import type { ManagedAcpLifecycleService } from '../acp-manager/index.js';
import type { GatewayAcpController } from '../gateway.js';
import { OrchestratorValidationError } from '../orchestrator.js';
import { buildUpsertedAcpAgent, resolveCanonicalAcpAgentId, type RuntimeSettingsStore, type StoredAcpAgentConfig } from '../runtime-config.js';
import type { AgentSessionHost } from '../session-host.js';
import {
  buildAcpDiagnoseInput,
  createAcpLifecycleMethods,
  enrichAcpDescriptor
} from './acp-lifecycle-wiring.js';
import { toAcpBridgeMetadata } from './bridge-configurator.js';
import {
  discoverAcpMetadataOnHealthyProbe,
  resolveDescriptorMetadata,
  withProbeAndDiscoveredState
} from './acp-metadata-discovery.js';
import type { DaemonAcpBridgeFactory } from './types.js';

export function createDaemonAcpController(deps: {
  runtimeSettings: RuntimeSettingsStore;
  sessionHost: AgentSessionHost;
  acpBridgeFactory: DaemonAcpBridgeFactory;
  lifecycleService?: ManagedAcpLifecycleService;
  deleteEngineHandles?: (engineType: StoredAcpAgentConfig['engineType']) => void;
  onLifecycleProgress?: (progress: AcpAgentInstallProgress) => void;
  diagnoseHealth?: typeof diagnoseAcpAgentHealth;
  preferDiagnoseHealth?: boolean;
  now?: () => number;
  onCapabilitiesChanged: () => void;
}): GatewayAcpController {
  const diagnoseHealth = deps.diagnoseHealth ?? diagnoseAcpAgentHealth;
  const preferDiagnoseHealth = deps.preferDiagnoseHealth ?? true;
  const cachedDiagnostics = new Map<string, AcpHealthDiagnostic>();
  const probeGenerationById = new Map<string, number>();
  const activeRemovalsById = new Map<string, Set<{ token: symbol; gen: number }>>();
  const getProbeGen = (id: string): number => probeGenerationById.get(id) ?? 0;
  const bumpProbeGen = (id: string): number => { const next = getProbeGen(id) + 1; probeGenerationById.set(id, next); return next; };
  const isRemovingAgent = (id: string): boolean => {
    const set = activeRemovalsById.get(id);
    if (!set || set.size === 0) return false;
    const currentGen = getProbeGen(id);
    for (const entry of set) if (entry.gen >= currentGen) return true;
    return false;
  };
  const registerRemovalToken = (id: string, gen: number): { token: symbol; gen: number } => {
    const entry = { token: Symbol(id), gen };
    const set = activeRemovalsById.get(id) ?? new Set();
    set.add(entry);
    activeRemovalsById.set(id, set);
    return entry;
  };
  const clearRemovalToken = (id: string, entry: { token: symbol; gen: number }): void => {
    const set = activeRemovalsById.get(id);
    if (!set) return;
    set.delete(entry);
    if (set.size === 0) activeRemovalsById.delete(id);
  };

  const toAcpAgentDescriptor = async (
    cfg: StoredAcpAgentConfig,
    probeNow: boolean
  ): Promise<AcpAgentDescriptor> => {
    const status = await deps.sessionHost.probeBridgeStatus(cfg.engineType, probeNow);
    const effectiveEnabled = cfg.enabled || status.enabled;
    const fallbackModelId = status.fallbackModelId ?? cfg.fallbackModelId;
    const discovered = resolveDescriptorMetadata(cfg, deps.sessionHost.getBridgeDiscoveredMetadata(cfg.engineType));
    const cachedDiag = cachedDiagnostics.get(cfg.engineType);
    const statusDetail = status.detail?.trim() || undefined;
    const diagDetail = cachedDiag?.detail?.trim() || undefined;
    const cfgDetail = cfg.lastKnownDetail?.trim() || undefined;
    const resolvedDetail = status.quotaExhausted
      ? (statusDetail ?? diagDetail ?? cfgDetail)
      : (diagDetail ?? (!probeNow ? cfgDetail : undefined) ?? statusDetail ?? cfgDetail);
    const knownBlocked = probeNow
      ? cachedDiag !== undefined && cachedDiag.status !== 'available'
      : cachedDiag !== undefined
        ? cachedDiag.status !== 'available'
        : cfg.lastKnownStatus !== undefined && cfg.lastKnownStatus !== 'ready';
    const effectiveAvailable = effectiveEnabled
      ? probeNow
        ? status.available && !knownBlocked
        : !knownBlocked && status.available
      : false;
    const diagHealth: AcpAgentHealthStatus | undefined =
      cachedDiag !== undefined
        ? cachedDiag.status === 'available'
          ? 'ready'
          : cachedDiag.status
        : cfg.lastKnownStatus;
    const healthStatus: AcpAgentHealthStatus = !effectiveEnabled
      ? diagHealth === 'auth_required' || diagHealth === 'missing_binary'
        ? diagHealth
        : 'disabled'
      : effectiveAvailable
        ? 'ready'
        : diagHealth && diagHealth !== 'ready'
          ? diagHealth
          : 'error';

    const baseCapabilities = status.capabilities
      ? { ...status.capabilities }
      : { ...ACP_BRIDGE_CAPABILITIES };
    const peerCollabCapability =
      baseCapabilities.peerCollabCapability ?? resolveEnginePeerCollabCapability(cfg.engineType);
    return await enrichAcpDescriptor({
      engineType: cfg.engineType,
      presetId: cfg.presetId,
      id: cfg.id,
      displayName: cfg.displayName,
      ...(cfg.description !== undefined ? { description: cfg.description } : {}),
      enabled: effectiveEnabled,
      available: effectiveAvailable,
      healthStatus,
      command: cfg.command,
      args: [...cfg.args],
      ...(cfg.env !== undefined ? { env: { ...cfg.env } } : {}),
      ...(discovered.defaultModel !== undefined ? { defaultModel: discovered.defaultModel } : {}),
      ...(fallbackModelId !== undefined ? { fallbackModelId } : {}),
      ...(discovered.discoveredModels !== undefined
        ? { discoveredModels: discovered.discoveredModels }
        : {}),
      ...(discovered.discoveredConfigOptions !== undefined
        ? { discoveredConfigOptions: discovered.discoveredConfigOptions }
        : {}),
      ...(discovered.promptCapabilities !== undefined
        ? { promptCapabilities: discovered.promptCapabilities }
        : {}),
      ...(status.quotaExhausted !== undefined ? { quotaExhausted: status.quotaExhausted } : {}),
      ...(resolvedDetail !== undefined ? { detail: resolvedDetail } : {}),
      peerCollabCapability,
      capabilities: {
        ...baseCapabilities,
        peerCollabCapability
      }
    }, deps.runtimeSettings, deps.lifecycleService);
  };

  const withProbeState = withProbeAndDiscoveredState;

  const resolveStaleDescriptor = async (id: string): Promise<AcpAgentDescriptor | undefined> => {
    if (isRemovingAgent(id)) return undefined;
    const latest = deps.runtimeSettings.getStoredAcpAgent(id);
    if (!latest) return undefined;
    const desc = await toAcpAgentDescriptor(latest, false);
    return isRemovingAgent(id) || !deps.runtimeSettings.getStoredAcpAgent(id) ? undefined : desc;
  };
  const isProbeStale = (id: string, gen: number): boolean =>
    isRemovingAgent(id) || getProbeGen(id) !== gen || !deps.runtimeSettings.getStoredAcpAgent(id);

  const diagnoseAndPersist = async (cfg: StoredAcpAgentConfig, gen = getProbeGen(cfg.id)): Promise<AcpAgentDescriptor | undefined> => {
    const diagInput = buildAcpDiagnoseInput(cfg, deps.lifecycleService);
    const diag = await diagnoseHealth(diagInput.target, diagInput.options);
    if (isProbeStale(cfg.id, gen)) return resolveStaleDescriptor(cfg.id);
    cachedDiagnostics.set(cfg.engineType, diag);
    const persistedStatus = diag.status === 'available' ? 'ready' : diag.status;
    const isReady = diag.status === 'available';
    const cleanDetail = diag.detail?.trim() || undefined;
    const discoveredMeta = isReady ? await discoverAcpMetadataOnHealthyProbe(cfg, deps.sessionHost) : undefined;
    if (isProbeStale(cfg.id, gen)) return resolveStaleDescriptor(cfg.id);
    await deps.runtimeSettings.recordStoredAcpAgentProbe(cfg.id, persistedStatus, cleanDetail, discoveredMeta);
    if (isProbeStale(cfg.id, gen)) {
      if (!deps.runtimeSettings.getStoredAcpAgent(cfg.id)) cachedDiagnostics.delete(cfg.engineType);
      return resolveStaleDescriptor(cfg.id);
    }
    deps.sessionHost.setBridgeKnownAvailability(cfg.engineType, isReady);
    const descriptor = await toAcpAgentDescriptor(withProbeState(cfg, persistedStatus, cleanDetail, discoveredMeta), false);
    if (isProbeStale(cfg.id, gen)) return resolveStaleDescriptor(cfg.id);
    return { ...descriptor, available: isReady, healthStatus: persistedStatus, ...(cleanDetail ? { detail: cleanDetail } : {}) };
  };

  const probeAndPersist = async (cfg: StoredAcpAgentConfig, gen = getProbeGen(cfg.id)): Promise<AcpAgentDescriptor | undefined> => {
    cachedDiagnostics.delete(cfg.engineType);
    if (preferDiagnoseHealth || cfg.lastKnownStatus === 'auth_required') return diagnoseAndPersist(cfg, gen);
    const liveBridge = await deps.sessionHost.probeBridgeStatus(cfg.engineType, true);
    if (isProbeStale(cfg.id, gen)) return resolveStaleDescriptor(cfg.id);
    if (!liveBridge.available) return diagnoseAndPersist(cfg, gen);
    const cleanDetail = liveBridge.detail?.trim() || undefined;
    const discoveredMeta = await discoverAcpMetadataOnHealthyProbe(cfg, deps.sessionHost);
    if (isProbeStale(cfg.id, gen)) return resolveStaleDescriptor(cfg.id);
    await deps.runtimeSettings.recordStoredAcpAgentProbe(cfg.id, 'ready', cleanDetail, discoveredMeta);
    if (isProbeStale(cfg.id, gen)) return resolveStaleDescriptor(cfg.id);
    deps.sessionHost.setBridgeKnownAvailability(cfg.engineType, true);
    const descriptor = await toAcpAgentDescriptor(withProbeState(cfg, 'ready', cleanDetail, discoveredMeta), false);
    if (isProbeStale(cfg.id, gen)) return resolveStaleDescriptor(cfg.id);
    return descriptor;
  };

  const listAgents = async (params?: AcpListAgentsRpcParams): Promise<AcpAgentDescriptor[]> => {
    const stored = deps.runtimeSettings.listStoredAcpAgents();
    // Option A zero-unsolicited-probe: only actively probe enabled CLIs when explicitly requested
    // or when user previously authorized `autoProbeLocalAcpOnBoot: true`.
    const autoProbe = deps.runtimeSettings.getGeneralPreferences().autoProbeLocalAcpOnBoot === true;
    const shouldProbe =
      params?.probeNow === true || (params?.probeNow !== false && autoProbe);
    const results = await Promise.all(
      stored.map((cfg) => (cfg.enabled && shouldProbe ? probeAndPersist(cfg) : toAcpAgentDescriptor(cfg, false)))
    );
    return results.filter(
      (d): d is AcpAgentDescriptor =>
        d !== undefined && !isRemovingAgent(d.id) && deps.runtimeSettings.getStoredAcpAgent(d.id) !== undefined
    );
  };

  const configureAgent = async (params: AcpConfigureAgentRpcParams): Promise<AcpAgentDescriptor> => {
      const validated = buildUpsertedAcpAgent(params, (id) => deps.runtimeSettings.getStoredAcpAgent(id));
      let configGen = bumpProbeGen(validated.id);
      cachedDiagnostics.delete(validated.engineType);
      let saved: StoredAcpAgentConfig;
      try {
        saved = await deps.runtimeSettings.upsertStoredAcpAgent(params);
      } catch (err) {
        if (getProbeGen(validated.id) === configGen && !deps.runtimeSettings.getStoredAcpAgent(validated.id)) {
          cachedDiagnostics.delete(validated.engineType);
          await deps.sessionHost.unregisterBridge(validated.engineType).catch(() => undefined);
          deps.onCapabilitiesChanged();
        }
        throw err;
      }
      if (saved.id !== validated.id) configGen = bumpProbeGen(saved.id);
      const abortIfStale = async (): Promise<AcpAgentDescriptor | undefined> => {
        if (!isProbeStale(saved.id, configGen)) return undefined;
        const latest = await resolveStaleDescriptor(saved.id);
        deps.onCapabilitiesChanged();
        if (!latest) throw new OrchestratorValidationError(`ACP agent "${saved.id}" was concurrently removed.`);
        return latest;
      };
      const staleBeforeApply = await abortIfStale();
      if (staleBeforeApply) return staleBeforeApply;
      cachedDiagnostics.delete(saved.engineType);
      if (!saved.enabled) {
        await deps.sessionHost.unregisterBridge(saved.engineType);
        const staleAfterUnreg = await abortIfStale();
        if (staleAfterUnreg) return staleAfterUnreg;
        const descriptor = await toAcpAgentDescriptor(saved, false);
        const staleAfterDesc = await abortIfStale();
        if (staleAfterDesc) return staleAfterDesc;
        deps.onCapabilitiesChanged();
        return descriptor;
      }

      await deps.sessionHost.evictBridgeEngine(saved.engineType);
      const staleAfterEvict = await abortIfStale();
      if (staleAfterEvict) return staleAfterEvict;
      const bridgeInstance = deps.acpBridgeFactory(saved);
      deps.sessionHost.registerBridge(bridgeInstance, toAcpBridgeMetadata(saved));
      deps.sessionHost.setBridgeFallbackModelId(saved.engineType, saved.fallbackModelId ?? null);
      if (params.probeNow !== false) {
        const probed = await probeAndPersist(saved, configGen);
        if (probed) { deps.onCapabilitiesChanged(); return probed; }
        const staleAfterProbe = await abortIfStale();
        if (staleAfterProbe) return staleAfterProbe;
        const descriptor = await toAcpAgentDescriptor(saved, false);
        const staleAfterDesc = await abortIfStale();
        if (staleAfterDesc) return staleAfterDesc;
        deps.onCapabilitiesChanged();
        return descriptor;
      }
      const staleBeforeDesc = await abortIfStale();
      if (staleBeforeDesc) return staleBeforeDesc;
      const descriptor = await toAcpAgentDescriptor(saved, false);
      const staleAfterDesc = await abortIfStale();
      if (staleAfterDesc) return staleAfterDesc;
      deps.onCapabilitiesChanged();
      return descriptor;
    };

  const probeAgents = async (params?: AcpProbeAgentsRpcParams): Promise<AcpProbeAgentsRpcResult> => {
    const filterSet =
      Array.isArray(params?.presetIds) && params.presetIds.length > 0
        ? new Set<string>(params.presetIds)
        : undefined;
    // Founder rule: passive/default probe NEVER auto-enables external binaries unless explicitly opted in.
    const enableReady = params?.enableReady === true;
    const persistAutoProbe = params?.persistAutoProbe !== false;
    const stored = deps.runtimeSettings.listStoredAcpAgents();
    const descriptors: AcpAgentDescriptor[] = [];
    const pushStaleIfPresent = async (id: string): Promise<void> => {
      const latest = await resolveStaleDescriptor(id);
      if (latest) descriptors.push(latest);
    };
    for (const snapshot of stored) {
      const cfg = isRemovingAgent(snapshot.id) ? undefined : deps.runtimeSettings.getStoredAcpAgent(snapshot.id);
      if (!cfg) continue;
      if (filterSet && !filterSet.has(cfg.presetId) && !filterSet.has(cfg.id)) {
        const skippedDesc = await toAcpAgentDescriptor(cfg, false);
        if (!isRemovingAgent(cfg.id) && deps.runtimeSettings.getStoredAcpAgent(cfg.id)) descriptors.push(skippedDesc);
        continue;
      }
      const probeGen = getProbeGen(cfg.id);
      const diagInput = buildAcpDiagnoseInput(cfg, deps.lifecycleService);
      const diag = await diagnoseHealth(diagInput.target, diagInput.options);
      if (isProbeStale(cfg.id, probeGen)) { await pushStaleIfPresent(cfg.id); continue; }
      cachedDiagnostics.set(cfg.engineType, diag);
      const persistedStatus = diag.status === 'available' ? 'ready' : diag.status;
      if (diag.status === 'available' && (enableReady || cfg.enabled)) {
        let activeCfg = cfg;
        if (!cfg.enabled && enableReady) {
          activeCfg = await deps.runtimeSettings.upsertStoredAcpAgent({
            id: cfg.id, presetId: cfg.presetId, displayName: cfg.displayName,
            enabled: true, command: cfg.command, args: [...cfg.args],
            ...(cfg.env !== undefined ? { env: { ...cfg.env } } : {}),
            ...(cfg.defaultModel !== undefined ? { defaultModel: cfg.defaultModel } : {}),
            ...(cfg.fallbackModelId !== undefined ? { fallbackModelId: cfg.fallbackModelId } : {})
          });
          if (isProbeStale(cfg.id, probeGen)) { await pushStaleIfPresent(cfg.id); continue; }
        }
        const existingStatus = await deps.sessionHost.probeBridgeStatus(activeCfg.engineType, false);
        if (isProbeStale(cfg.id, probeGen)) { await pushStaleIfPresent(cfg.id); continue; }
        if (!existingStatus.enabled) {
          const bridgeInstance = deps.acpBridgeFactory(activeCfg);
          deps.sessionHost.registerBridge(bridgeInstance, toAcpBridgeMetadata(activeCfg));
          deps.sessionHost.setBridgeFallbackModelId(activeCfg.engineType, activeCfg.fallbackModelId ?? null);
        }
        const discoveredMeta = await discoverAcpMetadataOnHealthyProbe(activeCfg, deps.sessionHost);
        if (isProbeStale(cfg.id, probeGen)) { await pushStaleIfPresent(cfg.id); continue; }
        await deps.runtimeSettings.recordStoredAcpAgentProbe(activeCfg.id, 'ready', diag.detail, discoveredMeta);
        if (isProbeStale(cfg.id, probeGen)) { await pushStaleIfPresent(cfg.id); continue; }
        deps.sessionHost.setBridgeKnownAvailability(activeCfg.engineType, true);
        const cleanDiagDetail = diag.detail?.trim() || undefined;
        const desc = await toAcpAgentDescriptor(withProbeState(activeCfg, 'ready', cleanDiagDetail, discoveredMeta), false);
        if (isProbeStale(cfg.id, probeGen)) { await pushStaleIfPresent(cfg.id); continue; }
        descriptors.push({ ...desc, available: true, healthStatus: 'ready', ...(cleanDiagDetail ? { detail: cleanDiagDetail } : {}) });
        continue;
      }
      await deps.runtimeSettings.recordStoredAcpAgentProbe(cfg.id, persistedStatus, diag.detail);
      if (isProbeStale(cfg.id, probeGen)) {
        if (!deps.runtimeSettings.getStoredAcpAgent(cfg.id)) cachedDiagnostics.delete(cfg.engineType);
        await pushStaleIfPresent(cfg.id);
        continue;
      }
      deps.sessionHost.setBridgeKnownAvailability(cfg.engineType, false);
      const desc = await toAcpAgentDescriptor(withProbeState(cfg, persistedStatus, diag.detail), false);
      if (isProbeStale(cfg.id, probeGen)) { await pushStaleIfPresent(cfg.id); continue; }
      const effectiveHealthStatus: AcpAgentHealthStatus = !desc.enabled
        ? persistedStatus === 'auth_required' || persistedStatus === 'missing_binary' ? persistedStatus : 'disabled'
        : persistedStatus === 'ready' ? 'error' : persistedStatus;
      descriptors.push({ ...desc, available: false, healthStatus: effectiveHealthStatus, ...(diag.detail ? { detail: diag.detail } : {}) });
    }
    if (persistAutoProbe) await deps.runtimeSettings.updateGeneralPreferences({ autoProbeLocalAcpOnBoot: true });
    deps.onCapabilitiesChanged();
    const liveDescriptors = descriptors.filter(
      (d) => !isRemovingAgent(d.id) && deps.runtimeSettings.getStoredAcpAgent(d.id) !== undefined
    );
    return { agents: liveDescriptors, probedAt: (deps.now ?? Date.now)() };
  };

  const lifecycleMethods = createAcpLifecycleMethods({
    ...(deps.lifecycleService ? { lifecycleService: deps.lifecycleService } : {}),
    runtimeSettings: deps.runtimeSettings,
    sessionHost: deps.sessionHost,
    clearDiagnosticCache: (engineType) => { cachedDiagnostics.delete(engineType); },
    getDescriptor: async (id) => {
      const latest = deps.runtimeSettings.getStoredAcpAgent(id);
      if (!latest) throw new OrchestratorValidationError(`Unknown ACP agent "${id}".`);
      return toAcpAgentDescriptor(latest, false);
    },
    listDescriptors: () => listAgents({ probeNow: false }),
    configureAgent,
    ...(deps.deleteEngineHandles ? { deleteEngineHandles: deps.deleteEngineHandles } : {}),
    ...(deps.onLifecycleProgress ? { onLifecycleProgress: deps.onLifecycleProgress } : {}),
    onCapabilitiesChanged: deps.onCapabilitiesChanged
  });

  return {
    listAgents,
    probeAgents,
    configureAgent,
    removeCustomAgent: async (id: string): Promise<AcpRemoveCustomAgentRpcResult> => {
      const preBumpId = resolveCanonicalAcpAgentId(id);
      const existingBefore = preBumpId ? deps.runtimeSettings.getStoredAcpAgent(preBumpId) : deps.runtimeSettings.getStoredAcpAgent(id);
      const isBuiltInPreset = Boolean(preBumpId && getAcpPresetSpec(preBumpId));
      const isRemovableCustom = !isBuiltInPreset && (!existingBefore || existingBefore.presetId === 'custom');
      let removeGen = 0;
      let removalToken: { token: symbol; gen: number } | undefined;
      if (preBumpId && isRemovableCustom) {
        removeGen = bumpProbeGen(preBumpId);
        removalToken = registerRemovalToken(preBumpId, removeGen);
      }
      if (existingBefore && isRemovableCustom) cachedDiagnostics.delete(existingBefore.engineType);
      try {
        const removed = await deps.runtimeSettings.removeCustomAcpAgent(id);
        if (removed.id !== preBumpId) removeGen = bumpProbeGen(removed.id);
        const targetEngine =
          removed.engineType ??
          existingBefore?.engineType ??
          (isRemovableCustom
            ? (`acp:custom:${removed.id}` as Exclude<AcpAgentDescriptor['engineType'], 'native'>)
            : undefined);
        if (targetEngine && getProbeGen(removed.id) === removeGen && !deps.runtimeSettings.getStoredAcpAgent(removed.id)) {
          cachedDiagnostics.delete(targetEngine);
          await deps.sessionHost.unregisterBridge(targetEngine);
        }
        deps.onCapabilitiesChanged();
        return { ok: removed.removed, id: removed.id };
      } finally {
        if (preBumpId && removalToken) clearRemovalToken(preBumpId, removalToken);
      }
    },
    ...lifecycleMethods
  };
}
