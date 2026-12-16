import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computeReconnectDelayMs,
  decryptE2eeEnvelope,
  deriveE2eeKeyMaterial,
  E2EE_PBKDF2_ITERATIONS,
  E2eeCryptoError,
  encryptE2eeEnvelope,
  extractArtifactsFromMarkdown,
  formatEngineBadgeLabel,
  InMemoryMobileStorage,
  MobileStore,
  parseDesktopPairingQr,
  POCKET_DIRECT_NODE_ID,
  toRelayWebSocketUrl,
  type CloudAuthSession,
  type CloudDeviceSummary,
  type CloudRelayFrame,
  type CloudSyncDomain,
  type E2eeEncryptedEnvelope,
  type EventEnvelope,
  type MobileFetchLike,
  type MobileFetchResponseLike,
  type WebSocketLike
} from './index';

class MockRelayWebSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

  readonly sentFrames: CloudRelayFrame[] = [];

  openServerSide(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  pushServerFrame(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  dropServerSide(reason = 'network_lost'): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason });
  }

  send(data: string): void {
    this.sentFrames.push(JSON.parse(data) as CloudRelayFrame);
  }

  close(code = 1000, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

function createSseMockResponse(sseChunks: string[]): MobileFetchResponseLike {
  const encoder = new TextEncoder();
  let idx = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (idx < sseChunks.length) {
        controller.enqueue(encoder.encode(sseChunks[idx]!));
        idx += 1;
      } else {
        controller.close();
      }
    }
  });
  return {
    ok: true,
    status: 200,
    body: stream,
    async text() {
      return sseChunks.join('');
    },
    async json() {
      return {};
    }
  };
}

function createJsonResponse(payload: unknown, status = 200): MobileFetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    async text() {
      return JSON.stringify(payload);
    },
    async json() {
      return payload;
    }
  };
}

describe('Fugue Go Mobile Core (v0.7.0)', () => {
  describe('1. Zero-Knowledge WebCrypto <-> Desktop Node crypto E2EE Interop', () => {
    it('encrypts via WebCrypto and decrypts byte-for-byte in desktop Node crypto (and vice versa)', async () => {
      const passphrase = '赋格-Master-Passphrase-2026!';
      const mobilePayload = {
        credentials: {
          accounts: {
            deepseek: {
              provider: 'openai-compat',
              apiKey: 'demo_key_deepseek_short',
              baseUrl: 'https://api.deepseek.com/v1'
            }
          }
        },
        configuredModels: [{ modelId: 'deepseek-reasoner', enabled: true }]
      };

      // A) Mobile WebCrypto -> Desktop Node `crypto`
      const mobileEnvelope = await encryptE2eeEnvelope(mobilePayload, {
        passphrase,
        deviceId: 'mob_iphone_16_pro',
        revision: 3,
        now: 1_760_000_000_000
      });

      expect(mobileEnvelope.version).toBe(1);
      expect(mobileEnvelope.revision).toBe(3);
      expect(mobileEnvelope.keyFingerprint).toMatch(/^[0-9a-f]{16}$/);

      const saltBuf = Buffer.from(mobileEnvelope.kdfSaltBase64, 'base64');
      const nodeKey = pbkdf2Sync(
        Buffer.from(passphrase.normalize('NFKC'), 'utf8'),
        saltBuf,
        E2EE_PBKDF2_ITERATIONS,
        32,
        'sha256'
      );
      const expectedNodeFingerprint = createHash('sha256')
        .update(nodeKey)
        .digest('hex')
        .slice(0, 16);

      expect(mobileEnvelope.keyFingerprint).toBe(expectedNodeFingerprint);

      const decipher = createDecipheriv(
        'aes-256-gcm',
        nodeKey,
        Buffer.from(mobileEnvelope.ivBase64, 'base64')
      );
      decipher.setAuthTag(Buffer.from(mobileEnvelope.authTagBase64, 'base64'));
      const nodePlaintext = Buffer.concat([
        decipher.update(Buffer.from(mobileEnvelope.ciphertextBase64, 'base64')),
        decipher.final()
      ]).toString('utf8');
      expect(JSON.parse(nodePlaintext)).toEqual(mobilePayload);

      // B) Desktop Node `crypto` -> Mobile WebCrypto
      const desktopSalt = randomBytes(16);
      const desktopIv = randomBytes(12);
      const desktopKey = pbkdf2Sync(
        Buffer.from(passphrase.normalize('NFKC'), 'utf8'),
        desktopSalt,
        E2EE_PBKDF2_ITERATIONS,
        32,
        'sha256'
      );
      const desktopPayload = {
        skills: [
          {
            slug: 'clean-arch',
            name: 'Clean Architecture',
            description: 'Enforce 3-layer separation',
            enabled: true,
            content: '# Clean Arch\nNever leak UI into core.'
          }
        ],
        globalMemory: 'Prefer concise diffs and flat Monochrome Studio surfaces.'
      };
      const cipher = createCipheriv('aes-256-gcm', desktopKey, desktopIv);
      const desktopCiphertext = Buffer.concat([
        cipher.update(Buffer.from(JSON.stringify(desktopPayload), 'utf8')),
        cipher.final()
      ]);
      const desktopTag = cipher.getAuthTag();

      const desktopEnvelope: E2eeEncryptedEnvelope = {
        version: 1,
        kdfSaltBase64: desktopSalt.toString('base64'),
        ivBase64: desktopIv.toString('base64'),
        ciphertextBase64: desktopCiphertext.toString('base64'),
        authTagBase64: desktopTag.toString('base64'),
        keyFingerprint: createHash('sha256').update(desktopKey).digest('hex').slice(0, 16),
        revision: 7,
        updatedAt: 1_760_000_050_000,
        updatedByDeviceId: 'dev_macbook_pro'
      };

      const decryptedOnMobile = await decryptE2eeEnvelope<typeof desktopPayload>(
        desktopEnvelope,
        passphrase
      );
      expect(decryptedOnMobile).toEqual(desktopPayload);

      // C) Wrong passphrase or tampered authTag must throw `E2eeCryptoError`
      await expect(
        decryptE2eeEnvelope(desktopEnvelope, 'wrong-passphrase')
      ).rejects.toBeInstanceOf(E2eeCryptoError);

      const derivedInfo = await deriveE2eeKeyMaterial(passphrase, desktopEnvelope.kdfSaltBase64);
      expect(derivedInfo.keyFingerprint).toBe(desktopEnvelope.keyFingerprint);
    });
  });

  describe('2. Pocket Direct Mode (No-Login Local-First Streaming + Post-Login E2EE Merge)', () => {
    it('streams DeepSeek/OpenAI SSE locally without login, extracts HTML/SVG artifacts, supports <16ms optimistic stop, and merges seamlessly on E2EE login', async () => {
      const cloudVault = new Map<CloudSyncDomain, E2eeEncryptedEnvelope>();
      const masterPassphrase = 'sync-pass-mobile-desktop';

      // Pre-seed remote cloud vault with desktop API keys, global MEMORY.md, and a desktop standalone session!
      const desktopSyncSalt = randomBytes(16).toString('base64');
      cloudVault.set(
        'providers_and_models',
        await encryptE2eeEnvelope(
          {
            credentials: {
              accounts: {
                anthropic: {
                  provider: 'anthropic',
                  apiKey: 'ant_test_sync_token'
                }
              }
            },
            configuredModels: [
              {
                modelId: 'claude-sonnet-4-5',
                displayName: 'Claude Sonnet 4.5',
                provider: 'anthropic',
                dialect: 'anthropic-messages',
                enabled: true,
                maxContextWindow: 200_000,
                effectiveContextLimit: 180_000,
                maxOutputTokens: 8_192,
                trustDomain: 'public_cloud'
              }
            ]
          },
          {
            passphrase: masterPassphrase,
            deviceId: 'dev_desktop_mac',
            kdfSaltBase64: desktopSyncSalt,
            revision: 2
          }
        )
      );

      cloudVault.set(
        'skills_and_memory',
        await encryptE2eeEnvelope(
          {
            skills: [
              {
                slug: 'mobile-ux',
                name: 'Mobile UX',
                description: 'Thumb-zone ergonomics',
                enabled: true,
                content: 'Keep controls >= 44pt.'
              }
            ],
            globalMemory: 'User prefers dark Monochrome Studio.'
          },
          {
            passphrase: masterPassphrase,
            deviceId: 'dev_desktop_mac',
            kdfSaltBase64: desktopSyncSalt,
            revision: 1
          }
        )
      );

      cloudVault.set(
        'standalone_sessions',
        await encryptE2eeEnvelope(
          {
            sessions: [
              {
                agent: {
                  agentId: 'desk_session_1',
                  projectId: 'proj-general',
                  displayName: 'Desktop Architecture Notes',
                  engineType: 'native',
                  modelId: 'claude-sonnet-4-5',
                  isolationMode: 'shared_tree',
                  lifecycleState: 'WAITING',
                  createdAt: 1_760_000_001_000
                },
                messages: [
                  {
                    id: 'dmsg_1',
                    role: 'user',
                    turnIndex: 1,
                    blocks: [{ type: 'text', text: 'Summarize 3-layer harness.' }],
                    createdAt: 1_760_000_001_100
                  },
                  {
                    id: 'dmsg_2',
                    role: 'assistant',
                    turnIndex: 1,
                    blocks: [{ type: 'text', text: 'Workbench, Orchestrator, Kernel.' }],
                    createdAt: 1_760_000_001_500
                  }
                ]
              }
            ]
          },
          {
            passphrase: masterPassphrase,
            deviceId: 'dev_desktop_mac',
            kdfSaltBase64: desktopSyncSalt,
            revision: 4
          }
        )
      );

      const mockFetch: MobileFetchLike = async (url, init) => {
        if (url.endsWith('/chat/completions')) {
          return createSseMockResponse([
            'data: {"choices":[{"delta":{"reasoning_content":"Designing SVG badge... "}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"Here is your prototype:\\n```html\\n<!doctype html><title>Fugue Badge</title><div>Ready</div>\\n```"}}],"finish_reason":"stop"}\n\n',
            'data: [DONE]\n\n'
          ]);
        }
        if (url.endsWith('/v1/auth/email/verify')) {
          const session: CloudAuthSession = {
            accessToken: 'jwt_access_demo',
            refreshToken: 'jwt_refresh_demo',
            expiresAt: Date.now() + 3_600_000,
            serverUrl: 'https://cloud.fugue.app',
            user: {
              userId: 'usr_founder',
              email: 'founder@fugue.app',
              displayName: 'Founder',
              providers: ['email'],
              createdAt: 1_760_000_000_000
            }
          };
          return createJsonResponse({ session });
        }
        if (url.endsWith('/v1/sync') && (!init?.method || init.method === 'GET')) {
          const items: Partial<Record<CloudSyncDomain, E2eeEncryptedEnvelope>> = {};
          for (const [domain, env] of cloudVault.entries()) {
            items[domain] = env;
          }
          return createJsonResponse({ items });
        }
        if (url.endsWith('/v1/sync') && init?.method === 'POST') {
          const body = JSON.parse(init.body ?? '{}') as {
            domain: CloudSyncDomain;
            envelope: E2eeEncryptedEnvelope;
          };
          cloudVault.set(body.domain, body.envelope);
          return createJsonResponse({
            ok: true,
            domain: body.domain,
            revision: body.envelope.revision
          });
        }
        throw new Error(`Unexpected URL in test: ${url}`);
      };

      const sockets: MockRelayWebSocket[] = [];
      const storage = new InMemoryMobileStorage();
      const store = new MobileStore({
        deviceId: 'mob_test_1',
        platform: 'ios',
        storage,
        fetchImpl: mockFetch,
        webSocketFactory: () => {
          const ws = new MockRelayWebSocket();
          sockets.push(ws);
          return ws;
        }
      });

      // Step 1: Without logging in, user sets a local DeepSeek key and sends a prompt in Pocket Direct mode!
      expect(store.getSnapshot().authSession).toBeNull();
      expect(store.getSnapshot().selectedNodeId).toBe(POCKET_DIRECT_NODE_ID);

      store.setDirectCredential('deepseek', 'ds_local_demo_token');
      await store.sendPrompt('Build a compact HTML status badge');

      const preLoginSession = store.getActiveStandaloneSession()!;
      expect(preLoginSession.messages).toHaveLength(2);
      expect(preLoginSession.messages[1]?.thinking).toContain('Designing SVG badge');
      expect(preLoginSession.messages[1]?.text).toContain('<title>Fugue Badge</title>');
      expect(preLoginSession.artifacts).toHaveLength(1);
      expect(preLoginSession.artifacts[0]?.language).toBe('html');
      expect(preLoginSession.artifacts[0]?.title).toBe('Fugue Badge');

      // Step 2: User logs in and unlocks E2EE sync — BOTH local pre-login session AND desktop session must be preserved & pushed!
      await store.loginWithEmail({
        email: 'founder@fugue.app',
        code: '842910'
      });
      expect(store.getSnapshot().authSession?.user.email).toBe('founder@fugue.app');

      const syncRes = await store.unlockE2eeAndSync(masterPassphrase);
      expect(syncRes.syncedDomains).toEqual([
        'providers_and_models',
        'skills_and_memory',
        'preferences',
        'standalone_sessions'
      ]);

      const postSyncSnap = store.getSnapshot();
      expect(postSyncSnap.e2eeUnlocked).toBe(true);
      // Both local DeepSeek key AND desktop Anthropic key are now available!
      expect(postSyncSnap.directCredentials.deepseek?.apiKey).toBe('ds_local_demo_token');
      expect(postSyncSnap.directCredentials.anthropic?.apiKey).toBe('ant_test_sync_token');
      expect(postSyncSnap.globalMemory).toBe('User prefers dark Monochrome Studio.');
      expect(postSyncSnap.globalSkills.some((s) => s.slug === 'mobile-ux')).toBe(true);

      // Both pre-login mobile conversation AND desktop conversation exist!
      expect(postSyncSnap.standaloneSessions).toHaveLength(2);
      expect(
        postSyncSnap.standaloneSessions.some((s) => s.sessionId === preLoginSession.sessionId)
      ).toBe(true);
      expect(
        postSyncSnap.standaloneSessions.some((s) => s.sessionId === 'desk_session_1')
      ).toBe(true);

      // Verify pushed `standalone_sessions` envelope can be decrypted by desktop and contains both sessions in `AgentInstanceSummary + CanonicalMessage[]` format!
      const pushedStandaloneEnv = cloudVault.get('standalone_sessions')!;
      const decryptedStandalone = await decryptE2eeEnvelope<{
        sessions: Array<{ agent: { agentId: string }; messages: unknown[] }>;
      }>(pushedStandaloneEnv, masterPassphrase);
      expect(decryptedStandalone.sessions).toHaveLength(2);
    });
  });

  describe('3. Host-Node Relay Mode (ACP Discovery, Streaming Deltas, Remote Approval, Choice & Optimistic Stop)', () => {
    it('discovers online Mac/Windows hosts & ACP engines, merges streaming deltas/diffs/swarms, submits remote tool approvals & choices, and protects offline drafts', async () => {
      let activeWs: MockRelayWebSocket | null = null;
      const relaySyncFetch: MobileFetchLike = async (url, init) => {
        if (url.endsWith('/v1/sync') && (!init?.method || init.method === 'GET')) {
          return createJsonResponse({ items: {} });
        }
        if (url.endsWith('/v1/sync') && init?.method === 'POST') {
          const body = JSON.parse(init.body ?? '{}') as {
            domain: CloudSyncDomain;
            envelope: E2eeEncryptedEnvelope;
          };
          return createJsonResponse({
            ok: true,
            domain: body.domain,
            revision: body.envelope.revision
          });
        }
        throw new Error(`Unexpected URL in relay test: ${url}`);
      };
      const store = new MobileStore({
        deviceId: 'mob_iphone_pro',
        deviceName: 'Wang iPhone',
        platform: 'ios',
        autoReconnectRelay: false,
        fetchImpl: relaySyncFetch,
        webSocketFactory: () => {
          activeWs = new MockRelayWebSocket();
          return activeWs;
        }
      });

      store.setAuthSession({
        accessToken: 'tok_live',
        refreshToken: 'ref_live',
        expiresAt: Date.now() + 7_200_000,
        serverUrl: 'https://cloud.fugue.app',
        user: {
          userId: 'u_1',
          email: 'dev@fugue.app',
          displayName: 'Wang',
          providers: ['apple'],
          createdAt: 1_760_000_000_000
        }
      });

      expect(activeWs).not.toBeNull();
      activeWs!.openServerSide();
      expect(store.getSnapshot().relayState).toBe('connected');
      expect(activeWs!.sentFrames[0]?.type).toBe('relay.hello');

      const macHost: CloudDeviceSummary = {
        deviceId: 'host_macbook_pro',
        name: 'Wang 的 MacBook Pro',
        platform: 'macos',
        isHostNode: true,
        online: true,
        lastSeenAt: Date.now(),
        activeRunCount: 1,
        engines: [
          { engineType: 'acp:claude-code', displayName: 'Claude Code', available: true },
          { engineType: 'acp:codex', displayName: 'Codex', available: true },
          { engineType: 'acp:gemini', displayName: 'Gemini CLI', available: true },
          { engineType: 'acp:dsh', displayName: 'DSH', available: true }
        ]
      };
      activeWs!.pushServerFrame({
        type: 'relay.presence',
        devices: [macHost]
      } satisfies CloudRelayFrame);

      expect(store.getSnapshot().hostDevices).toHaveLength(1);
      expect(formatEngineBadgeLabel(macHost.engines[0]!.engineType)).toBe('Claude Code');
      expect(formatEngineBadgeLabel(macHost.engines[3]!.engineType)).toBe('DSH');

      // Switch node to `host_macbook_pro` and respond to `project.list`, `agent.list`, `session.getHistory`, `swarm.getSession` RPCs!
      const selectPromise = store.selectNode('host_macbook_pro');

      const answeredRequestIds = new Set<string>();
      const flushPendingRpc = async (): Promise<void> => {
        await new Promise((r) => setTimeout(r, 0));
        let answeredAny = false;
        do {
          answeredAny = false;
          for (const frame of [...activeWs!.sentFrames]) {
            if (frame.type !== 'relay.rpc_request') continue;
            if (answeredRequestIds.has(frame.requestId)) continue;
            answeredRequestIds.add(frame.requestId);
            answeredAny = true;

            if (frame.method === 'project.list') {
              activeWs!.pushServerFrame({
                type: 'relay.rpc_response',
                requestId: frame.requestId,
                sourceDeviceId: 'host_macbook_pro',
                targetDeviceId: 'mob_iphone_pro',
                ok: true,
                result: [
                  {
                    projectId: 'proj_fugue',
                    name: 'Fugue',
                    workspaceRoot: '/workspace/fugue',
                    createdAt: 1_760_000_000_000
                  }
                ]
              } satisfies CloudRelayFrame);
            } else if (frame.method === 'agent.list') {
              activeWs!.pushServerFrame({
                type: 'relay.rpc_response',
                requestId: frame.requestId,
                sourceDeviceId: 'host_macbook_pro',
                targetDeviceId: 'mob_iphone_pro',
                ok: true,
                result: [
                  {
                    agentId: 'agt_claude_1',
                    projectId: 'proj_fugue',
                    displayName: 'Claude Code Main',
                    engineType: 'acp:claude-code',
                    modelId: 'claude-sonnet-4-5',
                    isolationMode: 'shared_tree',
                    lifecycleState: 'WAITING',
                    createdAt: 1_760_000_000_000
                  }
                ]
              } satisfies CloudRelayFrame);
            } else if (frame.method === 'session.getHistory') {
              activeWs!.pushServerFrame({
                type: 'relay.rpc_response',
                requestId: frame.requestId,
                sourceDeviceId: 'host_macbook_pro',
                targetDeviceId: 'mob_iphone_pro',
                ok: true,
                result: {
                  projectId: 'proj_fugue',
                  agentId: 'agt_claude_1',
                  latestSeq: 5,
                  messages: [],
                  inspectorTurns: [],
                  pendingApprovals: [],
                  pendingChoices: []
                }
              } satisfies CloudRelayFrame);
            } else if (frame.method === 'swarm.getSession') {
              activeWs!.pushServerFrame({
                type: 'relay.rpc_response',
                requestId: frame.requestId,
                sourceDeviceId: 'host_macbook_pro',
                targetDeviceId: 'mob_iphone_pro',
                ok: true,
                result: { swarm: null }
              } satisfies CloudRelayFrame);
            }
          }
          if (answeredAny) {
            await new Promise((r) => setTimeout(r, 0));
          }
        } while (answeredAny);
      };

      await flushPendingRpc();
      await selectPromise;

      expect(store.getSnapshot().selectedNodeId).toBe('host_macbook_pro');
      expect(store.getSnapshot().hostWorkspaces.host_macbook_pro?.selectedAgentId).toBe(
        'agt_claude_1'
      );

      // Stream live events from desktop host: thinking delta, text delta, diff tool finished, tool approval, choice request, and swarm snapshot!
      const pushEvent = (seq: number, payload: EventEnvelope['payload']): void => {
        activeWs!.pushServerFrame({
          type: 'relay.event',
          sourceDeviceId: 'host_macbook_pro',
          envelope: {
            projectId: 'proj_fugue',
            agentId: 'agt_claude_1',
            runId: 'run_42',
            seq,
            timestamp: 1_760_000_100_000 + seq,
            payload
          }
        } satisfies CloudRelayFrame);
      };

      pushEvent(6, { type: 'run.started', modelId: 'claude-sonnet-4-5', workspaceRoot: '/workspace/fugue' });
      pushEvent(7, { type: 'message.delta', turn: 1, channel: 'thinking', delta: 'Checking mobile tests...' });
      pushEvent(8, { type: 'message.delta', turn: 1, channel: 'text', delta: 'Updated relay handler.' });
      pushEvent(9, {
        type: 'tool.finished',
        callId: 'call_diff_1',
        toolName: 'edit_file',
        ok: true,
        outputPreview: 'Applied edit',
        durationMs: 18,
        filePath: 'src/relay.ts',
        diffPreview: '--- a/src/relay.ts\n+++ b/src/relay.ts\n-const oldVal = 1;\n+const newVal = 2;\n+export { newVal };'
      });
      pushEvent(10, {
        type: 'tool.approval_required',
        callId: 'call_bash_99',
        toolName: 'bash',
        args: { command: 'git push origin main' }
      });
      pushEvent(11, {
        type: 'interaction.choice_requested',
        callId: 'call_choice_7',
        question: 'Select release target:',
        options: [
          { id: 'testflight', label: 'iOS TestFlight' },
          { id: 'apk', label: 'Android Direct APK' }
        ],
        allowMultiple: false,
        allowCustomInput: true
      });
      pushEvent(12, {
        type: 'swarm.updated',
        swarm: {
          swarmId: 'sw_1',
          groupId: 'grp_1',
          projectId: 'proj_fugue',
          coordinatorAgentId: 'agt_claude_1',
          title: 'v0.7.0 Release Fleet',
          goal: 'Verify cross-end E2EE',
          status: 'active',
          maxWorkers: 4,
          workers: [
            {
              agentId: 'w_1',
              name: 'verifier',
              roleDirective: 'Run Vitest suite',
              modelId: 'claude-sonnet-4-5',
              state: 'working',
              workspaceMode: 'inherit',
              tokensUsed: 4_200,
              turnsCompleted: 3
            }
          ],
          boardMessages: [],
          createdAt: 1_760_000_100_000,
          updatedAt: 1_760_000_100_012
        }
      });

      const hostCache = store.getSnapshot().hostWorkspaces.host_macbook_pro!;
      expect(hostCache.messagesByAgent.agt_claude_1).toHaveLength(1);
      expect(hostCache.messagesByAgent.agt_claude_1?.[0]?.thinking).toBe('Checking mobile tests...');
      expect(hostCache.messagesByAgent.agt_claude_1?.[0]?.text).toBe('Updated relay handler.');
      expect(hostCache.diffsByAgent.agt_claude_1).toHaveLength(1);
      expect(hostCache.diffsByAgent.agt_claude_1?.[0]?.additions).toBe(2);
      expect(hostCache.diffsByAgent.agt_claude_1?.[0]?.deletions).toBe(1);
      expect(hostCache.activeSwarmByAgent.agt_claude_1?.workers).toHaveLength(1);
      expect(hostCache.pendingApprovalsByAgent.agt_claude_1).toHaveLength(1);
      expect(hostCache.pendingChoicesByAgent.agt_claude_1).toHaveLength(1);

      // Submit remote tool approval with `rememberForSession: true`
      const approvalCard = hostCache.pendingApprovalsByAgent.agt_claude_1![0]!;
      const approvePromise = store.respondToToolApproval({
        approval: approvalCard,
        approved: true,
        rememberForSession: true
      });
      // Optimistically cleared before RPC response returns!
      expect(
        store.getSnapshot().hostWorkspaces.host_macbook_pro?.pendingApprovalsByAgent.agt_claude_1
      ).toHaveLength(0);

      await new Promise((r) => setTimeout(r, 0));
      const approveRpc = activeWs!.sentFrames.find(
        (f) => f.type === 'relay.rpc_request' && f.method === 'session.approveTool'
      ) as Extract<CloudRelayFrame, { type: 'relay.rpc_request' }>;
      expect(approveRpc).toBeDefined();
      expect(approveRpc.params).toMatchObject({
        callId: 'call_bash_99',
        approved: true,
        rememberForSession: true
      });
      activeWs!.pushServerFrame({
        type: 'relay.rpc_response',
        requestId: approveRpc.requestId,
        sourceDeviceId: 'host_macbook_pro',
        targetDeviceId: 'mob_iphone_pro',
        ok: true,
        result: { ok: true, callId: 'call_bash_99', approved: true }
      } satisfies CloudRelayFrame);
      await approvePromise;

      // Submit remote choice answer
      const choiceCard =
        store.getSnapshot().hostWorkspaces.host_macbook_pro!.pendingChoicesByAgent.agt_claude_1![0]!;
      const choicePromise = store.respondToUserChoice({
        choice: choiceCard,
        selectedOptionIds: ['testflight']
      });
      expect(
        store.getSnapshot().hostWorkspaces.host_macbook_pro?.pendingChoicesByAgent.agt_claude_1
      ).toHaveLength(0);

      await new Promise((r) => setTimeout(r, 0));
      const choiceRpc = activeWs!.sentFrames.find(
        (f) => f.type === 'relay.rpc_request' && f.method === 'session.answerChoice'
      ) as Extract<CloudRelayFrame, { type: 'relay.rpc_request' }>;
      expect(choiceRpc).toBeDefined();
      expect(choiceRpc.params).toMatchObject({
        callId: 'call_choice_7',
        selectedOptionIds: ['testflight']
      });
      activeWs!.pushServerFrame({
        type: 'relay.rpc_response',
        requestId: choiceRpc.requestId,
        sourceDeviceId: 'host_macbook_pro',
        targetDeviceId: 'mob_iphone_pro',
        ok: true,
        result: { ok: true, callId: 'call_choice_7' }
      } satisfies CloudRelayFrame);
      await choicePromise;

      // Instant <16ms optimistic stop flips streaming & sends `session.abort`
      store.stopActiveRun();
      expect(
        store.getSnapshot().hostWorkspaces.host_macbook_pro?.messagesByAgent.agt_claude_1?.[0]
          ?.streaming
      ).toBe(false);
      const abortRpc = activeWs!.sentFrames.find(
        (f) => f.type === 'relay.rpc_request' && f.method === 'session.abort'
      ) as Extract<CloudRelayFrame, { type: 'relay.rpc_request' }> | undefined;
      expect(abortRpc).toBeDefined();
      activeWs!.pushServerFrame({
        type: 'relay.rpc_response',
        requestId: abortRpc!.requestId,
        sourceDeviceId: 'host_macbook_pro',
        targetDeviceId: 'mob_iphone_pro',
        ok: true,
        result: { ok: true, aborted: true }
      } satisfies CloudRelayFrame);
      await new Promise((r) => setTimeout(r, 0));

      // Verify E2EE-encrypted `relay.event` frames (`encryptedPayload` without plaintext `envelope`) decrypt asynchronously
      const relayPassphrase = 'relay-e2ee-event-passphrase';
      await store.unlockE2eeAndSync(relayPassphrase);
      const encryptedEventPayload = await encryptE2eeEnvelope<EventEnvelope>(
        {
          projectId: 'proj_fugue',
          agentId: 'agt_claude_1',
          runId: 'run_43',
          seq: 13,
          timestamp: 1_760_000_100_013,
          payload: {
            type: 'message.delta',
            turn: 2,
            channel: 'text',
            delta: 'Encrypted E2EE relay delta.'
          }
        },
        {
          passphrase: relayPassphrase,
          deviceId: 'host_macbook_pro'
        }
      );

      const encryptedEventDelivered = new Promise<void>((resolve, reject) => {
        let unsubscribe = (): void => {};
        const timer = setTimeout(() => {
          unsubscribe();
          reject(new Error('Timed out waiting for encrypted relay.event decryption'));
        }, 4_000);
        unsubscribe = store.subscribe(() => {
          const msgs =
            store.getSnapshot().hostWorkspaces.host_macbook_pro?.messagesByAgent.agt_claude_1 ?? [];
          if (msgs.some((m) => m.text.includes('Encrypted E2EE relay delta.'))) {
            clearTimeout(timer);
            unsubscribe();
            resolve();
          }
        });
      });

      activeWs!.pushServerFrame({
        type: 'relay.event',
        sourceDeviceId: 'host_macbook_pro',
        encryptedPayload: encryptedEventPayload
      } satisfies CloudRelayFrame);
      await encryptedEventDelivered;

      const updatedMessages =
        store.getSnapshot().hostWorkspaces.host_macbook_pro?.messagesByAgent.agt_claude_1 ?? [];
      expect(updatedMessages).toHaveLength(2);
      expect(updatedMessages[1]?.text).toBe('Encrypted E2EE relay delta.');

      // Offline draft protection: drop relay connection and attempt to send -> prompt must be restored to active draft!
      activeWs!.dropServerSide('tunnel_offline');
      await expect(store.sendPrompt('Steer architecture while in subway tunnel')).rejects.toThrow();
      expect(store.getActiveDraft()).toBe('Steer architecture while in subway tunnel');
    });

    it('computes exponential reconnect backoff, relay URLs, QR pairing, and background unread badges', () => {
      expect(
        toRelayWebSocketUrl('https://cloud.fugue.app/', {
          deviceId: 'mob_1',
          accessToken: 'jwt_1'
        })
      ).toBe('wss://cloud.fugue.app/v1/relay?deviceId=mob_1&token=jwt_1');

      expect(computeReconnectDelayMs(0, 800, 20_000)).toBe(800);
      expect(computeReconnectDelayMs(1, 800, 20_000)).toBe(1_600);
      expect(computeReconnectDelayMs(10, 800, 20_000)).toBe(20_000);

      const qr = parseDesktopPairingQr(
        'fugue://pair?server=https%3A%2F%2Fsync.example.com&token=pair_abc&deviceId=host_win'
      );
      expect(qr).toEqual({
        serverUrl: 'https://sync.example.com',
        pairingToken: 'pair_abc',
        accessToken: undefined,
        targetDeviceId: 'host_win',
        targetDeviceName: undefined
      });

      const artifacts = extractArtifactsFromMarkdown(
        'Check:\n```mermaid\ngraph TD\nA-->B\n```',
        'm1',
        100
      );
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0]?.language).toBe('mermaid');

      // Background unread badge increments when user is in Pocket Direct and a remote host requests approval
      const store = new MobileStore({ deviceId: 'mob_unread' });
      expect(store.getSnapshot().selectedNodeId).toBe(POCKET_DIRECT_NODE_ID);
      store.ingestRemoteEvent('host_office_win', {
        projectId: 'proj_1',
        agentId: 'agt_bg',
        runId: 'run_bg',
        seq: 1,
        timestamp: Date.now(),
        payload: {
          type: 'tool.approval_required',
          callId: 'c_bg',
          toolName: 'bash',
          args: { command: 'rm -rf ./tmp-cache' }
        }
      });
      expect(store.getSnapshot().totalUnreadCount).toBe(1);
    });
  });
});
