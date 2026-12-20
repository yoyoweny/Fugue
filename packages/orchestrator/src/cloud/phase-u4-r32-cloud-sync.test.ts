import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AnchoredStateCard } from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  LocalWorkspaceOrchestrator,
  OrchestratorStore
} from '../index.js';
import { LocalProviderVault } from '../provider-vault.js';
import { RuntimeSettingsStore } from '../runtime-config.js';
import { CloudConnector } from './cloud-connector.js';
import { applyIncomingLwwItem } from './delta-apply-items.js';
import type { DeltaOutboxBuffers } from './delta-local-diff.js';
import { deriveE2eeKey, encryptE2eeEnvelope } from './e2ee-helpers.js';
import { CloudHttpClient } from './http-client.js';
import { applyDomainSnapshot } from './legacy-domain-snapshot.js';
import type { CloudRelayTunnel } from './relay-tunnel.js';
import { CloudStateStore } from './state-store.js';
import type { CloudFetchLike, RelayWebSocketLike } from './types.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSessionPayload(userId: string, email: string, tokenSuffix: string) {
  return {
    accessToken: `tok-${tokenSuffix}`,
    refreshToken: `ref-${tokenSuffix}`,
    expiresAt: 9_999_999_999_000,
    user: {
      userId,
      email,
      displayName: `User ${userId}`,
      providers: ['email' as const],
      createdAt: 1_370_000
    }
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Phase U4 Blind Audit Round 32 Closure (5 P1 + 2 P2)', () => {
  it('R32 P1-1: same-account re-login cleanly locks E2EE, disconnects old-token relay, preserves account sync cursor, and eliminates zombie e2eeUnlocked split-brain', async () => {
    const root = await makeTempDir('fugue-r32-p11-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      let loginCount = 0;
      const wsInstances: Array<{ authHeader?: string; closed: boolean; ws: RelayWebSocketLike }> = [];
      const connector = new CloudConnector({
        dataDir: root,
        orchestrator: orch,
        providerVault: vault,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_370_000,
        webSocketFactory: (_url, headers) => {
          const entry = {
            authHeader: headers.Authorization,
            closed: false,
            ws: {
              readyState: 1,
              send: () => {},
              close: () => {
                entry.closed = true;
              }
            } as RelayWebSocketLike
          };
          wsInstances.push(entry);
          queueMicrotask(() => {
            entry.ws.onopen?.({});
          });
          return entry.ws;
        },
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            loginCount += 1;
            return {
              ok: true,
              status: 200,
              json: async () => makeSessionPayload('u-r32-same', 'same@example.test', `A${loginCount}`),
              text: async () => '{}'
            };
          }
          if (url.includes('/v1/delta/pull')) {
            return { ok: true, status: 200, json: async () => ({ latestSeq: 88, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          if (url.endsWith('/v1/delta/push')) {
            return { ok: true, status: 200, json: async () => ({ latestSeq: 88, itemAcks: [], eventAcks: [] }), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_370_000, devices: [] }), text: async () => '{}' };
        }
      });

      await connector.verifyEmail({ email: 'same@example.test', code: '111111' });
      await connector.unlockSync({ passphrase: 'r32-same-pass' });
      await new Promise((r) => setTimeout(r, 10));
      const beforeStatus = (await connector.getStatus()).status;
      expect(beforeStatus.e2eeUnlocked).toBe(true);
      expect(beforeStatus.relayConnected).toBe(true);
      expect(beforeStatus.syncCursorSeq).toBe(88);
      expect(wsInstances).toHaveLength(1);
      expect(wsInstances[0]!.authHeader).toBe('Bearer tok-A1');

      // Re-login as the SAME account -> must lock E2EE, close old-token WS, preserve `syncCursorSeq=88`, and forbid zombie `syncNow()`!
      await connector.verifyEmail({ email: 'same@example.test', code: '222222' });
      const afterStatus = (await connector.getStatus()).status;
      expect(afterStatus.loggedIn).toBe(true);
      expect(afterStatus.e2eeUnlocked).toBe(false);
      expect(afterStatus.relayConnected).toBe(false);
      expect(afterStatus.syncCursorSeq).toBe(88);
      expect(wsInstances[0]!.closed).toBe(true);
      await expect(connector.syncNow()).rejects.toThrow(/E2EE_LOCKED/);

      // Re-unlocking cleanly reconnects relay with the NEW token `tok-A2`!
      await connector.unlockSync({ passphrase: 'r32-same-pass' });
      await new Promise((r) => setTimeout(r, 10));
      expect((await connector.getStatus()).status.e2eeUnlocked).toBe(true);
      expect(wsInstances.at(-1)?.authHeader).toBe('Bearer tok-A2');
      connector.close();
    } finally {
      orch.close();
    }
  });

  it('R32 P1-2: locked or corrupt LocalProviderVault NEVER wipes cloud-state.json on startup self-heal or failed login', async () => {
    const root = await makeTempDir('fugue-r32-p12-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    const seedCloudState = {
      version: 2,
      deviceId: 'dev-r32-vault',
      deviceName: 'Vault Guard',
      serverUrl: 'https://cloud.example.test',
      hostRelayEnabled: false,
      lastAccountUserId: 'u-r32-keep',
      kdfSaltBase64: 'salt-keep-r32',
      keyFingerprint: 'fp-keep-r32',
      lastSyncedAt: 1_370_500,
      domainRevisions: { preferences: 3 },
      syncCursorSeq: 888,
      clockOffsetMs: 0,
      itemVersions: { 'preference:general': { calibratedTsMs: 1_370_400, deviceId: 'dev-r32-vault' } },
      itemDigests: { 'preference:general': 'dig-keep' },
      syncedConversationIds: ['conv-keep'],
      appliedEventIds: ['evt-keep']
    };
    const stubFetch: CloudFetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/auth/email/verify')) {
        return { ok: true, status: 200, json: async () => makeSessionPayload('u-r32-other', 'other@example.test', 'oth'), text: async () => '{}' };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_370_500, devices: [] }), text: async () => '{}' };
    };
    try {
      // Case 1: Real locked vault (initialized encrypted with key1, re-opened without key -> `locked`)
      const lockedDir = join(root, 'locked-vault');
      await mkdir(lockedDir, { recursive: true });
      const key1 = Buffer.alloc(32, 1).toString('hex');
      const initVault = new LocalProviderVault({ dataDir: lockedDir, encryptionKeyHex: key1 });
      await initVault.setCloudSession({ ...makeSessionPayload('u-r32-keep', 'keep@example.test', 'k1'), serverUrl: 'https://cloud.example.test' });
      const lockedVault = new LocalProviderVault({ dataDir: lockedDir });
      expect(lockedVault.getVaultState()).toBe('locked');
      const lockedStatePath = join(lockedDir, 'cloud-state.json');
      await writeFile(lockedStatePath, JSON.stringify(seedCloudState), 'utf8');

      const lockedConn = new CloudConnector({
        dataDir: lockedDir,
        orchestrator: orch,
        providerVault: lockedVault,
        defaultServerUrl: 'https://cloud.example.test',
        fetchImpl: stubFetch
      });
      await expect(lockedConn.verifyEmail({ email: 'other@example.test', code: '123456' })).rejects.toThrow(/VAULT_LOCKED/);
      await (lockedConn as unknown as { stateStore: CloudStateStore }).stateStore.persistMetadata(() => {});
      const lockedDisk = JSON.parse(await readFile(lockedStatePath, 'utf8'));
      expect(lockedDisk.syncCursorSeq).toBe(888);
      expect(lockedDisk.lastAccountUserId).toBe('u-r32-keep');
      expect(lockedDisk.kdfSaltBase64).toBe('salt-keep-r32');
      expect(lockedDisk.appliedEventIds).toEqual(['evt-keep']);
      lockedConn.close();

      // Case 2: Real corrupt vault
      const corruptDir = join(root, 'corrupt-vault');
      await mkdir(corruptDir, { recursive: true });
      await writeFile(join(corruptDir, 'provider-credentials.json'), '{not-valid-json', 'utf8');
      const corruptVault = new LocalProviderVault({ dataDir: corruptDir });
      expect(corruptVault.getVaultState()).toBe('corrupt');
      const corruptStatePath = join(corruptDir, 'cloud-state.json');
      await writeFile(corruptStatePath, JSON.stringify(seedCloudState), 'utf8');

      const corruptConn = new CloudConnector({
        dataDir: corruptDir,
        orchestrator: orch,
        providerVault: corruptVault,
        defaultServerUrl: 'https://cloud.example.test',
        fetchImpl: stubFetch
      });
      await expect(corruptConn.verifyEmail({ email: 'other@example.test', code: '123456' })).rejects.toThrow(/VAULT_CORRUPT/);
      await (corruptConn as unknown as { stateStore: CloudStateStore }).stateStore.persistMetadata(() => {});
      const corruptDisk = JSON.parse(await readFile(corruptStatePath, 'utf8'));
      expect(corruptDisk.syncCursorSeq).toBe(888);
      expect(corruptDisk.lastAccountUserId).toBe('u-r32-keep');
      expect(corruptDisk.appliedEventIds).toEqual(['evt-keep']);
      corruptConn.close();
    } finally {
      orch.close();
    }
  });

  it('R32 P1-3: ACK-only metadata guarantees offline deletes survive push failure + re-login AND offline edits survive push failure + persistMetadata + restart', async () => {
    const root = await makeTempDir('fugue-r32-p13-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const settings = new RuntimeSettingsStore({ dataDir: root, filePath: 'settings.json' });
      await vault.setCredential({ provider: 'openai-compat', providerId: 'openai', apiKey: 'sk-r32-initial' });
      await settings.updateGeneralPreferences({ customInstructions: 'v1-synced' });
      const agent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'Offline Delete Chat',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      orch.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, {
        agentId: agent.agentId,
        title: 'Plan v1',
        awaitingApproval: false,
        updatedAt: 1_371_000,
        steps: [{ id: 's1', title: 'Step 1', status: 'pending' }]
      });

      let failPush = false;
      const pushedItems: Array<{ itemKind: string; itemKey: string; deleted?: boolean }> = [];
      const pushedEvents: Array<{ eventType: string; conversationId: string }> = [];
      const makeFetch = (): CloudFetchLike => async (input, init) => {
        const url = String(input);
        if (url.endsWith('/v1/auth/email/verify')) {
          return { ok: true, status: 200, json: async () => makeSessionPayload('u-r32-p13', 'p13@example.test', 'p13'), text: async () => '{}' };
        }
        if (url.includes('/v1/delta/pull')) {
          return { ok: true, status: 200, json: async () => ({ latestSeq: 10, hasMore: false, items: [], events: [] }), text: async () => '{}' };
        }
        if (url.endsWith('/v1/delta/push')) {
          if (failPush) {
            return { ok: false, status: 500, json: async () => ({ error: 'push_failed' }), text: async () => 'push_failed' };
          }
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            items?: Array<{ itemKind: string; itemKey: string; deleted?: boolean; calibratedTsMs: number; deviceId: string }>;
            events?: Array<{ eventId: string; eventType: string; conversationId: string }>;
          };
          for (const it of body.items ?? []) {
            pushedItems.push({ itemKind: it.itemKind, itemKey: it.itemKey, ...(it.deleted ? { deleted: true } : {}) });
          }
          for (const ev of body.events ?? []) {
            pushedEvents.push({ eventType: ev.eventType, conversationId: ev.conversationId });
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              latestSeq: 11,
              itemAcks: (body.items ?? []).map((it) => ({
                itemKind: it.itemKind,
                itemKey: it.itemKey,
                applied: true,
                winnerTsMs: it.calibratedTsMs,
                winnerDeviceId: it.deviceId
              })),
              eventAcks: (body.events ?? []).map((ev) => ({ eventId: ev.eventId, applied: true }))
            }),
            text: async () => '{}'
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_371_000, devices: [] }), text: async () => '{}' };
      };

      const conn1 = new CloudConnector({
        dataDir: root,
        orchestrator: orch,
        providerVault: vault,
        runtimeSettings: settings,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_371_000,
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: makeFetch()
      });
      await conn1.verifyEmail({ email: 'p13@example.test', code: '111111' });
      await conn1.unlockSync({ passphrase: 'r32-p13-pass' });
      const state1 = (conn1 as unknown as { stateStore: CloudStateStore }).stateStore;
      expect(state1.current.itemDigests['provider:openai']).toBeTruthy();
      expect(state1.current.itemDigests[`conversation_plan:plan:${agent.agentId}`]).toBeTruthy();
      expect(state1.current.syncedConversationIds).toContain(agent.agentId);

      // Part A: Offline delete (provider + conversation + plan) + push failure + same-account re-login -> MUST still push tombstones on unlock!
      failPush = true;
      pushedItems.length = 0;
      pushedEvents.length = 0;
      await vault.clearCredential('openai-compat', 'openai');
      orch.deleteAgent(agent.agentId);
      await expect(conn1.syncNow()).rejects.toThrow(/Cloud HTTP 500/);
      // Because push failed, ACKed metadata MUST NOT have been prematurely erased!
      expect(state1.current.itemDigests['provider:openai']).toBeTruthy();
      expect(state1.current.syncedConversationIds).toContain(agent.agentId);

      // Same-account re-login clears outbox -> restore server & unlock -> tombstones + conversation.deleted MUST push!
      await conn1.verifyEmail({ email: 'p13@example.test', code: '222222' });
      failPush = false;
      await conn1.unlockSync({ passphrase: 'r32-p13-pass' });
      expect(pushedItems).toContainEqual({ itemKind: 'provider', itemKey: 'openai', deleted: true });
      expect(pushedItems).toContainEqual({ itemKind: 'conversation_meta', itemKey: agent.agentId, deleted: true });
      expect(pushedItems).toContainEqual({ itemKind: 'conversation_plan', itemKey: `plan:${agent.agentId}`, deleted: true });
      expect(pushedEvents).toContainEqual({ eventType: 'conversation.deleted', conversationId: agent.agentId });
      expect(state1.current.itemDigests['provider:openai']).toBeUndefined();
      expect(state1.current.syncedConversationIds).not.toContain(agent.agentId);

      // Part B: Offline edit + push failure + `setHostRelay` (`persistMetadata`) + full restart -> MUST push on next unlock!
      failPush = true;
      pushedItems.length = 0;
      await settings.updateGeneralPreferences({ customInstructions: 'v2-offline-edit' });
      await expect(conn1.syncNow()).rejects.toThrow(/Cloud HTTP 500/);
      await conn1.setHostRelay({ enabled: false, deviceName: 'Restarted Host' }); // Forces `persistMetadata()` to disk!
      conn1.close();

      failPush = false;
      const conn2 = new CloudConnector({
        dataDir: root,
        orchestrator: orch,
        providerVault: new LocalProviderVault({ dataDir: root }),
        runtimeSettings: settings,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_371_500,
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: makeFetch()
      });
      await conn2.unlockSync({ passphrase: 'r32-p13-pass' });
      expect(pushedItems).toContainEqual({ itemKind: 'preference', itemKey: 'general' });
      conn2.close();
    } finally {
      orch.close();
    }
  });

  it('R32 P1-4: storage failures on remote apply hold syncCursorSeq without polluting LWW/outbox, and mid-await outbox/LWW never regress', async () => {
    const root = await makeTempDir('fugue-r32-p14-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      const vault = new LocalProviderVault({ dataDir: root });
      const settings = new RuntimeSettingsStore({ dataDir: root, filePath: 'settings.json' });
      const key = await deriveE2eeKey('r32-p14-pass');
      const envPref = encryptE2eeEnvelope({
        payload: { generalPreferences: { customInstructions: 'REMOTE_PREF_42' } },
        key: key.key,
        kdfSaltBase64: key.kdfSaltBase64,
        keyFingerprint: key.keyFingerprint,
        revision: 1,
        deviceId: 'dev-remote',
        now: 1_372_000
      });

      // Part A: Storage error during `syncNow` holds `syncCursorSeq` at 0 & preserves `itemVersions`/`pendingItemOutbox`, then succeeds on retry!
      let failPrefWrite = true;
      const origUpdatePref = settings.updateGeneralPreferences.bind(settings);
      settings.updateGeneralPreferences = async (patch) => {
        if (failPrefWrite) throw new Error('EIO_DISK_FULL');
        return origUpdatePref(patch);
      };

      const conn = new CloudConnector({
        dataDir: root,
        orchestrator: orch,
        providerVault: vault,
        runtimeSettings: settings,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_372_000,
        webSocketFactory: () => ({ readyState: 3, send: () => {}, close: () => {} }),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-r32-p14', 'p14@example.test', 'p14'), text: async () => '{}' };
          }
          if (url.includes('/v1/delta/pull')) {
            const afterSeq = Number(new URL(url).searchParams.get('afterSeq') ?? '0');
            if (afterSeq < 42) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  latestSeq: 42,
                  hasMore: false,
                  items: [{ seq: 42, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 1_372_000, deviceId: 'dev-remote', envelope: envPref }],
                  events: []
                }),
                text: async () => '{}'
              };
            }
            return { ok: true, status: 200, json: async () => ({ latestSeq: 42, hasMore: false, items: [], events: [] }), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_372_000, devices: [], latestSeq: 42, itemAcks: [], eventAcks: [] }), text: async () => '{}' };
        }
      });
      await conn.verifyEmail({ email: 'p14@example.test', code: '111111' });
      await expect(conn.unlockSync({ passphrase: 'r32-p14-pass' })).rejects.toThrow(/CLOUD_SYNC_RETRYABLE_WRITE_FAILED/);
      const stateStore = (conn as unknown as { stateStore: CloudStateStore }).stateStore;
      expect(stateStore.current.syncCursorSeq).toBe(0);
      expect(stateStore.current.itemVersions['preference:general']).toBeUndefined();

      failPrefWrite = false;
      const retryRes = await conn.unlockSync({ passphrase: 'r32-p14-pass' });
      expect(retryRes.status.syncCursorSeq).toBe(42);
      expect(settings.getGeneralPreferences().customInstructions).toBe('REMOTE_PREF_42');
      conn.close();

      // Part B: Mid-`await` new `pendingItemOutbox` entry is NEVER deleted, and newer `itemVersions` stamp NEVER regresses!
      const raceDir = join(root, 'race-item');
      await mkdir(raceDir, { recursive: true });
      const raceSettings = new RuntimeSettingsStore({ dataDir: raceDir, filePath: 'settings.json' });
      const raceState = new CloudStateStore(join(raceDir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_372_500);
      const raceOutbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
      const oldLocalEntry = {
        itemKind: 'preference' as const,
        itemKey: 'general',
        calibratedTsMs: 1_000,
        deviceId: raceState.getDeviceId(),
        payload: { generalPreferences: { customInstructions: 'old' } },
        digest: 'old-dig'
      };
      const newerLocalEntry = {
        itemKind: 'preference' as const,
        itemKey: 'general',
        calibratedTsMs: 3_000,
        deviceId: raceState.getDeviceId(),
        payload: { generalPreferences: { customInstructions: 'newer-mid-await' } },
        digest: 'new-dig'
      };
      raceOutbox.pendingItemOutbox.set('preference:general', oldLocalEntry);
      const origRacePref = raceSettings.updateGeneralPreferences.bind(raceSettings);
      raceSettings.updateGeneralPreferences = async (patch) => {
        const res = await origRacePref(patch);
        // Simulate a newer local edit & newer LWW stamp arriving while `updateGeneralPreferences` was awaiting!
        raceOutbox.pendingItemOutbox.set('preference:general', newerLocalEntry);
        raceState.current.itemVersions['preference:general'] = { calibratedTsMs: 2_500, deviceId: 'dev-newer' };
        raceState.current.itemDigests['preference:general'] = 'newer-digest-2500';
        return res;
      };
      await applyIncomingLwwItem(
        {
          orchestrator: orch,
          providerVault: vault,
          runtimeSettings: raceSettings,
          stateStore: raceState,
          pendingItemOutbox: raceOutbox.pendingItemOutbox
        },
        { seq: 50, itemKind: 'preference', itemKey: 'general', calibratedTsMs: 2_000, deviceId: 'dev-remote', envelope: envPref },
        { generalPreferences: { customInstructions: 'REMOTE_2000' } }
      );
      expect(raceOutbox.pendingItemOutbox.get('preference:general')).toBe(newerLocalEntry);
      expect(raceState.current.itemVersions['preference:general']?.calibratedTsMs).toBe(2_500);
      expect(raceState.current.itemDigests['preference:general']).toBe('newer-digest-2500');

      // Also verify `conversation_state` storage failure invokes `onRetryableFailure` and preserves outbox
      const cardAgent = await orch.createAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        displayName: 'StateCard Fail',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });
      let retryableStateFired = false;
      await applyIncomingLwwItem(
        {
          orchestrator: orch,
          providerVault: vault,
          anchors: {
            loadStateCard: async () => undefined,
            saveStateCard: async () => { throw new Error('EIO_CARD_WRITE'); }
          },
          stateStore: raceState,
          pendingItemOutbox: raceOutbox.pendingItemOutbox,
          onRetryableFailure: (kind) => { if (kind === 'conversation_state') retryableStateFired = true; }
        },
        { seq: 51, itemKind: 'conversation_state', itemKey: `card:${cardAgent.agentId}`, calibratedTsMs: 2_600, deviceId: 'dev-remote', envelope: envPref },
        {
          conversationId: cardAgent.agentId,
          card: {
            compactionGeneration: 1,
            coveredThroughTurn: 1,
            slot1_goalAndHardConstraintsRef: ['G'],
            slot2_architecturalConsensus: [],
            slot3_modifiedFilesLedger: [],
            slot4_ruledOutHypothesesAndFixes: [],
            slot5_keyUserDirectivesVerbatim: [],
            slot6_currentActiveFocus: 'F',
            slot7_pendingNextSteps: []
          } as AnchoredStateCard
        }
      );
      expect(retryableStateFired).toBe(true);
      expect(raceState.current.itemVersions[`conversation_state:card:${cardAgent.agentId}`]).toBeUndefined();
    } finally {
      orch.close();
    }
  });

  it('R32 P1-5 + P2-1 + P2-2: legacy snapshot credential import obeys shouldProceed, setHostRelay(false) clears reconnectTimer without error pollution, calibrateClock guards authEpoch & tryRefreshSession returns concurrent rotated session', async () => {
    const root = await makeTempDir('fugue-r32-p15-p2-');
    const generalWs = join(root, 'general');
    await mkdir(generalWs, { recursive: true });
    const orch = new LocalWorkspaceOrchestrator({ store: new OrchestratorStore(':memory:') });
    await orch.ensureGeneralWorkspace(generalWs);
    try {
      // P1-5: `applyDomainSnapshot('providers_and_models', ...)` blocks credential import via `shouldProceed` when logged out mid-queue!
      const legDir = join(root, 'legacy-cred');
      await mkdir(legDir, { recursive: true });
      const legVault = new LocalProviderVault({ dataDir: legDir });
      let legActive = true;
      const slowVaultWriteP = legVault.setCredential({ provider: 'anthropic', apiKey: 'sk-ant-blocker' });
      const snapApplyP = applyDomainSnapshot(
        {
          orchestrator: orch,
          providerVault: legVault,
          assertActive: () => { if (!legActive) throw new Error('CLOUD_CLOSED'); }
        },
        'providers_and_models',
        { credentials: { accounts: { openai: { provider: 'openai-compat', apiKey: 'sk-NEVER-IMPORT-AFTER-LOGOUT' } } } }
      );
      legActive = false;
      await Promise.all([slowVaultWriteP, expect(snapApplyP).rejects.toThrow(/CLOUD_CLOSED/)]);
      expect(legVault.exportSyncCredentials().accounts.openai).toBeUndefined();
      expect(new LocalProviderVault({ dataDir: legDir }).exportSyncCredentials().accounts.openai).toBeUndefined();

      // P2-1: `setHostRelay({ enabled: false })` clears a waiting `reconnectTimer` AND cancelling mid-handshake does NOT pollute `lastError`!
      const relayDir = join(root, 'p21-relay');
      await mkdir(relayDir, { recursive: true });
      const relayVault = new LocalProviderVault({ dataDir: relayDir });
      let resolveWsOpen!: () => void;
      const wsCreatedP = new Promise<void>((res) => { resolveWsOpen = res; });
      const relayConn = new CloudConnector({
        dataDir: relayDir,
        orchestrator: orch,
        providerVault: relayVault,
        defaultServerUrl: 'https://cloud.example.test',
        now: () => 1_373_000,
        webSocketFactory: () => {
          resolveWsOpen();
          return { readyState: 0, send: () => {}, close: () => {} };
        },
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/email/verify')) {
            return { ok: true, status: 200, json: async () => makeSessionPayload('u-p21', 'p21@example.test', 'p21'), text: async () => '{}' };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true, serverTimeMs: 1_373_000, devices: [] }), text: async () => '{}' };
        }
      });
      await relayConn.verifyEmail({ email: 'p21@example.test', code: '111111' });
      // Case A: Mid-handshake `setHostRelay(true)` aborted by `setHostRelay(false)` -> zero `lastError`!
      const enableP = relayConn.setHostRelay({ enabled: true });
      await wsCreatedP;
      await relayConn.setHostRelay({ enabled: false });
      await enableP;
      expect((await relayConn.getStatus()).status.error).toBeUndefined();

      // Case B: Waiting `reconnectTimer` (neither connected nor connecting) -> `setHostRelay(false)` cancels it unconditionally!
      const tunnel = (relayConn as unknown as { relayTunnel: { reconnectTimer?: ReturnType<typeof setTimeout> } }).relayTunnel;
      const dummyTimer = setTimeout(() => {}, 60_000);
      dummyTimer.unref?.();
      tunnel.reconnectTimer = dummyTimer;
      await relayConn.setHostRelay({ enabled: false });
      expect(tunnel.reconnectTimer).toBeUndefined();
      relayConn.close();

      // P2-2: `calibrateClock()` authEpoch guard & `tryRefreshSession()` concurrent rotation returns `live`!
      const httpDir = join(root, 'p22-http');
      await mkdir(httpDir, { recursive: true });
      const httpVault = new LocalProviderVault({ dataDir: httpDir });
      const httpState = new CloudStateStore(join(httpDir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_374_000);
      const initialSession = { ...makeSessionPayload('u-p22', 'p22@example.test', 'v1'), serverUrl: 'https://cloud.example.test' };
      const rotatedSession = { ...makeSessionPayload('u-p22', 'p22@example.test', 'v2-rotated'), serverUrl: 'https://cloud.example.test' };
      await httpVault.setCloudSession(initialSession);

      let httpEpoch = 1;
      let resolveTimeFetch!: (res: { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }) => void;
      const timeFetchDeferred = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>((res) => { resolveTimeFetch = res; });
      let resolveRefreshFetch!: (res: { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }) => void;
      const refreshFetchDeferred = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>((res) => { resolveRefreshFetch = res; });

      const httpClient = new CloudHttpClient({
        providerVault: httpVault,
        stateStore: httpState,
        nowFn: () => 1_374_000,
        isClosed: () => false,
        getAuthEpoch: () => httpEpoch,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/time')) return timeFetchDeferred;
          if (url.endsWith('/v1/auth/refresh')) return refreshFetchDeferred;
          return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
        }
      });

      // Concurrent `tryRefreshSession`: while refresh for `initialSession` is in flight, vault rotates to `rotatedSession` (same epoch & userId) -> must return `rotatedSession`!
      const refreshP = httpClient.tryRefreshSession(initialSession);
      await httpVault.setCloudSession(rotatedSession);
      resolveRefreshFetch({ ok: false, status: 401, json: async () => ({ error: 'already_rotated' }), text: async () => 'already_rotated' });
      const returnedSession = await refreshP;
      expect(returnedSession.accessToken).toBe('tok-v2-rotated');
      expect(returnedSession.refreshToken).toBe('ref-v2-rotated');

      // `calibrateClock()` across an `authEpoch` increment must NOT update `clockOffsetMs`!
      const calP = httpClient.calibrateClock('https://cloud.example.test');
      httpEpoch += 1;
      resolveTimeFetch({ ok: true, status: 200, json: async () => ({ serverTimeMs: 1_999_000 }), text: async () => '{}' });
      await calP;
      expect(httpState.getClockOffsetMs()).toBe(0);
    } finally {
      orch.close();
    }
  });
});
