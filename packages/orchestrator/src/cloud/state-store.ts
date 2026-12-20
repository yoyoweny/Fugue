import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { ALL_CLOUD_SYNC_DOMAINS, type CloudSyncDomain } from '@fugue/protocol';
import {
  isRecord,
  LEGACY_PLACEHOLDER_CLOUD_SERVER_URL,
  MAX_APPLIED_EVENT_IDS,
  normalizeServerUrl,
  type LwwVersionStamp,
  type PersistedCloudMetadata
} from './types.js';

export function loadCloudMetadataSync(
  filePath: string,
  defaultServerUrl: string
): PersistedCloudMetadata {
  const fallbackName = hostname().trim() || 'Fugue Desktop';
  const fallback: PersistedCloudMetadata = {
    version: 2,
    deviceId: `dev_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    deviceName: fallbackName,
    serverUrl: defaultServerUrl,
    hostRelayEnabled: false,
    domainRevisions: {},
    syncCursorSeq: 0,
    clockOffsetMs: 0,
    itemVersions: {},
    itemDigests: {},
    syncedConversationIds: [],
    appliedEventIds: []
  };

  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      try {
        mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
        const tmp = `${filePath}.${randomUUID()}.tmp`;
        writeFileSync(tmp, JSON.stringify(fallback, null, 2), { mode: 0o600, flag: 'wx' });
        chmodSync(tmp, 0o600);
        renameSync(tmp, filePath);
        chmodSync(filePath, 0o600);
      } catch {
        // Best-effort initial deviceId persistence.
      }
      return fallback;
    }
    return fallback;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) {
      return fallback;
    }
    const domainRevisions: Partial<Record<CloudSyncDomain, number>> = {};
    if (isRecord(parsed.domainRevisions)) {
      for (const domain of ALL_CLOUD_SYNC_DOMAINS) {
        const rev = parsed.domainRevisions[domain];
        if (typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0) {
          domainRevisions[domain] = rev;
        }
      }
    }
    let serverUrl = defaultServerUrl;
    let upgradedLegacyServerUrl = false;
    if (typeof parsed.serverUrl === 'string' && parsed.serverUrl.trim().length > 0) {
      try {
        const normalizedPersisted = normalizeServerUrl(parsed.serverUrl, defaultServerUrl);
        if (
          normalizedPersisted === LEGACY_PLACEHOLDER_CLOUD_SERVER_URL &&
          defaultServerUrl !== LEGACY_PLACEHOLDER_CLOUD_SERVER_URL
        ) {
          serverUrl = defaultServerUrl;
          upgradedLegacyServerUrl = true;
        } else {
          serverUrl = normalizedPersisted;
        }
      } catch {
        serverUrl = defaultServerUrl;
      }
    }

    const itemVersions: Record<string, LwwVersionStamp> = {};
    if (isRecord(parsed.itemVersions)) {
      for (const [k, v] of Object.entries(parsed.itemVersions)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (
          isRecord(v) &&
          typeof v.calibratedTsMs === 'number' &&
          Number.isFinite(v.calibratedTsMs) &&
          typeof v.deviceId === 'string' &&
          v.deviceId.trim().length > 0
        ) {
          itemVersions[k] = {
            calibratedTsMs: v.calibratedTsMs,
            deviceId: v.deviceId.trim()
          };
        }
      }
    }

    const itemDigests: Record<string, string> = {};
    if (isRecord(parsed.itemDigests)) {
      for (const [k, v] of Object.entries(parsed.itemDigests)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (typeof v === 'string' && v.length > 0) {
          itemDigests[k] = v;
        }
      }
    }

    const syncedConversationIds = Array.isArray(parsed.syncedConversationIds)
      ? parsed.syncedConversationIds.filter(
          (id): id is string => typeof id === 'string' && id.trim().length > 0
        )
      : [];
    const appliedEventIds = Array.isArray(parsed.appliedEventIds)
      ? parsed.appliedEventIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .slice(-MAX_APPLIED_EVENT_IDS)
      : [];

    const loadedMeta: PersistedCloudMetadata = {
      version: 2,
      deviceId:
        typeof parsed.deviceId === 'string' && parsed.deviceId.trim().length >= 4
          ? parsed.deviceId.trim()
          : fallback.deviceId,
      deviceName:
        typeof parsed.deviceName === 'string' && parsed.deviceName.trim().length > 0
          ? parsed.deviceName.trim().slice(0, 80)
          : fallbackName,
      serverUrl,
      hostRelayEnabled: parsed.hostRelayEnabled === true,
      ...(typeof parsed.lastAccountUserId === 'string' && parsed.lastAccountUserId.trim()
        ? { lastAccountUserId: parsed.lastAccountUserId.trim() }
        : {}),
      ...(typeof parsed.kdfSaltBase64 === 'string' && parsed.kdfSaltBase64.trim()
        ? { kdfSaltBase64: parsed.kdfSaltBase64.trim() }
        : {}),
      ...(typeof parsed.keyFingerprint === 'string' && parsed.keyFingerprint.trim()
        ? { keyFingerprint: parsed.keyFingerprint.trim() }
        : {}),
      ...(typeof parsed.lastSyncedAt === 'number' && Number.isFinite(parsed.lastSyncedAt)
        ? { lastSyncedAt: parsed.lastSyncedAt }
        : {}),
      domainRevisions,
      syncCursorSeq:
        typeof parsed.syncCursorSeq === 'number' &&
        Number.isSafeInteger(parsed.syncCursorSeq) &&
        parsed.syncCursorSeq >= 0
          ? parsed.syncCursorSeq
          : 0,
      clockOffsetMs:
        typeof parsed.clockOffsetMs === 'number' && Number.isFinite(parsed.clockOffsetMs)
          ? Math.round(parsed.clockOffsetMs)
          : 0,
      itemVersions,
      itemDigests,
      syncedConversationIds,
      appliedEventIds
    };
    if (upgradedLegacyServerUrl) {
      try {
        const tmp = `${filePath}.${randomUUID()}.tmp`;
        writeFileSync(tmp, JSON.stringify(loadedMeta, null, 2), { mode: 0o600, flag: 'wx' });
        chmodSync(tmp, 0o600);
        renameSync(tmp, filePath);
        chmodSync(filePath, 0o600);
      } catch {
        // Best-effort persistence of upgraded default serverUrl.
      }
    }
    return loadedMeta;
  } catch {
    return fallback;
  }
}

export class CloudStateStore {
  private readonly filePath: string;
  private readonly nowFn: () => number;
  private meta: PersistedCloudMetadata;
  private metaWriteQueue: Promise<void> = Promise.resolve();
  private lastIssuedCalibratedTsMs = 0;
  private readonly appliedEventIdSet = new Set<string>();

  constructor(filePath: string, defaultServerUrl: string, nowFn: () => number) {
    this.filePath = filePath;
    this.nowFn = nowFn;
    this.meta = loadCloudMetadataSync(filePath, defaultServerUrl);
    for (const id of this.meta.appliedEventIds) {
      this.appliedEventIdSet.add(id);
    }
  }

  get current(): PersistedCloudMetadata {
    return this.meta;
  }

  getDeviceId(): string {
    return this.meta.deviceId;
  }

  getDeviceName(): string {
    return this.meta.deviceName;
  }

  isHostRelayEnabled(): boolean {
    return this.meta.hostRelayEnabled;
  }

  getClockOffsetMs(): number {
    return this.meta.clockOffsetMs;
  }

  calibratedNowMs(): number {
    return Math.round(this.nowFn() + this.meta.clockOffsetMs);
  }

  nextCalibratedTimestampMs(): number {
    const candidate = this.calibratedNowMs();
    const monotonic =
      candidate > this.lastIssuedCalibratedTsMs ? candidate : this.lastIssuedCalibratedTsMs + 1;
    this.lastIssuedCalibratedTsMs = monotonic;
    return monotonic;
  }

  bumpLastIssuedCalibratedTsMs(tsMs: number): void {
    this.lastIssuedCalibratedTsMs = Math.max(this.lastIssuedCalibratedTsMs, tsMs);
  }

  updateClockOffsetFromServerTime(serverTimeMs: unknown, localReferenceMs?: number): void {
    if (typeof serverTimeMs !== 'number' || !Number.isFinite(serverTimeMs) || serverTimeMs <= 0) {
      return;
    }
    const refLocal =
      typeof localReferenceMs === 'number' && Number.isFinite(localReferenceMs)
        ? localReferenceMs
        : this.nowFn();
    const measuredOffset = Math.round(serverTimeMs - refLocal);
    this.meta.clockOffsetMs = measuredOffset;
  }

  hasAppliedEventId(eventId: string): boolean {
    return this.appliedEventIdSet.has(eventId);
  }

  markEventAppliedInMemory(eventId: string): boolean {
    if (!eventId || this.appliedEventIdSet.has(eventId)) {
      return false;
    }
    this.appliedEventIdSet.add(eventId);
    this.meta.appliedEventIds.push(eventId);
    if (this.meta.appliedEventIds.length > MAX_APPLIED_EVENT_IDS) {
      const evicted = this.meta.appliedEventIds.splice(
        0,
        this.meta.appliedEventIds.length - MAX_APPLIED_EVENT_IDS
      );
      for (const oldId of evicted) {
        this.appliedEventIdSet.delete(oldId);
      }
    }
    return true;
  }

  private syncAppliedEventIdSetFromMeta(): void {
    this.appliedEventIdSet.clear();
    for (const id of this.meta.appliedEventIds) {
      this.appliedEventIdSet.add(id);
    }
  }

  private clearAccountSyncFields(target: PersistedCloudMetadata): void {
    delete target.lastAccountUserId;
    delete target.kdfSaltBase64;
    delete target.keyFingerprint;
    delete target.lastSyncedAt;
    target.domainRevisions = {};
    target.syncCursorSeq = 0;
    target.itemVersions = {};
    target.itemDigests = {};
    target.syncedConversationIds = [];
    target.appliedEventIds = [];
  }

  hasAccountSyncData(): boolean {
    const m = this.meta;
    return (
      m.syncCursorSeq > 0 ||
      m.lastAccountUserId !== undefined ||
      m.kdfSaltBase64 !== undefined ||
      m.keyFingerprint !== undefined ||
      m.lastSyncedAt !== undefined ||
      Object.keys(m.domainRevisions).length > 0 ||
      Object.keys(m.itemVersions).length > 0 ||
      Object.keys(m.itemDigests).length > 0 ||
      m.syncedConversationIds.length > 0 ||
      m.appliedEventIds.length > 0
    );
  }

  async resetAccountSyncState(options?: { shouldProceed?: () => boolean }): Promise<void> {
    if (options?.shouldProceed && !options.shouldProceed()) {
      return;
    }
    this.clearAccountSyncFields(this.meta);
    this.appliedEventIdSet.clear();
    await this.persistMetadata(
      (draft) => {
        this.clearAccountSyncFields(draft);
      },
      { ...options, skipPostRenameMemoryApply: true }
    );
  }

  async persistMetadata(
    updater: (draft: PersistedCloudMetadata) => void,
    options?: { shouldProceed?: () => boolean; skipPostRenameMemoryApply?: boolean }
  ): Promise<void> {
    const write = this.metaWriteQueue.then(async () => {
      if (options?.shouldProceed && !options.shouldProceed()) {
        return;
      }
      const next: PersistedCloudMetadata = {
        ...this.meta,
        version: 2,
        domainRevisions: { ...this.meta.domainRevisions },
        itemVersions: { ...this.meta.itemVersions },
        itemDigests: { ...this.meta.itemDigests },
        syncedConversationIds: [...this.meta.syncedConversationIds],
        appliedEventIds: [...this.meta.appliedEventIds]
      };
      updater(next);
      if (options?.shouldProceed && !options.shouldProceed()) {
        return;
      }
      if (next.appliedEventIds.length > MAX_APPLIED_EVENT_IDS) {
        next.appliedEventIds = next.appliedEventIds.slice(-MAX_APPLIED_EVENT_IDS);
      }
      await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const tmp = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
        await chmod(tmp, 0o600);
        if (options?.shouldProceed && !options.shouldProceed()) {
          return;
        }
        await rename(tmp, this.filePath);
        if (!options?.skipPostRenameMemoryApply && (!options?.shouldProceed || options.shouldProceed())) {
          updater(this.meta);
          if (this.meta.appliedEventIds.length > MAX_APPLIED_EVENT_IDS) {
            this.meta.appliedEventIds = this.meta.appliedEventIds.slice(-MAX_APPLIED_EVENT_IDS);
          }
          this.syncAppliedEventIdSetFromMeta();
        }
        await chmod(this.filePath, 0o600);
      } finally {
        await rm(tmp, { force: true }).catch(() => undefined);
      }
    });
    this.metaWriteQueue = write.catch(() => {});
    return write;
  }
}
