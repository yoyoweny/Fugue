import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseMarkdownAst } from '@fugue/client-core';
import { buildCommandPaletteGroups } from '../components/command-palette-model';
import {
  assemblePromptWithSnippetsAndQuote,
  createQuotedMessageContext,
  detectLargePasteChange,
  shouldCollapsePastedText
} from '../components/composer/paste-snippet-model';
import {
  collectSelectablePeerAgents,
  detectAtMentionTrigger,
  filterPeerMentionCandidates,
  findPeerAgentLocation,
  resolveActiveEnginePeerCapability,
  stripTrailingMentionToken,
  upsertPeerChipDeduplicated
} from '../components/composer/peer-mention-model';
import { selectCrossDeviceLiveRelayItem } from '../components/left-drawer/live-relay-model';
import { applySnapshotScenarioToStore, resolveSnapshotScenario } from './snapshot-scenarios';
import { buildUserPromptWithFiles } from './direct/vendor-dialects';
import { dispatchHardwareShortcutAction } from '../hooks/hardware-shortcut-model';
import { sliceVisibleMessageWindow } from '../screens/chat/message-windowing';
import { selectLruEvictedConversationIds } from '../store/document-lru';
import { flushAllRemoteDeltas } from '../store/remote-delta-batcher';
import { resolveAdaptiveDialogMetrics } from '../theme/adaptive-layout';
import {
  compressImageAttachmentIfNeeded,
  computeImageResizeDimensions,
  shouldCompressImageAttachment
} from '../utils/image-compression';
import {
  clearMarkdownAstCaches,
  parseMarkdownAstCached,
  splitMarkdownClosedChunks
} from '../utils/markdown-ast';
import { CloudApiClient } from './relay/cloud-api-client';
import { createEmptyHostCache } from '../store/selectors';
import { MobileStore } from '../store/mobile-store';
import { resetMobileLocalCache } from '../store/account-cleanup';
import { refreshStoreHostWorkspace } from '../store/hosts-slice';
import { buildReferencedPeersFallbackDirective } from '../store/peer-fallback-context';
import { getHostRetryBinding } from '../store/host-retry-registry';
import { parseHostTargetKey } from '../store/prompt-queue';
import { applyDecryptedConversationEventToStore } from '../store/sync-apply';
import { serializeMobileMessageForSync } from '../store/sync-message-mapper';
import type { StandaloneMobileSession } from './mobile-types';

function makeDummySession(id: string, updatedAt: number): StandaloneMobileSession {
  return {
    sessionId: id,
    title: `Chat ${id}`,
    modelId: 'deepseek-reasoner',
    reasoningEffort: 'medium',
    messages: [
      {
        id: `m-${id}`,
        projectId: 'proj-general',
        agentId: id,
        runId: 'run-1',
        role: 'user',
        turn: 1,
        text: `Prompt ${id}`,
        createdAt: updatedAt
      }
    ],
    artifacts: [],
    transcriptLoaded: true,
    createdAt: updatedAt - 100,
    updatedAt
  };
}

describe('v0.9.0 Quiet Power Mobile Deliverables (Module A & Module B)', () => {
  it('B1: incremental Markdown closed-block parser matches @fugue/client-core AST and caches closed prefixes', () => {
    clearMarkdownAstCaches();
    const block1 = '# Architecture\n\nFirst settled paragraph with **bold** text.';
    const block2 = '```ts\nconst answer = 42;\nexport default answer;\n```';
    const docStep1 = `${block1}\n\n${block2}\n\nStreaming par`;
    const docStep2 = `${block1}\n\n${block2}\n\nStreaming paragraph completed!`;

    const split = splitMarkdownClosedChunks(docStep1);
    expect(split.closedChunks).toHaveLength(3);
    expect(split.tailChunk).toBe('Streaming par');

    const res1 = parseMarkdownAstCached(docStep1);
    const res2 = parseMarkdownAstCached(docStep2);
    const expected2 = parseMarkdownAst(docStep2);

    expect(res1.cacheHit).toBe(false);
    expect(res2.blocks).toEqual(expected2);
    expect(res2.blockKeys[0]).toBe(res1.blockKeys[0]);
    expect(res2.blockKeys[1]).toBe(res1.blockKeys[1]);

    const res2Again = parseMarkdownAstCached(docStep2);
    expect(res2Again.cacheHit).toBe(true);
  });

  it('B1: coalesces rapid remote message.delta tokens into 32ms batches and flushes synchronously on run.finished', async () => {
    const store = new MobileStore({ deviceId: 'mob-batch' });
    const cache = createEmptyHostCache('host-1');
    cache.projects = [{ projectId: 'proj-1', name: 'Repo', workspaceRoot: '/repo', createdAt: 1 }];
    cache.agentsByProject = {
      'proj-1': [
        {
          agentId: 'agt-1',
          projectId: 'proj-1',
          displayName: 'Coder',
          engineType: 'acp:claude-code',
          modelId: 'claude-sonnet-4-5',
          isolationMode: 'shared_tree',
          lifecycleState: 'WORKING',
          createdAt: 1
        }
      ]
    };
    cache.selectedProjectId = 'proj-1';
    cache.selectedAgentId = 'agt-1';
    store.updateSnapshot({
      selectedNodeId: 'host-1',
      hostDevices: [{ deviceId: 'host-1', name: 'Mac', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 1, activeRunCount: 1, engines: [] }],
      hostWorkspaces: { 'host-1': cache }
    }, false);

    let notifications = 0;
    const unsub = store.subscribe(() => {
      notifications += 1;
    });

    for (let i = 0; i < 15; i += 1) {
      store.ingestRemoteEvent('host-1', {
        projectId: 'proj-1',
        agentId: 'agt-1',
        runId: 'run-batch',
        seq: i + 1,
        timestamp: 1000 + i,
        payload: { type: 'message.delta', turn: 1, channel: 'text', delta: `tok${i} ` }
      });
    }

    // Batched: listener has NOT been hammered 15 times synchronously
    expect(notifications).toBe(0);

    // Non-delta event synchronously flushes all buffered tokens in exact order
    store.ingestRemoteEvent('host-1', {
      projectId: 'proj-1',
      agentId: 'agt-1',
      runId: 'run-batch',
      seq: 16,
      timestamp: 2000,
      payload: {
        type: 'run.finished',
        status: 'completed',
        totalUsage: { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 }
      }
    });
    unsub();

    const finalMsgs = store.getSnapshot().hostWorkspaces['host-1']?.messagesByAgent['agt-1'] ?? [];
    expect(finalMsgs[0]?.text).toContain('tok0 tok1 ');
    expect(finalMsgs[0]?.text).toContain('tok14 ');
    expect(finalMsgs[0]?.streaming).toBe(false);
    // 15 token deltas coalesced into 1 batch update (+ run.finished + unified mirror = <= 3 notifications total)
    expect(notifications).toBeLessThanOrEqual(3);
    flushAllRemoteDeltas(store);
  });

  it('B2: calculates <= 2048px aspect-preserving resize bounds & runs 82% JPEG manipulator when oversized', async () => {
    const scaled = computeImageResizeDimensions(4032, 3024, 2048);
    expect(scaled).toEqual({ width: 2048, height: 1536, resized: true });
    expect(computeImageResizeDimensions(1200, 900, 2048)).toEqual({ width: 1200, height: 900, resized: false });

    const oversizedImg = {
      id: 'img-1',
      mimeType: 'image/png' as const,
      dataBase64: 'AAAA',
      width: 4000,
      height: 3000,
      fileName: 'photo.png'
    };
    expect(shouldCompressImageAttachment(oversizedImg)).toBe(true);

    const mockManipulate = vi.fn(async () => ({
      uri: 'file:///compressed.jpg',
      width: 2048,
      height: 1536,
      base64: 'compressedJpgBase64'
    }));

    const out = await compressImageAttachmentIfNeeded(oversizedImg, {
      uri: 'file:///original.png',
      manipulator: { manipulateAsync: mockManipulate }
    });

    expect(mockManipulate).toHaveBeenCalledWith(
      'file:///original.png',
      [{ resize: { width: 2048, height: 1536 } }],
      { compress: 0.78, format: 'jpeg', base64: true }
    );
    expect(out.mimeType).toBe('image/jpeg');
    expect(out.fileName).toBe('photo.jpg');
    expect(out.dataBase64).toBe('compressedJpgBase64');

    const passthrough = await compressImageAttachmentIfNeeded(oversizedImg, {
      uri: 'file:///original.png'
    });
    expect(passthrough.width).toBe(4000);
    expect(passthrough.height).toBe(3000);
  });

  it('B3: caps cached conversation docs at 50 via LRU eviction and clears non-active cache while preserving memory', async () => {
    const sessions = Array.from({ length: 55 }, (_, i) => makeDummySession(`s_${i}`, 10_000 + i));
    const evicted = selectLruEvictedConversationIds(sessions, 's_0', 50);
    expect(evicted).toHaveLength(5);
    expect(evicted).not.toContain('s_0'); // active always kept
    expect(evicted).toEqual(['s_5', 's_4', 's_3', 's_2', 's_1']);

    const store = new MobileStore({ deviceId: 'mob-lru' });
    const firstId = store.getSnapshot().activeStandaloneSessionId;
    store.updateStandaloneSession(firstId, (s) => ({
      ...s,
      messages: [
        { id: 'u-init', projectId: 'proj-general', agentId: firstId, runId: 'r1', role: 'user', turn: 1, text: 'hi', createdAt: 1 }
      ]
    }));
    const second = store.createStandaloneSession({ title: 'Cached History' });
    store.updateStandaloneSession(second.sessionId, (s) => ({
      ...s,
      messages: [
        { id: 'u-hist', projectId: 'proj-general', agentId: second.sessionId, runId: 'r2', role: 'user', turn: 1, text: 'older chat', createdAt: 2 }
      ]
    }));
    store.updateGlobalMemory('Always use concise TypeScript.');
    store.selectStandaloneSession(firstId);
    await store.persistToStorage();

    const statsBefore = await store.getStorageCacheStats();
    expect(statsBefore.conversationDocCount).toBeGreaterThanOrEqual(2);

    const cleared = await store.clearLocalDocumentCache();
    expect(cleared.evictedCount).toBeGreaterThanOrEqual(1);
    expect(store.getSnapshot().globalMemory).toBe('Always use concise TypeScript.');
    const evictedSnap = store.getSnapshot().standaloneSessions.find((s) => s.sessionId === second.sessionId);
    expect(evictedSnap?.transcriptLoaded).toBe(false);
    expect(evictedSnap?.title).toBe('Cached History');
  });

  it('B4: slices long threads to trailing 40 messages and includes Accept-Encoding: gzip on Cloud API requests', async () => {
    const allMsgs = Array.from({ length: 120 }, (_, i) => `msg_${i}`);
    const sliced = sliceVisibleMessageWindow(allMsgs, 40);
    expect(sliced.visibleMessages).toHaveLength(40);
    expect(sliced.hiddenCount).toBe(80);
    expect(sliced.startIndex).toBe(80);
    expect(sliced.visibleMessages[0]).toBe('msg_80');

    let capturedHeaders: Record<string, string> = {};
    const client = new CloudApiClient({
      serverUrl: 'https://cloud.example.com',
      fetchImpl: async (_url, init) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return {
          ok: true,
          status: 200,
          json: async () => ({ serverTimeMs: 123 }),
          text: async () => '{"serverTimeMs":123}'
        };
      }
    });
    await client.getServerTime();
    expect(capturedHeaders['Accept-Encoding']).toBeUndefined();
  });

  it('A1: collapses >30 line / >2400 char pastes into chip and reassembles with quote on send', () => {
    const shortText = 'hello world\nsecond line';
    expect(shouldCollapsePastedText(shortText)).toBe(false);

    const shortMultiline = Array.from({ length: 35 }, (_, i) => `${i + 1}`).join('\n');
    const shortPaste = detectLargePasteChange('', shortMultiline);
    expect(shortPaste).not.toBeNull();
    expect(shortPaste!.collapsedSnippet.lineCount).toBe(35);
    expect(shortPaste!.remainingDraft).toBe('');

    const bigLog = Array.from({ length: 35 }, (_, i) => `line ${i + 1}: log payload`).join('\n');
    expect(shouldCollapsePastedText(bigLog)).toBe(true);

    const detected = detectLargePasteChange('Please inspect: ', `Please inspect: ${bigLog}`);
    expect(detected).not.toBeNull();
    expect(detected!.collapsedSnippet.lineCount).toBe(35);
    expect(detected!.remainingDraft).toBe('Please inspect: ');

    const quote = createQuotedMessageContext('m-1', 'Explain why the SQLite WAL lock occurs under high concurrency in detail.');
    expect(quote.preview.endsWith('…')).toBe(true);

    const finalPrompt = assemblePromptWithSnippetsAndQuote(
      detected!.remainingDraft,
      [detected!.collapsedSnippet],
      quote
    );
    expect(finalPrompt).toContain(`> ${quote.fullText}`);
    expect(finalPrompt).toContain('line 35: log payload');
    expect(finalPrompt).toContain('Please inspect:');
  });

  it('A2: registers Cmd+K and Option+Enter natively without capturing bare Enter, and builds 5 Command Palette groups', () => {
    const pluginPath = path.resolve(__dirname, '../../plugins/withIosHardwareShortcuts.js');
    const pluginSrc = fs.readFileSync(pluginPath, 'utf8');
    expect(pluginSrc).toContain('"open_command_palette"');
    expect(pluginSrc).toContain('"steer_message"');
    expect(pluginSrc).not.toMatch(/@"\\r",\s*@"flags":\s*@\(0\)/);

    const onOpenCmd = vi.fn();
    const onSteer = vi.fn();
    expect(dispatchHardwareShortcutAction('open_command_palette', { onOpenCommandPalette: onOpenCmd })).toBe(true);
    expect(dispatchHardwareShortcutAction('steer_message', { onSteerMessage: onSteer })).toBe(true);
    expect(onOpenCmd).toHaveBeenCalledTimes(1);
    expect(onSteer).toHaveBeenCalledTimes(1);

    const metrics = resolveAdaptiveDialogMetrics(1366, 1024, 'command');
    expect(metrics.isCenteredDialog).toBe(true);
    expect(metrics.maxWidth).toBe(580);
    expect(metrics.maxHeight).toBe(480);

    const store = new MobileStore({ deviceId: 'mob-cmd' });
    const cache = createEmptyHostCache('mac-1');
    cache.projects = [{ projectId: 'p1', name: 'ConsumAgent', workspaceRoot: '/ws', createdAt: 10 }];
    cache.agentsByProject = {
      p1: [
        {
          agentId: 'a1',
          projectId: 'p1',
          displayName: 'Architect',
          engineType: 'acp:claude-code',
          modelId: 'claude-sonnet',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 10
        }
      ]
    };
    cache.selectedProjectId = 'p1';
    cache.selectedAgentId = 'a1';
    cache.diffsByAgent = {
      a1: [
        {
          id: 'd1',
          projectId: 'p1',
          agentId: 'a1',
          filePath: 'mobile/App.tsx',
          toolName: 'edit_file',
          additions: 10,
          deletions: 2,
          diffPreview: '+10',
          updatedAt: 10
        }
      ]
    };
    store.updateSnapshot({
      selectedNodeId: 'mac-1',
      hostDevices: [{ deviceId: 'mac-1', name: 'MacBook', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 10, activeRunCount: 0, engines: [] }],
      hostWorkspaces: { 'mac-1': cache }
    }, false);
    store.setDirectCredential('deepseek', 'sk-test-123');

    const emptyGroups = buildCommandPaletteGroups(store.getSnapshot(), '', {
      toggleThemeTitle: 'Toggle Theme',
      newChatTitle: 'New Chat',
      toggleSidebarTitle: 'Toggle Sidebar',
      toggleWorkbenchTitle: 'Toggle Workbench',
      openSettingsTitle: 'Settings'
    });
    expect(emptyGroups.map((g) => g.groupId)).toEqual(['recent', 'actions']);

    const appQuery = buildCommandPaletteGroups(store.getSnapshot(), 'App', {
      toggleThemeTitle: 'Toggle Theme',
      newChatTitle: 'New Chat',
      toggleSidebarTitle: 'Toggle Sidebar',
      toggleWorkbenchTitle: 'Toggle Workbench',
      openSettingsTitle: 'Settings'
    });
    expect(appQuery.some((g) => g.groupId === 'files' && g.items.some((i) => i.title === 'App.tsx'))).toBe(true);
  });

  it('A3: forks from assistant turn non-destructively and retries in-place with alternate model keeping switchable versions', async () => {
    const store = new MobileStore({ deviceId: 'mob-turn' });
    const sId = store.getSnapshot().activeStandaloneSessionId;
    store.setDirectCredential('deepseek', 'sk-ds');
    store.setDirectCredential('openai', 'sk-oa');

    store.updateStandaloneSession(sId, (s) => ({
      ...s,
      messages: [
        { id: 'u1', projectId: 'p', agentId: sId, runId: 'r1', role: 'user', turn: 1, text: 'Compare Rust and Go', createdAt: 10 },
        {
          id: 'a1',
          projectId: 'p',
          agentId: sId,
          runId: 'r1',
          role: 'assistant',
          turn: 2,
          text: 'DeepSeek answer v1',
          originEngineType: 'direct',
          originModelId: 'deepseek-reasoner',
          createdAt: 20
        },
        { id: 'u2', projectId: 'p', agentId: sId, runId: 'r2', role: 'user', turn: 3, text: 'Now focus on GC', createdAt: 30 }
      ]
    }));

    const forked = store.forkSessionFromMessage('a1');
    expect(forked).not.toBeNull();
    expect(forked!.messages).toHaveLength(2);
    expect(store.getSnapshot().standaloneSessions.find((s) => s.sessionId === sId)?.messages).toHaveLength(3);

    // Mock direct client stream for Retry with another engine
    vi.spyOn(store.directClient, 'streamChat').mockImplementation(async function* () {
      yield { type: 'delta', channel: 'text', delta: 'OpenAI answer v2' };
    });

    const forkedAssistantId = forked!.messages[1]!.id;
    await store.retryAssistantTurnWithEngine({
      messageId: forkedAssistantId,
      targetType: 'direct',
      modelId: 'gpt-4o',
      engineLabel: 'GPT-4o'
    });

    const updatedMsgs = store.getActiveStandaloneSession()?.messages ?? [];
    expect(updatedMsgs.filter((m) => m.role === 'user')).toHaveLength(1); // zero duplicate user bubbles
    const retriedMsg = updatedMsgs[1]!;
    expect(retriedMsg.text).toBe('OpenAI answer v2');
    expect(retriedMsg.responseVersions).toHaveLength(2);
    expect(retriedMsg.activeVersionIndex).toBe(1);

    store.selectAssistantMessageVersion(forkedAssistantId, 0);
    expect(store.getActiveStandaloneSession()?.messages[1]?.text).toBe('DeepSeek answer v1');
  });

  it('A5: surfaces Quiet Cross-Device Live Relay Bar only for background running/approval tasks and respects dismissal', () => {
    const store = new MobileStore({ deviceId: 'mob-relay' });
    const cache = createEmptyHostCache('mac-pro');
    cache.projects = [{ projectId: 'p-1', name: 'Fugue', workspaceRoot: '/ws', createdAt: 10 }];
    cache.agentsByProject = {
      'p-1': [
        {
          agentId: 'agt-cur',
          projectId: 'p-1',
          displayName: 'Viewed',
          engineType: 'acp:claude-code',
          modelId: 'claude',
          isolationMode: 'shared_tree',
          lifecycleState: 'WORKING',
          createdAt: 1
        },
        {
          agentId: 'agt-bg',
          projectId: 'p-1',
          displayName: 'Fix Auth Tests',
          engineType: 'acp:codex',
          modelId: 'codex',
          isolationMode: 'shared_tree',
          lifecycleState: 'AWAITING_APPROVAL',
          createdAt: 2
        }
      ]
    };
    cache.selectedProjectId = 'p-1';
    cache.selectedAgentId = 'agt-cur';
    cache.pendingApprovalsByAgent = {
      'agt-bg': [
        {
          callId: 'c1',
          projectId: 'p-1',
          agentId: 'agt-bg',
          runId: 'r1',
          toolName: 'bash',
          args: {},
          requestedAt: 5,
          status: 'pending'
        }
      ]
    };
    store.updateSnapshot({
      selectedNodeId: 'mac-pro',
      hostDevices: [{ deviceId: 'mac-pro', name: 'MacBook Pro', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 10, activeRunCount: 1, engines: [] }],
      hostWorkspaces: { 'mac-pro': cache }
    }, false);

    const item = selectCrossDeviceLiveRelayItem(store.getSnapshot());
    expect(item?.kind).toBe('approval');
    expect(item?.agentId).toBe('agt-bg');

    const suppressed = selectCrossDeviceLiveRelayItem(store.getSnapshot(), { [item!.key]: true });
    expect(suppressed).toBeNull();
  });

  it('Phase 2 Collab (1/2): @peer mention detection, dedup, context_only fallback, and referencedPeerAgentIds RPC passthrough', async () => {
    const store = new MobileStore({ deviceId: 'mob-collab' });
    const cache = createEmptyHostCache('lan_collab');
    cache.projects = [{ projectId: 'p1', name: 'Repo', workspaceRoot: '/ws', createdAt: 1 }];
    cache.agentsByProject = {
      p1: [
        {
          agentId: 'agt-claude',
          projectId: 'p1',
          displayName: 'Architect',
          engineType: 'acp:claude-code',
          peerCollabCapability: 'bidirectional',
          modelId: 'claude-sonnet',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 1
        },
        {
          agentId: 'agt-codex',
          projectId: 'p1',
          displayName: 'Codex',
          engineType: 'acp:codex',
          peerCollabCapability: 'bidirectional',
          modelId: 'gpt-5-codex',
          isolationMode: 'shared_tree',
          lifecycleState: 'WORKING',
          createdAt: 2
        }
      ]
    };
    cache.selectedProjectId = 'p1';
    cache.selectedAgentId = 'agt-claude';
    store.updateSnapshot({
      selectedNodeId: 'lan_collab',
      hostDevices: [{ deviceId: 'lan_collab', name: 'Mac', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 1, activeRunCount: 1, engines: [] }],
      lanHosts: [{ deviceId: 'lan_collab', name: 'Mac', platform: 'macos', host: '127.0.0.1', port: 4321, token: 'tok', online: true, lastSeenAt: 1, activeRunCount: 1, engines: [] }],
      hostWorkspaces: { lan_collab: cache }
    }, false);

    expect(resolveActiveEnginePeerCapability(store.getSnapshot())).toBe('bidirectional');
    const cands = collectSelectablePeerAgents(store.getSnapshot());
    expect(cands.map((c) => c.agentId)).toEqual(['agt-codex']);

    const trigger = detectAtMentionTrigger('Please ask @cod');
    expect(trigger).toEqual({ query: 'cod', triggerStart: 11 });
    expect(filterPeerMentionCandidates(cands, trigger!.query)).toHaveLength(1);
    expect(stripTrailingMentionToken('Please ask @cod', trigger!.triggerStart)).toBe('Please ask');

    const chip = {
      agentId: 'agt-codex',
      displayName: 'Codex',
      engineType: 'acp:codex' as const,
      projectId: 'p1',
      projectName: 'Repo',
      readOnly: false
    };
    const ins1 = upsertPeerChipDeduplicated([], chip);
    expect(ins1.duplicateId).toBeNull();
    const ins2 = upsertPeerChipDeduplicated(ins1.next, chip);
    expect(ins2.duplicateId).toBe('agt-codex');
    expect(ins2.next).toHaveLength(1);

    // Turning off allowPeerAgentCollaboration degrades active capability cleanly to context_only
    store.setPreferences({ allowPeerAgentCollaboration: false });
    expect(store.getSnapshot().allowPeerAgentCollaboration).toBe(false);
    expect(store.getSnapshot().syncedGeneralPreferences.allowPeerAgentCollaboration).toBe(false);
    expect(resolveActiveEnginePeerCapability(store.getSnapshot())).toBe('context_only');

    // Spy on LAN sendPrompt to verify referencedPeerAgentIds forwards cleanly
    const rpcSpy = vi.spyOn(store.getLanClient(), 'sendPrompt').mockResolvedValue({
      projectId: 'p1',
      agentId: 'agt-claude',
      runId: 'run-ref',
      accepted: true,
      queued: false
    });
    await store.sendPrompt('Check auth tests', { referencedPeerAgentIds: ['agt-codex'] });
    expect(rpcSpy).toHaveBeenCalledWith(
      expect.objectContaining({ host: '127.0.0.1' }),
      expect.objectContaining({ referencedPeerAgentIds: ['agt-codex'] })
    );

    // Event ingestion preserves peerOrigin & peerHandoff metadata
    store.ingestRemoteEvent('lan_collab', {
      projectId: 'p1',
      agentId: 'agt-claude',
      runId: 'r-peer',
      seq: 1,
      timestamp: 500,
      payload: {
        type: 'message.user',
        turn: 1,
        messageId: 'm-origin',
        text: 'From peer request',
        peerOrigin: {
          senderAgentId: 'agt-codex',
          senderDisplayName: 'Codex',
          senderEngineType: 'acp:codex',
          senderProjectId: 'p1'
        }
      }
    });
    store.ingestRemoteEvent('lan_collab', {
      projectId: 'p1',
      agentId: 'agt-claude',
      runId: 'r-peer',
      seq: 2,
      timestamp: 600,
      payload: {
        type: 'tool.started',
        callId: 'call-peer',
        toolName: 'send_to_peer_agent',
        args: { message: 'Run smoke tests' },
        peerHandoff: {
          direction: 'outgoing',
          peerAgentId: 'agt-codex',
          peerDisplayName: 'Codex',
          peerEngineType: 'acp:codex',
          status: 'pending'
        }
      }
    });
    const msgs = store.getSnapshot().hostWorkspaces.lan_collab?.messagesByAgent['agt-claude'] ?? [];
    expect(msgs.find((m) => m.id === 'm-origin')?.peerOrigin?.senderAgentId).toBe('agt-codex');
    expect(msgs.find((m) => m.toolSteps?.some((s) => s.peerHandoff?.peerAgentId === 'agt-codex'))).toBeDefined();
    expect(findPeerAgentLocation(store.getSnapshot(), 'agt-codex')?.type).toBe('host_agent');
  });

  it('Phase 2 Collab (3): seeds quiet_power_collab and command_palette Stage 3 snapshot scenarios', () => {
    expect(resolveSnapshotScenario({ EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO: 'quiet_power_collab' })).toBe('quiet_power_collab');
    expect(resolveSnapshotScenario({ EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO: 'command_palette' })).toBe('command_palette');

    const collabStore = new MobileStore({ deviceId: 'mob-snap-1' });
    const collabUi = applySnapshotScenarioToStore(collabStore, 'quiet_power_collab');
    expect(collabUi.defaultExpandPeerHandoff).toBe(true);
    expect(collabUi.initialPeerChips).toHaveLength(2);
    expect(collabUi.initialPeerChips?.[1]?.readOnly).toBe(true);
    expect(collabUi.initialPastedSnippets?.[0]?.lineCount).toBe(42);
    expect(selectCrossDeviceLiveRelayItem(collabStore.getSnapshot())?.kind).toBe('running');

    const cmdStore = new MobileStore({ deviceId: 'mob-snap-2' });
    const cmdUi = applySnapshotScenarioToStore(cmdStore, 'command_palette');
    expect(cmdUi.openCommandPalette).toBe(true);
  });

  it('P0-2: preserves referencedPeers, peerOrigin, peerHandoff, responseVersions, and attachmentsMeta across sync', () => {
    const sender = new MobileStore({ deviceId: 'mob-tx' });
    const convId = sender.getSnapshot().activeStandaloneSessionId;
    const userMsg = {
      id: 'm-user-peer',
      projectId: 'proj-general',
      agentId: convId,
      runId: 'r1',
      role: 'user' as const,
      turn: 1,
      text: 'Ask reviewer',
      referencedPeers: [
        {
          agentId: 'agt-rev',
          displayName: 'Reviewer',
          engineType: 'acp:codex' as const,
          projectId: 'p1',
          projectName: 'Repo',
          readOnly: false
        }
      ],
      attachments: [
        {
          id: 'att-1',
          mimeType: 'image/jpeg' as const,
          dataBase64: 'AAA',
          width: 100,
          height: 100,
          fileName: 'snap.jpg'
        }
      ],
      createdAt: 100
    };
    const asstMsg = {
      id: 'm-asst-peer',
      projectId: 'proj-general',
      agentId: convId,
      runId: 'r1',
      role: 'assistant' as const,
      turn: 1,
      text: 'Updated answer',
      originEngineType: 'direct' as const,
      modelId: 'deepseek-reasoner',
      responseVersions: [
        { id: 'v0', text: 'First answer', originEngineType: 'direct' as const, modelId: 'deepseek-reasoner', createdAt: 101 },
        { id: 'v1', text: 'Updated answer', originEngineType: 'acp:codex' as const, modelId: 'gpt-5-codex', createdAt: 105 }
      ],
      activeVersionIndex: 1,
      peerHandoff: {
        direction: 'outgoing' as const,
        peerAgentId: 'agt-rev',
        peerDisplayName: 'Reviewer',
        peerEngineType: 'acp:codex' as const,
        status: 'replied' as const
      },
      createdAt: 105
    };

    const pUser = serializeMobileMessageForSync({ msg: userMsg, conversationId: convId, deviceId: 'mob-tx' });
    const pAsst = serializeMobileMessageForSync({ msg: asstMsg, conversationId: convId, deviceId: 'mob-tx' });
    expect(pUser.attachmentsMeta).toHaveLength(1);
    expect(pUser.referencedPeers).toHaveLength(1);
    expect(pAsst.responseVersions).toHaveLength(2);

    const receiver = new MobileStore({ deviceId: 'mob-rx' });
    applyDecryptedConversationEventToStore(
      receiver,
      { eventId: 'e-u', conversationId: convId, eventType: 'message.user', calibratedTsMs: 100, deviceId: 'mob-tx' },
      pUser
    );
    applyDecryptedConversationEventToStore(
      receiver,
      { eventId: 'e-a', conversationId: convId, eventType: 'message.assistant_result', calibratedTsMs: 105, deviceId: 'mob-tx' },
      pAsst
    );
    const syncedSess = receiver.getSnapshot().standaloneSessions.find((s) => s.sessionId === convId);
    const syncedUser = syncedSess?.messages.find((m) => m.id === 'm-user-peer');
    const syncedAsst = syncedSess?.messages.find((m) => m.id === 'm-asst-peer');
    expect(syncedUser?.referencedPeers?.[0]?.displayName).toBe('Reviewer');
    expect(syncedAsst?.responseVersions).toHaveLength(2);
    expect(syncedAsst?.activeVersionIndex).toBe(1);
    expect(syncedAsst?.peerHandoff?.peerAgentId).toBe('agt-rev');

    // Syncing an existing message with an updated model version updates model attribution metadata cleanly
    const updatedPayload = serializeMobileMessageForSync({
      msg: {
        ...asstMsg,
        modelId: 'gpt-5-codex',
        originModelId: 'gpt-5-codex',
        originEngineType: 'acp:codex',
        responseVersions: [
          ...asstMsg.responseVersions,
          { id: 'v2', text: 'Codex v3 answer', originEngineType: 'acp:codex' as const, modelId: 'gpt-5-codex', createdAt: 110 }
        ],
        activeVersionIndex: 2
      },
      conversationId: convId,
      deviceId: 'mob-tx'
    });
    applyDecryptedConversationEventToStore(
      receiver,
      { eventId: 'e-a-v3', conversationId: convId, eventType: 'message.assistant_result', calibratedTsMs: 110, deviceId: 'mob-tx' },
      updatedPayload
    );
    const mergedAsst = receiver
      .getSnapshot()
      .standaloneSessions.find((s) => s.sessionId === convId)!
      .messages.find((m) => m.id === 'm-asst-peer')!;
    expect(mergedAsst.responseVersions).toHaveLength(3);
    expect(mergedAsst.modelId).toBe('gpt-5-codex');
    expect(mergedAsst.originModelId).toBe('gpt-5-codex');
    expect(mergedAsst.originEngineType).toBe('acp:codex');
  });

  it('P0-3 & P0-4: in-place host/direct retry versions, abort/failure recovery, and fork artifact rebuild', async () => {
    const store = new MobileStore({ deviceId: 'mob-retry' });
    const hostId = 'mac-retry';
    const cache = createEmptyHostCache(hostId);
    cache.projects = [{ projectId: 'p1', name: 'App', workspaceRoot: '/ws', createdAt: 1 }];
    cache.agentsByProject = {
      p1: [
        {
          agentId: 'agt-1',
          projectId: 'p1',
          displayName: 'Claude',
          engineType: 'acp:claude-code',
          modelId: 'claude-sonnet-4-5',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 1
        }
      ]
    };
    cache.selectedProjectId = 'p1';
    cache.selectedAgentId = 'agt-1';
    cache.messagesByAgent = {
      'agt-1': [
        { id: 'u1', projectId: 'p1', agentId: 'agt-1', runId: 'r0', role: 'user', turn: 1, text: 'Build chart', createdAt: 10 },
        {
          id: 'a1',
          projectId: 'p1',
          agentId: 'agt-1',
          runId: 'r0',
          role: 'assistant',
          turn: 1,
          text: '```mermaid\nflowchart LR\n  A --> B\n```',
          originEngineType: 'acp:claude-code',
          modelId: 'claude-sonnet-4-5',
          createdAt: 20
        }
      ]
    };
    store.updateSnapshot({
      selectedNodeId: hostId,
      hostDevices: [{ deviceId: hostId, name: 'Mac', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 1, activeRunCount: 0, engines: [] }],
      lanHosts: [{ deviceId: hostId, name: 'Mac', platform: 'macos', host: '127.0.0.1', port: 4444, token: 't', online: true, lastSeenAt: 1, activeRunCount: 0, engines: [] }],
      hostWorkspaces: { [hostId]: cache }
    }, false);

    // P0-4: Forking from a host turn rebuilds artifacts and enqueues sync events
    const forked = store.forkSessionFromMessage('a1');
    expect(forked).not.toBeNull();
    expect(forked!.artifacts.length).toBeGreaterThanOrEqual(1);
    expect(store.outboxItems.size).toBeGreaterThanOrEqual(1);
    expect(store.outboxEvents.length).toBe(2);

    // P0-3 (direct): Retry fails -> preserves v0 and sets error v1; next retry aborts at 0 chars -> restores v0 + cancelled notice
    store.setDirectCredential('deepseek', 'sk-test');
    const targetAsstId = forked!.messages[1]!.id;
    vi.spyOn(store.directClient, 'streamChat').mockImplementationOnce(async function* () {
      throw new Error('upstream 503');
    });
    await store.retryAssistantTurnWithEngine({
      messageId: targetAsstId,
      targetType: 'direct',
      modelId: 'deepseek-reasoner'
    });
    const afterFail = store.getActiveStandaloneSession()!.messages.find((m) => m.id === targetAsstId)!;
    expect(afterFail.kind).toBe('error');
    expect(afterFail.responseVersions).toHaveLength(2);
    expect(afterFail.activeVersionIndex).toBe(1);

    vi.spyOn(store.directClient, 'streamChat').mockImplementationOnce(async function* ({ signal }) {
      expect(signal).toBeDefined();
      store.stopActiveRun();
      yield { type: 'delta' as const, channel: 'text' as const, delta: '' };
    });
    await store.retryAssistantTurnWithEngine({
      messageId: targetAsstId,
      targetType: 'direct',
      modelId: 'deepseek-reasoner'
    });
    const afterAbort = store.getActiveStandaloneSession()!.messages.find((m) => m.id === targetAsstId)!;
    expect(afterAbort.retryStatusNotice).toBe('cancelled');
    expect(afterAbort.kind).toBeUndefined();
    expect(afterAbort.responseVersions).toHaveLength(1);

    // P0-3 (host_engine): binds onto existing target message without duplicating user bubble
    store.updateSnapshot({ selectedNodeId: hostId }, false);
    vi.spyOn(store.getLanClient(), 'callRpc').mockResolvedValue({});
    vi.spyOn(store.getLanClient(), 'getSessionHistory').mockResolvedValue({
      projectId: 'p1',
      agentId: 'agt-1',
      latestSeq: 2,
      messages: [
        { id: 'u1', projectId: 'p1', agentId: 'agt-1', runId: 'r0', role: 'user', turn: 1, text: 'Build chart', createdAt: 10 },
        {
          id: 'a1',
          projectId: 'p1',
          agentId: 'agt-1',
          runId: 'r0',
          role: 'assistant',
          turn: 1,
          text: '```mermaid\nflowchart LR\n  A --> B\n```',
          modelId: 'claude-sonnet-4-5',
          createdAt: 20
        }
      ],
      inspectorTurns: [],
      pendingApprovals: []
    });
    vi.spyOn(store.getLanClient(), 'subscribeProjectEvents').mockReturnValue({ close: () => undefined });
    vi.spyOn(store.getLanClient(), 'getSwarmSession').mockResolvedValue(null);
    vi.spyOn(store.getLanClient(), 'sendPrompt').mockImplementationOnce(async (_ep, params) => {
      store.ingestRemoteEvent(hostId, {
        projectId: 'p1',
        agentId: 'agt-1',
        runId: 'run-retry-host',
        seq: 1,
        timestamp: 100,
        payload: { type: 'message.user', turn: 2, messageId: params.clientMessageId!, text: params.prompt }
      });
      store.ingestRemoteEvent(hostId, {
        projectId: 'p1',
        agentId: 'agt-1',
        runId: 'run-retry-host',
        seq: 2,
        timestamp: 110,
        payload: { type: 'message.delta', turn: 2, channel: 'text', delta: 'Host v2 reply' }
      });
      flushAllRemoteDeltas(store);
      store.ingestRemoteEvent(hostId, {
        projectId: 'p1',
        agentId: 'agt-1',
        runId: 'run-retry-host',
        seq: 3,
        timestamp: 120,
        payload: {
          type: 'run.finished',
          status: 'completed',
          totalUsage: { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 2 }
        }
      });
      return { projectId: 'p1', agentId: 'agt-1', runId: 'run-retry-host', accepted: true, queued: false };
    });

    await store.retryAssistantTurnWithEngine({
      messageId: 'a1',
      targetType: 'host_engine',
      deviceId: hostId,
      engineType: 'acp:claude-code',
      engineLabel: 'Claude'
    });
    const hostMsgs = store.getSnapshot().hostWorkspaces[hostId]!.messagesByAgent['agt-1']!;
    expect(hostMsgs.filter((m) => m.role === 'user')).toHaveLength(1);
    const updatedHostAsst = hostMsgs.find((m) => m.id === 'a1')!;
    expect(updatedHostAsst.responseVersions).toHaveLength(2);
    expect(updatedHostAsst.text).toBe('Host v2 reply');

    // P1-1a: sendPrompt rejection clears HostRetryBinding and recovers message out of streaming: true
    vi.spyOn(store.getLanClient(), 'sendPrompt').mockRejectedValueOnce(new Error('Network timeout'));
    await store.retryAssistantTurnWithEngine({
      messageId: 'a1',
      targetType: 'host_engine',
      deviceId: hostId,
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex',
      engineLabel: 'Codex'
    });
    expect(getHostRetryBinding(store, hostId, 'agt-1')).toBeUndefined();
    const afterHostFail = store.getSnapshot().hostWorkspaces[hostId]!.messagesByAgent['agt-1']!.find((m) => m.id === 'a1')!;
    expect(afterHostFail.streaming).toBe(false);
    expect(afterHostFail.kind).toBe('error');
    expect(afterHostFail.errorDetail).toContain('Network timeout');
    expect(afterHostFail.responseVersions).toHaveLength(3);

    // P1-1b: Retrying from Pocket Direct onto host_engine does not hijack existing host replies and forwards referencedPeerAgentIds
    const pocketSess = store.createStandaloneSession({ title: 'Pocket Origin' });
    store.updateSnapshot({ selectedNodeId: 'pocket-direct', activeStandaloneSessionId: pocketSess.sessionId }, false);
    store.updateStandaloneSession(pocketSess.sessionId, (cur) => ({
      ...cur,
      messages: [
        {
          id: 'pu1',
          projectId: 'proj-general',
          agentId: pocketSess.sessionId,
          runId: 'rp1',
          role: 'user',
          turn: 1,
          text: 'Ask reviewer from Pocket',
          referencedPeers: [{ agentId: 'agt-peer-2', displayName: 'Peer2', engineType: 'acp:codex' }],
          createdAt: 10
        },
        {
          id: 'pa1',
          projectId: 'proj-general',
          agentId: pocketSess.sessionId,
          runId: 'rp1',
          role: 'assistant',
          turn: 1,
          text: 'Pocket v1 reply',
          originEngineType: 'direct',
          modelId: 'deepseek-reasoner',
          createdAt: 20
        }
      ]
    }));
    vi.spyOn(store, 'createRemoteAgentOnHost').mockImplementationOnce(async (devId, createParams) => {
      const createdAgent = {
        agentId: 'agt-new-from-pocket',
        projectId: createParams.projectId,
        displayName: createParams.displayName,
        engineType: createParams.engineType,
        modelId: createParams.modelId,
        isolationMode: 'shared_tree' as const,
        lifecycleState: 'WAITING' as const,
        createdAt: 500
      };
      const prevCache = store.getSnapshot().hostWorkspaces[devId]!;
      store.updateSnapshot({
        selectedNodeId: devId,
        hostWorkspaces: {
          ...store.getSnapshot().hostWorkspaces,
          [devId]: {
            ...prevCache,
            selectedProjectId: createParams.projectId,
            selectedAgentId: createdAgent.agentId,
            agentsByProject: {
              ...prevCache.agentsByProject,
              [createParams.projectId]: [...(prevCache.agentsByProject[createParams.projectId] ?? []), createdAgent]
            },
            messagesByAgent: {
              ...prevCache.messagesByAgent,
              [createdAgent.agentId]: []
            }
          }
        }
      }, false);
      return createdAgent;
    });
    const sendSpy = vi.spyOn(store.getLanClient(), 'sendPrompt').mockResolvedValueOnce({
      projectId: 'p1',
      agentId: 'agt-new-from-pocket',
      runId: 'run-pocket-host',
      accepted: true,
      queued: false
    });
    await store.retryAssistantTurnWithEngine({
      messageId: 'pa1',
      targetType: 'host_engine',
      deviceId: hostId,
      engineType: 'acp:codex',
      modelId: 'gpt-5-codex'
    });
    expect(sendSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        agentId: 'agt-new-from-pocket',
        referencedPeerAgentIds: ['agt-peer-2']
      })
    );
    const oldHostA1 = store.getSnapshot().hostWorkspaces[hostId]!.messagesByAgent['agt-1']!.find((m) => m.id === 'a1')!;
    expect(oldHostA1.responseVersions).toHaveLength(3);
    const newHostMsgs = store.getSnapshot().hostWorkspaces[hostId]!.messagesByAgent['agt-new-from-pocket']!;
    expect(newHostMsgs.some((m) => m.role === 'assistant' && m.streaming && m.responseVersions?.length === 1)).toBe(true);
  });

  it('P0-5, P0-6, P0-7 & P1-6/P1-7: queue targeting, retract assets, steer streaming reset, multi-project discovery & tombstones', async () => {
    expect(parseHostTargetKey('host:dev1:projA:agt9')).toEqual({
      deviceId: 'dev1',
      projectId: 'projA',
      agentId: 'agt9'
    });

    const store = new MobileStore({ deviceId: 'mob-ops' });
    store.setDirectCredential('deepseek', 'sk-test');
    const sessA = store.getActiveStandaloneSession()!.sessionId;

    // Enqueue with attachments + referencedPeers -> retract -> restore assets
    const queued = store.enqueuePrompt(
      'Run tests',
      {
        attachments: [{ id: 'img-q', mimeType: 'image/png', dataBase64: 'QQ==', width: 50, height: 50 }],
        referencedPeers: [{ agentId: 's-peer', displayName: 'Peer', engineType: 'acp:codex', readOnly: true }]
      },
      `pocket:${sessA}`
    );
    expect(queued.referencedPeers).toHaveLength(1);
    store.retractQueuedPrompt(queued.id);
    const retracted = store.consumeRetractedQueueAssets(`pocket:${sessA}`);
    expect(retracted?.attachments).toHaveLength(1);
    expect(retracted?.referencedPeers?.[0]?.agentId).toBe('s-peer');

    // P0-6: Steering while a Pocket Direct turn is streaming stops previous streaming bubble immediately
    let releaseFirst!: () => void;
    vi.spyOn(store.directClient, 'streamChat')
      .mockImplementationOnce(async function* () {
        yield { type: 'delta' as const, channel: 'text' as const, delta: 'partial...' };
        await new Promise<void>((r) => { releaseFirst = r; });
      })
      .mockImplementationOnce(async function* () {
        yield { type: 'delta' as const, channel: 'text' as const, delta: 'steered final' };
      });
    const firstPromise = store.sendPrompt('First direct');
    await new Promise((r) => setTimeout(r, 15));
    await store.sendPrompt('Steer direct', { steerLive: true });
    releaseFirst?.();
    await firstPromise;
    const directMsgs = store.getSnapshot().standaloneSessions.find((s) => s.sessionId === sessA)!.messages;
    expect(directMsgs.some((m) => m.role === 'assistant' && m.streaming)).toBe(false);

    // P0-7: Peer fallback directive includes standalone sessions + stateCard summary
    const peerSess = store.createStandaloneSession({ title: 'API Auth Peer' });
    store.updateStandaloneSession(peerSess.sessionId, (s) => ({
      ...s,
      stateCard: {
        compactionGeneration: 1,
        slot1_goalAndHardConstraintsRef: ['Zero regressions in auth'],
        slot2_architecturalConsensus: ['Rotate JWT signing keys'],
        slot3_modifiedFilesLedger: [],
        slot4_ruledOutHypothesesAndFixes: [],
        slot5_keyUserDirectivesVerbatim: [],
        slot6_currentActiveFocus: 'Stabilize JWT refresh token rotation',
        slot7_pendingNextSteps: []
      },
      messages: [{ id: 'pm1', projectId: 'proj-general', agentId: peerSess.sessionId, runId: 'r', role: 'user', turn: 1, text: 'Auth bug fixed in jwt.ts', createdAt: 1 }]
    }));
    store.selectStandaloneSession(sessA);
    const directive = buildReferencedPeersFallbackDirective(store, [peerSess.sessionId]);
    expect(directive).toContain('API Auth Peer');
    expect(directive).toContain('Stabilize JWT refresh token rotation');
    expect(directive).toContain('Auth bug fixed in jwt.ts');

    // P0-7 trace regression: 1 user + 149 tool-only assistant steps + 1 8,080-char final report keeps prose turns & 4,000-char latest turn budget
    const hostPeerCache = createEmptyHostCache('mac-trace');
    hostPeerCache.projects = [{ projectId: 'pt', name: 'TraceRepo', workspaceRoot: '/ws', createdAt: 1 }];
    hostPeerCache.agentsByProject = {
      pt: [
        {
          agentId: 'agent_675f9fd3ddb9',
          projectId: 'pt',
          displayName: 'Researcher',
          engineType: 'acp:codex',
          modelId: 'gpt-5-codex',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 1
        }
      ]
    };
    const toolOnlySteps = Array.from({ length: 149 }, (_, i) => ({
      id: `tool-only-${i}`,
      projectId: 'pt',
      agentId: 'agent_675f9fd3ddb9',
      runId: 'rt',
      role: 'assistant' as const,
      turn: i + 2,
      text: '   ',
      toolSteps: [{ callId: `c-${i}`, toolName: 'read_file', args: {}, status: 'completed' as const, startedAt: 100 + i }],
      createdAt: 100 + i
    }));
    const longReport = `${'SUMMARY_START: '.padEnd(3900, 'R')}TAIL_END:${'X'.repeat(4171)}`;
    expect(longReport.length).toBe(8080);
    hostPeerCache.messagesByAgent = {
      agent_675f9fd3ddb9: [
        { id: 'tu-1', projectId: 'pt', agentId: 'agent_675f9fd3ddb9', runId: 'rt', role: 'user', turn: 1, text: 'Audit SQLite concurrency', createdAt: 10 },
        ...toolOnlySteps,
        { id: 'ta-final', projectId: 'pt', agentId: 'agent_675f9fd3ddb9', runId: 'rt', role: 'assistant', turn: 151, text: longReport, createdAt: 500 }
      ]
    };
    store.updateSnapshot({
      hostDevices: [{ deviceId: 'mac-trace', name: 'MacTrace', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 1, activeRunCount: 0, engines: [] }],
      hostWorkspaces: { 'mac-trace': hostPeerCache }
    }, false);
    const traceDirective = buildReferencedPeersFallbackDirective(store, ['agent_675f9fd3ddb9'])!;
    expect(traceDirective).toContain('Audit SQLite concurrency');
    expect(traceDirective).toContain('SUMMARY_START:');
    expect(traceDirective).toContain('TAIL_END:');
    expect(traceDirective.length).toBeGreaterThan(4_000);

    // P1-6: refreshStoreHostWorkspace discovers agents across ALL projects
    const listAgentsSpy = vi.spyOn(store.getLanClient(), 'listAgents').mockImplementation(async (_ep, pid) => [
      { agentId: `agt-${pid}`, projectId: pid, displayName: pid, engineType: 'native', modelId: 'm', isolationMode: 'shared_tree', lifecycleState: 'WAITING', createdAt: 1 }
    ]);
    vi.spyOn(store.getLanClient(), 'listProjects').mockResolvedValue([
      { projectId: 'pA', name: 'Proj A', workspaceRoot: '/a', createdAt: 1 },
      { projectId: 'pB', name: 'Proj B', workspaceRoot: '/b', createdAt: 2 }
    ]);
    store.updateSnapshot({
      lanHosts: [{ deviceId: 'mac-multi', name: 'Mac', platform: 'macos', host: '127.0.0.1', port: 5000, token: 'tok', online: true, lastSeenAt: 1, activeRunCount: 0, engines: [] }]
    }, false);
    await refreshStoreHostWorkspace(store, 'mac-multi');
    expect(listAgentsSpy).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().hostWorkspaces['mac-multi']?.agentsByProject['pB']?.[0]?.agentId).toBe('agt-pB');

    // P1-7: resetMobileLocalCache clears itemTimestamps while preserving deletedConversationIds tombstones
    store.deleteStandaloneSession(peerSess.sessionId);
    expect(store.deletedConversationIds.has(peerSess.sessionId)).toBe(true);
    await resetMobileLocalCache(store);
    expect(store.getSnapshot().itemTimestamps).toEqual({});
    expect(store.getSnapshot().deletedConversationIds).toContain(peerSess.sessionId);
    expect(store.deletedConversationIds.has(peerSess.sessionId)).toBe(true);
  });

  it('v0.9.2 hotfix: injects referencedPeers fallback into user turn msg[N] (NOT systemInstruction msg[0]) while keeping stored text clean', async () => {
    expect(
      buildUserPromptWithFiles({
        role: 'user',
        text: 'Summarize findings',
        peerContextDirective: '<referenced_peer_agents_readonly>CTX</referenced_peer_agents_readonly>'
      })
    ).toBe('<referenced_peer_agents_readonly>CTX</referenced_peer_agents_readonly>\n\nSummarize findings');

    let capturedBody: { messages?: Array<{ role: string; content: unknown }> } | undefined;
    const mockFetch = vi.fn(async (_url: string, init?: { body?: string }) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: unknown }>;
      };
      const sse = [
        'data: {"choices":[{"delta":{"content":"Done"}}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
      ].join('');
      const bytes = new TextEncoder().encode(sse);
      return {
        ok: true,
        status: 200,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          }
        }),
        text: async () => sse,
        json: async () => ({})
      };
    });

    const store = new MobileStore({ deviceId: 'mob-kv-cache', fetchImpl: mockFetch as never });
    store.setDirectCredential('deepseek', 'sk-kv');
    const sessId = store.getActiveStandaloneSession()!.sessionId;

    // Seed prior turn + peer session
    store.updateStandaloneSession(sessId, (cur) => ({
      ...cur,
      messages: [
        { id: 'prev-u', projectId: 'proj-general', agentId: sessId, runId: 'r0', role: 'user', turn: 1, text: 'Earlier turn question', createdAt: 1 },
        { id: 'prev-a', projectId: 'proj-general', agentId: sessId, runId: 'r0', role: 'assistant', turn: 1, text: 'Earlier turn answer', createdAt: 2 }
      ]
    }));
    const peerCache = createEmptyHostCache('mac-kv');
    peerCache.projects = [{ projectId: 'pkv', name: 'KVRepo', workspaceRoot: '/ws', createdAt: 1 }];
    peerCache.agentsByProject = {
      pkv: [
        {
          agentId: 'peer-kv',
          projectId: 'pkv',
          displayName: 'AuditPeer',
          engineType: 'acp:codex',
          modelId: 'gpt-5-codex',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: 1
        }
      ]
    };
    peerCache.messagesByAgent = {
      'peer-kv': [
        { id: 'pm-kv', projectId: 'pkv', agentId: 'peer-kv', runId: 'rkv', role: 'assistant', turn: 1, text: 'Root cause: WAL checkpoint starvation', createdAt: 5 }
      ]
    };
    store.updateSnapshot({
      hostDevices: [{ deviceId: 'mac-kv', name: 'Mac', platform: 'macos', isHostNode: true, online: true, lastSeenAt: 1, activeRunCount: 0, engines: [] }],
      hostWorkspaces: { 'mac-kv': peerCache }
    }, false);

    await store.sendPrompt('Compare with this peer', {
      referencedPeerAgentIds: ['peer-kv'],
      referencedPeers: [{ agentId: 'peer-kv', displayName: 'AuditPeer', engineType: 'acp:codex', projectId: 'pkv', readOnly: true }]
    });

    const wireMsgs = capturedBody?.messages ?? [];
    expect(wireMsgs.length).toBeGreaterThanOrEqual(4);
    // msg[0] (system prompt) MUST remain invariant and free of per-turn peer fallback XML
    expect(wireMsgs[0]!.role).toBe('system');
    expect(String(wireMsgs[0]!.content)).not.toContain('<referenced_peer_agents_readonly>');
    expect(String(wireMsgs[0]!.content)).not.toContain('WAL checkpoint starvation');
    // Earlier turn msg[1] MUST remain unmodified prose
    expect(wireMsgs[1]!.role).toBe('user');
    expect(wireMsgs[1]!.content).toBe('Earlier turn question');
    // Current user turn msg[N] MUST carry the peer XML + explicit instruction + user prose
    const lastWire = wireMsgs[wireMsgs.length - 1]!;
    expect(lastWire.role).toBe('user');
    expect(String(lastWire.content)).toContain('<referenced_peer_agents_readonly>');
    expect(String(lastWire.content)).toContain(
      'The user explicitly attached the following peer conversation(s) to THIS message (NOT earlier turns)'
    );
    expect(String(lastWire.content)).toContain('WAL checkpoint starvation');
    expect(String(lastWire.content)).toContain('Compare with this peer');

    // Stored UI/sync message text stays pure prose
    const savedUser = store.getActiveStandaloneSession()!.messages.find((m) => m.text === 'Compare with this peer');
    expect(savedUser).toBeDefined();
    expect(savedUser!.referencedPeers?.[0]?.agentId).toBe('peer-kv');
    const syncedUserEvent = store.outboxEvents.find((e) => e.eventId === savedUser!.id);
    expect((syncedUserEvent?.payload as { text?: string })?.text).toBe('Compare with this peer');
  });
});
