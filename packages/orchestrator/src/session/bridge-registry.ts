import type { AcpBridgeDiscoveredMetadata } from '@fugue/bridges';
import { resolveEnginePeerCollabCapability, type BridgeStatusSummary } from '@fugue/protocol';
import { ALL_BRIDGED_ENGINES } from './model-helpers.js';
import type {
  BridgeFailure,
  BridgeRegistrationMetadata,
  BridgedAgentEngineType,
  SessionBridge
} from './types.js';

export class SessionBridgeRegistry {
  private readonly bridges = new Map<BridgedAgentEngineType, SessionBridge>();
  private readonly bridgeMetadata = new Map<BridgedAgentEngineType, BridgeRegistrationMetadata>();
  private readonly lastKnownBridgeAvailability = new Map<BridgedAgentEngineType, boolean>();
  private readonly cooldownUntil = new Map<BridgedAgentEngineType, number>();
  private readonly nowFn: () => number;
  private readonly bridgeCooldownMs: number;
  private fallbackModelId?: string;

  constructor(options: {
    bridges?: Partial<Record<BridgedAgentEngineType, SessionBridge>>;
    fallbackModelId?: string;
    bridgeCooldownMs: number;
    nowFn: () => number;
  }) {
    this.fallbackModelId = options.fallbackModelId;
    this.bridgeCooldownMs = options.bridgeCooldownMs;
    this.nowFn = options.nowFn;
    if (options.bridges) {
      for (const [engineType, bridge] of Object.entries(options.bridges)) {
        if (bridge) {
          this.bridges.set(engineType as BridgedAgentEngineType, bridge);
        }
      }
    }
  }

  get(engineType: BridgedAgentEngineType): SessionBridge | undefined {
    return this.bridges.get(engineType);
  }

  getMetadata(engineType: BridgedAgentEngineType): BridgeRegistrationMetadata | undefined {
    return this.bridgeMetadata.get(engineType);
  }

  getDiscoveredMetadata(engineType: BridgedAgentEngineType): AcpBridgeDiscoveredMetadata | undefined {
    return this.bridges.get(engineType)?.getDiscoveredMetadata?.();
  }

  async probeBridgeMetadata(
    engineType: BridgedAgentEngineType,
    options?: { cwd?: string; timeoutMs?: number }
  ): Promise<AcpBridgeDiscoveredMetadata | undefined> {
    const bridge = this.bridges.get(engineType);
    if (!bridge?.probeMetadata) {
      return bridge?.getDiscoveredMetadata?.();
    }
    try {
      return await bridge.probeMetadata(options);
    } catch {
      return bridge.getDiscoveredMetadata?.();
    }
  }

  async evictAgentSessions(agentId: string, engineType?: BridgedAgentEngineType): Promise<void> {
    const targets = engineType ? [this.bridges.get(engineType)] : [...this.bridges.values()];
    await Promise.all(
      targets.map((bridge) => bridge?.evictSession?.(agentId).catch(() => undefined))
    );
  }

  async disposeAll(): Promise<void> {
    await Promise.all(
      [...this.bridges.values()].map((bridge) => bridge.dispose?.().catch(() => undefined))
    );
  }

  getFallbackModelId(): string | undefined {
    return this.fallbackModelId;
  }

  setFallbackModelId(modelId: string | undefined): void {
    const trimmed = modelId?.trim();
    this.fallbackModelId = trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  registerBridge(
    bridge: SessionBridge,
    metadata?: BridgeRegistrationMetadata
  ): SessionBridge | undefined {
    const prevBridge = this.bridges.get(bridge.engineType);
    const prevMeta = this.bridgeMetadata.get(bridge.engineType);
    const prevEndpoint =
      prevBridge?.getResolvedBinaryPath?.() ??
      prevBridge?.getBaseUrl?.() ??
      prevMeta?.binaryOrEndpoint;
    const nextEndpoint =
      bridge.getResolvedBinaryPath?.() ??
      bridge.getBaseUrl?.() ??
      metadata?.binaryOrEndpoint;
    if (prevEndpoint !== nextEndpoint) {
      this.lastKnownBridgeAvailability.delete(bridge.engineType);
    }

    this.cooldownUntil.delete(bridge.engineType);
    this.bridges.set(bridge.engineType, bridge);
    if (metadata) {
      this.bridgeMetadata.set(bridge.engineType, { ...metadata });
    } else {
      this.bridgeMetadata.delete(bridge.engineType);
    }
    return prevBridge && prevBridge !== bridge ? prevBridge : undefined;
  }

  unregisterBridge(engineType: BridgedAgentEngineType): SessionBridge | undefined {
    const prevBridge = this.bridges.get(engineType);
    this.cooldownUntil.delete(engineType);
    this.bridges.delete(engineType);
    this.bridgeMetadata.delete(engineType);
    this.lastKnownBridgeAvailability.delete(engineType);
    return prevBridge;
  }

  setBridgeFallbackModelId(
    engineType: BridgedAgentEngineType,
    modelId: string | null | undefined
  ): void {
    const existing = this.bridgeMetadata.get(engineType) ?? {};
    if (modelId === null || (typeof modelId === 'string' && modelId.trim().length === 0)) {
      this.bridgeMetadata.set(engineType, { ...existing, fallbackModelId: null });
      return;
    }
    if (typeof modelId === 'string') {
      this.bridgeMetadata.set(engineType, { ...existing, fallbackModelId: modelId.trim() });
      return;
    }
    const { fallbackModelId: _ignored, ...rest } = existing;
    this.bridgeMetadata.set(engineType, rest);
  }

  resolveBridgeFallbackModelId(engineType: BridgedAgentEngineType): string | undefined {
    const meta = this.bridgeMetadata.get(engineType);
    if (meta && 'fallbackModelId' in meta) {
      const trimmed = typeof meta.fallbackModelId === 'string' ? meta.fallbackModelId.trim() : '';
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return this.fallbackModelId;
  }

  setBridgeKnownAvailability(engineType: BridgedAgentEngineType, available: boolean): void {
    this.lastKnownBridgeAvailability.set(engineType, available);
  }

  markQuotaExhausted(engine: BridgedAgentEngineType): void {
    if (!this.cooldownUntil.has(engine)) {
      this.cooldownUntil.set(engine, this.nowFn() + this.bridgeCooldownMs);
    }
  }

  resetBridgeFallback(engineType?: BridgedAgentEngineType): void {
    for (const engine of engineType ? [engineType] : this.bridges.keys()) {
      this.cooldownUntil.delete(engine);
      this.bridges.get(engine)?.resetQuotaStatus?.();
    }
  }

  isQuotaExhausted(engine: BridgedAgentEngineType, bridge: SessionBridge): boolean {
    const until = this.cooldownUntil.get(engine);
    if (until !== undefined) {
      if (this.nowFn() < until) return true;
      this.resetBridgeFallback(engine);
    }
    return bridge.isQuotaExhausted?.() ?? false;
  }

  async bridgePreflight(
    engine: BridgedAgentEngineType,
    bridge: SessionBridge | undefined,
    signal: AbortSignal
  ): Promise<BridgeFailure | undefined> {
    if (!bridge) return { reason: 'unavailable', detail: 'Local agent is not enabled.' };
    if (this.isQuotaExhausted(engine, bridge)) {
      return { reason: 'quota_exhausted', detail: 'Quota reached or cooling down.' };
    }
    let onAbort!: () => void;
    const aborted = new Promise<boolean>((resolve) => {
      onAbort = () => resolve(false);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const available = await Promise.race([bridge.isAvailable(), aborted]);
      if (!signal.aborted) {
        this.lastKnownBridgeAvailability.set(engine, available);
      }
      if (available) return undefined;
    } catch {
      if (!signal.aborted) {
        this.lastKnownBridgeAvailability.set(engine, false);
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
    return { reason: 'unavailable', detail: 'Local agent availability check failed.' };
  }

  async probeBridgeStatus(
    engineType: BridgedAgentEngineType,
    probeNow = true
  ): Promise<BridgeStatusSummary> {
    const bridge = this.bridges.get(engineType);
    if (!bridge) {
      return {
        engineType,
        enabled: false,
        available: false
      };
    }

    const meta = this.bridgeMetadata.get(engineType);
    const status: BridgeStatusSummary = {
      engineType,
      enabled: true,
      available: false
    };

    try {
      const binaryOrEndpoint =
        bridge.getResolvedBinaryPath?.() ?? bridge.getBaseUrl?.() ?? meta?.binaryOrEndpoint;
      const model = bridge.getConfiguredModel?.() ?? meta?.model;
      const reasoningEffort = bridge.getConfiguredReasoningEffort?.() ?? meta?.reasoningEffort;
      const fallbackModelId = this.resolveBridgeFallbackModelId(engineType);
      const capabilities = bridge.capabilities ?? meta?.capabilities;

      if (binaryOrEndpoint !== undefined) status.binaryOrEndpoint = binaryOrEndpoint;
      if (model !== undefined) status.model = model;
      if (reasoningEffort !== undefined) status.reasoningEffort = reasoningEffort;
      if (fallbackModelId !== undefined) status.fallbackModelId = fallbackModelId;
      if (capabilities !== undefined) {
        status.capabilities = {
          ...capabilities,
          peerCollabCapability:
            capabilities.peerCollabCapability ?? resolveEnginePeerCollabCapability(engineType)
        };
      }

      status.quotaExhausted = this.isQuotaExhausted(engineType, bridge);
      if (probeNow) {
        const isAvailable = await bridge.isAvailable();
        this.lastKnownBridgeAvailability.set(engineType, isAvailable);
        status.available = isAvailable;
        if (status.quotaExhausted) status.detail = 'Quota reached.';
        else if (!status.available) status.detail = 'Local agent unavailable.';
      } else {
        const cachedAvailability = this.lastKnownBridgeAvailability.get(engineType);
        status.available = cachedAvailability ?? true;
        if (status.quotaExhausted) status.detail = 'Quota reached.';
        else if (cachedAvailability === false) status.detail = 'Local agent unavailable.';
      }
    } catch {
      status.detail = 'Local agent check failed.';
    }

    return status;
  }

  async listBridgeStatuses(): Promise<BridgeStatusSummary[]> {
    return Promise.all(
      ALL_BRIDGED_ENGINES.map((engineType) => this.probeBridgeStatus(engineType, true))
    );
  }
}
