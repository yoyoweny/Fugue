import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { NetworkInterfaceInfo } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CanonicalMessage,
  JsonRpcResponse,
  SessionAbortRpcParams,
  SessionApproveToolRpcParams,
  SessionSendRpcParams
} from '@fugue/protocol';
import {
  CloudConnector,
  DEFAULT_CLOUD_SERVER_URL,
  E2EE_KEY_BYTES,
  E2EE_PBKDF2_ITERATIONS,
  LEGACY_PLACEHOLDER_CLOUD_SERVER_URL,
  REMOTE_SYNC_EVENT_RUN_PREFIX,
  compareLwwTimestamps,
  decryptE2eeEnvelope,
  deriveE2eeKey,
  detectPrimaryLanIpv4,
  encryptE2eeEnvelope,
  isPrivateLanIpv4,
  resolveDefaultCloudServerUrl,
  stripCanonicalMessagesForSync
} from './cloud-connector.js';
import {
  DEFAULT_ALLOWED_ORIGINS,
  LocalDaemonGateway,
  RpcInvalidParamsError,
  type GatewaySessionController
} from './gateway.js';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import { LocalProviderVault } from './provider-vault.js';
import { isBlockedSensitiveKbPath, registerKnowledgeBaseRpcMethods } from './rpc/kb-rpc.js';
import {
  inspectAgentWorktreeDeleteSafety,
  registerProjectAndAgentRpcMethods
} from './rpc/project-rpc.js';

const tempDirs: string[] = [];
const gatewaysToStop: LocalDaemonGateway[] = [];
const orchestratorsToClose: LocalWorkspaceOrchestrator[] = [];
const connectorsToClose: CloudConnector[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (connectorsToClose.length > 0) {
    connectorsToClose.pop()?.close();
  }
  while (gatewaysToStop.length > 0) {
    const gw = gatewaysToStop.pop();
    if (gw) {
      await gw.stop().catch(() => undefined);
    }
  }
  while (orchestratorsToClose.length > 0) {
    orchestratorsToClose.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 2B Gateway RPC Wiring & Cloud Modularization', () => {
  it('forwards executionMode plan/build in session.send and rejects invalid executionMode with JSON-RPC -32602', async () => {
    const orch = new LocalWorkspaceOrchestrator();
    orchestratorsToClose.push(orch);

    const capturedSendCalls: SessionSendRpcParams[] = [];
    const mockSessionHost: GatewaySessionController = {
      async sendPrompt(params: SessionSendRpcParams) {
        capturedSendCalls.push(params);
        return {
          projectId: params.projectId,
          agentId: params.agentId,
          runId: params.runId ?? 'run_test_1',
          accepted: true
        };
      },
      async resolveToolApproval(params: SessionApproveToolRpcParams) {
        return {
          ok: true,
          callId: params.callId,
          approved: params.approved
        };
      },
      async abortAgent(_params: SessionAbortRpcParams) {
        return { ok: true, aborted: true };
      }
    };

    const gateway = new LocalDaemonGateway(orch, {
      sessionHost: mockSessionHost,
      sseHeartbeatMs: 0
    });
    gatewaysToStop.push(gateway);
    const started = await gateway.start();

    const postRpc = async (id: number, method: string, params: Record<string, unknown>) => {
      const res = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${started.token}`,
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
      });
      expect(res.status).toBe(200);
      return (await res.json()) as JsonRpcResponse<unknown>;
    };

    // 1. Valid executionMode: 'plan'
    const planResp = await postRpc(1, 'session.send', {
      projectId: 'proj_1',
      agentId: 'agent_1',
      prompt: 'Draft an architecture plan',
      executionMode: 'plan'
    });
    expect('result' in planResp).toBe(true);
    expect(capturedSendCalls[0]?.executionMode).toBe('plan');

    // 2. Valid executionMode: 'build'
    const buildResp = await postRpc(2, 'session.send', {
      projectId: 'proj_1',
      agentId: 'agent_1',
      prompt: 'Apply the planned edits',
      executionMode: 'build'
    });
    expect('result' in buildResp).toBe(true);
    expect(capturedSendCalls[1]?.executionMode).toBe('build');

    // 3. Invalid executionMode string -> JSON-RPC -32602 (Invalid params)
    const invalidResp = await postRpc(3, 'session.send', {
      projectId: 'proj_1',
      agentId: 'agent_1',
      prompt: 'Should fail validation',
      executionMode: 'invalid'
    });
    expect('error' in invalidResp).toBe(true);
    if ('error' in invalidResp) {
      expect(invalidResp.error.code).toBe(-32602);
      expect(invalidResp.error.message).toMatch(/executionMode/);
    }

    // 4. Non-string executionMode -> JSON-RPC -32602
    const numericResp = await postRpc(4, 'session.send', {
      projectId: 'proj_1',
      agentId: 'agent_1',
      prompt: 'Should also fail validation',
      executionMode: 42
    });
    expect('error' in numericResp).toBe(true);
    if ('error' in numericResp) {
      expect(numericResp.error.code).toBe(-32602);
    }

    // Confirm rejected requests never reached sessionHost.sendPrompt
    expect(capturedSendCalls).toHaveLength(2);
    expect(new RpcInvalidParamsError('bad param').name).toBe('RpcInvalidParamsError');
  });

  it('forwards allowDirectoryScope alongside rememberForSession in session.approveTool', async () => {
    const orch = new LocalWorkspaceOrchestrator();
    orchestratorsToClose.push(orch);

    const capturedApprovals: SessionApproveToolRpcParams[] = [];
    const mockSessionHost: GatewaySessionController = {
      async sendPrompt(params: SessionSendRpcParams) {
        return {
          projectId: params.projectId,
          agentId: params.agentId,
          runId: 'run_1',
          accepted: true
        };
      },
      async resolveToolApproval(params: SessionApproveToolRpcParams) {
        capturedApprovals.push(params);
        return {
          ok: true,
          callId: params.callId,
          approved: params.approved
        };
      },
      async abortAgent(_params: SessionAbortRpcParams) {
        return { ok: true, aborted: true };
      }
    };

    const gateway = new LocalDaemonGateway(orch, {
      sessionHost: mockSessionHost,
      sseHeartbeatMs: 0
    });
    gatewaysToStop.push(gateway);
    const started = await gateway.start();

    const postRpc = async (id: number, method: string, params: Record<string, unknown>) => {
      const res = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${started.token}`,
          Origin: 'tauri://localhost'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
      });
      return (await res.json()) as JsonRpcResponse<unknown>;
    };

    const resp = await postRpc(1, 'session.approveTool', {
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      callId: 'call_42',
      approved: true,
      feedback: 'Allow edits under packages/orchestrator',
      rememberForSession: true,
      allowDirectoryScope: 'packages/orchestrator'
    });
    expect('result' in resp).toBe(true);
    expect(capturedApprovals).toHaveLength(1);
    expect(capturedApprovals[0]).toEqual({
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      callId: 'call_42',
      approved: true,
      feedback: 'Allow edits under packages/orchestrator',
      rememberForSession: true,
      allowDirectoryScope: 'packages/orchestrator'
    });

    // Omitting allowDirectoryScope leaves it undefined
    const respWithoutScope = await postRpc(2, 'session.approveTool', {
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      callId: 'call_43',
      approved: false
    });
    expect('result' in respWithoutScope).toBe(true);
    expect(capturedApprovals[1]).toEqual({
      projectId: 'proj_1',
      agentId: 'agent_1',
      runId: 'run_1',
      callId: 'call_43',
      approved: false
    });
  });

  it('resolves cloud server URLs cleanly, upgrades legacy placeholder state, and preserves E2EE / LAN / RPC exports', async () => {
    const prevPrimary = process.env.FUGUE_CLOUD_SERVER_URL;
    const prevAlias = process.env.FUGUE_CLOUD_URL;

    try {
      // Explicit FUGUE_CLOUD_SERVER_URL overrides LEGACY_PLACEHOLDER_CLOUD_SERVER_URL
      process.env.FUGUE_CLOUD_SERVER_URL = 'https://sync.example.test///';
      delete process.env.FUGUE_CLOUD_URL;
      expect(resolveDefaultCloudServerUrl()).toBe('https://sync.example.test');
      expect(resolveDefaultCloudServerUrl()).not.toBe(LEGACY_PLACEHOLDER_CLOUD_SERVER_URL);

      // FUGUE_CLOUD_URL alias also overrides placeholder
      delete process.env.FUGUE_CLOUD_SERVER_URL;
      process.env.FUGUE_CLOUD_URL = 'https://alt-sync.example.test/';
      expect(resolveDefaultCloudServerUrl()).toBe('https://alt-sync.example.test');

      // When unset, falls back deterministically to the guarded placeholder constant
      delete process.env.FUGUE_CLOUD_URL;
      expect(resolveDefaultCloudServerUrl()).toBe(LEGACY_PLACEHOLDER_CLOUD_SERVER_URL);
    } finally {
      if (prevPrimary === undefined) {
        delete process.env.FUGUE_CLOUD_SERVER_URL;
      } else {
        process.env.FUGUE_CLOUD_SERVER_URL = prevPrimary;
      }
      if (prevAlias === undefined) {
        delete process.env.FUGUE_CLOUD_URL;
      } else {
        process.env.FUGUE_CLOUD_URL = prevAlias;
      }
    }

    // Persisted legacy placeholder serverUrl upgrades automatically when defaultServerUrl is configured
    const dataDir = await makeTempDir('fugue-phase2b-cloud-');
    await writeFile(
      join(dataDir, 'cloud-state.json'),
      JSON.stringify({
        version: 2,
        deviceId: 'dev_upgrade_check',
        deviceName: 'Test Workstation',
        serverUrl: LEGACY_PLACEHOLDER_CLOUD_SERVER_URL,
        hostRelayEnabled: false,
        domainRevisions: {},
        syncCursorSeq: 0,
        clockOffsetMs: 0,
        itemVersions: {},
        itemDigests: {},
        syncedConversationIds: [],
        appliedEventIds: []
      }),
      'utf8'
    );

    const orch = new LocalWorkspaceOrchestrator();
    orchestratorsToClose.push(orch);
    const vault = new LocalProviderVault({
      dataDir,
      encryptionKeyHex: randomBytes(32).toString('hex')
    });
    const connector = new CloudConnector({
      dataDir,
      orchestrator: orch,
      providerVault: vault,
      defaultServerUrl: 'https://configured-cloud.example.test/'
    });
    connectorsToClose.push(connector);
    const statusRes = await connector.getStatus();
    expect(statusRes.status.serverUrl).toBe('https://configured-cloud.example.test');
    expect(statusRes.status.deviceId).toBe('dev_upgrade_check');

    // E2EE key derivation, encryption, and decryption roundtrip
    expect(E2EE_PBKDF2_ITERATIONS).toBe(210_000);
    expect(E2EE_KEY_BYTES).toBe(32);
    expect(REMOTE_SYNC_EVENT_RUN_PREFIX).toBe('sync_remote_');
    expect(typeof DEFAULT_CLOUD_SERVER_URL).toBe('string');

    const derived = await deriveE2eeKey('test-sync-passphrase');
    const envelope = encryptE2eeEnvelope({
      payload: { hello: 'fugue', seq: 7 },
      key: derived.key,
      kdfSaltBase64: derived.kdfSaltBase64,
      keyFingerprint: derived.keyFingerprint,
      revision: 1,
      deviceId: 'dev_a'
    });
    const decrypted = await decryptE2eeEnvelope<{ hello: string; seq: number }>({
      envelope,
      passphrase: 'test-sync-passphrase'
    });
    expect(decrypted.payload).toEqual({ hello: 'fugue', seq: 7 });

    // LWW ordering & message stripping
    expect(
      compareLwwTimestamps(
        { calibratedTsMs: 1000, deviceId: 'dev_b' },
        { calibratedTsMs: 1000, deviceId: 'dev_a' }
      )
    ).toBeGreaterThan(0);

    const canonical: CanonicalMessage[] = [
      {
        id: 'm1',
        role: 'user',
        turnIndex: 0,
        blocks: [{ type: 'text', text: 'Explain module split' }],
        createdAt: 100
      },
      {
        id: 'm2',
        role: 'assistant',
        turnIndex: 1,
        blocks: [
          { type: 'thinking', thinking: 'internal reasoning' },
          { type: 'text', text: 'Clean modular architecture.' }
        ],
        createdAt: 200
      }
    ];
    const stripped = stripCanonicalMessagesForSync(canonical);
    expect(stripped).toEqual([
      { messageId: 'm1', role: 'user', text: 'Explain module split', createdAtMs: 100 },
      { messageId: 'm2', role: 'assistant', text: 'Clean modular architecture.', createdAtMs: 200 }
    ]);

    // LAN pairing helpers (strictly using non-restricted RFC-1918 test addresses)
    expect(isPrivateLanIpv4('10.0.1.25')).toBe(true);
    expect(isPrivateLanIpv4('172.16.0.42')).toBe(true);
    expect(isPrivateLanIpv4('8.8.8.8')).toBe(false);

    const mockIfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
      utun0: [
        {
          address: '10.8.0.2',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '10.8.0.2/24'
        }
      ],
      en0: [
        {
          address: '10.0.1.25',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:11:22:33:44:55',
          internal: false,
          cidr: '10.0.1.25/24'
        }
      ]
    };
    expect(detectPrimaryLanIpv4(mockIfaces)).toBe('10.0.1.25');

    // Barrel exports from gateway & split RPC modules remain intact
    expect(DEFAULT_ALLOWED_ORIGINS).toContain('tauri://localhost');
    expect(typeof registerProjectAndAgentRpcMethods).toBe('function');
    expect(typeof inspectAgentWorktreeDeleteSafety).toBe('function');
    expect(typeof registerKnowledgeBaseRpcMethods).toBe('function');
    expect(isBlockedSensitiveKbPath('.env.local')).toBe(true);
    expect(isBlockedSensitiveKbPath('notes.md')).toBe(false);
  });

  it('executes cloud.deleteAccount via DELETE /v1/account, fails closed on server error, and clears local session on success', async () => {
    const dataDir = await makeTempDir('fugue-delete-account-');
    // Also verify legacy `https://cloud.fugue.dev` auto-upgrades cleanly to production defaultServerUrl
    await writeFile(
      join(dataDir, 'cloud-state.json'),
      JSON.stringify({
        version: 2,
        deviceId: 'dev_delete_test',
        deviceName: 'Test Mac',
        serverUrl: 'https://cloud.fugue.dev',
        hostRelayEnabled: false,
        domainRevisions: {},
        syncCursorSeq: 0,
        clockOffsetMs: 0,
        itemVersions: {},
        itemDigests: {},
        syncedConversationIds: [],
        appliedEventIds: []
      }),
      'utf8'
    );

    let failNextDelete = true;
    const deleteCalls: Array<{ url: string; method: string; auth: string | null }> = [];
    const fetchImpl = async (input: string | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = new Headers(init?.headers);
      if (url.endsWith('/v1/auth/email/verify') && method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            accessToken: 'acc-del-tok-1',
            refreshToken: 'ref-del-tok-1',
            expiresAt: Date.now() + 3_600_000,
            user: {
              userId: 'usr-del-1',
              email: 'delete-me@example.test',
              displayName: 'Delete Test',
              providers: ['email'],
              createdAt: 1_000
            }
          }),
          text: async () => ''
        };
      }
      if (url.endsWith('/v1/clock')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ serverTimeMs: Date.now() }),
          text: async () => ''
        };
      }
      if (url.endsWith('/v1/devices')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ devices: [] }),
          text: async () => ''
        };
      }
      if (url.endsWith('/v1/account') && method === 'DELETE') {
        deleteCalls.push({ url, method, auth: headers.get('authorization') });
        if (failNextDelete) {
          failNextDelete = false;
          return {
            ok: false,
            status: 500,
            json: async () => ({ error: 'server busy' }),
            text: async () => JSON.stringify({ error: 'server busy' })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
          text: async () => JSON.stringify({ ok: true })
        };
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: 'not found' }),
        text: async () => 'not found'
      };
    };

    const orch = new LocalWorkspaceOrchestrator();
    orchestratorsToClose.push(orch);
    const vault = new LocalProviderVault({
      dataDir,
      encryptionKeyHex: randomBytes(32).toString('hex')
    });
    const connector = new CloudConnector({
      dataDir,
      orchestrator: orch,
      providerVault: vault,
      defaultServerUrl: 'https://fugue-cloud.ravokitor.com',
      fetchImpl
    });
    connectorsToClose.push(connector);

    const gateway = new LocalDaemonGateway(orch, {
      daemonToken: 'd'.repeat(64),
      cloudConnector: connector
    });
    const started = await gateway.start();
    gatewaysToStop.push(gateway);

    const callRpc = async <T>(method: string, params?: unknown) => {
      const res = await fetch(`${started.baseUrl}/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${started.token}`
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      return (await res.json()) as { result?: T; error?: { code: number; message: string } };
    };

    // 1. Persisted legacy `https://cloud.fugue.dev` upgraded to production domain
    const initial = await callRpc<{ status: { serverUrl: string; loggedIn: boolean } }>('cloud.getStatus');
    expect(initial.result?.status.serverUrl).toBe('https://fugue-cloud.ravokitor.com');
    expect(initial.result?.status.loggedIn).toBe(false);

    // 2. Signed-out deleteAccount must reject with CLOUD_UNAUTHENTICATED
    const unauthErr = await callRpc('cloud.deleteAccount');
    expect(unauthErr.error?.message).toContain('CLOUD_UNAUTHENTICATED');

    // 3. Sign in, verify failed DELETE keeps local session intact (fail-closed)
    const loginRes = await callRpc<{ status: { loggedIn: boolean } }>('cloud.verifyEmail', {
      email: 'delete-me@example.test',
      code: '123456'
    });
    expect(loginRes.result?.status.loggedIn).toBe(true);

    const failedDelete = await callRpc('cloud.deleteAccount');
    expect(failedDelete.error).toBeDefined();
    expect(vault.getCloudSession()?.user.userId).toBe('usr-del-1');

    // 4. Successful DELETE /v1/account clears vault session and signs out cleanly
    const okDelete = await callRpc<{ ok: boolean; status: { loggedIn: boolean; e2eeUnlocked: boolean; devices: unknown[] } }>('cloud.deleteAccount');
    expect(okDelete.error).toBeUndefined();
    expect(okDelete.result?.ok).toBe(true);
    expect(okDelete.result?.status.loggedIn).toBe(false);
    expect(okDelete.result?.status.e2eeUnlocked).toBe(false);
    expect(okDelete.result?.status.devices).toEqual([]);
    expect(vault.getCloudSession()).toBeUndefined();
    expect(deleteCalls).toHaveLength(2);
    expect(deleteCalls[1]).toEqual({
      url: 'https://fugue-cloud.ravokitor.com/v1/account',
      method: 'DELETE',
      auth: 'Bearer acc-del-tok-1'
    });
  });
});
