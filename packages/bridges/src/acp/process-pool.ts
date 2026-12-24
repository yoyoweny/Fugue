import { totalmem } from 'node:os';
import type { AcpInitializeResult, AcpSessionConfigOption, AcpSessionModelInfo } from '@fugue/protocol';
import type { ExternalBridgeEngineType } from '../types.js';
import type { AcpTransportSession } from './jsonrpc-transport.js';

const BYTES_PER_GIB = 1024 ** 3;
export const DEFAULT_ACP_POOL_IDLE_TTL_MS = 12 * 60 * 1_000;
export const DEFAULT_ACP_CANCEL_GRACE_MS = 2_000;
const DEFAULT_ACP_POOL_SWEEP_MS = 60_000;
const EVICT_EXIT_WAIT_CAP_MS = 2_000;
const MAX_TRACKED_EPOCHS = 2_048;

interface TrackedEpochEntry {
  epoch: number;
  updatedAt: number;
}

export interface PooledAcpProcessEntry {
  readonly key: string;
  readonly agentId: string;
  readonly engineType: ExternalBridgeEngineType;
  readonly cwd: string;
  readonly launcherKey: string;
  readonly transport: AcpTransportSession;
  readonly initializeResult: AcpInitializeResult;
  sessionId?: string;
  currentModelId?: string;
  currentModeId?: string;
  availableModels?: AcpSessionModelInfo[];
  availableModes?: Array<{ id: string; name: string; description?: string }>;
  configOptions?: AcpSessionConfigOption[];
  memoryMcpMounted?: boolean;
  status: 'busy' | 'idle';
  lastUsedAt: number;
  readonly createdAt: number;
}

export interface AcpPoolEntryRemovedInfo {
  readonly agentId: string;
  readonly engineType: ExternalBridgeEngineType;
  readonly cwd: string;
}

export interface AcpProcessPoolOptions {
  maxWarmProcesses?: number;
  getMaxWarmProcesses?: () => number;
  idleTtlMs?: number;
  epochTtlMs?: number;
  cancelGraceMs?: number;
  sweepIntervalMs?: number;
  onEntryRemoved?: (info: AcpPoolEntryRemovedInfo) => void;
  now?: () => number;
}

export interface AcpPoolSpawnEpoch {
  readonly poolEpoch: number;
  readonly agentEpoch: number;
  readonly engineEpoch: number;
  readonly keyEpoch: number;
}

export interface AcpProcessPoolStats {
  total: number;
  idle: number;
  busy: number;
  maxWarmProcesses: number;
  idleTtlMs: number;
}

/**
 * RAM-governed warm ACP process ceiling per RFC §3.2 (`<=16 GiB -> 2`, `24 GiB -> 3`, `>=32 GiB -> 4`).
 */
export function computeDefaultAcpPoolMaxProcesses(totalMemBytes: number = totalmem()): number {
  const safeBytes = Number.isFinite(totalMemBytes) && totalMemBytes > 0 ? totalMemBytes : 16 * BYTES_PER_GIB;
  const totalGb = safeBytes / BYTES_PER_GIB;
  if (totalGb <= 16.5) return 2;
  if (totalGb < 30) return 3;
  return 4;
}

export function buildAcpPoolKey(agentId: string, engineType: ExternalBridgeEngineType): string { return `${agentId}\0${engineType}`; }

async function terminateAndWaitBounded(transport: AcpTransportSession): Promise<void> {
  transport.terminateGracefully(true);
  if (transport.isExited()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      transport.waitExit.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, EVICT_EXIT_WAIT_CAP_MS);
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Bounded LRU persistent process pool keeping initialized ACP stdio child processes warm
 * across turns keyed by `(agentId, engineType)`. Strictly evicts ONLY `idle` entries.
 */
export class AcpProcessPool {
  private readonly entries = new Map<string, PooledAcpProcessEntry>();
  private readonly getMaxWarmFn: () => number;
  private readonly idleTtlMs: number;
  private readonly epochTtlMs: number;
  private readonly cancelGraceMsValue: number;
  private readonly nowFn: () => number;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;
  private disposePromise: Promise<void> | undefined;
  private poolEpoch = 0;
  private readonly agentEpochs = new Map<string, TrackedEpochEntry>();
  private readonly engineEpochs = new Map<ExternalBridgeEngineType, number>();
  private readonly keyEpochs = new Map<string, TrackedEpochEntry>();
  private readonly entryRemovedListeners = new Set<(info: AcpPoolEntryRemovedInfo) => void>();

  constructor(options: AcpProcessPoolOptions = {}) {
    if (options.onEntryRemoved) this.entryRemovedListeners.add(options.onEntryRemoved);
    this.nowFn = options.now ?? Date.now;
    const rawTtl = options.idleTtlMs ?? DEFAULT_ACP_POOL_IDLE_TTL_MS;
    this.idleTtlMs = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.floor(rawTtl) : DEFAULT_ACP_POOL_IDLE_TTL_MS;
    const rawEpochTtl = options.epochTtlMs ?? this.idleTtlMs * 2;
    this.epochTtlMs = Number.isFinite(rawEpochTtl) && rawEpochTtl > 0 ? Math.floor(rawEpochTtl) : this.idleTtlMs * 2;
    const rawCancel = options.cancelGraceMs ?? DEFAULT_ACP_CANCEL_GRACE_MS;
    this.cancelGraceMsValue =
      Number.isFinite(rawCancel) && rawCancel >= 0 ? Math.floor(rawCancel) : DEFAULT_ACP_CANCEL_GRACE_MS;

    if (options.getMaxWarmProcesses) {
      this.getMaxWarmFn = () => {
        const val = options.getMaxWarmProcesses!();
        return Number.isFinite(val) ? Math.max(0, Math.floor(val)) : 2;
      };
    } else if (options.maxWarmProcesses !== undefined && Number.isFinite(options.maxWarmProcesses)) {
      const fixed = Math.max(0, Math.floor(options.maxWarmProcesses));
      this.getMaxWarmFn = () => fixed;
    } else {
      const defaultMax = computeDefaultAcpPoolMaxProcesses();
      this.getMaxWarmFn = () => defaultMax;
    }

    const sweepMs = options.sweepIntervalMs ?? DEFAULT_ACP_POOL_SWEEP_MS;
    if (Number.isFinite(sweepMs) && sweepMs > 0) {
      this.sweepTimer = setInterval(() => { this.evictExpiredIdle(); }, Math.floor(sweepMs));
      this.sweepTimer.unref?.();
    }
  }

  get cancelGraceMs(): number { return this.cancelGraceMsValue; }
  isDisposed(): boolean { return this.disposed; }
  getMaxWarmProcesses(): number { return this.getMaxWarmFn(); }
  onEntryRemoved(listener: (info: AcpPoolEntryRemovedInfo) => void): () => void {
    this.entryRemovedListeners.add(listener);
    return () => { this.entryRemovedListeners.delete(listener); };
  }
  private deleteAndNotify(key: string, entry: PooledAcpProcessEntry): void {
    this.entries.delete(key);
    for (const fn of this.entryRemovedListeners) {
      try { fn({ agentId: entry.agentId, engineType: entry.engineType, cwd: entry.cwd }); } catch { /* ignore */ }
    }
  }

  private bumpTrackedEpoch(map: Map<string, TrackedEpochEntry>, id: string): void {
    const now = this.nowFn();
    const next = (map.get(id)?.epoch ?? 0) + 1;
    map.delete(id);
    map.set(id, { epoch: next, updatedAt: now });
    if (map.size > MAX_TRACKED_EPOCHS) {
      this.pruneStaleEpochs(now);
    }
  }

  private pruneStaleEpochs(now: number): void {
    const activeAgents = new Set<string>();
    for (const entry of this.entries.values()) activeAgents.add(entry.agentId);
    let evictedByCap = false;
    for (const [id, rec] of this.agentEpochs.entries()) {
      if (activeAgents.has(id)) continue;
      const overCap = this.agentEpochs.size > MAX_TRACKED_EPOCHS;
      if (now - rec.updatedAt >= this.epochTtlMs || overCap) {
        this.agentEpochs.delete(id);
        if (overCap) evictedByCap = true;
      }
    }
    for (const [key, rec] of this.keyEpochs.entries()) {
      if (this.entries.has(key)) continue;
      const overCap = this.keyEpochs.size > MAX_TRACKED_EPOCHS;
      if (now - rec.updatedAt >= this.epochTtlMs || overCap) {
        this.keyEpochs.delete(key);
        if (overCap) evictedByCap = true;
      }
    }
    if (evictedByCap) this.poolEpoch += 1;
  }

  captureSpawnEpoch(agentId: string, engineType: ExternalBridgeEngineType): AcpPoolSpawnEpoch {
    const key = buildAcpPoolKey(agentId, engineType);
    const now = this.nowFn();
    const agentRec = this.agentEpochs.get(agentId);
    const keyRec = this.keyEpochs.get(key);
    if (agentRec) agentRec.updatedAt = now;
    if (keyRec) keyRec.updatedAt = now;
    return {
      poolEpoch: this.poolEpoch, agentEpoch: agentRec?.epoch ?? 0,
      engineEpoch: this.engineEpochs.get(engineType) ?? 0, keyEpoch: keyRec?.epoch ?? 0
    };
  }

  isSpawnEpochStale(agentId: string, engineType: ExternalBridgeEngineType, epoch: AcpPoolSpawnEpoch): boolean {
    const key = buildAcpPoolKey(agentId, engineType);
    return (
      this.disposed || this.poolEpoch !== epoch.poolEpoch ||
      (this.agentEpochs.get(agentId)?.epoch ?? 0) !== epoch.agentEpoch ||
      (this.engineEpochs.get(engineType) ?? 0) !== epoch.engineEpoch ||
      (this.keyEpochs.get(key)?.epoch ?? 0) !== epoch.keyEpoch
    );
  }

  private touchLru(entry: PooledAcpProcessEntry): void {
    if (this.entries.get(entry.key) === entry) {
      this.entries.delete(entry.key);
      this.entries.set(entry.key, entry);
    }
  }

  private evictIdleLruToLimit(maxAllowed: number, protectedKey?: string): number {
    let evicted = 0;
    const safeLimit = Math.max(0, Math.floor(maxAllowed));
    for (const [key, entry] of [...this.entries.entries()]) {
      if (this.entries.size <= safeLimit) break;
      if (key === protectedKey || entry.status !== 'idle') continue;
      this.deleteAndNotify(key, entry);
      entry.transport.setIncomingHandler(undefined);
      entry.transport.terminateGracefully(true);
      evicted += 1;
    }
    return evicted;
  }

  evictExpiredIdle(): number {
    const now = this.nowFn();
    let evicted = 0;
    for (const [key, entry] of [...this.entries.entries()]) {
      if (entry.transport.isExited()) {
        this.deleteAndNotify(key, entry);
        evicted += 1;
      } else if (entry.status === 'idle' && now - entry.lastUsedAt >= this.idleTtlMs) {
        this.deleteAndNotify(key, entry);
        entry.transport.setIncomingHandler(undefined);
        entry.transport.terminateGracefully(true);
        evicted += 1;
      }
    }
    this.pruneStaleEpochs(now);
    return evicted;
  }

  hasWarm(agentId: string, engineType: ExternalBridgeEngineType, cwd?: string): boolean {
    if (this.disposed) return false;
    this.evictExpiredIdle();
    const entry = this.entries.get(buildAcpPoolKey(agentId, engineType));
    return Boolean(entry && !entry.transport.isExited() && (cwd === undefined || entry.cwd === cwd));
  }

  getEntry(agentId: string, engineType: ExternalBridgeEngineType): PooledAcpProcessEntry | undefined {
    if (this.disposed) return undefined;
    this.evictExpiredIdle();
    const entry = this.entries.get(buildAcpPoolKey(agentId, engineType));
    return entry && !entry.transport.isExited() ? entry : undefined;
  }

  acquireWarm(params: {
    agentId: string;
    engineType: ExternalBridgeEngineType;
    cwd: string;
    launcherKey: string;
  }): PooledAcpProcessEntry | undefined {
    if (this.disposed) return undefined;
    this.evictExpiredIdle();
    const key = buildAcpPoolKey(params.agentId, params.engineType);
    const existing = this.entries.get(key);
    if (!existing) return undefined;
    if (existing.transport.isExited()) {
      this.deleteAndNotify(key, existing);
      return undefined;
    }
    if (existing.status === 'busy') return undefined;
    if (existing.cwd !== params.cwd || existing.launcherKey !== params.launcherKey) {
      this.deleteAndNotify(key, existing);
      existing.transport.setIncomingHandler(undefined);
      existing.transport.terminateGracefully(true);
      return undefined;
    }
    existing.status = 'busy';
    existing.lastUsedAt = this.nowFn();
    existing.transport.resetStderr();
    this.touchLru(existing);
    return existing;
  }

  registerActive(params: {
    agentId: string;
    engineType: ExternalBridgeEngineType;
    cwd: string;
    launcherKey: string;
    transport: AcpTransportSession;
    expectedEpoch?: AcpPoolSpawnEpoch;
  }): PooledAcpProcessEntry | undefined {
    if (
      this.disposed ||
      (params.expectedEpoch && this.isSpawnEpochStale(params.agentId, params.engineType, params.expectedEpoch))
    ) {
      params.transport.setIncomingHandler(undefined);
      params.transport.terminateGracefully(true);
      return undefined;
    }
    const now = this.nowFn();
    const key = buildAcpPoolKey(params.agentId, params.engineType);
    this.evictExpiredIdle();
    const prev = this.entries.get(key);
    if (prev && prev.status === 'idle') {
      this.deleteAndNotify(key, prev);
      prev.transport.setIncomingHandler(undefined);
      prev.transport.terminateGracefully(true);
    }
    const cap = this.getMaxWarmFn();
    if (cap > 0 && this.entries.size >= cap) {
      this.evictIdleLruToLimit(Math.max(0, cap - 1), key);
    }

    const entry: PooledAcpProcessEntry = {
      key, agentId: params.agentId, engineType: params.engineType, cwd: params.cwd,
      launcherKey: params.launcherKey, transport: params.transport,
      initializeResult: params.transport.initializeResult, status: 'busy', lastUsedAt: now, createdAt: now
    };
    this.entries.set(key, entry);
    void params.transport.waitExit.then(() => {
      if (this.entries.get(key) === entry) this.deleteAndNotify(key, entry);
    });
    return entry;
  }

  async release(entry: PooledAcpProcessEntry, options: { keepAlive: boolean }): Promise<boolean> {
    entry.transport.setIncomingHandler(undefined);
    const current = this.entries.get(entry.key);
    const cap = this.getMaxWarmFn();

    if (this.disposed || !options.keepAlive || cap <= 0 || entry.transport.isExited() || current !== entry) {
      if (current === entry) this.deleteAndNotify(entry.key, entry);
      await terminateAndWaitBounded(entry.transport);
      return false;
    }

    entry.status = 'idle';
    entry.lastUsedAt = this.nowFn();
    this.touchLru(entry);
    if (this.entries.size > cap) {
      this.evictIdleLruToLimit(cap, entry.key);
    }
    if (this.entries.size > cap && this.entries.get(entry.key) === entry) {
      this.deleteAndNotify(entry.key, entry);
      await terminateAndWaitBounded(entry.transport);
      return false;
    }
    return this.entries.get(entry.key) === entry && !entry.transport.isExited();
  }

  private async terminateEntries(entries: readonly PooledAcpProcessEntry[]): Promise<void> {
    await Promise.all(
      entries.map(async (entry) => {
        entry.transport.setIncomingHandler(undefined);
        await terminateAndWaitBounded(entry.transport);
      })
    );
  }

  async evict(agentId: string, engineType?: ExternalBridgeEngineType): Promise<number> {
    const targets: PooledAcpProcessEntry[] = [];
    if (engineType !== undefined) {
      const key = buildAcpPoolKey(agentId, engineType);
      this.bumpTrackedEpoch(this.keyEpochs, key);
      const entry = this.entries.get(key);
      if (entry) {
        this.deleteAndNotify(key, entry);
        targets.push(entry);
      }
    } else {
      this.bumpTrackedEpoch(this.agentEpochs, agentId);
      for (const [key, entry] of [...this.entries.entries()]) {
        if (entry.agentId === agentId) {
          this.deleteAndNotify(key, entry);
          targets.push(entry);
        }
      }
    }
    await this.terminateEntries(targets);
    return targets.length;
  }

  async evictEngine(engineType: ExternalBridgeEngineType): Promise<number> {
    this.engineEpochs.set(engineType, (this.engineEpochs.get(engineType) ?? 0) + 1);
    return this.evictWhere((entry) => entry.engineType === engineType);
  }

  async evictAll(): Promise<number> {
    this.poolEpoch += 1;
    return this.evictWhere(() => true);
  }

  async evictWhere(predicate: (entry: PooledAcpProcessEntry) => boolean): Promise<number> {
    const targets: PooledAcpProcessEntry[] = [];
    for (const [key, entry] of [...this.entries.entries()]) {
      if (predicate(entry)) {
        this.bumpTrackedEpoch(this.keyEpochs, key);
        this.deleteAndNotify(key, entry);
        targets.push(entry);
      }
    }
    await this.terminateEntries(targets);
    return targets.length;
  }

  getStats(): AcpProcessPoolStats {
    this.evictExpiredIdle();
    let idle = 0;
    let busy = 0;
    for (const entry of this.entries.values()) {
      if (entry.status === 'idle') idle += 1;
      else busy += 1;
    }
    return { total: this.entries.size, idle, busy, maxWarmProcesses: this.getMaxWarmFn(), idleTtlMs: this.idleTtlMs };
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    this.poolEpoch += 1;
    if (this.sweepTimer !== undefined) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    const all = [...this.entries.entries()];
    for (const [key, entry] of all) this.deleteAndNotify(key, entry);
    this.disposePromise = this.terminateEntries(all.map(([, entry]) => entry));
    return this.disposePromise;
  }
}
