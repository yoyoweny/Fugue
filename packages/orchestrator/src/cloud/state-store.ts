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
  MAX_DELETED_CONVERSATION_IDS,
  normalizeServerUrl,
  type LwwVersionStamp,
  type PersistedCloudMetadata
} from './types.js';

function isLegacySectionStateCompositeKey(key: string): boolean {
  return key.startsWith('conversation_state:card:') && key.slice('conversation_state:card:'.length).includes(':');
}

function writeMetaFileSyncBestEffort(filePath: string, data: PersistedCloudMetadata, ensureDir = false): void {
  try {
    if (ensureDir) mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' });
    chmodSync(tmp, 0o600);
    renameSync(tmp, filePath);
    chmodSync(filePath, 0o600);
  } catch {
    // Best-effort initial / legacy-upgrade metadata persistence.
  }
}

function appendCappedId(list: string[], set: Set<string>, id: string, max: number): boolean {
  if (!id || set.has(id)) return false;
  set.add(id);
  list.push(id);
  if (list.length > max) {
    for (const oldId of list.splice(0, list.length - max)) set.delete(oldId);
  }
  return true;
}

function backupAndRecoverCorruptMetadata(
  filePath: string,
  raw: string,
  fallback: PersistedCloudMetadata,
  defaultServerUrl: string
): PersistedCloudMetadata {
  try {
    const backupPath = `${filePath}.corrupt-${Date.now()}`;
    writeFileSync(backupPath, raw, { mode: 0o600 });
    chmodSync(backupPath, 0o600);
  } catch {
    // Best-effort corrupt backup.
  }
  const salvagedDeviceId = /"deviceId"\s*:\s*"([a-zA-Z0-9._-]{4,80})"/.exec(raw)?.[1]?.trim();
  const salvagedDeviceName = /"deviceName"\s*:\s*"([^"\\]{1,80})"/.exec(raw)?.[1]?.trim();
  const rawServerUrl = /"serverUrl"\s*:\s*"([^"\\]{8,256})"/.exec(raw)?.[1]?.trim();
  let recoveredServerUrl = defaultServerUrl;
  if (rawServerUrl) {
    try {
      recoveredServerUrl = normalizeServerUrl(rawServerUrl, defaultServerUrl);
    } catch {
      recoveredServerUrl = defaultServerUrl;
    }
  }
  const recovered: PersistedCloudMetadata = {
    ...fallback,
    ...(salvagedDeviceId ? { deviceId: salvagedDeviceId } : {}),
    ...(salvagedDeviceName ? { deviceName: salvagedDeviceName.slice(0, 80) } : {}),
    serverUrl: recoveredServerUrl
  };
  writeMetaFileSyncBestEffort(filePath, recovered);
  return recovered;
}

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
    deletedConversationIds: [],
    appliedEventIds: []
  };

  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') writeMetaFileSyncBestEffort(filePath, fallback, true);
    return fallback;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) {
      return backupAndRecoverCorruptMetadata(filePath, raw, fallback, defaultServerUrl);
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
        const isLegacyPlaceholder =
          normalizedPersisted === LEGACY_PLACEHOLDER_CLOUD_SERVER_URL ||
          normalizedPersisted === 'https://cloud.fugue.dev';
        if (isLegacyPlaceholder && defaultServerUrl !== normalizedPersisted) {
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
        if (k === '__proto__' || k === 'constructor' || k === 'prototype' || isLegacySectionStateCompositeKey(k)) continue;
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
        if (k === '__proto__' || k === 'constructor' || k === 'prototype' || isLegacySectionStateCompositeKey(k)) continue;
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
    const deletedConversationIds = Array.isArray(parsed.deletedConversationIds)
      ? [
          ...new Set(
            parsed.deletedConversationIds
              .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
              .map((id) => id.trim())
          )
        ].slice(-MAX_DELETED_CONVERSATION_IDS)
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
      deletedConversationIds,
      appliedEventIds
    };
    if (upgradedLegacyServerUrl) writeMetaFileSyncBestEffort(filePath, loadedMeta);
    return loadedMeta;
  } catch {
    return backupAndRecoverCorruptMetadata(filePath, raw, fallback, defaultServerUrl);
  }
}

export class CloudStateStore {
  private readonly filePath: string;
  private readonly nowFn: () => number;
  private meta: PersistedCloudMetadata;
  private metaWriteQueue: Promise<void> = Promise.resolve();
  private lastIssuedCalibratedTsMs = 0;
  private deletedMutationCount = 0;
  private readonly appliedEventIdSet = new Set<string>();
  private readonly deletedConversationIdSet = new Set<string>();

  constructor(filePath: string, defaultServerUrl: string, nowFn: () => number) {
    this.filePath = filePath;
    this.nowFn = nowFn;
    this.meta = loadCloudMetadataSync(filePath, defaultServerUrl);
    this.syncInMemorySetsFromMeta();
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

  hasAppliedEventId(eventId: string): boolean { return this.appliedEventIdSet.has(eventId); }
  markEventAppliedInMemory(eventId: string): boolean { return appendCappedId(this.meta.appliedEventIds, this.appliedEventIdSet, eventId, MAX_APPLIED_EVENT_IDS); }
  hasDeletedConversationId(conversationId: string): boolean { return this.deletedConversationIdSet.has(conversationId); }
  getDeletedMutationCount(): number { return this.deletedMutationCount; }
  markConversationDeletedInMemory(conversationId: string): boolean {
    const added = appendCappedId(this.meta.deletedConversationIds, this.deletedConversationIdSet, conversationId.trim(), MAX_DELETED_CONVERSATION_IDS);
    if (added) this.deletedMutationCount += 1;
    return added;
  }

  private syncInMemorySetsFromMeta(): void {
    this.appliedEventIdSet.clear();
    for (const id of this.meta.appliedEventIds) this.appliedEventIdSet.add(id);
    this.deletedConversationIdSet.clear();
    for (const id of this.meta.deletedConversationIds) this.deletedConversationIdSet.add(id);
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
    target.deletedConversationIds = [];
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
      m.deletedConversationIds.length > 0 ||
      m.appliedEventIds.length > 0
    );
  }

  async resetAccountSyncState(options?: { shouldProceed?: () => boolean }): Promise<void> {
    if (options?.shouldProceed && !options.shouldProceed()) {
      return;
    }
    this.clearAccountSyncFields(this.meta);
    this.appliedEventIdSet.clear();
    this.deletedConversationIdSet.clear();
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
        deletedConversationIds: [...this.meta.deletedConversationIds],
        appliedEventIds: [...this.meta.appliedEventIds]
      };
      updater(next);
      if (options?.shouldProceed && !options.shouldProceed()) {
        return;
      }
      if (next.appliedEventIds.length > MAX_APPLIED_EVENT_IDS) {
        next.appliedEventIds = next.appliedEventIds.slice(-MAX_APPLIED_EVENT_IDS);
      }
      if (next.deletedConversationIds.length > MAX_DELETED_CONVERSATION_IDS) {
        next.deletedConversationIds = next.deletedConversationIds.slice(-MAX_DELETED_CONVERSATION_IDS);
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
          if (this.meta.deletedConversationIds.length > MAX_DELETED_CONVERSATION_IDS) {
            this.meta.deletedConversationIds = this.meta.deletedConversationIds.slice(-MAX_DELETED_CONVERSATION_IDS);
          }
          this.syncInMemorySetsFromMeta();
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
