import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fsSync from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { ACP_BRIDGE_CAPABILITIES } from '@fugue/bridges';
import type {
  AcpAgentDescriptor,
  CanonicalMessage,
  CloudAuthSession,
  CloudDeltaPushRequest,
  CloudRelayFrame,
  ModelProfile,
  ModelProviderAdapter,
  ProviderStreamChunk
} from '@fugue/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AcpManifestStore,
  BUILTIN_ACP_MANIFEST,
  computePathSizeBytesAsync,
  detectAgentInstallState,
  ensureNpmRuntime,
  extractTarGzSafeAsync,
  getManagedAgentDir,
  MANAGED_RECEIPT_FILENAME,
  ManagedAcpLifecycleService,
  parseRemoteManifest,
  runManagedNpmInstall,
  sweepOrphanManagedStagingDirs,
  verifyRealManagedBinaryNotStub
} from './acp-manager/index.js';
import {
  flushDeltaOutboxBatch,
  MAX_DELTA_PUSH_BATCH_ENTRIES
} from './cloud/delta-transport.js';
import { deriveE2eeKey, encryptE2eeEnvelope } from './cloud/e2ee-helpers.js';
import { CloudE2eeSyncEngine } from './cloud/e2ee-sync-engine.js';
import { CloudHttpClient } from './cloud/http-client.js';
import { CloudRelayTunnel } from './cloud/relay-tunnel.js';
import { CloudStateStore, loadCloudMetadataSync } from './cloud/state-store.js';
import {
  CloudHttpStatusError,
  toRelayWebSocketUrl,
  type RelayWebSocketEventLike,
  type RelayWebSocketLike
} from './cloud/types.js';
import { GatewayAuthGuard } from './gateway/auth-guard.js';
import { GatewayHttpServer } from './gateway/http-server.js';
import { GatewaySseHub } from './gateway/sse-hub.js';
import { GENERAL_WORKSPACE_PROJECT_ID, LocalWorkspaceOrchestrator } from './orchestrator.js';
import { LocalProviderVault } from './provider-vault.js';
import { RuntimeSettingsStore } from './runtime-config.js';
import { AgentSessionHost } from './session-host.js';
import { DbConnection } from './store/db-connection.js';
import { EngineHandlesRepo } from './store/engine-handles-repo.js';
import {
  applySchemaAndMigrations,
  getSqliteSchemaVersion,
  LATEST_SQLITE_SCHEMA_VERSION
} from './store/migrations.js';
import { toAgentInstanceSummary } from './store/row-mappers.js';
import { OrchestratorStore } from './store.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function createUstarTarGz(entries: Array<{ name: string; content: string; mode?: number }>): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const contentBuf = Buffer.from(entry.content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(entry.name.length, 100), 'utf8');
    header.write((entry.mode ?? 0o644).toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(contentBuf.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let checksum = 0;
    for (let i = 0; i < 512; i += 1) checksum += header[i]!;
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    blocks.push(header);
    if (contentBuf.length > 0) {
      blocks.push(contentBuf);
      const pad = (512 - (contentBuf.length % 512)) % 512;
      if (pad > 0) blocks.push(Buffer.alloc(pad, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

function makeFakeSession(overrides?: Partial<CloudAuthSession>): CloudAuthSession {
  return {
    accessToken: 'tok_initial_123',
    refreshToken: 'ref_initial_456',
    expiresAt: Date.now() + 3_600_000,
    serverUrl: 'https://cloud.example.test',
    user: {
      userId: 'usr_1',
      email: 'test@example.test',
      displayName: 'Test User',
      providers: ['email'],
      createdAt: 1_000
    },
    ...overrides
  };
}

describe('v0.10.1 orchestrator stability regressions', () => {
  it('QA-P0-03: batches /v1/delta/push <= 50 entries & <= 512 KiB, auto-bisects HTTP 413, and isolates single oversized entry', async () => {
    const dir = await makeTempDir('fugue-p003-');
    const stateStore = new CloudStateStore(path.join(dir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_000);
    const vault = new LocalProviderVault({ dataDir: dir });
    await vault.setCloudSession(makeFakeSession());
    const e2ee = await deriveE2eeKey('test-passphrase');

    const pushCalls: Array<{ itemCount: number; eventCount: number; bytes: number }> = [];
    const acceptedEventIds: string[] = [];
    const serverMaxBytes = 20_000;

    const httpClient = new CloudHttpClient({
      providerVault: vault,
      stateStore,
      nowFn: () => 1_000,
      fetchImpl: async (_url, init) => {
        const raw = typeof init?.body === 'string' ? init.body : '';
        const bytes = Buffer.byteLength(raw, 'utf8');
        const body = JSON.parse(raw) as CloudDeltaPushRequest;
        pushCalls.push({
          itemCount: body.items?.length ?? 0,
          eventCount: body.events?.length ?? 0,
          bytes
        });
        if (bytes > serverMaxBytes) {
          return {
            ok: false,
            status: 413,
            json: async () => ({ error: { code: 'PAYLOAD_TOO_LARGE', maxBytes: serverMaxBytes } }),
            text: async () => JSON.stringify({ error: { code: 'PAYLOAD_TOO_LARGE', maxBytes: serverMaxBytes } })
          };
        }
        for (const ev of body.events ?? []) acceptedEventIds.push(ev.eventId);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            itemAcks: (body.items ?? []).map((i) => ({
              itemKind: i.itemKind,
              itemKey: i.itemKey,
              applied: true,
              winnerTsMs: i.calibratedTsMs,
              winnerDeviceId: i.deviceId
            })),
            eventAcks: (body.events ?? []).map((e) => ({ eventId: e.eventId, applied: true }))
          }),
          text: async () => '{}'
        };
      }
    });

    const outbox = {
      pendingItemOutbox: new Map(),
      pendingEventOutbox: [] as Array<{
        eventId: string;
        conversationId: string;
        eventType: 'message.user';
        calibratedTsMs: number;
        deviceId: string;
        payload: unknown;
      }>,
      pendingOutboxEventIds: new Set<string>()
    };

    // Enqueue 60 valid events + 1 single huge oversized event (30 KiB > serverMaxBytes)
    for (let i = 0; i < 60; i += 1) {
      const eventId = `ev_ok_${i}`;
      outbox.pendingEventOutbox.push({
        eventId,
        conversationId: 'conv_1',
        eventType: 'message.user',
        calibratedTsMs: 1_000 + i,
        deviceId: stateStore.getDeviceId(),
        payload: { text: `msg-${i}-${'a'.repeat(500)}` }
      });
      outbox.pendingOutboxEventIds.add(eventId);
    }
    outbox.pendingEventOutbox.splice(10, 0, {
      eventId: 'ev_giant_oversized',
      conversationId: 'conv_giant',
      eventType: 'message.user',
      calibratedTsMs: 1_999,
      deviceId: stateStore.getDeviceId(),
      payload: { text: 'G'.repeat(30_000) }
    });
    outbox.pendingOutboxEventIds.add('ev_giant_oversized');

    const skippedDetails: string[] = [];
    const res = await flushDeltaOutboxBatch({
      stateStore,
      httpClient,
      outbox,
      getUnlockedE2ee: () => ({ passphrase: 'test-passphrase', ...e2ee }),
      markDeltaSupported: () => {},
      onOversizedEntrySkipped: (detail) => skippedDetails.push(detail)
    });

    // No batch ever exceeded MAX_DELTA_PUSH_BATCH_ENTRIES (50)
    expect(pushCalls.every((c) => c.itemCount + c.eventCount <= MAX_DELTA_PUSH_BATCH_ENTRIES)).toBe(true);
    // All 60 normal events succeeded despite the single oversized entry in the middle!
    expect(acceptedEventIds.length).toBe(60);
    expect(acceptedEventIds).not.toContain('ev_giant_oversized');
    // Oversized entry isolated cleanly and removed so outbox is unblocked!
    expect(res.skippedOversized.length).toBe(1);
    expect(skippedDetails[0]).toContain('ev_giant_oversized');
    expect(outbox.pendingEventOutbox.length).toBe(0);
    expect(outbox.pendingOutboxEventIds.size).toBe(0);
  });

  it('QA-P0-04: concurrent remote sync.delta messages during active streaming run merge safely without being overwritten', async () => {
    const dir = await makeTempDir('fugue-p004-');
    const store = new OrchestratorStore(path.join(dir, 'state.db'));
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    await orchestrator.ensureGeneralWorkspace(dir);
    const agent = await orchestrator.createAgent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      displayName: 'Concurrent Merge Chat',
      engineType: 'native',
      modelId: 'test-native-model',
      isolationMode: 'shared_tree'
    });

    let releaseStream!: () => void;
    const streamGate = new Promise<void>((res) => {
      releaseStream = res;
    });
    const provider: ModelProviderAdapter = {
      family: 'openai-compat',
      async *streamInference(): AsyncIterable<ProviderStreamChunk> {
        yield { type: 'text_delta', delta: 'Desktop streaming reply.' };
        await streamGate;
        yield {
          type: 'usage',
          usage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 }
        };
        yield {
          type: 'done',
          stopReason: 'end_turn'
        };
      }
    };
    const model: ModelProfile = {
      id: 'test-native-model',
      displayName: 'Test Model',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 32_000,
      effectiveContextLimit: 24_000,
      maxOutputTokens: 2_048,
      capabilities: { tools: false, thinking: false, vision: false, promptCaching: false }
    };

    const host = new AgentSessionHost({
      orchestrator,
      provider,
      anchors: {
        loadGoalAnchor: async () => undefined,
        saveGoalAnchor: async () => {},
        loadStateCard: async () => undefined,
        saveStateCard: async () => {}
      },
      trace: { appendEvent: async () => {}, appendRawRecord: async () => {} }
    });
    host.registerModelProfile(model);

    try {
      const runPromise = host.runAgent({
        projectId: GENERAL_WORKSPACE_PROJECT_ID,
        agentId: agent.agentId,
        prompt: 'Local desktop prompt'
      });

      // Wait briefly so activeRun is live and streaming
      await new Promise((r) => setTimeout(r, 30));
      expect(host.isAgentRunning(agent.agentId)).toBe(true);

      // Simulate remote sync.delta arriving while activeRun is still streaming
      const remoteMsg: CanonicalMessage = {
        id: 'remote_msg_mobile_1',
        role: 'user',
        turnIndex: 2,
        createdAt: Date.now() + 50,
        blocks: [{ type: 'text', text: 'Concurrent message from mobile' }]
      };
      host.reloadAgentMessagesFromStore(agent.agentId, [remoteMsg]);

      // Finish desktop streaming run
      releaseStream();
      await runPromise;

      const persisted = orchestrator.store.listAgentMessages(agent.agentId);
      const memMsgs = host.getAgentMessages(agent.agentId);
      expect(persisted.some((m) => m.id === 'remote_msg_mobile_1')).toBe(true);
      expect(memMsgs.some((m) => m.id === 'remote_msg_mobile_1')).toBe(true);
      expect(persisted.some((m) => m.role === 'assistant')).toBe(true);
      expect(memMsgs.some((m) => m.role === 'assistant')).toBe(true);
    } finally {
      host.close();
      store.close();
    }
  });

  it('QA-P0-06 & QA-P1-03: ensureNpmRuntime deduplicates concurrent bootstraps via single-flight + dir lock and extracts async', async () => {
    const dir = await makeTempDir('fugue-p006-');
    const tgz = createUstarTarGz([
      { name: 'package/bin/npm-cli.js', content: 'console.log("ok");\n', mode: 0o755 },
      { name: 'package/package.json', content: '{"name":"npm","version":"11.0.0"}' }
    ]);
    const integrity = `sha512-${createHash('sha512').update(tgz).digest('base64')}`;

    // Verify extractTarGzSafeAsync independently too
    const asyncExtractDir = path.join(dir, 'async-check');
    const extracted = await extractTarGzSafeAsync(tgz, asyncExtractDir);
    expect(extracted.fileCount).toBe(2);
    expect(fsSync.existsSync(path.join(asyncExtractDir, 'package', 'bin', 'npm-cli.js'))).toBe(true);

    let metaFetches = 0;
    let tgzFetches = 0;
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      await new Promise((r) => setTimeout(r, 40));
      if (url.endsWith('/npm/latest')) {
        metaFetches += 1;
        return new Response(
          JSON.stringify({
            version: '11.0.0',
            dist: { tarball: 'https://registry.example.test/npm-11.0.0.tgz', integrity }
          }),
          { status: 200 }
        );
      }
      tgzFetches += 1;
      return new Response(new Uint8Array(tgz), { status: 200 });
    }) as typeof fetch;

    const [r1, r2, r3] = await Promise.all([
      ensureNpmRuntime({ dataDir: dir, mirror: 'official', forceManagedRuntime: true, fetchImpl: mockFetch, resolveRegistryUrl: () => 'https://registry.example.test' }),
      ensureNpmRuntime({ dataDir: dir, mirror: 'official', forceManagedRuntime: true, fetchImpl: mockFetch, resolveRegistryUrl: () => 'https://registry.example.test' }),
      ensureNpmRuntime({ dataDir: dir, mirror: 'official', forceManagedRuntime: true, fetchImpl: mockFetch, resolveRegistryUrl: () => 'https://registry.example.test' })
    ]);

    expect(metaFetches).toBe(1);
    expect(tgzFetches).toBe(1);
    expect(r1.kind).toBe('managed');
    expect(r2.prefixArgs[0]).toBe(r1.prefixArgs[0]);
    expect(r3.prefixArgs[0]).toBe(r1.prefixArgs[0]);
    expect(fsSync.existsSync(r1.prefixArgs[0]!)).toBe(true);
  });

  it('QA-P1-01: RelayTunnel omits ?token= from URL, rejects in-flight RPCs immediately on drop, detects half-open heartbeat timeout, and halts on 401 refresh failure', async () => {
    const dir = await makeTempDir('fugue-p101-');
    const stateStore = new CloudStateStore(path.join(dir, 'cloud-state.json'), 'https://cloud.example.test', () => 1_000);
    await stateStore.persistMetadata((draft) => {
      draft.hostRelayEnabled = true;
    });
    const vault = new LocalProviderVault({ dataDir: dir });
    await vault.setCloudSession(makeFakeSession());

    let refreshAttempts = 0;
    const httpClient = new CloudHttpClient({
      providerVault: vault,
      stateStore,
      nowFn: () => 1_000,
      fetchImpl: async () => {
        refreshAttempts += 1;
        return { ok: false, status: 401, json: async () => ({}), text: async () => 'Unauthorized' };
      }
    });

    const capturedUrls: string[] = [];
    const capturedHeaders: Array<Record<string, string>> = [];
    const sentFrames: CloudRelayFrame[] = [];
    const sockets: Array<{
      ws: RelayWebSocketLike;
      emit: (type: 'open' | 'message' | 'close' | 'error', ev?: RelayWebSocketEventLike) => void;
    }> = [];

    const tunnel = new CloudRelayTunnel({
      stateStore,
      httpClient,
      nowFn: () => Date.now(),
      isClosed: () => false,
      getUnlockedE2ee: () => undefined,
      setLastError: () => {},
      buildSelfDeviceSummary: async () => ({
        deviceId: stateStore.getDeviceId(),
        name: 'Test Host',
        platform: 'linux',
        isHostNode: true,
        online: true,
        lastSeenAt: Date.now(),
        activeRunCount: 0,
        engines: []
      }),
      setRemoteDevices: () => {},
      handleSyncDeltaFrame: () => {},
      getDispatchLocalRpc: () => undefined,
      heartbeatIntervalMs: 35,
      heartbeatTimeoutMs: 35,
      webSocketFactory: (url, headers) => {
        capturedUrls.push(url);
        capturedHeaders.push(headers);
        const listeners: Record<
          'open' | 'message' | 'close' | 'error',
          Array<(ev: RelayWebSocketEventLike) => void>
        > = {
          open: [],
          message: [],
          close: [],
          error: []
        };
        let state = 1;
        const ws: RelayWebSocketLike = {
          get readyState() {
            return state;
          },
          send(raw) {
            sentFrames.push(JSON.parse(raw) as CloudRelayFrame);
          },
          close(code, reason) {
            if (state === 3) return;
            state = 3;
            for (const fn of listeners.close) fn({ code, reason });
          },
          addEventListener(type, listener) {
            listeners[type]!.push(listener);
          }
        };
        const emit = (type: 'open' | 'message' | 'close' | 'error', ev: RelayWebSocketEventLike = {}) => {
          if (type === 'close') state = 3;
          for (const fn of listeners[type]!) fn(ev);
        };
        sockets.push({ ws, emit });
        return ws;
      }
    });

    // URL must NEVER contain ?token=
    const builtUrl = toRelayWebSocketUrl('https://cloud.example.test', 'dev_abc');
    expect(builtUrl).not.toContain('token=');
    expect(builtUrl).toContain('deviceId=dev_abc');

    const connectP = tunnel.ensureRelayConnected();
    await new Promise((r) => setTimeout(r, 10));
    expect(capturedUrls[0]).not.toContain('token=');
    expect(capturedHeaders[0]?.Authorization).toBe('Bearer tok_initial_123');
    sockets[0]!.emit('open');
    await connectP;

    // Start a 900s-timeout acp.installAgent RPC, then drop socket -> must reject IMMEDIATELY!
    const rpcP = tunnel.proxyRemoteRpc({
      targetDeviceId: 'dev_remote_host',
      method: 'acp.installAgent',
      params: { id: 'opencode' }
    });
    await new Promise((r) => setTimeout(r, 10));
    sockets[0]!.emit('close', { code: 1006, reason: 'network drop' });
    await expect(rpcP).rejects.toThrow(/disconnected/i);

    // Reconnect socket #2 and verify 35ms heartbeat sends relay.ping and closes silent half-open socket!
    tunnel.disconnectRelay();
    const connect2 = tunnel.ensureRelayConnected();
    await new Promise((r) => setTimeout(r, 10));
    sockets[1]!.emit('open');
    await connect2;
    await new Promise((r) => setTimeout(r, 120));
    expect(sentFrames.some((f) => f.type === 'relay.ping')).toBe(true);
    expect(tunnel.isConnected()).toBe(false);

    // Verify 401 auth rejection attempts refresh ONCE and pauses reconnect (no infinite loop!)
    tunnel.disconnectRelay();
    const connect3 = tunnel.ensureRelayConnected();
    await new Promise((r) => setTimeout(r, 10));
    sockets[2]!.emit('error', { message: 'Unexpected server response: 401 Unauthorized' });
    await expect(connect3).rejects.toThrow(/401|UNAUTHORIZED/i);
    await new Promise((r) => setTimeout(r, 40));
    expect(refreshAttempts).toBe(1);
    expect(tunnel.shouldMaintainRelay()).toBe(false);
    tunnel.disconnectRelay();
  });

  it('QA-P1-03 & QA-P2-03: ACP service eliminates double-click TOCTOU, cancels uninstall, checks stall timeout, sweeps orphans, fixes manifest 5xx & github_release, and aligns custom command + external coexistence', async () => {
    const dir = await makeTempDir('fugue-p103-');
    const homeDir = path.join(dir, 'home');
    const extBinDir = path.join(dir, 'ext-bin');
    await mkdir(homeDir, { recursive: true });
    await mkdir(extBinDir, { recursive: true });

    // P1-3: Fresh staging dirs within grace window are protected; aged orphan dirs ARE swept!
    const freshStaging = path.join(dir, 'managed-agents', '.staging-live-install-999');
    const oldStaging = path.join(dir, 'managed-agents', '.staging-opencode-123-abc');
    const oldBackup = path.join(dir, 'managed-agents', 'opencode.backup-123-abc');
    const oldRuntimeStaging = path.join(dir, 'managed-runtime', '.npm-staging-123-abc');
    await mkdir(freshStaging, { recursive: true });
    await mkdir(oldStaging, { recursive: true });
    await mkdir(oldBackup, { recursive: true });
    await mkdir(oldRuntimeStaging, { recursive: true });
    const oldDate = new Date(Date.now() - 60_000);
    await utimes(oldStaging, oldDate, oldDate);
    await utimes(oldBackup, oldDate, oldDate);
    await utimes(oldRuntimeStaging, oldDate, oldDate);
    const swept = await sweepOrphanManagedStagingDirs(dir);
    expect(swept).toBe(3);
    expect(fsSync.existsSync(freshStaging)).toBe(true);
    expect(fsSync.existsSync(oldStaging)).toBe(false);
    await rm(freshStaging, { recursive: true, force: true });

    // Verify async disk size calculation
    const sizeProbeDir = path.join(dir, 'size-probe');
    await mkdir(sizeProbeDir, { recursive: true });
    await writeFile(path.join(sizeProbeDir, 'a.bin'), Buffer.alloc(1024, 1));
    expect(await computePathSizeBytesAsync(sizeProbeDir)).toBe(1024);

    // Manifest 5xx must NOT lock out retry for 6h, and github_release must parse cleanly
    let manifestHits = 0;
    const manifestStore = new AcpManifestStore({
      cloudBaseUrl: () => 'https://cloud.example.test',
      fetchImpl: (async () => {
        manifestHits += 1;
        if (manifestHits === 1) return new Response('Server Error', { status: 503 });
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            updatedAt: '2026-12-24T00:00:00Z',
            entries: [
              {
                id: 'dsh',
                displayName: 'DSH',
                installSource: {
                  kind: 'github_release',
                  repo: 'fugue-dev/dsh-cli',
                  binName: 'dsh',
                  assets: { 'linux-x64': { pattern: 'dsh-linux-x64.tar.gz' } }
                }
              }
            ]
          }),
          { status: 200 }
        );
      }) as typeof fetch
    });
    expect(await manifestStore.refreshIfNeeded(false)).toBe(false);
    // Immediate retry succeeds because 503 did NOT write lastRefreshAt!
    expect(await manifestStore.refreshIfNeeded(false)).toBe(true);
    expect(manifestStore.getEntry('dsh')?.installSource.kind).toBe('github_release');
    expect(
      parseRemoteManifest({
        schemaVersion: 1,
        updatedAt: '2026-12-24T00:00:00Z',
        entries: [
          { id: 'dsh', displayName: 'DSH', installSource: { kind: 'github_release', repo: 'org/repo', binName: 'dsh' } }
        ]
      })?.entries[0]?.installSource.kind
    ).toBe('github_release');

    // Create a fake managed opencode installation AND an external opencode on PATH
    const managedDir = getManagedAgentDir(dir, 'opencode');
    await mkdir(path.join(managedDir, 'node_modules', '.bin'), { recursive: true });
    await mkdir(path.join(managedDir, 'node_modules', 'opencode-ai'), { recursive: true });
    await writeFile(path.join(managedDir, 'node_modules', '.bin', 'opencode'), '#!/bin/sh\necho 1.2.3\n', { mode: 0o755 });
    await writeFile(path.join(managedDir, 'node_modules', 'opencode-ai', 'package.json'), JSON.stringify({ name: 'opencode-ai', version: '1.2.3', bin: { opencode: 'index.js' } }));
    await writeFile(path.join(managedDir, 'node_modules', 'opencode-ai', 'index.js'), 'console.log("1.2.3");\n');
    await writeFile(
      path.join(managedDir, MANAGED_RECEIPT_FILENAME),
      JSON.stringify({
        schemaVersion: 1,
        id: 'opencode',
        primaryPackage: 'opencode-ai',
        packages: ['opencode-ai'],
        version: '1.2.3',
        binName: 'opencode',
        installedAt: 1_000,
        updatedAt: 1_000,
        registryMirror: 'official'
      })
    );
    const extOpencode = path.join(extBinDir, 'opencode');
    await writeFile(extOpencode, '#!/bin/sh\necho external\n', { mode: 0o755 });
    await mkdir(path.join(homeDir, '.opencode'), { recursive: true });
    await writeFile(path.join(homeDir, '.opencode', 'auth.json'), '{"token":"keep"}');

    // Default preset command detects installed_managed + externalBinaryPath coexistence
    const detectedManaged = detectAgentInstallState({
      id: 'opencode',
      command: 'opencode',
      dataDir: dir,
      manifestEntry: BUILTIN_ACP_MANIFEST.entries.find((e) => e.id === 'opencode'),
      env: { PATH: extBinDir },
      homeDir
    });
    expect(detectedManaged.installState).toBe('installed_managed');
    expect(detectedManaged.externalBinaryPath).toBe(extOpencode);

    // Custom command override MUST NOT report installed_managed (matches managed-launch.ts!)
    const detectedCustom = detectAgentInstallState({
      id: 'opencode',
      command: '/nonexistent/custom-opencode',
      dataDir: dir,
      manifestEntry: BUILTIN_ACP_MANIFEST.entries.find((e) => e.id === 'opencode'),
      env: { PATH: extBinDir },
      homeDir
    });
    expect(detectedCustom.installState).toBe('not_installed');

    // Service TOCTOU test + uninstall cancel + coexistence default purgeOfficialConfig=false
    const settings = new RuntimeSettingsStore({ dataDir: dir });
    let releaseMirror!: () => void;
    let notifyMirrorReached!: () => void;
    const mirrorReached = new Promise<void>((res) => {
      notifyMirrorReached = res;
    });
    const origUpdatePrefs = settings.updateGeneralPreferences.bind(settings);
    settings.updateGeneralPreferences = async (patch) => {
      await new Promise<void>((res) => {
        releaseMirror = res;
        notifyMirrorReached();
      });
      return origUpdatePrefs(patch);
    };

    const svc = new ManagedAcpLifecycleService({
      dataDir: dir,
      runtimeSettings: settings,
      env: { PATH: `${extBinDir}${path.delimiter}${process.env.PATH ?? ''}` },
      homeDir,
      spawnImpl: () => {
        const child = new EventEmitter() as unknown as ChildProcess;
        (child as unknown as { stdout: PassThrough }).stdout = new PassThrough();
        (child as unknown as { stderr: PassThrough }).stderr = new PassThrough();
        (child as unknown as { pid: number }).pid = 12345;
        setImmediate(() => child.emit('close', 1, null));
        return child;
      }
    });

    const dummyCallbacks = {
      getDescriptor: async (id: string) =>
        ({
          id,
          engineType: 'acp:codex',
          presetId: 'codex',
          displayName: 'Codex',
          enabled: false,
          available: false,
          command: 'codex',
          args: [],
          capabilities: ACP_BRIDGE_CAPABILITIES
        }) as AcpAgentDescriptor,
      listDescriptors: async () => [],
      unregisterBridge: async () => {},
      evictRunning: async () => {},
      onInstallCompleteEnable: async (id: string) => dummyCallbacks.getDescriptor(id),
      onUpdateCompleteRefresh: async (id: string) => dummyCallbacks.getDescriptor(id),
      onCapabilitiesChanged: () => {}
    };

    const firstInstall = svc.installAgent({ id: 'codex', registryMirror: 'npmmirror' }, dummyCallbacks);
    // Second concurrent call MUST synchronously fail before first await completes!
    await expect(
      svc.installAgent({ id: 'codex', registryMirror: 'npmmirror' }, dummyCallbacks)
    ).rejects.toThrow(/already has an active install/i);
    await mirrorReached;
    releaseMirror();
    await expect(firstInstall).rejects.toThrow();

    // Uninstall cancellation via cancelAgentTask (before irreversible rm: must NOT unregister bridge or delete files!)
    settings.updateGeneralPreferences = origUpdatePrefs;
    let releaseEvict!: () => void;
    let evictReachedResolve!: () => void;
    const evictReached = new Promise<void>((res) => {
      evictReachedResolve = res;
    });
    let unregisteredBeforeCancel = false;
    const uninstallP = svc.uninstallAgent(
      { id: 'opencode' },
      {
        ...dummyCallbacks,
        evictRunning: async () => {
          evictReachedResolve();
          await new Promise<void>((res) => {
            releaseEvict = res;
          });
        },
        unregisterBridge: async () => {
          unregisteredBeforeCancel = true;
        }
      }
    );
    await evictReached;
    expect(svc.cancelAgentTask('opencode').cancelled).toBe(true);
    releaseEvict();
    await expect(uninstallP).rejects.toThrow(/cancelled/i);
    // Because uninstall was cancelled before delete, bridge stays registered & managed dir + ~/.opencode remain intact!
    expect(unregisteredBeforeCancel).toBe(false);
    expect(fsSync.existsSync(managedDir)).toBe(true);
    expect(fsSync.existsSync(path.join(homeDir, '.opencode', 'auth.json'))).toBe(true);

    // Actual uninstall with omitted purgeOfficialConfig respects coexisting external binary -> keeps ~/.opencode!
    const uninstallRes = await svc.uninstallAgent({ id: 'opencode' }, dummyCallbacks);
    expect(uninstallRes.ok).toBe(true);
    expect(fsSync.existsSync(managedDir)).toBe(false);
    expect(fsSync.existsSync(path.join(homeDir, '.opencode', 'auth.json'))).toBe(true);

    // Installer stall timeout rejects cleanly and cleans staging dir after child closes
    const stallController = new AbortController();
    await expect(
      runManagedNpmInstall({
        id: 'codex',
        operation: 'install',
        mirror: 'official',
        dataDir: dir,
        manifestEntry: BUILTIN_ACP_MANIFEST.entries.find((e) => e.id === 'codex')!,
        onProgress: () => {},
        signal: stallController.signal,
        stallTimeoutMs: 40,
        totalTimeoutMs: 5_000,
        cancelExitWaitCapMs: 100,
        spawnImpl: (_cmd: string, _args: readonly string[], _opts?: SpawnOptions) => {
          const child = new EventEmitter() as unknown as ChildProcess;
          (child as unknown as { stdout: PassThrough }).stdout = new PassThrough();
          (child as unknown as { stderr: PassThrough }).stderr = new PassThrough();
          (child as unknown as { pid: number }).pid = 54321;
          return child;
        },
        killProcessGroupImpl: () => {}
      })
    ).rejects.toThrow(/stalled/i);
    const remainingEntries = await readdir(path.join(dir, 'managed-agents')).catch(() => []);
    expect(remainingEntries.filter((n) => n.startsWith('.staging-'))).toEqual([]);
  });

  it('QA-P1-06 & QA-P2-04: Gateway catches handler rejections with structured 500, AuthGuard fails closed on empty remoteAddress, and SQLite migrates transactionally with enum degradation', async () => {
    // AuthGuard fail-closed on empty remoteAddress
    const guard = new GatewayAuthGuard({
      daemonToken: 'tok',
      allowedOrigins: new Set(),
      requireOriginHeader: false,
      isLanAccessAllowed: () => false,
      getBoundPorts: () => ({ boundPort: 4312 })
    });
    expect(guard.isLoopbackRemoteSocket({ socket: {} } as unknown as IncomingMessage)).toBe(false);
    expect(guard.isPermittedRemoteSocket({ socket: {} } as unknown as IncomingMessage)).toBe(false);
    expect(guard.isLoopbackRemoteSocket({ socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage)).toBe(true);

    // GatewayHttpServer & GatewaySseHub catch unexpected errors and return HTTP 500 without unhandled rejection
    const dir = await makeTempDir('fugue-p106-');
    const store = new OrchestratorStore(path.join(dir, 'gw.db'));
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    const sseHub = new GatewaySseHub({ orchestrator, sseHeartbeatMs: 0 });
    const httpServer = new GatewayHttpServer({
      daemonToken: 'secret-token',
      requestedPort: 0,
      emitBeaconToStdout: false,
      allowedOrigins: new Set(),
      requireOriginHeader: false,
      router: {
        handleRpcRequest: async () => {
          throw new Error('Synthetic RPC explosion');
        }
      } as never,
      sseHub,
      onBeforeStart: () => {},
      onStop: () => {}
    });

    const started = await httpServer.start();
    try {
      const rpcRes = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: { Authorization: 'Bearer secret-token', 'Content-Type': 'application/json' },
        body: '{}'
      });
      expect(rpcRes.status).toBe(500);
      const rpcJson = (await rpcRes.json()) as { error?: string };
      expect(rpcJson.error).toBe('INTERNAL_SERVER_ERROR');

      // Direct SSE internal error returns structured 500
      const brokenHub = new GatewaySseHub({
        orchestrator: {
          store: {
            getProject: () => {
              throw new Error('Synthetic SSE DB crash');
            }
          }
        } as never,
        sseHeartbeatMs: 0
      });
      let capturedStatus = 0;
      let capturedBody = '';
      let resEnded = false;
      const mockRes = {
        headersSent: false,
        get writableEnded() {
          return resEnded;
        },
        destroyed: false,
        writeHead: (code: number) => {
          capturedStatus = code;
        },
        end: (chunk?: string) => {
          capturedBody = String(chunk ?? '');
          resEnded = true;
        },
        destroy: () => {}
      } as unknown as ServerResponse;
      await brokenHub.handleSseRequest(
        { headers: {} } as IncomingMessage,
        mockRes,
        new URL('http://127.0.0.1/events?projectId=proj-1'),
        {}
      );
      expect(capturedStatus).toBe(500);
      expect(capturedBody).toContain('SSE_INTERNAL_ERROR');
    } finally {
      await httpServer.stop();
      store.close();
    }

    // SQLite PRAGMA user_version transactional migration + unknown future enum graceful degradation
    const dbPath = path.join(dir, 'mig.db');
    const conn = new DbConnection(dbPath);
    applySchemaAndMigrations(conn);
    expect(getSqliteSchemaVersion(conn)).toBe(LATEST_SQLITE_SCHEMA_VERSION);

    const degradedAgent = toAgentInstanceSummary({
      agent_id: 'ag_future',
      project_id: 'proj_1',
      display_name: 'Future Agent',
      engine_type: 'future_quantum_engine_v99',
      model_id: 'future-1',
      isolation_mode: 'future_sandbox_v99',
      lifecycle_state: 'FUTURE_QUANTUM_STATE',
      created_at: 1_000
    });
    expect(degradedAgent.engineType).toBe('native');
    expect(degradedAgent.isolationMode).toBe('shared_tree');
    expect(degradedAgent.lifecycleState).toBe('WAITING');

    // Insert unknown future engine handle row -> EngineHandlesRepo gracefully skips instead of crashing
    conn.exec(`INSERT INTO projects (project_id, name, workspace_root, created_at) VALUES ('p1', 'P1', '/var/tmp/p1', 1000)`);
    conn.exec(`INSERT INTO agents (agent_id, project_id, display_name, engine_type, model_id, isolation_mode, lifecycle_state, created_at) VALUES ('a1', 'p1', 'A1', 'native', 'm1', 'shared_tree', 'WAITING', 1000)`);
    conn.exec(`INSERT INTO session_engine_handles (agent_id, engine_type, transport_kind, cwd, last_synced_turn, last_injected_cloud_seq, updated_at) VALUES ('a1', 'future_engine_v99', 'future_transport', '/var/tmp/p1', 1, 0, 1000)`);
    const handlesRepo = new EngineHandlesRepo(conn);
    expect(handlesRepo.listByAgent('a1')).toEqual([]);
    conn.close();
  });

  it('QA-P1-12 & QA-P2-03: pulls > 50 delta pages without silent truncation, detects stalled cursor, and backs up corrupt cloud-state.json preserving deviceId', async () => {
    const dir = await makeTempDir('fugue-p112-');

    // QA-P2-03: Corrupt cloud-state.json backup + deviceId salvage
    const stateFile = path.join(dir, 'cloud-state.json');
    await writeFile(stateFile, '{"version":2,"deviceId":"dev_preserved_999","deviceName":"StudioBox", CORRUPT_TAIL', 'utf8');
    const recovered = loadCloudMetadataSync(stateFile, 'https://cloud.example.test');
    expect(recovered.deviceId).toBe('dev_preserved_999');
    expect(recovered.deviceName).toBe('StudioBox');
    const filesInDir = await readdir(dir);
    expect(filesInDir.some((f) => f.startsWith('cloud-state.json.corrupt-'))).toBe(true);

    // P2-4: Corrupt cloud-state.json rejects malformed deviceId (slashes/spaces)
    const badIdFile = path.join(dir, 'cloud-state-bad-id.json');
    await writeFile(badIdFile, '{"version":2,"deviceId":"bad id/../evil", CORRUPT', 'utf8');
    const badIdRecovered = loadCloudMetadataSync(badIdFile, 'https://cloud.example.test');
    expect(badIdRecovered.deviceId).toMatch(/^dev_[a-f0-9]+$/);

    // QA-P1-12: Pull 55 pages cleanly (> old 50-page cap)
    const stateStore = new CloudStateStore(path.join(dir, 'sync-state.json'), 'https://cloud.example.test', () => 1_000);
    const vault = new LocalProviderVault({ dataDir: dir });
    await vault.setCloudSession(makeFakeSession());
    const store = new OrchestratorStore(path.join(dir, 'sync.db'));
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    await orchestrator.ensureGeneralWorkspace(dir);

    const e2ee = await deriveE2eeKey('pass-55');
    let pullRequests = 0;
    let simulateStall = false;
    const httpClient = new CloudHttpClient({
      providerVault: vault,
      stateStore,
      nowFn: () => 1_000,
      fetchImpl: async (urlRaw) => {
        const url = new URL(String(urlRaw));
        if (url.pathname === '/v1/time') {
          return { ok: true, status: 200, json: async () => ({ serverTimeMs: 1_000 }), text: async () => '{}' };
        }
        if (url.pathname === '/v1/delta/push') {
          return { ok: true, status: 200, json: async () => ({ itemAcks: [], eventAcks: [] }), text: async () => '{}' };
        }
        if (url.pathname === '/v1/delta/pull') {
          pullRequests += 1;
          const afterSeq = Number(url.searchParams.get('afterSeq') ?? '0');
          if (simulateStall) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                items: [
                  {
                    seq: afterSeq, // Does NOT advance past afterSeq!
                    itemKind: 'preferences',
                    itemKey: 'global',
                    calibratedTsMs: 1_000,
                    deviceId: 'dev_other',
                    envelope: encryptE2eeEnvelope({
                      payload: {},
                      key: e2ee.key,
                      kdfSaltBase64: e2ee.kdfSaltBase64,
                      keyFingerprint: e2ee.keyFingerprint,
                      revision: 1,
                      deviceId: 'dev_other',
                      now: 1_000
                    })
                  }
                ],
                events: [],
                latestSeq: afterSeq,
                hasMore: true
              }),
              text: async () => '{}'
            };
          }
          if (afterSeq < 55) {
            const nextSeq = afterSeq + 1;
            return {
              ok: true,
              status: 200,
              json: async () => ({
                items: [],
                events: [
                  {
                    seq: nextSeq,
                    eventId: `ev_page_${nextSeq}`,
                    conversationId: 'conv_55',
                    eventType: 'message.user',
                    calibratedTsMs: 1_000 + nextSeq,
                    deviceId: 'dev_remote',
                    envelope: encryptE2eeEnvelope({
                      payload: { messageId: `msg_${nextSeq}`, text: `Page ${nextSeq}` },
                      key: e2ee.key,
                      kdfSaltBase64: e2ee.kdfSaltBase64,
                      keyFingerprint: e2ee.keyFingerprint,
                      revision: 1,
                      deviceId: 'dev_remote',
                      now: 1_000 + nextSeq
                    })
                  }
                ],
                latestSeq: nextSeq,
                hasMore: nextSeq < 55
              }),
              text: async () => '{}'
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ items: [], events: [], latestSeq: afterSeq, hasMore: false }),
            text: async () => '{}'
          };
        }
        return { ok: false, status: 404, json: async () => ({}), text: async () => 'Not Found' };
      }
    });

    const engine = new CloudE2eeSyncEngine({
      orchestrator,
      providerVault: vault,
      stateStore,
      httpClient,
      isClosed: () => false,
      setLastError: () => {},
      ensureRelayConnected: async () => {},
      buildStatusSnapshot: async () => ({
        loggedIn: true,
        serverUrl: 'https://cloud.example.test',
        deviceId: stateStore.getDeviceId(),
        deviceName: stateStore.getDeviceName(),
        hostRelayEnabled: false,
        relayConnected: false,
        e2eeUnlocked: true,
        availableOAuthProviders: ['email'],
        devices: [],
        pendingOutboxCount: 0
      })
    });

    try {
      await engine.unlockSync({ passphrase: 'pass-55' });
      expect(stateStore.current.syncCursorSeq).toBe(55);
      expect(pullRequests).toBeGreaterThanOrEqual(55);
      expect(orchestrator.store.listAgentMessages('conv_55').length).toBe(55);

      // Now verify stalled cursor throws instead of silently looping forever
      simulateStall = true;
      await expect(engine.syncNow()).rejects.toThrow(/CLOUD_SYNC_CURSOR_STALLED/);
    } finally {
      store.close();
    }
  });

  it('QA-R1-03: real Node 22 globalThis.WebSocket 401 handshake probes GET /v1/me without auto-refresh, refreshes once, halts cleanly on second 401, and respects calibrated clock', async () => {
    const dir = await makeTempDir('fugue-r103-real-ws-');
    const wsUpgrades: Array<{ url: string; auth?: string }> = [];
    const meProbes: Array<{ auth?: string }> = [];
    let refreshCalls = 0;

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/v1/me') {
        meProbes.push({ auth: req.headers.authorization });
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized', message: 'Invalid or expired JWT' }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/auth/refresh') {
        refreshCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            accessToken: `tok_refreshed_${refreshCalls}`,
            refreshToken: `ref_rotated_${refreshCalls}`,
            expiresAt: Date.now() + 3_600_000,
            user: {
              userId: 'usr_1',
              email: 'test@example.test',
              displayName: 'Test User',
              providers: ['email'],
              createdAt: 1_000
            }
          })
        );
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
    });

    server.on('upgrade', (req, socket) => {
      wsUpgrades.push({ url: req.url ?? '', auth: req.headers.authorization });
      socket.write(
        'HTTP/1.1 401 Unauthorized\r\n' +
          'Content-Type: text/plain\r\n' +
          'Content-Length: 12\r\n' +
          'Connection: close\r\n\r\n' +
          'Unauthorized'
      );
      socket.destroy();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind local test HTTP/WS server');
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const vault = new LocalProviderVault({ dataDir: dir });
    const nowMs = Date.now();
    await vault.setCloudSession(
      makeFakeSession({
        accessToken: 'tok_initial_expired',
        refreshToken: 'ref_initial_1',
        expiresAt: nowMs + 3_600_000,
        serverUrl: baseUrl
      })
    );
    const stateStore = new CloudStateStore(path.join(dir, 'cloud-state.json'), baseUrl, () => nowMs);
    await stateStore.persistMetadata((draft) => {
      draft.hostRelayEnabled = true;
    });
    const httpClient = new CloudHttpClient({
      providerVault: vault,
      stateStore,
      nowFn: () => nowMs,
      fetchImpl: (input, init) => fetch(input, init)
    });

    const GlobalWs = (
      globalThis as unknown as {
        WebSocket: new (u: string, opts?: { headers?: Record<string, string> }) => RelayWebSocketLike;
      }
    ).WebSocket;
    expect(GlobalWs).toBeDefined();

    let lastError: string | undefined;
    const tunnel = new CloudRelayTunnel({
      stateStore,
      httpClient,
      webSocketFactory: (url, headers) => new GlobalWs(url, { headers }),
      nowFn: () => nowMs,
      isClosed: () => false,
      getUnlockedE2ee: () => undefined,
      setLastError: (err) => {
        lastError = err;
      },
      buildSelfDeviceSummary: async () => ({
        deviceId: stateStore.getDeviceId(),
        name: 'RealWS Node22',
        platform: 'linux',
        isHostNode: true,
        online: true,
        lastSeenAt: nowMs,
        activeRunCount: 0,
        engines: []
      }),
      setRemoteDevices: () => {},
      handleSyncDeltaFrame: () => {},
      getDispatchLocalRpc: () => undefined,
      reconnectBaseDelayMs: 30
    });

    try {
      // Real Node 22 Undici WebSocket emits opaque ErrorEvent + CloseEvent(1006) on HTTP 401
      await expect(tunnel.ensureRelayConnected()).rejects.toThrow();

      // Wait for probe #1 -> single refresh -> reconnect #2 -> probe #2 -> halt (lastError populated)
      const deadline = Date.now() + 3_000;
      while (!lastError && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }

      expect(wsUpgrades.length).toBe(2);
      expect(wsUpgrades[0]!.url).not.toContain('token=');
      expect(wsUpgrades[0]!.auth).toBe('Bearer tok_initial_expired');
      expect(wsUpgrades[1]!.url).not.toContain('token=');
      expect(wsUpgrades[1]!.auth).toBe('Bearer tok_refreshed_1');
      expect(meProbes.map((p) => p.auth)).toEqual([
        'Bearer tok_initial_expired',
        'Bearer tok_refreshed_1'
      ]);
      expect(refreshCalls).toBe(1);
      expect(tunnel.shouldMaintainRelay()).toBe(false);
      expect(lastError).toContain('CLOUD_RELAY_UNAUTHORIZED');

      // Confirm zero reconnect storm after halt
      await new Promise((r) => setTimeout(r, 200));
      expect(wsUpgrades.length).toBe(2);
      expect(meProbes.length).toBe(2);
      expect(refreshCalls).toBe(1);

      // Verify calibrated clock triggers proactive refresh when server clock is ahead of local clock
      tunnel.disconnectRelay();
      await vault.setCloudSession(
        makeFakeSession({
          accessToken: 'tok_clock_skew',
          refreshToken: 'ref_clock_skew',
          expiresAt: nowMs + 120_000, // Local clock says 2m left (> 60s), calibrated clock says expired!
          serverUrl: baseUrl
        })
      );
      stateStore.updateClockOffsetFromServerTime(nowMs + 180_000, nowMs);
      await expect(tunnel.ensureRelayConnected()).rejects.toThrow();
      expect(refreshCalls).toBe(2);
      expect(wsUpgrades[2]!.auth).toBe('Bearer tok_refreshed_2');
    } finally {
      tunnel.disconnectRelay();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('QA-R1-03 P2 polish: CloudHttpClient parses top-level maxBytes/error code on 413 and CloudE2eeSyncEngine preserves 413 oversized diagnostic on lastError', async () => {
    const dir = await makeTempDir('fugue-r103-p2-');
    const stateStore = new CloudStateStore(
      path.join(dir, 'cloud-state.json'),
      'https://cloud.example.test',
      () => 2_000
    );
    const vault = new LocalProviderVault({ dataDir: dir });
    await vault.setCloudSession(makeFakeSession());
    const store = new OrchestratorStore(path.join(dir, 'sync-413.db'));
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    await orchestrator.ensureGeneralWorkspace(dir);

    const agent = await orchestrator.createAgent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      displayName: 'Oversized Sync Chat',
      engineType: 'native',
      modelId: 'test-model',
      isolationMode: 'shared_tree'
    });
    orchestrator.store.replaceAgentMessages({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      messages: [
        {
          id: 'msg_giant_1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: 'G'.repeat(900_000) }],
          createdAt: 2_001
        }
      ]
    });

    let oversizedPushHits = 0;
    const httpClient = new CloudHttpClient({
      providerVault: vault,
      stateStore,
      nowFn: () => 2_000,
      fetchImpl: async (urlRaw, init) => {
        const url = new URL(String(urlRaw));
        if (url.pathname === '/v1/test-top-level-413') {
          const payload = JSON.stringify({
            error: 'payload_too_large',
            message: 'Request body exceeds maximum size.',
            maxBytes: 1_048_576
          });
          return {
            ok: false,
            status: 413,
            json: async () => JSON.parse(payload),
            text: async () => payload
          };
        }
        if (url.pathname === '/v1/time') {
          return { ok: true, status: 200, json: async () => ({ serverTimeMs: 2_000 }), text: async () => '{}' };
        }
        if (url.pathname === '/v1/delta/pull') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ items: [], events: [], latestSeq: 0, hasMore: false }),
            text: async () => '{}'
          };
        }
        if (url.pathname === '/v1/delta/push') {
          const rawBody = String(init?.body ?? '{}');
          if (Buffer.byteLength(rawBody, 'utf8') > 200_000) {
            oversizedPushHits += 1;
            const payload = JSON.stringify({
              error: 'payload_too_large',
              message: 'Delta payload exceeds limit',
              maxBytes: 200_000
            });
            return {
              ok: false,
              status: 413,
              json: async () => JSON.parse(payload),
              text: async () => payload
            };
          }
          const parsed = JSON.parse(rawBody) as CloudDeltaPushRequest;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              serverTimeMs: 2_000,
              latestSeq: 1,
              itemAcks: (parsed.items ?? []).map((item) => ({
                itemKind: item.itemKind,
                itemKey: item.itemKey,
                applied: true,
                seq: 1,
                winnerTsMs: item.calibratedTsMs,
                winnerDeviceId: item.deviceId
              })),
              eventAcks: (parsed.events ?? []).map((ev) => ({
                eventId: ev.eventId,
                accepted: true,
                deduplicated: false,
                seq: 1
              }))
            }),
            text: async () => '{}'
          };
        }
        return { ok: false, status: 404, json: async () => ({}), text: async () => 'Not Found' };
      }
    });

    // 1) Top-level maxBytes & string error code parsed directly on CloudHttpStatusError
    let caughtErr: unknown;
    try {
      await httpClient.requestJson({ path: '/v1/test-top-level-413', method: 'POST', body: {} });
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeInstanceOf(CloudHttpStatusError);
    expect((caughtErr as CloudHttpStatusError).status).toBe(413);
    expect((caughtErr as CloudHttpStatusError).code).toBe('payload_too_large');
    expect((caughtErr as CloudHttpStatusError).maxBytes).toBe(1_048_576);

    // 2) CloudE2eeSyncEngine preserves single-item 413 diagnostic on lastError after syncNow() completes
    let capturedLastError: string | undefined;
    const engine = new CloudE2eeSyncEngine({
      orchestrator,
      providerVault: vault,
      stateStore,
      httpClient,
      isClosed: () => false,
      setLastError: (err) => {
        capturedLastError = err;
      },
      ensureRelayConnected: async () => {},
      buildStatusSnapshot: async () => ({
        loggedIn: true,
        serverUrl: 'https://cloud.example.test',
        deviceId: stateStore.getDeviceId(),
        deviceName: stateStore.getDeviceName(),
        hostRelayEnabled: false,
        relayConnected: false,
        e2eeUnlocked: true,
        availableOAuthProviders: ['email'],
        devices: [],
        pendingOutboxCount: 0,
        ...(capturedLastError ? { error: capturedLastError } : {})
      })
    });

    try {
      const unlockRes = await engine.unlockSync({ passphrase: 'pass-413-diag' });
      expect(capturedLastError).toBeDefined();
      expect(capturedLastError).toContain('PAYLOAD_TOO_LARGE');
      expect(capturedLastError).toContain('msg_giant_1');
      expect(capturedLastError).toContain('server maxBytes=200000');
      expect(unlockRes.status.error).toContain('PAYLOAD_TOO_LARGE');

      // P2-1: Unchanged 413-isolated oversized entry MUST NOT be re-encrypted/re-uploaded on next syncNow()!
      const hitsAfterUnlock = oversizedPushHits;
      expect(hitsAfterUnlock).toBeGreaterThan(0);
      await engine.syncNow();
      expect(oversizedPushHits).toBe(hitsAfterUnlock);
    } finally {
      store.close();
    }
  });

  it('Blind-Audit P2-4 & P2-6: fallback reload during active run excludes prePersistedUserMessageId on rollback, and verifyRealManagedBinaryNotStub cancels immediately on AbortSignal', async () => {
    // 1) P2-6: verifyRealManagedBinaryNotStub honors AbortSignal immediately without waiting 12s
    const verifyCtrl = new AbortController();
    const killedPids: Array<number | undefined> = [];
    const startedAt = Date.now();
    const verifyP = verifyRealManagedBinaryNotStub({
      stagedBin: '/usr/bin/fake-agent',
      pkgName: 'fake-agent',
      execPath: process.execPath,
      env: {},
      platform: 'linux',
      signal: verifyCtrl.signal,
      killGroup: (pid) => {
        killedPids.push(pid);
      },
      spawnImpl: () => {
        const child = new EventEmitter() as unknown as ChildProcess;
        (child as unknown as { stdout: PassThrough }).stdout = new PassThrough();
        (child as unknown as { stderr: PassThrough }).stderr = new PassThrough();
        (child as unknown as { pid: number }).pid = 77_889;
        return child;
      }
    });
    setTimeout(() => verifyCtrl.abort(), 20);
    await expect(verifyP).rejects.toThrow(/cancelled/i);
    expect(killedPids).toContain(77_889);
    expect(Date.now() - startedAt).toBeLessThan(2_000);

    // 2) P2-4: Fallback reloadAgentMessagesFromStore() during active run excludes unconfirmed prePersistedUserMessageId
    const dir = await makeTempDir('fugue-p204-rollback-');
    const store = new OrchestratorStore(path.join(dir, 'state.db'));
    const orchestrator = new LocalWorkspaceOrchestrator({ store });
    await orchestrator.ensureGeneralWorkspace(dir);
    const agent = await orchestrator.createAgent({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      displayName: 'Rollback Isolation Chat',
      engineType: 'native',
      modelId: 'test-fail-model',
      isolationMode: 'shared_tree'
    });

    let releaseInit!: () => void;
    const initGate = new Promise<void>((res) => {
      releaseInit = res;
    });
    const host = new AgentSessionHost({
      orchestrator,
      provider: async () => {
        await initGate;
        throw new Error('Synthetic provider auth init failure');
      },
      anchors: {
        loadGoalAnchor: async () => undefined,
        saveGoalAnchor: async () => {},
        loadStateCard: async () => undefined,
        saveStateCard: async () => {}
      },
      trace: { appendEvent: async () => {}, appendRawRecord: async () => {} }
    });
    host.registerModelProfile({
      id: 'test-fail-model',
      displayName: 'Fail Model',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 16_000,
      effectiveContextLimit: 12_000,
      maxOutputTokens: 1_024,
      capabilities: { tools: false, thinking: false, vision: false, promptCaching: false }
    });

    const run = await host.sendPrompt({
      projectId: GENERAL_WORKSPACE_PROJECT_ID,
      agentId: agent.agentId,
      prompt: 'Prompt that fails during init',
      clientMessageId: 'msg_pre_persisted_fail'
    });
    // Trigger fallback store reload AND concurrent remote message arrival while activeRun is in pre-init
    host.reloadAgentMessagesFromStore(agent.agentId);
    const concurrentRemoteMsg: CanonicalMessage = {
      id: 'msg_remote_concurrent_preflight',
      role: 'user',
      turnIndex: 1,
      blocks: [{ type: 'text', text: 'Remote message arrived during preflight' }],
      createdAt: Date.now()
    };
    host.reloadAgentMessagesFromStore(agent.agentId, [concurrentRemoteMsg]);
    releaseInit();
    await host.waitForRun(run.runId).catch(() => undefined);

    // Pre-persisted failed user message MUST be rolled back, while concurrent remote message MUST survive (P1-4)!
    const messagesAfterRollback = host.getAgentMessages(agent.agentId);
    expect(messagesAfterRollback.some((m) => m.id === 'msg_pre_persisted_fail')).toBe(false);
    expect(messagesAfterRollback.some((m) => m.id === 'msg_remote_concurrent_preflight')).toBe(true);
    const dbMessagesAfterRollback = orchestrator.store.listAgentMessages(agent.agentId);
    expect(dbMessagesAfterRollback.some((m) => m.id === 'msg_pre_persisted_fail')).toBe(false);
    expect(dbMessagesAfterRollback.some((m) => m.id === 'msg_remote_concurrent_preflight')).toBe(true);
    store.close();
  });

  it('Blind-Audit P2-2 & P2-4: runtime bootstrap immediately evicts aborted last-waiter entry and parsePaxPath steps by UTF-8 bytes', async () => {
    // 1) P2-4: PAX extended header with multi-byte UTF-8 comment record BEFORE path= record
    const makePaxRecord = (key: string, val: string): Buffer => {
      const body = ` ${key}=${val}\n`;
      const bodyBytes = Buffer.byteLength(body, 'utf8');
      let total = bodyBytes + String(bodyBytes).length;
      while (Buffer.byteLength(`${total}${body}`, 'utf8') !== total) {
        total = Buffer.byteLength(`${total}${body}`, 'utf8');
      }
      return Buffer.from(`${total}${body}`, 'utf8');
    };
    const paxPayload = Buffer.concat([
      makePaxRecord('comment', '中文多字节注释🚀'),
      makePaxRecord('path', 'package/bin/目标-cli.js')
    ]);
    const writeHeader = (name: string, typeflag: string, size: number): Buffer => {
      const h = Buffer.alloc(512, 0);
      h.write(name, 0, Math.min(name.length, 100), 'utf8');
      h.write('0000644\0', 100, 8, 'ascii');
      h.write('0000000\0', 108, 8, 'ascii');
      h.write('0000000\0', 116, 8, 'ascii');
      h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
      h.write('00000000000\0', 136, 12, 'ascii');
      h.fill(0x20, 148, 156);
      h.write(typeflag, 156, 1, 'ascii');
      h.write('ustar\0', 257, 6, 'ascii');
      h.write('00', 263, 2, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += h[i]!;
      h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
      return h;
    };
    const pad512 = (b: Buffer): Buffer => {
      const rem = b.length % 512;
      return rem === 0 ? b : Buffer.concat([b, Buffer.alloc(512 - rem, 0)]);
    };
    const fileBuf = Buffer.from('console.log("ok");\n', 'utf8');
    const paxTarGz = gzipSync(
      Buffer.concat([
        writeHeader('PaxHeader/entry', 'x', paxPayload.length),
        pad512(paxPayload),
        writeHeader('fallback-short-name.js', '0', fileBuf.length),
        pad512(fileBuf),
        Buffer.alloc(1024, 0)
      ])
    );
    const paxDir = await makeTempDir('fugue-pax-utf8-');
    await extractTarGzSafeAsync(paxTarGz, paxDir);
    expect(fsSync.existsSync(path.join(paxDir, 'package', 'bin', '目标-cli.js'))).toBe(true);

    // 2) P2-2: Aborting last waiter immediately removes inFlight entry so subsequent caller starts fresh
    const bootDir = await makeTempDir('fugue-boot-abort-evict-');
    const npmTgz = createUstarTarGz([
      { name: 'package/bin/npm-cli.js', content: 'console.log("npm");\n', mode: 0o755 },
      { name: 'package/package.json', content: JSON.stringify({ name: 'npm', version: '10.9.9' }) }
    ]);
    const sha512 = createHash('sha512').update(npmTgz).digest('base64');
    let metaFetches = 0;
    let firstFetchStarted!: () => void;
    const firstFetchStartedP = new Promise<void>((res) => {
      firstFetchStarted = res;
    });
    const fetchImpl = (async (urlRaw: string | URL, init?: RequestInit) => {
      const u = String(urlRaw);
      if (u.includes('/npm/latest')) {
        metaFetches += 1;
        if (metaFetches === 1) {
          firstFetchStarted();
          await new Promise<void>((_res, rej) => {
            init?.signal?.addEventListener('abort', () => {
              setTimeout(() => rej(new Error('Aborted')), 40);
            });
          });
        }
        return new Response(
          JSON.stringify({
            version: '10.9.9',
            dist: { tarball: 'https://registry.example.test/npm.tgz', integrity: `sha512-${sha512}` }
          }),
          { status: 200 }
        );
      }
      return new Response(new Uint8Array(npmTgz), { status: 200 });
    }) as typeof fetch;

    const c1 = new AbortController();
    const p1 = ensureNpmRuntime({
      dataDir: bootDir,
      mirror: 'official',
      forceManagedRuntime: true,
      fetchImpl,
      resolveRegistryUrl: () => 'https://registry.example.test',
      signal: c1.signal
    });
    await firstFetchStartedP;
    c1.abort();
    await expect(p1).rejects.toThrow(/cancelled/i);

    // Immediately launch second caller BEFORE first promise's delayed abort cleanup settles!
    const runtime2 = await ensureNpmRuntime({
      dataDir: bootDir,
      mirror: 'official',
      forceManagedRuntime: true,
      fetchImpl,
      resolveRegistryUrl: () => 'https://registry.example.test'
    });
    expect(metaFetches).toBe(2);
    expect(runtime2.kind).toBe('managed');
    expect(fsSync.existsSync(runtime2.prefixArgs[0]!)).toBe(true);

    // 3) Final P2-4: tar-extract skips benign root directory './' (typeFlag='5') while still rejecting '/'
    const okRootTarGz = gzipSync(
      Buffer.concat([
        writeHeader('./', '5', 0),
        writeHeader('package/hello.txt', '0', fileBuf.length),
        pad512(fileBuf),
        Buffer.alloc(1024, 0)
      ])
    );
    const rootOkDir = await makeTempDir('fugue-tar-root-ok-');
    await extractTarGzSafeAsync(okRootTarGz, rootOkDir);
    expect(fsSync.existsSync(path.join(rootOkDir, 'package', 'hello.txt'))).toBe(true);

    const absRootTarGz = gzipSync(
      Buffer.concat([writeHeader('/', '5', 0), Buffer.alloc(1024, 0)])
    );
    const rootBadDir = await makeTempDir('fugue-tar-root-bad-');
    await expect(extractTarGzSafeAsync(absRootTarGz, rootBadDir)).rejects.toThrow(
      /unsafe tar entry path/i
    );

    // 4) Final P2-3: cancelling installAgent during setRegistryMirror emits terminal phase='cancelled'
    const cancelDir = await makeTempDir('fugue-acp-pre-npm-cancel-');
    const cancelSettings = new RuntimeSettingsStore({ dataDir: cancelDir });
    let releasePreMirror!: () => void;
    let notifyPreMirror!: () => void;
    const preMirrorReached = new Promise<void>((res) => {
      notifyPreMirror = res;
    });
    const origUpdate = cancelSettings.updateGeneralPreferences.bind(cancelSettings);
    cancelSettings.updateGeneralPreferences = async (patch) => {
      await new Promise<void>((res) => {
        releasePreMirror = res;
        notifyPreMirror();
      });
      return origUpdate(patch);
    };
    const cancelSvc = new ManagedAcpLifecycleService({
      dataDir: cancelDir,
      runtimeSettings: cancelSettings
    });
    const progressPhases: string[] = [];
    const installP = cancelSvc.installAgent(
      { id: 'codex', registryMirror: 'npmmirror' },
      {
        getDescriptor: async (id) =>
          ({
            id,
            engineType: 'acp:codex',
            presetId: 'codex',
            displayName: 'Codex',
            enabled: false,
            available: false,
            command: 'codex',
            args: [],
            capabilities: ACP_BRIDGE_CAPABILITIES
          }) as AcpAgentDescriptor,
        listDescriptors: async () => [],
        unregisterBridge: async () => {},
        evictRunning: async () => {},
        onInstallCompleteEnable: async () => {
          throw new Error('should not enable');
        },
        onUpdateCompleteRefresh: async () => {
          throw new Error('should not refresh');
        },
        onCapabilitiesChanged: () => {},
        onProgress: (p) => progressPhases.push(p.phase)
      }
    );
    await preMirrorReached;
    expect(cancelSvc.cancelAgentTask('codex').cancelled).toBe(true);
    releasePreMirror();
    await expect(installP).rejects.toThrow(/cancelled/i);
    expect(progressPhases).toContain('cancelled');

    // 5) Final P1-3: aborting during stalled tarball arrayBuffer() body read rejects immediately and releases .bootstrap.lock!
    const bodyAbortDir = await makeTempDir('fugue-boot-body-abort-');
    let bodyReadStarted!: () => void;
    let bodyCancelled = false;
    const bodyReadStartedP = new Promise<void>((res) => {
      bodyReadStarted = res;
    });
    const stalledBodyFetch = (async (urlRaw: string | URL) => {
      const u = String(urlRaw);
      if (u.includes('/npm/latest')) {
        return new Response(
          JSON.stringify({
            version: '10.9.9',
            dist: { tarball: 'https://registry.example.test/stalled.tgz' }
          }),
          { status: 200 }
        );
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        body: {
          cancel: async () => {
            bodyCancelled = true;
          }
        },
        arrayBuffer: () =>
          new Promise<ArrayBuffer>(() => {
            bodyReadStarted();
          })
      } as unknown as Response;
    }) as typeof fetch;

    const bodyAbortCtrl = new AbortController();
    const startMs = Date.now();
    const stalledP = ensureNpmRuntime({
      dataDir: bodyAbortDir,
      mirror: 'official',
      forceManagedRuntime: true,
      fetchImpl: stalledBodyFetch,
      resolveRegistryUrl: () => 'https://registry.example.test',
      signal: bodyAbortCtrl.signal
    });
    await bodyReadStartedP;
    bodyAbortCtrl.abort();
    await expect(stalledP).rejects.toThrow(/cancelled/i);
    expect(bodyCancelled).toBe(true);
    const lockPath = path.join(bodyAbortDir, 'managed-runtime', '.bootstrap.lock');
    for (let i = 0; i < 50 && fsSync.existsSync(lockPath); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(Date.now() - startMs).toBeLessThan(2_000);
    expect(fsSync.existsSync(lockPath)).toBe(false);
  });

  it('Final Gate P1-1: aborting after irreversible rm(managedDir) still finishes clearFugueState, official config purge, done progress & capabilities refresh', async () => {
    const dataDir = await makeTempDir('fugue-uninstall-post-rm-');
    const homeDir = await makeTempDir('fugue-uninstall-home-');
    const managedDir = path.join(dataDir, 'managed-agents', 'opencode');
    const officialCfgDir = path.join(homeDir, '.opencode');
    fsSync.mkdirSync(managedDir, { recursive: true });
    fsSync.mkdirSync(officialCfgDir, { recursive: true });
    fsSync.writeFileSync(
      path.join(managedDir, MANAGED_RECEIPT_FILENAME),
      JSON.stringify({
        schemaVersion: 1,
        id: 'opencode',
        primaryPackage: 'opencode-ai',
        packages: ['opencode-ai'],
        version: '1.0.0',
        binName: 'opencode',
        installedAt: Date.now(),
        updatedAt: Date.now(),
        registryMirror: 'official'
      }),
      'utf8'
    );
    fsSync.writeFileSync(path.join(officialCfgDir, 'auth.json'), '{"token":"secret"}', 'utf8');

    const settings = new RuntimeSettingsStore({ dataDir });
    const svc = new ManagedAcpLifecycleService({
      dataDir,
      runtimeSettings: settings,
      homeDir,
      platform: 'linux',
      env: { PATH: '' }
    });
    const phases: string[] = [];
    let unregistered = false;
    let deletedHandles = false;
    let capabilitiesChanged = 0;

    const result = await svc.uninstallAgent(
      { id: 'opencode', purgeOfficialConfig: true },
      {
        getDescriptor: async (id) =>
          ({
            id,
            engineType: 'acp:opencode',
            presetId: 'opencode',
            displayName: 'OpenCode',
            enabled: false,
            available: false,
            command: 'opencode',
            args: [],
            capabilities: ACP_BRIDGE_CAPABILITIES
          }) as AcpAgentDescriptor,
        listDescriptors: async () => [],
        evictRunning: async () => {},
        unregisterBridge: async () => {
          // Simulate user clicking Cancel RIGHT AFTER irreversible rm(managedDir) has already completed!
          expect(fsSync.existsSync(managedDir)).toBe(false);
          svc.cancelAgentTask('opencode');
          unregistered = true;
        },
        deleteEngineHandles: () => {
          deletedHandles = true;
        },
        onInstallCompleteEnable: async () => {
          throw new Error('unused');
        },
        onUpdateCompleteRefresh: async () => {
          throw new Error('unused');
        },
        onCapabilitiesChanged: () => {
          capabilitiesChanged += 1;
        },
        onProgress: (p) => phases.push(p.phase)
      }
    );

    expect(result.ok).toBe(true);
    expect(unregistered).toBe(true);
    expect(deletedHandles).toBe(true);
    expect(fsSync.existsSync(managedDir)).toBe(false);
    expect(fsSync.existsSync(officialCfgDir)).toBe(false);
    expect(phases).toContain('done');
    expect(phases).not.toContain('cancelled');
    expect(capabilitiesChanged).toBe(1);
  });

  it('Final Gate P1-1b: ensureRelayConnected() during in-flight auth probe keeps shouldMaintainRelay() === true and ignores stale epoch probe', async () => {
    const dir = await makeTempDir('fugue-relay-probe-epoch-');
    const nowMs = 1_700_000_000_000;
    const serverUrl = 'https://cloud.example.test';
    const vault = new LocalProviderVault({ dataDir: dir });
    await vault.setCloudSession(
      makeFakeSession({
        accessToken: 'tok_epoch_test',
        refreshToken: 'ref_epoch_test',
        expiresAt: nowMs + 3_600_000,
        serverUrl
      })
    );
    const stateStore = new CloudStateStore(path.join(dir, 'cloud-state.json'), serverUrl, () => nowMs);
    await stateStore.persistMetadata((draft) => {
      draft.hostRelayEnabled = true;
    });
    let probeStarted!: () => void;
    const probeStartedP = new Promise<void>((res) => {
      probeStarted = res;
    });
    let resolveProbe!: (res: Response) => void;
    const httpClient = new CloudHttpClient({
      providerVault: vault,
      stateStore,
      nowFn: () => nowMs,
      fetchImpl: async () => {
        probeStarted();
        return new Promise<Response>((res) => {
          resolveProbe = res;
        });
      }
    });

    let wsAttempt = 0;
    let lastError: string | undefined;
    const tunnel = new CloudRelayTunnel({
      stateStore,
      httpClient,
      webSocketFactory: () => {
        wsAttempt += 1;
        const attempt = wsAttempt;
        let state = 0;
        const sock: RelayWebSocketLike = {
          get readyState() {
            return state;
          },
          send: () => {},
          close: () => {
            state = 3;
          }
        };
        setImmediate(() => {
          if (attempt === 1) {
            state = 3;
            sock.onerror?.({ message: 'opaque 401 failure' });
            sock.onclose?.({ code: 1006, reason: '' });
          } else {
            state = 1;
            sock.onopen?.({});
          }
        });
        return sock;
      },
      nowFn: () => 1_700_000_000_000,
      isClosed: () => false,
      getUnlockedE2ee: () => undefined,
      setLastError: (err) => {
        lastError = err;
      },
      buildSelfDeviceSummary: async () => ({
        deviceId: stateStore.getDeviceId(),
        name: 'Epoch Test Host',
        platform: 'linux',
        isHostNode: true,
        online: true,
        lastSeenAt: 1_700_000_000_000,
        activeRunCount: 0,
        engines: []
      }),
      setRemoteDevices: () => {},
      handleSyncDeltaFrame: () => {},
      getDispatchLocalRpc: () => undefined,
      reconnectBaseDelayMs: 1_000
    });

    try {
      // Epoch 1 handshake fails opaquely -> triggers in-flight /v1/auth/me probe
      await expect(tunnel.ensureRelayConnected()).rejects.toThrow();
      await probeStartedP;
      expect(tunnel.shouldMaintainRelay()).toBe(false);

      // Direct ensureRelayConnected() advances relayConnectEpoch -> MUST clear/ignore epoch-1 probe!
      const secondConnectP = tunnel.ensureRelayConnected();
      expect(tunnel.shouldMaintainRelay()).toBe(true);
      await secondConnectP;
      expect(tunnel.isConnected()).toBe(true);
      expect(tunnel.shouldMaintainRelay()).toBe(true);

      // Late completion of stale epoch-1 probe returning 401 MUST NOT poison epoch 2!
      resolveProbe(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }));
      await new Promise((r) => setTimeout(r, 25));
      expect(tunnel.isConnected()).toBe(true);
      expect(tunnel.shouldMaintainRelay()).toBe(true);
      expect(lastError).toBeUndefined();
    } finally {
      tunnel.disconnectRelay();
    }
  });

  it('Final Gate P1-1c: cancelling Agent A during concurrent A/B single-flight runtime bootstrap stops all further bootstrapping_runtime logs to A while delivering them to B', async () => {
    const dir = await makeTempDir('fugue-ab-bootstrap-');
    const tgzBuf = createUstarTarGz([
      { name: 'package/bin/npm-cli.js', content: 'console.log("ok");\n', mode: 0o755 }
    ]);
    const integrity = `sha512-${createHash('sha512').update(tgzBuf).digest('base64')}`;

    let tarballFetchStarted!: () => void;
    const tarballFetchStartedP = new Promise<void>((res) => {
      tarballFetchStarted = res;
    });
    let releaseTarball!: () => void;
    const releaseTarballP = new Promise<void>((res) => {
      releaseTarball = res;
    });

    const sharedFetch = (async (urlRaw: string | URL) => {
      const u = String(urlRaw);
      if (u.includes('/npm/latest')) {
        return new Response(
          JSON.stringify({
            version: '10.9.9',
            dist: { tarball: 'https://registry.example.test/npm-10.9.9.tgz', integrity }
          }),
          { status: 200 }
        );
      }
      tarballFetchStarted();
      await releaseTarballP;
      return new Response(new Uint8Array(tgzBuf), { status: 200 });
    }) as typeof fetch;

    const settings = new RuntimeSettingsStore({ dataDir: dir });
    const svc = new ManagedAcpLifecycleService({
      dataDir: dir,
      runtimeSettings: settings,
      forceManagedRuntime: true,
      fetchImpl: sharedFetch,
      resolveRegistryUrl: () => 'https://registry.example.test',
      spawnImpl: () => {
        const child = new EventEmitter() as unknown as ChildProcess;
        (child as unknown as { stdout: PassThrough }).stdout = new PassThrough();
        (child as unknown as { stderr: PassThrough }).stderr = new PassThrough();
        (child as unknown as { pid: number }).pid = 54321;
        setImmediate(() => child.emit('close', 1, null));
        return child;
      }
    });

    const progressA: Array<{ phase: string; message: string }> = [];
    const progressB: Array<{ phase: string; message: string }> = [];
    const makeCallbacks = (bucket: Array<{ phase: string; message: string }>) => ({
      getDescriptor: async (id: string) =>
        ({
          id,
          engineType: id === 'codex' ? 'acp:codex' : 'acp:opencode',
          presetId: id,
          displayName: id,
          enabled: false,
          available: false,
          command: id,
          args: [],
          capabilities: ACP_BRIDGE_CAPABILITIES
        }) as AcpAgentDescriptor,
      listDescriptors: async () => [],
      evictRunning: async () => {},
      unregisterBridge: async () => {},
      onInstallCompleteEnable: async (id: string) =>
        ({
          id,
          engineType: 'acp:opencode',
          presetId: id,
          displayName: id,
          enabled: false,
          available: false,
          command: id,
          args: [],
          capabilities: ACP_BRIDGE_CAPABILITIES
        }) as AcpAgentDescriptor,
      onUpdateCompleteRefresh: async () => {
        throw new Error('unused');
      },
      onCapabilitiesChanged: () => {},
      onProgress: (p: { phase: string; message?: string }) => {
        bucket.push({ phase: p.phase, message: p.message ?? '' });
      }
    });

    const installA = svc.installAgent({ id: 'codex' }, makeCallbacks(progressA));
    await tarballFetchStartedP;
    const installB = svc.installAgent({ id: 'opencode' }, makeCallbacks(progressB));
    await new Promise((r) => setTimeout(r, 15));

    // Cancel Agent A while shared single-flight bootstrap is still running for Agent B
    expect(svc.cancelAgentTask('codex').cancelled).toBe(true);
    await expect(installA).rejects.toThrow(/cancelled/i);
    const snapshotAfterCancelA = [...progressA];
    expect(snapshotAfterCancelA.at(-1)?.phase).toBe('cancelled');

    // Now finish bootstrap so emitLog fires 'Portable package manager ready (npm 10.9.9).'
    releaseTarball();
    await expect(installB).rejects.toThrow();

    // Agent A MUST receive ZERO post-cancel events; Agent B MUST receive the bootstrap ready log!
    expect(progressA).toEqual(snapshotAfterCancelA);
    expect(
      progressB.some(
        (p) =>
          p.phase === 'bootstrapping_runtime' &&
          p.message.includes('Portable package manager ready')
      )
    ).toBe(true);
  });

  it('Final Gate P1-2c: CloudRelayTunnel schedules automatic reconnect after 10s handshake connectTimeout', async () => {
    const dir = await makeTempDir('fugue-relay-connect-timeout-');
    const nowMs = 1_700_000_000_000;
    const serverUrl = 'https://cloud.example.test';
    const vault = new LocalProviderVault({ dataDir: dir });
    await vault.setCloudSession(
      makeFakeSession({
        accessToken: 'tok_timeout_test',
        refreshToken: 'ref_timeout_test',
        expiresAt: nowMs + 3_600_000,
        serverUrl
      })
    );
    const stateStore = new CloudStateStore(path.join(dir, 'cloud-state.json'), serverUrl, () => nowMs);
    await stateStore.persistMetadata((draft) => {
      draft.hostRelayEnabled = true;
    });
    const httpClient = new CloudHttpClient({
      providerVault: vault,
      stateStore,
      nowFn: () => nowMs,
      fetchImpl: async () => new Response('{}', { status: 200 })
    });

    vi.useFakeTimers();
    let wsAttempt = 0;
    const tunnel = new CloudRelayTunnel({
      stateStore,
      httpClient,
      webSocketFactory: () => {
        wsAttempt += 1;
        const attempt = wsAttempt;
        let state = 0;
        const sock: RelayWebSocketLike = {
          get readyState() {
            return state;
          },
          send: () => {},
          close: () => {
            state = 3;
          }
        };
        if (attempt >= 2) {
          setTimeout(() => {
            state = 1;
            sock.onopen?.({});
          }, 10);
        }
        return sock;
      },
      nowFn: () => nowMs,
      isClosed: () => false,
      getUnlockedE2ee: () => undefined,
      setLastError: () => {},
      buildSelfDeviceSummary: async () => ({
        deviceId: stateStore.getDeviceId(),
        name: 'Timeout Reconnect Host',
        platform: 'linux',
        isHostNode: true,
        online: true,
        lastSeenAt: nowMs,
        activeRunCount: 0,
        engines: []
      }),
      setRemoteDevices: () => {},
      handleSyncDeltaFrame: () => {},
      getDispatchLocalRpc: () => undefined,
      reconnectBaseDelayMs: 50
    });

    try {
      let firstError: unknown;
      const firstP = tunnel.ensureRelayConnected().catch((err) => {
        firstError = err;
      });
      await vi.advanceTimersByTimeAsync(10_050);
      await firstP;
      expect(firstError).toBeInstanceOf(Error);
      expect((firstError as Error).message).toMatch(/Timed out connecting/i);
      expect(wsAttempt).toBe(1);

      // Advance past reconnect backoff + second socket open -> MUST auto-reconnect cleanly!
      await vi.advanceTimersByTimeAsync(2_000);
      expect(wsAttempt).toBe(2);
      expect(tunnel.isConnected()).toBe(true);
    } finally {
      tunnel.disconnectRelay();
      vi.useRealTimers();
    }
  });

  it('Final Gate Installer P1-1: aborting before spawn skips spawnImpl, and sync abort during spawn safely traps async child error', async () => {
    const dir = await makeTempDir('fugue-installer-abort-guard-');
    const manifestEntry = BUILTIN_ACP_MANIFEST.entries.find((e) => e.id === 'codex')!;

    // 1) Abort right before mkdir(npmCacheDir) -> throwIfAborted() MUST prevent spawnImpl from ever being called!
    const preSpawnCtrl = new AbortController();
    let spawnCalledPreAbort = 0;
    await expect(
      runManagedNpmInstall({
        id: 'codex',
        operation: 'install',
        mirror: 'official',
        dataDir: dir,
        manifestEntry,
        beforeSwap: async () => {},
        onProgress: () => {},
        signal: preSpawnCtrl.signal,
        resolveRegistryUrl: () => {
          preSpawnCtrl.abort();
          return 'https://registry.example.test';
        },
        spawnImpl: () => {
          spawnCalledPreAbort += 1;
          throw new Error('spawnImpl must not be called after abort');
        }
      })
    ).rejects.toThrow(/cancelled/i);
    expect(spawnCalledPreAbort).toBe(0);

    // 2) Abort synchronously inside spawnImpl + async child 'error' -> listener already mounted so zero uncaught crash!
    const midSpawnCtrl = new AbortController();
    await expect(
      runManagedNpmInstall({
        id: 'codex',
        operation: 'install',
        mirror: 'official',
        dataDir: dir,
        manifestEntry,
        beforeSwap: async () => {},
        onProgress: () => {},
        signal: midSpawnCtrl.signal,
        resolveRegistryUrl: () => 'https://registry.example.test',
        spawnImpl: () => {
          const child = new EventEmitter() as unknown as ChildProcess;
          (child as unknown as { stdout: PassThrough }).stdout = new PassThrough();
          (child as unknown as { stderr: PassThrough }).stderr = new PassThrough();
          (child as unknown as { pid: number }).pid = 65432;
          midSpawnCtrl.abort();
          setImmediate(() => child.emit('error', new Error('spawn ENOENT')));
          return child;
        },
        killProcessGroupImpl: () => {}
      })
    ).rejects.toThrow(/cancelled/i);
  });
});
