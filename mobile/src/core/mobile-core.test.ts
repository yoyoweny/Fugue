import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { formatLocalizedErrorMessage } from '../i18n/error-formatters';
import { parseMarkdownAst, prettifyLatexMath } from '../utils/markdown-ast';
import { detectSyntaxLanguage, tokenizeCodeBlock } from '../utils/syntax-highlight';
import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  ALL_CLOUD_SYNC_ITEM_KINDS,
  compareSemverVersions,
  computeReconnectDelayMs,
  decryptE2eeEnvelope,
  deriveE2eeKeyMaterial,
  DirectProviderClient,
  E2EE_PBKDF2_ITERATIONS,
  E2eeCryptoError,
  encryptE2eeEnvelope,
  extractArtifactsFromMarkdown,
  formatEngineBadgeLabel,
  InMemoryMobileStorage,
  installMobileE2eeCsprng,
  MobileStore,
  normalizeCloudServerUrl,
  parseDesktopPairingQr,
  parseLanPairingUri,
  PLACEHOLDER_CLOUD_SERVER_URL,
  POCKET_DIRECT_NODE_ID,
  redactDiagnosticText,
  resolveHydratedCloudServerUrl,
  setE2eeRandomBytesProvider,
  toRelayWebSocketUrl,
  type CloudAuthSession,
  type CloudDeltaPullResponse,
  type CloudDeltaPushRequest,
  type CloudDeltaPushResponse,
  type CloudDeviceSummary,
  type CloudRelayFrame,
  type CloudSyncDomain,
  type CloudSyncEventRecord,
  type CloudSyncItemRecord,
  type E2eeEncryptedEnvelope,
  type EventEnvelope,
  type MobileFetchLike,
  type MobileFetchResponseLike,
  type SyncedConversationMessagePayload,
  type SyncedPreferenceItemPayload,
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

describe('Fugue Go Mobile Core (v0.8.0)', () => {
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

  describe('2. General Chat / Pocket Direct Mode (Honest 4-State Machine + Local-First Streaming + Post-Login E2EE Merge)', () => {
    it('starts in honest State 0 onboarding, raises structured MobileUiError instead of raw English banners, streams SSE locally, and merges seamlessly on E2EE login', async () => {
      const cloudVault = new Map<CloudSyncDomain, E2eeEncryptedEnvelope>();
      const masterPassphrase = 'sync-pass-mobile-desktop';

      // Pre-seed remote cloud vault with desktop API keys, global MEMORY.md, and a desktop standalone session
      const desktopSyncSalt = randomBytes(16).toString('base64');
      const cachedSeedKey = await deriveE2eeKeyMaterial(masterPassphrase, desktopSyncSalt);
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
            cachedKey: cachedSeedKey,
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
            cachedKey: cachedSeedKey,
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
            cachedKey: cachedSeedKey,
            revision: 4
          }
        )
      );

      const mockFetch: MobileFetchLike = async (url, init) => {
        if (url.endsWith('/chat/completions')) {
          return createSseMockResponse([
            'data: {"choices":[{"delta":{"reasoning_content":"Designing SVG badge... "}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"Here is your prototype:\\n```html\\n<!doctype html><title>Fugue Badge</title><div>Ready</div>\\n```"}}],"finish_reason":"stop","usage":{"prompt_tokens":24,"completion_tokens":48}}\n\n',
            'data: [DONE]\n\n'
          ]);
        }
        if (url.endsWith('/v1/auth/email/verify')) {
          const session: CloudAuthSession = {
            accessToken: 'jwt_access_demo',
            refreshToken: 'jwt_refresh_demo',
            expiresAt: Date.now() + 3_600_000,
            serverUrl: 'https://fugue-cloud.ravokitor.com',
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
        if (url.includes('/v1/delta/pull')) {
          return createJsonResponse({ error: 'not_found' }, 404);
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

      // Step 0: Honest cold-start State 0 ('onboarding') — zero hosts, zero API keys!
      expect(store.resolveWorkspaceRootState()).toBe('onboarding');
      await expect(store.sendPrompt('Blind prompt before key setup')).rejects.toThrow();
      expect(store.getSnapshot().lastUiError?.code).toBe('ERR_MISSING_API_KEY');
      expect(store.getSnapshot().lastBannerError).toBeUndefined();
      expect(store.getActiveDraft()).toBe('Blind prompt before key setup');

      // Step 1: User sets a local DeepSeek key -> transitions cleanly to 'ready_empty' -> 'active_chat'
      store.setDirectCredential('deepseek', 'ds_local_demo_token');
      expect(store.resolveWorkspaceRootState()).toBe('ready_empty');
      await store.sendPrompt('Build a compact HTML status badge');
      expect(store.resolveWorkspaceRootState()).toBe('active_chat');

      const preLoginSession = store.getActiveStandaloneSession()!;
      expect(preLoginSession.messages).toHaveLength(2);
      expect(preLoginSession.messages[1]?.thinking).toContain('Designing SVG badge');
      expect(preLoginSession.messages[1]?.text).toContain('<title>Fugue Badge</title>');
      expect(preLoginSession.messages[1]?.usage?.outputTokens).toBe(48);
      expect(preLoginSession.messages[1]?.durationMs).toBeGreaterThanOrEqual(0);
      expect(preLoginSession.artifacts).toHaveLength(1);
      expect(preLoginSession.artifacts[0]?.language).toBe('html');
      expect(preLoginSession.artifacts[0]?.title).toBe('Fugue Badge');

      // Step 2: User logs in and unlocks E2EE sync — BOTH local pre-login session AND desktop session are preserved!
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
      expect(postSyncSnap.directCredentials.deepseek?.apiKey).toBe('ds_local_demo_token');
      expect(postSyncSnap.directCredentials.anthropic?.apiKey).toBe('ant_test_sync_token');
      expect(postSyncSnap.globalMemory).toBe('User prefers dark Monochrome Studio.');
      expect(postSyncSnap.globalSkills.some((s) => s.slug === 'mobile-ux')).toBe(true);

      expect(postSyncSnap.standaloneSessions).toHaveLength(2);
      expect(
        postSyncSnap.standaloneSessions.some((s) => s.sessionId === preLoginSession.sessionId)
      ).toBe(true);
      expect(
        postSyncSnap.standaloneSessions.some((s) => s.sessionId === 'desk_session_1')
      ).toBe(true);

      const pushedStandaloneEnv = cloudVault.get('standalone_sessions')!;
      const decryptedStandalone = await decryptE2eeEnvelope<{
        sessions: Array<{ agent: { agentId: string }; messages: Array<{ blocks: Array<{ type: string }> }> }>;
      }>(pushedStandaloneEnv, masterPassphrase, { cachedKey: cachedSeedKey });
      expect(decryptedStandalone.sessions).toHaveLength(2);
      // Verify v0.8 noise-reduction stripped thinking blocks from synced standalone_sessions payload!
      for (const syncedSess of decryptedStandalone.sessions) {
        for (const m of syncedSess.messages) {
          expect(m.blocks.some((b) => b.type === 'thinking')).toBe(false);
        }
      }
    });
  });

  describe('3. Host-Node Relay Mode (ACP Discovery, Streaming Deltas, Remote Approval, Choice & Optimistic Stop)', () => {
    it('discovers online Mac/Windows hosts & ACP engines, merges streaming deltas/diffs/swarms, submits remote tool approvals & choices, and protects offline drafts', async () => {
      let activeWs: MockRelayWebSocket | null = null;
      const relaySyncFetch: MobileFetchLike = async (url, init) => {
        if (url.endsWith('/v1/time')) {
          return createJsonResponse({ serverTimeMs: Date.now() });
        }
        if (url.includes('/v1/delta/pull')) {
          const pulled: CloudDeltaPullResponse = {
            serverTimeMs: Date.now(),
            latestSeq: 0,
            hasMore: false,
            items: [],
            events: []
          };
          return createJsonResponse(pulled);
        }
        if (url.endsWith('/v1/delta/push') && init?.method === 'POST') {
          const pushed: CloudDeltaPushResponse = {
            ok: true,
            serverTimeMs: Date.now(),
            latestSeq: 1,
            itemAcks: [],
            eventAcks: []
          };
          return createJsonResponse(pushed);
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
        serverUrl: 'https://fugue-cloud.ravokitor.com',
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
        name: 'MacBook Pro 14',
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
      expect(store.getSnapshot().hostDevices[0]?.transport).toBe('cloud');
      expect(formatEngineBadgeLabel(macHost.engines[0]!.engineType)).toBe('Claude Code');
      expect(formatEngineBadgeLabel(macHost.engines[3]!.engineType)).toBe('DSH');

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
      expect(store.resolveWorkspaceRootState()).toBe('ready_empty');
      expect(store.getSnapshot().hostWorkspaces.host_macbook_pro?.selectedAgentId).toBe(
        'agt_claude_1'
      );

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
          title: 'v0.8.0 Release Fleet',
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

      expect(store.resolveWorkspaceRootState()).toBe('active_chat');
      const hostCache = store.getSnapshot().hostWorkspaces.host_macbook_pro!;
      expect(hostCache.messagesByAgent.agt_claude_1).toHaveLength(1);
      expect(hostCache.messagesByAgent.agt_claude_1?.[0]?.thinking).toBe('Checking mobile tests...');
      expect(hostCache.messagesByAgent.agt_claude_1?.[0]?.text).toBe('Updated relay handler.');
      expect(hostCache.messagesByAgent.agt_claude_1?.[0]?.diffIds).toEqual(['diff-call_diff_1']);
      expect(hostCache.diffsByAgent.agt_claude_1).toHaveLength(1);
      expect(hostCache.diffsByAgent.agt_claude_1?.[0]?.additions).toBe(2);
      expect(hostCache.diffsByAgent.agt_claude_1?.[0]?.deletions).toBe(1);
      expect(hostCache.activeSwarmByAgent.agt_claude_1?.workers).toHaveLength(1);
      expect(hostCache.pendingApprovalsByAgent.agt_claude_1).toHaveLength(1);
      expect(hostCache.pendingChoicesByAgent.agt_claude_1).toHaveLength(1);

      const approvalCard = hostCache.pendingApprovalsByAgent.agt_claude_1![0]!;
      const approvePromise = store.respondToToolApproval({
        approval: approvalCard,
        approved: true,
        rememberForSession: true
      });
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

      // Finish run_43 via E2EE-encrypted `relay.event` before dropping connection
      const finishEventPayload = await encryptE2eeEnvelope<EventEnvelope>(
        {
          projectId: 'proj_fugue',
          agentId: 'agt_claude_1',
          runId: 'run_43',
          seq: 14,
          timestamp: 1_760_000_100_014,
          payload: {
            type: 'run.finished',
            status: 'completed',
            totalUsage: {
              inputTokens: 120,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 64
            }
          }
        },
        { passphrase: relayPassphrase, deviceId: 'host_macbook_pro' }
      );
      const runFinishedSettled = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for encrypted run.finished')), 2000);
        const unsub = store.subscribe(() => {
          const st = store.getSnapshot().hostWorkspaces.host_macbook_pro?.agentsByProject.proj_fugue?.find(
            (a) => a.agentId === 'agt_claude_1'
          )?.lifecycleState;
          if (st === 'WAITING') {
            clearTimeout(timer);
            unsub();
            resolve();
          }
        });
      });
      activeWs!.pushServerFrame({
        type: 'relay.event',
        sourceDeviceId: 'host_macbook_pro',
        encryptedPayload: finishEventPayload
      } satisfies CloudRelayFrame);
      await runFinishedSettled;

      // Offline draft protection & State 3 'degraded' with resolved host display name in `lastUiError.params`
      activeWs!.dropServerSide('tunnel_offline');
      expect(store.resolveWorkspaceRootState()).toBe('degraded');
      await expect(store.sendPrompt('Steer architecture while in subway tunnel')).rejects.toThrow();
      expect(store.getActiveDraft()).toBe('Steer architecture while in subway tunnel');
      expect(store.getSnapshot().lastUiError?.code).toBe('ERR_HOST_OFFLINE');
      expect(store.getSnapshot().lastUiError?.params?.host).toBe('MacBook Pro 14');
      expect(store.getSnapshot().lastUiError?.params?.deviceName).toBe('MacBook Pro 14');
    });

    it('computes exponential reconnect backoff, relay URLs, QR pairing, and background unread badges', () => {
      expect(ALL_CLOUD_DEVICE_PLATFORMS).toContain('harmonyos');
      expect(ALL_CLOUD_DEVICE_PLATFORMS).toContain('harmonyos-pc');
      expect(ALL_CLOUD_SYNC_ITEM_KINDS).toContain('conversation_meta');

      expect(
        toRelayWebSocketUrl('https://fugue-cloud.ravokitor.com/', {
          deviceId: 'mob_1',
          accessToken: 'jwt_1'
        })
      ).toBe('wss://fugue-cloud.ravokitor.com/v1/relay?deviceId=mob_1&token=jwt_1');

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

  describe('4. v0.8 NTP Clock Calibration, Lock-Free Delta Sync & Subway LWW Anti-Regression', () => {
    it('calibrates NTP clock offset, strips thinking from synced assistant replies, tracks cross-device live generation, and rejects delayed subway LWW packets', async () => {
      const passphrase = 'v08-lockfree-delta-pass';
      const sharedSalt = randomBytes(16).toString('base64');
      const sharedKey = await deriveE2eeKeyMaterial(passphrase, sharedSalt);

      let serverSeq = 0;
      const serverClockMs = 1_765_000_050_000;
      const localSkewedClockMs = serverClockMs - 12_500; // Phone clock lags behind server by 12.5s!

      const serverItems = new Map<string, CloudSyncItemRecord>();
      const serverEvents: CloudSyncEventRecord[] = [];

      const makeCloudFetch = (): MobileFetchLike => async (url, init) => {
        if (url.endsWith('/v1/time')) {
          return createJsonResponse({ serverTimeMs: serverClockMs });
        }
        if (url.endsWith('/chat/completions')) {
          return createSseMockResponse([
            'data: {"choices":[{"delta":{"reasoning_content":"Verbose private chain-of-thought that MUST NOT sync to other devices..."}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"Clean final conclusion synced everywhere."}}],"finish_reason":"stop"}\n\n',
            'data: [DONE]\n\n'
          ]);
        }
        if (url.includes('/v1/delta/pull')) {
          const parsedUrl = new URL(url);
          const afterSeq = Number.parseInt(parsedUrl.searchParams.get('afterSeq') ?? '0', 10);
          const items = Array.from(serverItems.values()).filter((it) => it.seq > afterSeq);
          const events = serverEvents.filter((ev) => ev.seq > afterSeq);
          const resp: CloudDeltaPullResponse = {
            serverTimeMs: serverClockMs,
            latestSeq: serverSeq,
            hasMore: false,
            items,
            events
          };
          return createJsonResponse(resp);
        }
        if (url.endsWith('/v1/delta/push') && init?.method === 'POST') {
          const req = JSON.parse(init.body ?? '{}') as CloudDeltaPushRequest;
          const itemAcks: CloudDeltaPushResponse['itemAcks'] = [];
          const eventAcks: CloudDeltaPushResponse['eventAcks'] = [];

          for (const item of req.items ?? []) {
            const key = `${item.itemKind}:${item.itemKey}`;
            const existing = serverItems.get(key);
            const wins =
              !existing ||
              item.calibratedTsMs > existing.calibratedTsMs ||
              (item.calibratedTsMs === existing.calibratedTsMs &&
                item.deviceId >= existing.deviceId);
            if (wins) {
              serverSeq += 1;
              const stored: CloudSyncItemRecord = { ...item, seq: serverSeq };
              serverItems.set(key, stored);
              itemAcks.push({
                itemKind: item.itemKind,
                itemKey: item.itemKey,
                applied: true,
                seq: serverSeq,
                winnerTsMs: item.calibratedTsMs,
                winnerDeviceId: item.deviceId
              });
            } else {
              itemAcks.push({
                itemKind: item.itemKind,
                itemKey: item.itemKey,
                applied: false,
                seq: existing.seq,
                winnerTsMs: existing.calibratedTsMs,
                winnerDeviceId: existing.deviceId
              });
            }
          }

          for (const ev of req.events ?? []) {
            const dup = serverEvents.find((e) => e.eventId === ev.eventId);
            if (dup) {
              eventAcks.push({
                eventId: ev.eventId,
                accepted: false,
                deduplicated: true,
                seq: dup.seq
              });
            } else {
              serverSeq += 1;
              serverEvents.push({ ...ev, seq: serverSeq });
              eventAcks.push({
                eventId: ev.eventId,
                accepted: true,
                deduplicated: false,
                seq: serverSeq
              });
            }
          }

          const resp: CloudDeltaPushResponse = {
            ok: true,
            serverTimeMs: serverClockMs,
            latestSeq: serverSeq,
            itemAcks,
            eventAcks
          };
          return createJsonResponse(resp);
        }
        throw new Error(`Unexpected URL in delta sync test: ${url}`);
      };

      const authSession: CloudAuthSession = {
        accessToken: 'jwt_v08',
        refreshToken: 'ref_v08',
        expiresAt: serverClockMs + 3_600_000,
        serverUrl: 'https://fugue-cloud.ravokitor.com',
        user: {
          userId: 'usr_v08',
          email: 'v08@fugue.app',
          displayName: 'Architect',
          providers: ['email'],
          createdAt: serverClockMs
        }
      };

      let wsA: MockRelayWebSocket | null = null;
      let wsB: MockRelayWebSocket | null = null;

      let clockTickA = localSkewedClockMs;
      const deviceA = new MobileStore({
        deviceId: 'mob_iphone_a',
        deviceName: 'iPhone 16 Pro',
        platform: 'ios',
        autoReconnectRelay: false,
        now: () => clockTickA,
        fetchImpl: makeCloudFetch(),
        webSocketFactory: () => {
          wsA = new MockRelayWebSocket();
          return wsA;
        }
      });

      const deviceB = new MobileStore({
        deviceId: 'mob_iqoo_neo5',
        deviceName: 'iQOO Neo5',
        platform: 'android',
        autoReconnectRelay: false,
        now: () => serverClockMs,
        fetchImpl: makeCloudFetch(),
        webSocketFactory: () => {
          wsB = new MockRelayWebSocket();
          return wsB;
        }
      });

      deviceA.setAuthSession(authSession);
      deviceB.setAuthSession(authSession);
      wsA!.openServerSide();
      wsB!.openServerSide();

      // 1) NTP Clock Offset Calibration on skewed Device A
      const calibrated = await deviceA.calibrateClockWithServer();
      expect(calibrated.clockOffsetMs).toBe(12_500);
      expect(deviceA.calibratedNowMs()).toBe(serverClockMs);

      await deviceA.unlockE2eeAndSync(passphrase);
      await deviceB.unlockE2eeAndSync(passphrase);

      // 2) Device A configures DeepSeek and sends a General Chat prompt (producing local thinking + final text)
      deviceA.setDirectCredential('deepseek', 'ds_v08_shared_tok');
      clockTickA += 50;
      await deviceA.sendPrompt('Design lock-free multi-device sync');
      await deviceA.pushOutboxDeltas();

      // Local Device A keeps full thinking stream for local inspection
      const sessionOnA = deviceA.getActiveStandaloneSession()!;
      expect(sessionOnA.messages[1]?.thinking).toContain('Verbose private chain-of-thought');
      expect(sessionOnA.messages[1]?.text).toBe('Clean final conclusion synced everywhere.');

      // Inspect raw encrypted `message.assistant_result` event on cloud server -> thinking MUST be stripped!
      const assistantDeltaEvent = serverEvents.find(
        (e) => e.eventType === 'message.assistant_result'
      )!;
      expect(assistantDeltaEvent).toBeDefined();
      const rawSyncedAssistant = await decryptE2eeEnvelope<
        Record<string, unknown> & SyncedConversationMessagePayload
      >(assistantDeltaEvent.envelope, passphrase);
      expect(rawSyncedAssistant.text).toBe('Clean final conclusion synced everywhere.');
      expect('thinking' in rawSyncedAssistant).toBe(false);
      expect('toolSteps' in rawSyncedAssistant).toBe(false);

      // 3) Device B pulls delta -> automatically receives DeepSeek API key + stripped General Chat conversation!
      await deviceB.pullRemoteDeltas();
      expect(deviceB.getSnapshot().directCredentials.deepseek?.apiKey).toBe('ds_v08_shared_tok');
      const syncedOnB = deviceB
        .getSnapshot()
        .standaloneSessions.find((s) => s.sessionId === sessionOnA.sessionId)!;
      expect(syncedOnB).toBeDefined();
      expect(syncedOnB.messages).toHaveLength(2);
      expect(syncedOnB.messages[1]?.thinking).toBeUndefined();
      expect(syncedOnB.messages[1]?.text).toBe('Clean final conclusion synced everywhere.');

      // 4) Real-time WebSocket `sync.delta`: cross-device generating indicator (`正在其他设备生成回复…`) & lock-free ordering!
      const liveUserEnv = await encryptE2eeEnvelope<SyncedConversationMessagePayload>(
        {
          messageId: 'msg_live_u2',
          conversationId: sessionOnA.sessionId,
          role: 'user',
          text: 'Follow-up from MateBook X Pro',
          modelId: 'deepseek-reasoner',
          calibratedTsMs: serverClockMs + 500,
          sourceDeviceId: 'desk_harmony_pc'
        },
        {
          passphrase,
          deviceId: 'desk_harmony_pc',
          kdfSaltBase64: sharedSalt,
          cachedKey: sharedKey
        }
      );

      await deviceB.ingestSyncDeltaFrame({
        type: 'sync.delta',
        serverTimeMs: serverClockMs + 505,
        latestSeq: serverSeq + 1,
        sourceDeviceId: 'desk_harmony_pc',
        events: [
          {
            seq: serverSeq + 1,
            eventId: 'msg_live_u2',
            conversationId: sessionOnA.sessionId,
            eventType: 'message.user',
            calibratedTsMs: serverClockMs + 500,
            deviceId: 'desk_harmony_pc',
            envelope: liveUserEnv
          }
        ]
      });
      expect(deviceB.isSessionGeneratingOnOtherDevice(sessionOnA.sessionId)).toBe(true);
      expect(
        deviceB.getSnapshot().remoteGeneratingBySessionId[sessionOnA.sessionId]?.deviceId
      ).toBe('desk_harmony_pc');

      const liveAssistantEnv = await encryptE2eeEnvelope<SyncedConversationMessagePayload>(
        {
          messageId: 'msg_live_a2',
          conversationId: sessionOnA.sessionId,
          role: 'assistant',
          text: 'Instant cross-device answer delivered.',
          modelId: 'deepseek-reasoner',
          calibratedTsMs: serverClockMs + 900,
          sourceDeviceId: 'desk_harmony_pc'
        },
        {
          passphrase,
          deviceId: 'desk_harmony_pc',
          kdfSaltBase64: sharedSalt,
          cachedKey: sharedKey
        }
      );

      await deviceB.ingestSyncDeltaFrame({
        type: 'sync.delta',
        serverTimeMs: serverClockMs + 905,
        latestSeq: serverSeq + 2,
        sourceDeviceId: 'desk_harmony_pc',
        events: [
          {
            seq: serverSeq + 2,
            eventId: 'msg_live_a2',
            conversationId: sessionOnA.sessionId,
            eventType: 'message.assistant_result',
            calibratedTsMs: serverClockMs + 900,
            deviceId: 'desk_harmony_pc',
            envelope: liveAssistantEnv
          }
        ]
      });
      expect(deviceB.isSessionGeneratingOnOtherDevice(sessionOnA.sessionId)).toBe(false);
      const updatedSessionOnB = deviceB
        .getSnapshot()
        .standaloneSessions.find((s) => s.sessionId === sessionOnA.sessionId)!;
      expect(updatedSessionOnB.messages).toHaveLength(4);
      expect(updatedSessionOnB.messages[3]?.text).toBe('Instant cross-device answer delivered.');

      // 5) Subway / High-Speed-Rail Per-Item LWW Anti-Regression (t=2000 exists -> t=1000 rejected -> t=3000 wins!)
      const makePrefItem = async (
        seq: number,
        ts: number,
        tint: 'mist' | 'paper' | 'oled',
        devId: string
      ): Promise<CloudSyncItemRecord> => ({
        seq,
        itemKind: 'preference',
        itemKey: 'themeTint',
        calibratedTsMs: ts,
        deviceId: devId,
        envelope: await encryptE2eeEnvelope<SyncedPreferenceItemPayload>(
          { key: 'themeTint', value: tint, updatedAt: ts },
          {
            passphrase,
            deviceId: devId,
            kdfSaltBase64: sharedSalt,
            cachedKey: sharedKey,
            now: ts
          }
        )
      });

      // Establish baseline at calibratedTsMs = 2000 ('mist')
      await deviceB.ingestSyncDeltaFrame({
        type: 'sync.delta',
        serverTimeMs: serverClockMs + 1_000,
        latestSeq: serverSeq + 10,
        sourceDeviceId: 'desk_mac',
        items: [await makePrefItem(serverSeq + 10, 2_000, 'mist', 'desk_mac')]
      });
      expect(deviceB.getSnapshot().themeTint).toBe('mist');

      // Delayed offline subway packet arrives with older calibratedTsMs = 1000 ('paper') -> MUST BE IGNORED!
      await deviceB.ingestSyncDeltaFrame({
        type: 'sync.delta',
        serverTimeMs: serverClockMs + 1_100,
        latestSeq: serverSeq + 11,
        sourceDeviceId: 'mob_subway_old',
        items: [await makePrefItem(serverSeq + 11, 1_000, 'paper', 'mob_subway_old')]
      });
      expect(deviceB.getSnapshot().themeTint).toBe('mist');

      // Newer calibratedTsMs = 3000 ('oled') arrives -> WINS!
      await deviceB.ingestSyncDeltaFrame({
        type: 'sync.delta',
        serverTimeMs: serverClockMs + 1_200,
        latestSeq: serverSeq + 12,
        sourceDeviceId: 'desk_win',
        items: [await makePrefItem(serverSeq + 12, 3_000, 'oled', 'desk_win')]
      });
      expect(deviceB.getSnapshot().themeTint).toBe('oled');
    });
  });

  describe('5. v0.8 Queued Mid-Run Prompts, Zero-Account LAN Direct, Model Fetch, 7-Platform Devices, APK Update & Log Redaction', () => {
    it('supports mid-run prompt queuing (retract, steer, send-now, auto-dequeue) over zero-account LAN direct JSON-RPC', async () => {
      const parsedLan = parseLanPairingUri(
        'fugue://lan?host=10.0.0.42&port=54321&token=lan_tok_secret&name=StudioMac'
      );
      expect(parsedLan).toEqual({
        host: '10.0.0.42',
        port: 54321,
        token: 'lan_tok_secret',
        name: 'StudioMac',
        protocol: 'http'
      });
      expect(parseLanPairingUri('host.lan.local:54321')).toMatchObject({
        host: 'host.lan.local',
        port: 54321,
        protocol: 'http'
      });

      const lanRpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
      const lanFetch: MobileFetchLike = async (url, init) => {
        if (url === 'http://10.0.0.42:54321/rpc' && init?.method === 'POST') {
          expect(init.headers?.Authorization).toBe('Bearer lan_tok_secret');
          const rpc = JSON.parse(init.body ?? '{}') as {
            id: string;
            method: string;
            params: Record<string, unknown>;
          };
          lanRpcCalls.push({ method: rpc.method, params: rpc.params });

          if (rpc.method === 'project.list') {
            return createJsonResponse({
              jsonrpc: '2.0',
              id: rpc.id,
              result: [
                {
                  projectId: 'proj_lan',
                  name: 'Fugue Studio',
                  workspaceRoot: '/workspace/studio',
                  createdAt: 1_765_000_000_000
                }
              ]
            });
          }
          if (rpc.method === 'acp.listAgents') {
            return createJsonResponse({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                agents: [
                  { id: 'claude-code', presetId: 'claude-code', displayName: 'Claude Code', available: true },
                  { id: 'dsh', presetId: 'dsh', displayName: 'DSH', available: true }
                ]
              }
            });
          }
          if (rpc.method === 'bridge.listStatus') {
            return createJsonResponse({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { bridges: [] }
            });
          }
          if (rpc.method === 'agent.list') {
            return createJsonResponse({
              jsonrpc: '2.0',
              id: rpc.id,
              result: [
                {
                  agentId: 'agt_lan_1',
                  projectId: 'proj_lan',
                  displayName: 'Studio Claude',
                  engineType: 'acp:claude-code',
                  modelId: 'claude-sonnet-4-5',
                  isolationMode: 'shared_tree',
                  lifecycleState: 'WORKING',
                  createdAt: 1_765_000_000_000
                }
              ]
            });
          }
          if (rpc.method === 'session.getHistory') {
            return createJsonResponse({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                projectId: 'proj_lan',
                agentId: 'agt_lan_1',
                latestSeq: 2,
                messages: [
                  {
                    id: 'm_lan_1',
                    projectId: 'proj_lan',
                    agentId: 'agt_lan_1',
                    runId: 'run_lan_1',
                    role: 'assistant',
                    turn: 1,
                    text: 'Refactoring module...',
                    createdAt: 1_765_000_000_100
                  }
                ],
                inspectorTurns: [],
                pendingApprovals: [],
                pendingChoices: []
              }
            });
          }
          if (rpc.method === 'swarm.getSession') {
            return createJsonResponse({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { swarm: null }
            });
          }
          if (rpc.method === 'session.send') {
            return createJsonResponse({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { accepted: true, queued: false }
            });
          }
          if (rpc.method === 'session.abort') {
            return createJsonResponse({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { ok: true, aborted: true }
            });
          }
        }
        if (url.startsWith('http://10.0.0.42:54321/events')) {
          return createSseMockResponse([': connected\n\n']);
        }
        throw new Error(`Unexpected LAN URL: ${url}`);
      };

      const store = new MobileStore({
        deviceId: 'mob_lan_tester',
        platform: 'android',
        fetchImpl: lanFetch
      });

      // Connect via `fugue://lan` QR with ZERO cloud account login!
      await store.pairWithDesktopQr(
        'fugue://lan?host=10.0.0.42&port=54321&token=lan_tok_secret&name=StudioMac'
      );
      expect(store.getSnapshot().authSession).toBeNull();
      expect(store.getSnapshot().lanHosts).toHaveLength(1);
      expect(store.getSnapshot().hostDevices[0]?.transport).toBe('lan');
      expect(store.getSnapshot().hostDevices[0]?.name).toBe('StudioMac');
      expect(store.getSnapshot().selectedNodeId).toBe('lan_10.0.0.42_54321');
      expect(store.isTargetRunning()).toBe(true);

      // 1) Sending prompts while target is WORKING enqueues them instead of interrupting!
      const q1 = await store.sendPrompt('Tighten button spacing by 4pt');
      const q2 = await store.sendPrompt('Also verify dark theme contrast');
      expect(q1.enqueued).toBe(true);
      expect(q2.enqueued).toBe(true);
      expect(store.getActiveQueuedPrompts()).toHaveLength(2);

      // 2) `retractQueuedPrompt` removes from queue and restores text back into active draft!
      store.retractQueuedPrompt(q2.queueId!);
      expect(store.getActiveQueuedPrompts()).toHaveLength(1);
      expect(store.getActiveDraft()).toBe('Also verify dark theme contrast');
      store.setDraftForActiveTarget('');

      // 3) `convertQueuedToSteer` injects live mid-run steering without calling `session.abort`!
      const abortCountBeforeSteer = lanRpcCalls.filter((c) => c.method === 'session.abort').length;
      await store.convertQueuedToSteer(q1.queueId!);
      expect(store.getActiveQueuedPrompts()).toHaveLength(0);
      expect(lanRpcCalls.filter((c) => c.method === 'session.abort')).toHaveLength(
        abortCountBeforeSteer
      );
      expect(
        lanRpcCalls.some(
          (c) => c.method === 'session.send' && c.params.prompt === 'Tighten button spacing by 4pt'
        )
      ).toBe(true);

      // 4) `sendQueuedPromptNow` aborts active run and dispatches immediately
      const q3 = await store.sendPrompt('Switch immediately to Mist palette');
      expect(q3.enqueued).toBe(true);
      await store.sendQueuedPromptNow(q3.queueId!);
      expect(lanRpcCalls.some((c) => c.method === 'session.abort')).toBe(true);
      expect(
        lanRpcCalls.some(
          (c) => c.method === 'session.send' && c.params.prompt === 'Switch immediately to Mist palette'
        )
      ).toBe(true);

      // 5) Auto-dequeue on `run.finished`: restart run, queue prompt, then emit `run.finished`
      store.ingestRemoteEvent('lan_10.0.0.42_54321', {
        projectId: 'proj_lan',
        agentId: 'agt_lan_1',
        runId: 'run_lan_2',
        seq: 3,
        timestamp: 1_765_000_000_500,
        payload: {
          type: 'run.started',
          modelId: 'claude-sonnet-4-5',
          workspaceRoot: '/workspace/studio'
        }
      });
      const q4 = await store.sendPrompt('Auto-run Vitest after refactor finishes');
      expect(q4.enqueued).toBe(true);
      expect(store.getActiveQueuedPrompts()).toHaveLength(1);

      store.ingestRemoteEvent('lan_10.0.0.42_54321', {
        projectId: 'proj_lan',
        agentId: 'agt_lan_1',
        runId: 'run_lan_2',
        seq: 4,
        timestamp: 1_765_000_000_900,
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: {
            inputTokens: 100,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 50
          }
        }
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(store.getActiveQueuedPrompts()).toHaveLength(0);
      expect(
        lanRpcCalls.some(
          (c) =>
            c.method === 'session.send' &&
            c.params.prompt === 'Auto-run Vitest after refactor finishes'
        )
      ).toBe(true);
    });

    it('fetches provider models, revokes 7-platform account devices, checks GitHub Android APK updates, and caps/redacts 100 diagnostic logs', async () => {
      const revokedIds: string[] = [];
      const allPlatformDevices: CloudDeviceSummary[] = [
        {
          deviceId: 'mob_self_iqoo',
          name: 'iQOO Neo5',
          platform: 'android',
          isHostNode: false,
          online: true,
          lastSeenAt: 1_765_000_009_000,
          activeRunCount: 0,
          engines: []
        },
        {
          deviceId: 'host_mac_14',
          name: 'MacBook Pro 14',
          platform: 'macos',
          isHostNode: true,
          online: true,
          lastSeenAt: 1_765_000_008_000,
          activeRunCount: 2,
          engines: [{ engineType: 'acp:claude-code', displayName: 'Claude Code', available: true }]
        },
        {
          deviceId: 'host_win_vm',
          name: 'VM-WIN11',
          platform: 'windows',
          isHostNode: true,
          online: false,
          lastSeenAt: 1_765_000_004_000,
          activeRunCount: 0,
          engines: []
        },
        {
          deviceId: 'host_linux_box',
          name: 'Linux Workstation',
          platform: 'linux',
          isHostNode: true,
          online: true,
          lastSeenAt: 1_765_000_007_000,
          activeRunCount: 0,
          engines: []
        },
        {
          deviceId: 'mob_iphone_16',
          name: 'iPhone 16 Pro',
          platform: 'ios',
          isHostNode: false,
          online: true,
          lastSeenAt: 1_765_000_006_000,
          activeRunCount: 0,
          engines: []
        },
        {
          deviceId: 'mob_mate_60',
          name: 'Mate 60 Pro',
          platform: 'harmonyos',
          isHostNode: false,
          online: false,
          lastSeenAt: 1_765_000_003_000,
          activeRunCount: 0,
          engines: []
        },
        {
          deviceId: 'host_matebook_x',
          name: 'MateBook X Pro',
          platform: 'harmonyos-pc',
          isHostNode: true,
          online: true,
          lastSeenAt: 1_765_000_007_500,
          activeRunCount: 1,
          engines: []
        }
      ];

      const mockFetch: MobileFetchLike = async (url, init) => {
        if (url === 'https://api.deepseek.com/v1/models') {
          return createJsonResponse({
            data: [{ id: 'deepseek-reasoner' }, { id: 'deepseek-chat' }]
          });
        }
        if (url === 'https://api.anthropic.com/v1/models') {
          return createJsonResponse({ error: 'not_found' }, 404);
        }
        if (url === 'https://generativelanguage.googleapis.com/v1beta/models') {
          return createJsonResponse({
            models: [
              {
                name: 'models/gemini-2.5-pro',
                displayName: 'Gemini 2.5 Pro',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/text-embedding-004',
                displayName: 'Embedding 004',
                supportedGenerationMethods: ['embedContent']
              }
            ]
          });
        }
        if (url.endsWith('/v1/devices') && (!init?.method || init.method === 'GET')) {
          return createJsonResponse({ devices: allPlatformDevices });
        }
        if (url.includes('/v1/devices/') && init?.method === 'DELETE') {
          const id = decodeURIComponent(url.split('/v1/devices/')[1] ?? '');
          revokedIds.push(id);
          return createJsonResponse({ ok: true, deviceId: id });
        }
        if (url === 'https://api.github.com/repos/yoyoweny/Fugue/releases/latest') {
          return createJsonResponse({
            tag_name: 'v0.8.1',
            html_url: 'https://github.com/yoyoweny/Fugue/releases/tag/v0.8.1',
            body: 'Refined 4 micro-tinted themes and lock-free sync.',
            assets: [
              {
                name: 'Fugue-Go-v0.8.1-android.apk',
                browser_download_url:
                  'https://github.com/yoyoweny/Fugue/releases/download/v0.8.1/Fugue-Go-v0.8.1-android.apk',
                size: 40_265_318,
                digest: `sha256:${'a'.repeat(64)}`,
                content_type: 'application/vnd.android.package-archive'
              }
            ]
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      };

      // A) DirectProviderClient.fetchModels across OpenAI-compat, Anthropic 404 fallback & Gemini filter
      const directClient = new DirectProviderClient({ fetchImpl: mockFetch });
      const anthropicFallback = await directClient.fetchModels({
        slotId: 'anthropic',
        provider: 'anthropic',
        dialect: 'anthropic-messages',
        apiKey: 'ant_proxy_tok',
        updatedAt: 100
      });
      expect(anthropicFallback.some((m) => m.modelId === 'claude-sonnet-4-5')).toBe(true);

      const geminiModels = await directClient.fetchModels({
        slotId: 'gemini',
        provider: 'gemini',
        dialect: 'gemini-native',
        apiKey: 'gem_demo_tok',
        updatedAt: 100
      });
      expect(geminiModels.map((m) => m.modelId)).toEqual(['gemini-2.5-pro']);

      const store = new MobileStore({
        deviceId: 'mob_self_iqoo',
        deviceName: 'iQOO Neo5',
        platform: 'android',
        autoReconnectRelay: false,
        fetchImpl: mockFetch,
        webSocketFactory: () => new MockRelayWebSocket()
      });

      store.setDirectCredential('deepseek', 'ds_live_tok');
      const fetchedDs = await store.fetchModelsForProvider('deepseek');
      expect(fetchedDs).toHaveLength(2);
      const probe = await store.testProviderConnection('deepseek');
      expect(probe.ok).toBe(true);
      expect(probe.modelCount).toBe(2);

      // B) 7-platform account device listing (online-first) & DELETE /v1/devices/:id revocation
      store.setAuthSession({
        accessToken: 'jwt_devices',
        refreshToken: 'ref_devices',
        expiresAt: Date.now() + 3_600_000,
        serverUrl: 'https://fugue-cloud.ravokitor.com',
        user: {
          userId: 'u_7',
          email: 'multi@fugue.app',
          displayName: 'Multi-Device User',
          providers: ['github'],
          createdAt: 1_765_000_000_000
        }
      });

      const devices = await store.refreshAccountDevices();
      expect(devices).toHaveLength(7);
      // Online devices sorted ahead of offline devices!
      expect(devices[0]?.online).toBe(true);
      expect(devices[devices.length - 1]?.online).toBe(false);
      // `hostDevices` filters only `isHostNode && deviceId !== self` (4 desktop/HarmonyOS-PC hosts)
      expect(store.getSnapshot().hostDevices).toHaveLength(4);

      await store.revokeAccountDevice('host_win_vm');
      expect(revokedIds).toEqual(['host_win_vm']);
      expect(store.getSnapshot().accountDevices.some((d) => d.deviceId === 'host_win_vm')).toBe(
        false
      );
      expect(store.getSnapshot().hostDevices.some((d) => d.deviceId === 'host_win_vm')).toBe(
        false
      );
      await expect(store.revokeAccountDevice('mob_self_iqoo')).rejects.toThrow();

      // C) Android GitHub Release APK Update Check (including `apkSizeBytes`)
      expect(compareSemverVersions('0.8.1', '0.8.0')).toBe(1);
      expect(compareSemverVersions('v0.8.0', '0.8.0')).toBe(0);
      const updateInfo = await store.checkAndroidAppUpdate('0.8.0');
      expect(updateInfo.hasUpdate).toBe(true);
      expect(updateInfo.latestVersion).toBe('0.8.1');
      expect(updateInfo.apkSizeBytes).toBe(40_265_318);
      expect(updateInfo.apkDownloadUrl).toContain('Fugue-Go-v0.8.1-android.apk');

      // D) 100-entry Diagnostic Log Ring Buffer & Secret Redaction
      const secretPrefixKey = `${'s' + 'k'}-liveDemoSecret99887766`;
      expect(
        redactDiagnosticText(
          `GET wss://fugue-cloud.ravokitor.com/v1/relay?token=jwt_query_999 Authorization: Bearer bearer_tok_888 {"apiKey":"json_secret_777"} ${secretPrefixKey}`
        )
      ).not.toContain('jwt_query_999');

      for (let i = 0; i < 125; i += 1) {
        store.appendDiagnosticLog({
          category: 'provider',
          level: 'warn',
          summary: `Attempt #${i} Authorization: Bearer secret_bearer_${i}`,
          detail: `url=https://host.lan.local:54321/events?token=lan_secret_${i} key=${secretPrefixKey}`
        });
      }

      const logs = store.getSnapshot().diagnosticLogs;
      expect(logs).toHaveLength(100);
      expect(logs[0]?.summary).toContain('Attempt #25');
      expect(logs[99]?.summary).toContain('Attempt #124');

      const report = store.exportDiagnosticsReport();
      expect(report).not.toContain('secret_bearer_');
      expect(report).not.toContain('lan_secret_');
      expect(report).not.toContain('liveDemoSecret99887766');
      expect(report).toContain('[REDACTED]');
    });
  });

  describe('6. v0.8 Pure-TS Rich Markdown AST, LaTeX Prettifier, Localized /compact & Clean Stream Error Recovery', () => {
    it('parses headings, inline formatting, nested task lists, tables, $$ and \\[...\\] math blocks, tokenizes TypeScript, and localizes /compact & stream errors without raw English leakage', async () => {
      const md = [
        '# Fugue Go Architecture',
        '',
        'Supports **bold**, `inline_code`, [docs](https://fugue.app), and $\\alpha + \\beta \\leq 1$.',
        '',
        '- [x] Zero-account LAN pairing',
        '  - [ ] Nested checklist item',
        '',
        '| Theme | Contrast |',
        '| :--- | ---: |',
        '| Graphite | 15.4 |',
        '| Mist | 14.8 |',
        '',
        '$$',
        '\\Delta t \\approx 0',
        '$$',
        '',
        '\\[ E = mc^2 \\]',
        '',
        '\\[',
        '\\sum_{i=1}^n i',
        '\\]',
        '',
        '```ts',
        'export const version = 8;',
        '```'
      ].join('\n');

      const ast = parseMarkdownAst(md);
      expect(ast.some((b) => b.type === 'heading' && b.level === 1)).toBe(true);
      expect(ast.some((b) => b.type === 'paragraph')).toBe(true);

      const listBlock = ast.find((b) => b.type === 'list');
      expect(listBlock?.type).toBe('list');
      if (listBlock?.type === 'list') {
        expect(listBlock.items[0]?.checked).toBe(true);
        expect(listBlock.items[0]?.items[0]?.checked).toBe(false);
      }

      const tableBlock = ast.find((b) => b.type === 'table');
      expect(tableBlock?.type).toBe('table');
      if (tableBlock?.type === 'table') {
        expect(tableBlock.headers).toHaveLength(2);
        expect(tableBlock.alignments).toEqual(['left', 'right']);
        expect(tableBlock.rows).toHaveLength(2);
      }

      const mathBlocks = ast.filter((b) => b.type === 'math_block');
      expect(mathBlocks).toHaveLength(3);
      expect(prettifyLatexMath('\\alpha + \\beta')).toContain('α');

      const codeBlock = ast.find((b) => b.type === 'code_block');
      expect(codeBlock?.type).toBe('code_block');
      if (codeBlock?.type === 'code_block') {
        expect(detectSyntaxLanguage(codeBlock.language)).toBe('typescript');
        const tokenLines = tokenizeCodeBlock(codeBlock.code, codeBlock.language);
        expect(tokenLines[0]?.some((t) => t.type === 'keyword' && t.text === 'export')).toBe(true);
        expect(tokenLines[0]?.some((t) => t.type === 'number' && t.text === '8')).toBe(true);
      }

      // Localized `/compact` system message & clean error recovery (no hardcoded 'Request failed: ...' text!)
      let nextHttpStatus = 200;
      const compactAndErrFetch: MobileFetchLike = async () => {
        if (nextHttpStatus !== 200) {
          return createJsonResponse({ error: { message: 'Rate limit exceeded' } }, nextHttpStatus);
        }
        return createSseMockResponse([
          'data: {"choices":[{"delta":{"content":"Ack."}}],"finish_reason":"stop"}\n\n',
          'data: [DONE]\n\n'
        ]);
      };

      const localStore = new MobileStore({
        deviceId: 'mob_i18n_check',
        fetchImpl: compactAndErrFetch
      });
      localStore.setDirectCredential('deepseek', 'ds_tok_check');
      localStore.setPreferences({ localePreference: 'zh-CN' });
      await localStore.sendPrompt('First message');
      await localStore.sendPrompt('/compact');
      const zhMsgs = localStore.getActiveStandaloneSession()!.messages;
      expect(zhMsgs[zhMsgs.length - 1]?.text).toBe('上下文已压缩（保留最近 2 轮对话）');

      localStore.setPreferences({ localePreference: 'en' });
      await localStore.sendPrompt('/compact');
      const enMsgs = localStore.getActiveStandaloneSession()!.messages;
      expect(enMsgs[enMsgs.length - 1]?.text).toBe('Context compacted (kept recent 3 turns).');

      // Direct stream HTTP 429 error leaves assistant text '' (no raw English 'Request failed:') and sets structured ERR_RATE_LIMIT
      nextHttpStatus = 429;
      await localStore.sendPrompt('Trigger 429');
      const afterErrMsgs = localStore.getActiveStandaloneSession()!.messages;
      const errAssistantMsg = afterErrMsgs[afterErrMsgs.length - 1]!;
      expect(errAssistantMsg.kind).toBe('error');
      expect(errAssistantMsg.text).toBe('');
      expect(localStore.getSnapshot().lastUiError?.code).toBe('ERR_RATE_LIMIT');
    });
  });

  describe('7. Cloud Server URL Normalization & Silent Hydration Placeholder Upgrade', () => {
    it('normalizes http/https/ws/wss/IPv4/localhost cloud URLs and silently upgrades persisted placeholder URLs on hydrateFromStorage', async () => {
      expect(PLACEHOLDER_CLOUD_SERVER_URL).toBe('https://fugue-cloud.ravokitor.com');
      expect(normalizeCloudServerUrl('http://10.0.0.8:8787/')).toBe('http://10.0.0.8:8787');
      expect(normalizeCloudServerUrl('ws://10.0.0.8:8787///')).toBe('http://10.0.0.8:8787');
      expect(normalizeCloudServerUrl('10.0.0.8:8787')).toBe('http://10.0.0.8:8787');
      expect(normalizeCloudServerUrl('localhost:8787/')).toBe('http://localhost:8787');
      expect(normalizeCloudServerUrl('wss://sync.example.com/')).toBe('https://sync.example.com');
      expect(normalizeCloudServerUrl('sync.example.com/')).toBe('https://sync.example.com');

      expect(
        toRelayWebSocketUrl('http://10.0.0.8:8787/', {
          deviceId: 'mob_http_test',
          accessToken: 'tok_http_1'
        })
      ).toBe('ws://10.0.0.8:8787/v1/relay?deviceId=mob_http_test&token=tok_http_1');

      const httpQr = parseDesktopPairingQr(
        'fugue://pair?server=http%3A%2F%2F10.0.0.8%3A8787%2F&token=pair_http&deviceId=host_mac'
      );
      expect(httpQr.serverUrl).toBe('http://10.0.0.8:8787');
      expect(httpQr.pairingToken).toBe('pair_http');

      const httpJsonQr = parseDesktopPairingQr(
        JSON.stringify({
          serverUrl: 'http://10.0.0.8:8787/',
          pairingToken: 'pair_json_http',
          deviceId: 'host_win'
        })
      );
      expect(httpJsonQr.serverUrl).toBe('http://10.0.0.8:8787');

      // Pure helper upgrade rules
      expect(
        resolveHydratedCloudServerUrl('https://fugue-cloud.ravokitor.com/', 'http://10.0.0.8:8787/')
      ).toBe('http://10.0.0.8:8787');
      expect(
        resolveHydratedCloudServerUrl(
          'https://private-cloud.example.org/',
          'http://10.0.0.8:8787/'
        )
      ).toBe('https://private-cloud.example.org');

      // Storage hydration silent auto-upgrade across BOTH persisted state and persisted auth session
      const storage = new InMemoryMobileStorage();
      storage.setItem(
        'fugue.mobile.state.v080',
        JSON.stringify({
          serverUrl: 'https://fugue-cloud.ravokitor.com',
          themeTint: 'mist'
        })
      );
      storage.setItem(
        'fugue.mobile.session.v080',
        JSON.stringify({
          accessToken: 'jwt_legacy_saved',
          refreshToken: 'ref_legacy_saved',
          expiresAt: Date.now() + 3_600_000,
          serverUrl: 'https://fugue-cloud.ravokitor.com',
          user: {
            userId: 'usr_up',
            email: 'upgrade@fugue.app',
            displayName: 'Upgraded User',
            providers: ['email'],
            createdAt: 1_765_000_000_000
          }
        } satisfies CloudAuthSession)
      );

      const openedWsUrls: string[] = [];
      const upgradedStore = new MobileStore({
        deviceId: 'mob_upgrade_1',
        serverUrl: 'http://10.0.0.8:8787',
        autoReconnectRelay: false,
        storage,
        webSocketFactory: (url) => {
          openedWsUrls.push(url);
          return new MockRelayWebSocket();
        }
      });

      await upgradedStore.hydrateFromStorage();
      expect(upgradedStore.getSnapshot().serverUrl).toBe('http://10.0.0.8:8787');
      expect(upgradedStore.getSnapshot().authSession?.serverUrl).toBe('http://10.0.0.8:8787');
      expect(upgradedStore.getCloudApiClient().getServerUrl()).toBe('http://10.0.0.8:8787');
      expect(openedWsUrls[0]).toBe(
        'ws://10.0.0.8:8787/v1/relay?deviceId=mob_upgrade_1&token=jwt_legacy_saved'
      );

      // Non-placeholder custom URL in storage must NOT be overwritten
      const customStorage = new InMemoryMobileStorage();
      customStorage.setItem(
        'fugue.mobile.state.v080',
        JSON.stringify({
          serverUrl: 'https://custom-sync.example.org'
        })
      );
      customStorage.setItem(
        'fugue.mobile.session.v080',
        JSON.stringify({
          accessToken: 'jwt_custom',
          refreshToken: 'ref_custom',
          expiresAt: Date.now() + 3_600_000,
          serverUrl: 'https://custom-sync.example.org',
          user: {
            userId: 'usr_cust',
            email: 'custom@fugue.app',
            displayName: 'Custom User',
            providers: ['email'],
            createdAt: 1_765_000_000_000
          }
        } satisfies CloudAuthSession)
      );
      const customWsUrls: string[] = [];
      const customStore = new MobileStore({
        deviceId: 'mob_custom_1',
        serverUrl: 'http://10.0.0.8:8787',
        autoReconnectRelay: false,
        storage: customStorage,
        webSocketFactory: (url) => {
          customWsUrls.push(url);
          return new MockRelayWebSocket();
        }
      });
      await customStore.hydrateFromStorage();
      expect(customStore.getSnapshot().serverUrl).toBe('https://custom-sync.example.org');
      expect(customStore.getSnapshot().authSession?.serverUrl).toBe(
        'https://custom-sync.example.org'
      );
      expect(customWsUrls[0]).toBe(
        'wss://custom-sync.example.org/v1/relay?deviceId=mob_custom_1&token=jwt_custom'
      );
    });

    it('streams split LAN SSE chunks progressively via openProgressiveXhrSse while readyState=3 before EOF', async () => {
      const { openProgressiveXhrSse } = await import('./direct/sse-parser');
      type XhrMock = import('./direct/sse-parser').ProgressiveXhrLike;
      const frames: Array<{ event?: string; data: string }> = [];
      let aborted = false;
      const holder: { xhr?: XhrMock } = {};

      const handle = openProgressiveXhrSse('http://127.0.0.1:19877/events', {
        headers: { Authorization: 'Bearer lan_tok' },
        xhrFactory: () => {
          const mock: XhrMock = {
            readyState: 0,
            status: 0,
            responseText: '',
            onreadystatechange: null,
            onprogress: null,
            onerror: null,
            open() {
              this.readyState = 1;
            },
            setRequestHeader() {},
            send() {},
            abort() {
              aborted = true;
            }
          };
          holder.xhr = mock;
          return mock;
        },
        onEvent: (ev) => frames.push(ev)
      });

      expect(holder.xhr).toBeDefined();
      const xhr = holder.xhr!;
      xhr.readyState = 3;
      xhr.status = 200;
      xhr.responseText = 'data: {"seq":1,"type":"plan.updated"}\n\ndata: {"seq":2';
      xhr.onprogress?.();
      expect(frames).toHaveLength(1);
      expect(frames[0]?.data).toBe('{"seq":1,"type":"plan.updated"}');

      xhr.responseText += ',"type":"tool.approval_required"}\n\n';
      xhr.onprogress?.();
      expect(frames).toHaveLength(2);
      expect(frames[1]?.data).toBe('{"seq":2,"type":"tool.approval_required"}');

      handle.close();
      expect(aborted).toBe(true);
    });

    it('wires installMobileE2eeCsprng and formats E2EE errors honestly without generic fallbacks', async () => {
      expect(installMobileE2eeCsprng(null)).toBe(false);
      let calls = 0;
      const installed = installMobileE2eeCsprng({
        getRandomBytes: (len) => {
          calls += 1;
          return new Uint8Array(randomBytes(len));
        }
      });
      expect(installed).toBe(true);
      try {
        const env = await encryptE2eeEnvelope({ ok: true }, { passphrase: 'hermes-test-passphrase', deviceId: 'mob_1' });
        expect(calls).toBeGreaterThan(0);
        expect(await decryptE2eeEnvelope<{ ok: boolean }>(env, 'hermes-test-passphrase')).toEqual({ ok: true });
      } finally {
        setE2eeRandomBytesProvider(null);
      }

      const zhWebCrypto = formatLocalizedErrorMessage(
        new E2eeCryptoError('WEBCRYPTO_UNAVAILABLE', 'crypto missing'),
        'zh-CN'
      );
      expect(zhWebCrypto).toContain('随机数能力');
      expect(zhWebCrypto).not.toContain('检查网络或配置');

      const zhWrongPass = formatLocalizedErrorMessage(
        new E2eeCryptoError('DECRYPTION_FAILED', 'bad key'),
        'zh-CN'
      );
      expect(zhWrongPass).toContain('同步密码不正确');
    });

    it('sends deviceId+platform on QR redeem, auto-refreshes host on connect/reconnect, and surfaces locked E2EE banner state', async () => {
      let redeemBody: Record<string, unknown> | undefined;
      const sockets: MockRelayWebSocket[] = [];
      let historyMsgText = 'Initial host reply';

      const store = new MobileStore({
        deviceId: 'mob_android_5c',
        deviceName: 'vivo V2055A',
        platform: 'android',
        autoReconnectRelay: false,
        encryptRelayRpc: false,
        fetchImpl: async (url, init) => {
          if (url.endsWith('/v1/auth/pair/redeem')) {
            redeemBody = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
            return createJsonResponse({
              accessToken: 'jwt_5c',
              refreshToken: 'ref_5c',
              expiresAt: Date.now() + 3_600_000,
              serverUrl: 'https://fugue-cloud.ravokitor.com',
              user: { userId: 'u_5c', email: '5c@fugue.test', displayName: '5C', providers: ['email'], createdAt: 1 }
            });
          }
          if (url.includes('/v1/sync')) {
            return createJsonResponse({ items: [], events: [], latestSeq: 0, hasMore: false });
          }
          return createJsonResponse({ ok: true });
        },
        webSocketFactory: () => {
          const ws = new MockRelayWebSocket();
          sockets.push(ws);
          return ws;
        }
      });

      const respondPendingRpcs = async (): Promise<string[]> => {
        const methods: string[] = [];
        for (let round = 0; round < 5; round += 1) {
          await new Promise((r) => setTimeout(r, 0));
          const ws = sockets[sockets.length - 1];
          if (!ws) break;
          for (const frame of [...ws.sentFrames]) {
            if (frame.type !== 'relay.rpc_request') continue;
            if ((ws as unknown as { __seen?: Set<string> }).__seen?.has(frame.requestId)) continue;
            const seen = ((ws as unknown as { __seen?: Set<string> }).__seen ??= new Set<string>());
            seen.add(frame.requestId);
            methods.push(frame.method);
            const result =
              frame.method === 'project.list'
                ? [{ projectId: 'p_1', name: 'Repo', workspaceRoot: '/repo', createdAt: 1 }]
                : frame.method === 'agent.list'
                  ? [{ agentId: 'a_1', projectId: 'p_1', displayName: 'Main', engineType: 'native', modelId: 'm1', isolationMode: 'shared_tree', lifecycleState: 'WAITING', createdAt: 1 }]
                  : frame.method === 'session.getHistory'
                    ? { projectId: 'p_1', agentId: 'a_1', latestSeq: 1, pendingApprovals: [], messages: [{ id: 'm1', projectId: 'p_1', agentId: 'a_1', runId: 'r1', role: 'assistant', kind: 'chat', turn: 1, text: historyMsgText, createdAt: 1 }] }
                    : null;
            ws.pushServerFrame({
              type: 'relay.rpc_response',
              requestId: frame.requestId,
              sourceDeviceId: 'host_5c',
              targetDeviceId: 'mob_android_5c',
              ok: true,
              e2eeEnabled: true,
              result
            });
          }
        }
        return methods;
      };

      await store.pairWithDesktopQr('fugue://pair?server=https%3A%2F%2Ffugue-cloud.ravokitor.com&token=tok_5c&deviceId=host_5c');
      expect(redeemBody?.deviceId).toBe('mob_android_5c');
      expect(redeemBody?.platform).toBe('android');

      const ws1 = sockets[0]!;
      ws1.openServerSide();
      expect(ws1.sentFrames[0]).toMatchObject({ type: 'relay.hello', e2eeEnabled: false });
      ws1.pushServerFrame({
        type: 'relay.presence',
        devices: [{ deviceId: 'host_5c', name: 'Linux', platform: 'linux', isHostNode: true, online: true, lastSeenAt: 1, activeRunCount: 0, engines: [], e2eeEnabled: true }]
      });

      const coldMethods = await respondPendingRpcs();
      expect(coldMethods).toContain('session.getHistory');
      expect(store.getSnapshot().hostWorkspaces.host_5c?.selectedAgentId).toBe('a_1');
      expect(store.getSnapshot().hostE2eeLockedByDeviceId.host_5c).toBe('locked');

      const enc = await encryptE2eeEnvelope<EventEnvelope>(
        { projectId: 'p_1', agentId: 'a_1', runId: 'r2', seq: 2, timestamp: 2, payload: { type: 'run.started', modelId: 'm1', workspaceRoot: '/repo' } },
        { passphrase: 'unlock-5c', deviceId: 'host_5c' }
      );
      ws1.pushServerFrame({ type: 'relay.event', sourceDeviceId: 'host_5c', encryptedPayload: enc });
      await new Promise((r) => setTimeout(r, 0));
      expect(store.getSnapshot().hostE2eeLockedByDeviceId.host_5c).toBe('locked');

      await store.unlockE2eeAndSync('unlock-5c');
      expect(store.getSnapshot().hostE2eeLockedByDeviceId).toEqual({});

      historyMsgText = 'Reconnected catchup reply';
      ws1.dropServerSide('drop');
      store.getRelayClient().connect('https://fugue-cloud.ravokitor.com', 'jwt_5c');
      const ws2 = sockets[1]!;
      ws2.openServerSide();
      ws2.pushServerFrame({
        type: 'relay.presence',
        devices: [{ deviceId: 'host_5c', name: 'Linux', platform: 'linux', isHostNode: true, online: true, lastSeenAt: 2, activeRunCount: 0, engines: [], e2eeEnabled: true }]
      });
      await respondPendingRpcs();
      const msgs = store.getSnapshot().hostWorkspaces.host_5c?.messagesByAgent.a_1 ?? [];
      expect(msgs.some((m) => m.text === 'Reconnected catchup reply')).toBe(true);
    });
  });
});
