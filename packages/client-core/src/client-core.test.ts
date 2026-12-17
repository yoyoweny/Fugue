import { createCipheriv, createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createEventEnvelope, type E2eeEncryptedEnvelope, type PersistedChatItem, type UiMessage } from '@fugue/protocol';
import {
  BoundedEventDeduplicator,
  ClockOffsetEstimator,
  DiffHunkStateMachine,
  E2eeCryptoError,
  MessagePartProjector,
  OfflineOutboxQueue,
  ReconnectBackoffController,
  applyHunkInText,
  base64ToBytes,
  bytesToBase64,
  clearMarkdownAstCache,
  compareLwwStamps,
  computePassphrasePreviewFingerprint,
  computeReconnectDelayMs,
  decryptE2eeEnvelope,
  detectSyntaxLanguage,
  encryptE2eeEnvelope,
  formatSyntaxLanguageLabel,
  groupToolItems,
  mergeDeterministicMessages,
  parseMarkdownAstCached,
  parseUnifiedDiff,
  parseUnifiedDiffToParts,
  prettifyLatexMath,
  projectPersistedHistory,
  revertHunkInText,
  toDiffPatchPart,
  tokenizeCodeLines,
  tokenizeSingleLine
} from './index.js';

describe('@fugue/client-core — markdown & syntax', () => {
  it('parses markdown AST with block-level memoized cache hits and stable blockKeys', () => {
    clearMarkdownAstCache();
    const md = [
      '# Fugue Architecture',
      '',
      'A paragraph with **bold**, `code`, and $x^2 + y^2$.',
      '',
      '| Metric | Score |',
      '| :--- | ---: |',
      '| Fidelity | 95 |',
      '',
      '```ts',
      'export const answer = 42;',
      '```',
      '',
      '$$',
      '\\alpha + \\beta = \\gamma',
      '$$'
    ].join('\n');

    const first = parseMarkdownAstCached(md);
    expect(first.cacheHit).toBe(false);
    expect(first.blocks.map((b) => b.type)).toEqual([
      'heading',
      'paragraph',
      'table',
      'code_block',
      'math_block'
    ]);
    expect(first.blockKeys).toHaveLength(first.blocks.length);

    const second = parseMarkdownAstCached(md);
    expect(second.cacheHit).toBe(true);
    expect(second.blockKeys).toEqual(first.blockKeys);
    expect(prettifyLatexMath('\\alpha + \\beta')).toContain('α');

    clearMarkdownAstCache();
    const third = parseMarkdownAstCached(md);
    expect(third.cacheHit).toBe(false);
  });

  it('detects languages and tokenizes single-line and multiline code consistently', () => {
    expect(detectSyntaxLanguage('src/App.tsx')).toBe('typescript');
    expect(detectSyntaxLanguage('Dockerfile')).toBe('shell');
    expect(formatSyntaxLanguageLabel('typescript')).toBe('TypeScript');

    const lines = tokenizeCodeLines(
      ['/* block', '   comment */', 'export const count: number = 42;'].join('\n'),
      'typescript'
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]?.[0]).toEqual({ type: 'comment', text: '/* block' });
    expect(lines[1]?.[0]).toEqual({ type: 'comment', text: '   comment */' });
    expect(lines[2]?.some((t) => t.type === 'keyword' && t.text === 'export')).toBe(true);
    expect(lines[2]?.some((t) => t.type === 'number' && t.text === '42')).toBe(true);

    const single = tokenizeSingleLine('SELECT * FROM users WHERE id = 1;', 'sql');
    expect(single.some((t) => t.type === 'keyword' && t.text === 'SELECT')).toBe(true);
  });
});

describe('@fugue/client-core — unified diff parser & hunk Keep/Revert state machine', () => {
  const multiFileDiff = [
    'diff --git a/src/math.ts b/src/math.ts',
    '--- a/src/math.ts',
    '+++ b/src/math.ts',
    '@@ -1,4 +1,4 @@',
    ' export function add(a: number, b: number) {',
    '-  return a + b;',
    '+  return a + b + 0;',
    ' }',
    '@@ -8,3 +8,4 @@',
    ' export function mul(a: number, b: number) {',
    '   return a * b;',
    ' }',
    '+export const VERSION = 2;',
    'diff --git a/README.md b/README.md',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/README.md',
    '@@ -0,0 +1,2 @@',
    '+# Title',
    '+Hello'
  ].join('\n');

  it('parses multi-file unified diffs and converts cleanly to DiffPatchPart', () => {
    const files = parseUnifiedDiff(multiFileDiff);
    expect(files).toHaveLength(2);
    expect(files[0]?.filePath).toBe('src/math.ts');
    expect(files[0]?.language).toBe('typescript');
    expect(files[0]?.hunks).toHaveLength(2);
    expect(files[0]?.additions).toBe(2);
    expect(files[0]?.deletions).toBe(1);
    expect(files[1]?.isNewFile).toBe(true);
    expect(files[1]?.filePath).toBe('README.md');

    const part = toDiffPatchPart(files[0]!);
    expect(part.kind).toBe('diff_patch');
    expect(part.hunks).toHaveLength(2);
    expect(parseUnifiedDiffToParts(multiFileDiff)).toHaveLength(2);
  });

  it('deterministically reverts individual hunks with undoText and supports Keep/Revert state machine', () => {
    const files = parseUnifiedDiff(multiFileDiff);
    const mathFile = files[0]!;
    const newText = [
      'export function add(a: number, b: number) {',
      '  return a + b + 0;',
      '}',
      '',
      'export function sub(a: number, b: number) {',
      '  return a - b;',
      '}',
      'export function mul(a: number, b: number) {',
      '  return a * b;',
      '}',
      'export const VERSION = 2;',
      ''
    ].join('\n');

    const singleRevert = revertHunkInText(newText, mathFile.hunks[0]!);
    expect(singleRevert.ok).toBe(true);
    expect(singleRevert.text).toContain('return a + b;');
    expect(singleRevert.text).toContain('export const VERSION = 2;');
    expect(singleRevert.undoText).toBe(newText);

    const reapplied = applyHunkInText(singleRevert.text, mathFile.hunks[0]!);
    expect(reapplied.ok).toBe(true);
    expect(reapplied.text).toBe(newText);

    const machine = new DiffHunkStateMachine(mathFile, newText);
    const h0 = mathFile.hunks[0]!.id;
    const h1 = mathFile.hunks[1]!.id;

    const rev1 = machine.revertHunk(h1);
    expect(rev1.result.ok).toBe(true);
    expect(rev1.snapshot.revertedCount).toBe(1);
    expect(rev1.snapshot.currentText).not.toContain('export const VERSION = 2;');

    const kept0 = machine.keepHunk(h0);
    expect(kept0.keptCount).toBe(1);
    expect(kept0.allResolved).toBe(true);

    const undone = machine.undoLast();
    expect(undone).not.toBeNull();
    expect(undone?.currentText).toBe(newText);
    expect(undone?.decisions[h1]).toBe('pending');

    const revertedAll = machine.revertAll();
    expect(revertedAll.result.ok).toBe(true);
    expect(revertedAll.snapshot.revertedCount).toBe(2);
    expect(revertedAll.snapshot.currentText).toContain('return a + b;');
    expect(revertedAll.snapshot.currentText).not.toContain('export const VERSION = 2;');

    const undoneAll = machine.undoLast();
    expect(undoneAll?.currentText).toBe(newText);
  });
});

describe('@fugue/client-core — E2EE crypto (WebCrypto <-> Node 22 byte compatibility)', () => {
  it('encodes/decodes base64 cleanly and rejects malformed strings', () => {
    const sample = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const b64 = bytesToBase64(sample);
    expect(Array.from(base64ToBytes(b64))).toEqual(Array.from(sample));
    expect(() => base64ToBytes('***invalid***')).toThrow(E2eeCryptoError);
  });

  it('round-trips WebCrypto envelopes and matches Node crypto byte-for-byte', async () => {
    const passphrase = 'Fugue-Master-Passphrase-赋格-2026!';
    const payload = { providers: [{ id: 'anthropic', key: 'sk-test-secret' }], locale: 'zh-CN' };
    const iterations = 2000;

    const envelope = await encryptE2eeEnvelope(payload, {
      passphrase,
      deviceId: 'mac-mini-01',
      revision: 3,
      iterations
    });
    expect(envelope.version).toBe(1);
    expect(envelope.revision).toBe(3);

    // Decrypt via @fugue/client-core WebCrypto
    const decrypted = await decryptE2eeEnvelope<typeof payload>(envelope, passphrase, { iterations });
    expect(decrypted).toEqual(payload);

    // Decrypt the exact same envelope via Node `node:crypto`
    const saltBuf = Buffer.from(envelope.kdfSaltBase64, 'base64');
    const ivBuf = Buffer.from(envelope.ivBase64, 'base64');
    const ciphertextBuf = Buffer.from(envelope.ciphertextBase64, 'base64');
    const tagBuf = Buffer.from(envelope.authTagBase64, 'base64');
    const nodeKey = pbkdf2Sync(passphrase.normalize('NFKC'), saltBuf, iterations, 32, 'sha256');
    const decipher = createDecipheriv('aes-256-gcm', nodeKey, ivBuf);
    decipher.setAuthTag(tagBuf);
    const nodePlain = Buffer.concat([decipher.update(ciphertextBuf), decipher.final()]).toString('utf8');
    expect(JSON.parse(nodePlain)).toEqual(payload);

    // Encrypt via Node `node:crypto` and decrypt via WebCrypto
    const cipher = createCipheriv('aes-256-gcm', nodeKey, ivBuf);
    const nodeCipher = Buffer.concat([cipher.update(JSON.stringify({ ok: true, seq: 9 }), 'utf8'), cipher.final()]);
    const nodeEnvelope: E2eeEncryptedEnvelope = {
      version: 1,
      kdfSaltBase64: saltBuf.toString('base64'),
      ivBase64: ivBuf.toString('base64'),
      ciphertextBase64: nodeCipher.toString('base64'),
      authTagBase64: cipher.getAuthTag().toString('base64'),
      keyFingerprint: envelope.keyFingerprint,
      revision: 4,
      updatedAt: 1700000000000,
      updatedByDeviceId: 'win-host-01'
    };
    const fromNode = await decryptE2eeEnvelope<{ ok: boolean; seq: number }>(nodeEnvelope, passphrase, { iterations });
    expect(fromNode).toEqual({ ok: true, seq: 9 });

    await expect(decryptE2eeEnvelope(envelope, 'wrong-pass', { iterations })).rejects.toMatchObject({
      code: 'DECRYPTION_FAILED'
    });
    const preview = await computePassphrasePreviewFingerprint(passphrase, envelope.kdfSaltBase64);
    expect(preview.kdfSaltBase64).toBe(envelope.kdfSaltBase64);
    expect(preview.keyFingerprint).toHaveLength(16);
  });
});

describe('@fugue/client-core — transport primitives', () => {
  it('computes bounded jittered exponential backoff and enforces maxAttempts', () => {
    const d1 = computeReconnectDelayMs(1, { baseDelayMs: 1000, maxDelayMs: 10_000, jitterRatio: 0.2, random: () => 0.5 });
    const d2 = computeReconnectDelayMs(2, { baseDelayMs: 1000, maxDelayMs: 10_000, jitterRatio: 0.2, random: () => 0.5 });
    const d6 = computeReconnectDelayMs(6, { baseDelayMs: 1000, maxDelayMs: 10_000, jitterRatio: 0, random: () => 0.5 });
    expect(d1).toBe(1000);
    expect(d2).toBe(2000);
    expect(d6).toBe(10_000);

    const ctrl = new ReconnectBackoffController({ baseDelayMs: 500, maxAttempts: 2, jitterRatio: 0 });
    expect(ctrl.nextDelayMs()).toBe(500);
    expect(ctrl.nextDelayMs()).toBe(1000);
    expect(ctrl.nextDelayMs()).toBeNull();
    expect(ctrl.exhausted).toBe(true);
    ctrl.reset();
    expect(ctrl.exhausted).toBe(false);
    expect(ctrl.attempts).toBe(0);
  });

  it('deduplicates monotonic seq cursors, detects gaps, and bounds tracked IDs', () => {
    const dedup = new BoundedEventDeduplicator({ maxEventIds: 3, maxScopes: 2 });
    expect(dedup.acceptEnvelope({ scopeKey: 'proj-a', seq: 1, eventId: 'e1' }).accepted).toBe(true);
    expect(dedup.acceptEnvelope({ scopeKey: 'proj-a', seq: 1, eventId: 'e2' }).reason).toBe('duplicate_seq');
    const gap = dedup.acceptEnvelope({ scopeKey: 'proj-a', seq: 4, eventId: 'e4' });
    expect(gap.accepted).toBe(true);
    expect(gap.gapDetected).toBe(true);
    expect(dedup.acceptEnvelope({ scopeKey: 'proj-a', seq: 5, eventId: 'e4' }).reason).toBe('duplicate_id');

    expect(dedup.acceptEventId('e5')).toBe(true);
    expect(dedup.acceptEventId('e6')).toBe(true);
    expect(dedup.trackedEventIdCount).toBe(3);
    expect(dedup.hasEventId('e1')).toBe(false);
  });

  it('queues, deduplicates, retries, and hydrates offline outbox entries', async () => {
    const queue = new OfflineOutboxQueue<{ value: string }>({
      maxRetries: 2,
      retryBaseDelayMs: 1000,
      jitterRatio: 0
    });
    queue.enqueue({ id: 'op-1', dedupeKey: 'pref:theme', payload: { value: 'light' }, nowMs: 100 });
    queue.enqueue({ id: 'op-2', dedupeKey: 'pref:theme', payload: { value: 'dark' }, nowMs: 110 });
    queue.enqueue({ id: 'op-3', payload: { value: 'msg-hi' }, nowMs: 120 });
    expect(queue.size).toBe(2);

    const firstFlush = await queue.flush(
      async () => ({ ackedIds: ['op-2'], failed: [{ id: 'op-3', error: 'timeout' }] }),
      { nowMs: 200 }
    );
    expect(firstFlush).toEqual({ attempted: 2, acked: 1, failed: 1, dropped: 0, remaining: 1 });
    expect(queue.peekDue(500)).toHaveLength(0);
    expect(queue.peekDue(1200)).toHaveLength(1);

    const snap = queue.snapshot();
    const restored = new OfflineOutboxQueue<{ value: string }>({ maxRetries: 2, retryBaseDelayMs: 1000, jitterRatio: 0 });
    restored.hydrate(snap);
    expect(restored.size).toBe(1);

    const dropFlush = await restored.flush(
      async () => ({ ackedIds: [], failed: [{ id: 'op-3', error: 'still offline' }] }),
      { nowMs: 1300 }
    );
    expect(dropFlush.dropped).toBe(1);
    expect(restored.size).toBe(0);
  });

  it('calibrates NTP clock offsets and merges multi-device messages deterministically', () => {
    const clock = new ClockOffsetEstimator();
    clock.recordSample({ localSentMs: 1000, localReceivedMs: 1040, serverTimeMs: 1520 });
    expect(clock.offsetMs).toBe(500);
    expect(clock.nowCalibrated(2000)).toBe(2500);

    expect(compareLwwStamps({ calibratedTsMs: 100, deviceId: 'b' }, { calibratedTsMs: 100, deviceId: 'a' })).toBeGreaterThan(0);

    const batchA = [
      { id: 'm2', calibratedTsMs: 2000, deviceId: 'dev-b', text: 'second' },
      { id: 'm1', calibratedTsMs: 2000, deviceId: 'dev-a', text: 'first' }
    ];
    const batchB = [
      { id: 'm3', calibratedTsMs: 1000, deviceId: 'dev-c', text: 'earliest' },
      { id: 'm2', calibratedTsMs: 2000, deviceId: 'dev-b', text: 'second-updated', updatedAtMs: 2500 }
    ];
    const mergedAB = mergeDeterministicMessages(batchA, batchB);
    const mergedBA = mergeDeterministicMessages(batchB, batchA);
    expect(mergedAB).toEqual(mergedBA);
    expect(mergedAB.map((m) => m.id)).toEqual(['m3', 'm1', 'm2']);
    expect(mergedAB[2]?.text).toBe('second-updated');
  });
});

describe('@fugue/client-core — isomorphic MessagePart[] projector & tool grouping', () => {
  it('collapses >=2 consecutive non-failed tools and keeps failed tools expanded', () => {
    const groups = groupToolItems([
      { callId: 'c1', toolName: 'read_file', status: 'completed', filePath: 'a.ts' },
      { callId: 'c2', toolName: 'read_file', status: 'completed', filePath: 'b.ts' },
      { callId: 'c3', toolName: 'run_shell', status: 'failed', outputPreview: 'exit 1' },
      { callId: 'c4', toolName: 'edit_file', status: 'completed', filePath: 'a.ts' }
    ]);

    expect(groups).toHaveLength(3);
    expect(groups[0]?.collapsedByDefault).toBe(true);
    expect(groups[0]?.items).toHaveLength(2);
    expect(groups[1]?.status).toBe('failed');
    expect(groups[1]?.collapsedByDefault).toBe(false);
    expect(groups[2]?.collapsedByDefault).toBe(false);
    expect(groups[2]?.items).toHaveLength(1);
  });

  it('projects Native, ACP, and Direct event streams into 100% isomorphic UiMessage.parts', () => {
    const unifiedDiff = [
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,1 +1,1 @@',
      '-oldLine',
      '+newLine'
    ].join('\n');

    // 1. Native channel
    const nativeProj = new MessagePartProjector({ sourceEngine: 'native' });
    const wrap = (seq: number, timestamp: number, payload: Parameters<typeof createEventEnvelope>[0]['payload']) =>
      createEventEnvelope({ projectId: 'p1', agentId: 'a1', runId: 'r1', seq, timestamp, payload });

    nativeProj.applyNativeEnvelope(wrap(1, 1000, { type: 'message.user', turn: 1, messageId: 'u1', text: 'Fix bug' }));
    nativeProj.applyNativeEnvelope(wrap(2, 1100, { type: 'run.started', modelId: 'claude-4', workspaceRoot: '/repo' }));
    nativeProj.applyNativeEnvelope(wrap(3, 1200, { type: 'message.delta', turn: 1, channel: 'thinking', delta: 'Inspecting code...' }));
    nativeProj.applyNativeEnvelope(wrap(4, 1500, { type: 'plan.updated', plan: { agentId: 'a1', updatedAt: 1500, steps: [{ id: 's1', title: 'Patch app.ts', status: 'in_progress' }] } }));
    nativeProj.applyNativeEnvelope(wrap(5, 1600, { type: 'tool.started', callId: 't1', toolName: 'read_file', args: { path: 'src/app.ts' } }));
    nativeProj.applyNativeEnvelope(wrap(6, 1700, { type: 'tool.finished', callId: 't1', toolName: 'read_file', ok: true, outputPreview: 'oldLine', filePath: 'src/app.ts', durationMs: 100 }));
    nativeProj.applyNativeEnvelope(wrap(7, 1800, { type: 'tool.started', callId: 't2', toolName: 'edit_file', args: { path: 'src/app.ts' } }));
    nativeProj.applyNativeEnvelope(wrap(8, 1900, { type: 'tool.finished', callId: 't2', toolName: 'edit_file', ok: true, outputPreview: 'updated', filePath: 'src/app.ts', diffPreview: unifiedDiff, durationMs: 100 }));
    nativeProj.applyNativeEnvelope(wrap(9, 2000, { type: 'tool.started', callId: 't3', toolName: 'run_shell', args: { command: 'pnpm test' } }));
    nativeProj.applyNativeEnvelope(wrap(10, 2100, { type: 'tool.finished', callId: 't3', toolName: 'run_shell', ok: false, outputPreview: 'AssertionError', durationMs: 100 }));
    nativeProj.applyNativeEnvelope(wrap(11, 2200, { type: 'message.delta', turn: 1, channel: 'text', delta: 'Done.' }));
    nativeProj.applyNativeEnvelope(wrap(12, 2300, { type: 'run.finished', status: 'completed', totalUsage: { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 } }));

    // 2. ACP channel
    const acpProj = new MessagePartProjector({ sourceEngine: 'acp' });
    acpProj.applyAcpEvent({ kind: 'user_message', messageId: 'u1', text: 'Fix bug', timestamp: 1000 });
    acpProj.applyAcpEvent({ kind: 'run_start', runId: 'r1', modelId: 'claude-4', timestamp: 1100 });
    acpProj.applyAcpEvent({ kind: 'session_update', timestamp: 1200, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting code...' } } });
    acpProj.applyAcpEvent({ kind: 'session_update', timestamp: 1500, update: { sessionUpdate: 'plan', entries: [{ content: 'Patch app.ts', status: 'in_progress' }] } });
    acpProj.applyAcpEvent({ kind: 'session_update', timestamp: 1600, update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'src/app.ts', kind: 'read_file', locations: [{ path: 'src/app.ts' }] } });
    acpProj.applyAcpEvent({ kind: 'session_update', timestamp: 1700, update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', kind: 'read_file', status: 'completed', rawOutput: 'oldLine', locations: [{ path: 'src/app.ts' }] } });
    acpProj.applyAcpEvent({ kind: 'session_update', timestamp: 1800, update: { sessionUpdate: 'tool_call', toolCallId: 't2', title: 'src/app.ts', kind: 'edit_file', locations: [{ path: 'src/app.ts' }] } });
    acpProj.applyAcpEvent({ kind: 'session_update', timestamp: 1900, update: { sessionUpdate: 'tool_call_update', toolCallId: 't2', kind: 'edit_file', status: 'completed', rawOutput: 'updated', locations: [{ path: 'src/app.ts' }], content: [{ type: 'diff', path: 'src/app.ts', oldText: 'oldLine', newText: 'newLine' }] } });
    acpProj.applyAcpEvent({ kind: 'session_update', timestamp: 2000, update: { sessionUpdate: 'tool_call', toolCallId: 't3', title: 'pnpm test', kind: 'run_shell' } });
    acpProj.applyAcpEvent({ kind: 'session_update', timestamp: 2100, update: { sessionUpdate: 'tool_call_update', toolCallId: 't3', kind: 'run_shell', status: 'failed', rawOutput: 'AssertionError' } });
    acpProj.applyAcpEvent({ kind: 'session_update', timestamp: 2200, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } });
    acpProj.applyAcpEvent({ kind: 'run_end', status: 'completed', timestamp: 2300 });

    // 3. Direct channel
    const directProj = new MessagePartProjector({ sourceEngine: 'direct' });
    directProj.applyDirectEvent({ kind: 'user_message', messageId: 'u1', text: 'Fix bug', timestamp: 1000 });
    directProj.applyDirectEvent({ kind: 'run_start', runId: 'r1', modelId: 'claude-4', timestamp: 1100 });
    directProj.applyDirectEvent({ kind: 'reasoning_delta', delta: 'Inspecting code...', timestamp: 1200 });
    directProj.applyDirectEvent({ kind: 'plan_updated', status: 'executing', steps: [{ id: 's1', title: 'Patch app.ts', status: 'in_progress' }], timestamp: 1500 });
    directProj.applyDirectEvent({ kind: 'tool_started', callId: 't1', toolName: 'read_file', filePath: 'src/app.ts', timestamp: 1600 });
    directProj.applyDirectEvent({ kind: 'tool_finished', callId: 't1', toolName: 'read_file', ok: true, outputPreview: 'oldLine', filePath: 'src/app.ts', timestamp: 1700 });
    directProj.applyDirectEvent({ kind: 'tool_started', callId: 't2', toolName: 'edit_file', filePath: 'src/app.ts', timestamp: 1800 });
    directProj.applyDirectEvent({ kind: 'tool_finished', callId: 't2', toolName: 'edit_file', ok: true, outputPreview: 'updated', filePath: 'src/app.ts', diffPreview: unifiedDiff, timestamp: 1900 });
    directProj.applyDirectEvent({ kind: 'tool_started', callId: 't3', toolName: 'run_shell', summary: 'pnpm test', timestamp: 2000 });
    directProj.applyDirectEvent({ kind: 'tool_finished', callId: 't3', toolName: 'run_shell', ok: false, outputPreview: 'AssertionError', timestamp: 2100 });
    directProj.applyDirectEvent({ kind: 'text_delta', delta: 'Done.', timestamp: 2200 });
    directProj.applyDirectEvent({ kind: 'run_end', status: 'completed', timestamp: 2300 });

    const stripShape = (msgs: UiMessage[]) =>
      msgs.map((m) => ({
        role: m.role,
        status: m.status,
        parts: m.parts.map((p) => {
          if (p.kind === 'reasoning') return { kind: p.kind, text: p.text, streaming: p.streaming, collapsedByDefault: p.collapsedByDefault, durationMs: p.durationMs };
          if (p.kind === 'plan') return { kind: p.kind, status: p.status, titles: p.steps.map((s) => s.title) };
          if (p.kind === 'tool_group') return { kind: p.kind, status: p.status, collapsedByDefault: p.collapsedByDefault, calls: p.items.map((i) => `${i.callId}:${i.status}`) };
          if (p.kind === 'diff_patch') return { kind: p.kind, filePath: p.filePath, additions: p.additions, deletions: p.deletions, hunks: p.hunks.length };
          if (p.kind === 'text') return { kind: p.kind, text: p.text };
          return { kind: p.kind };
        })
      }));

    const nativeShape = stripShape(nativeProj.getMessages());
    const acpShape = stripShape(acpProj.getMessages());
    const directShape = stripShape(directProj.getMessages());

    expect(acpShape).toEqual(nativeShape);
    expect(directShape).toEqual(nativeShape);

    const assistantParts = nativeShape[1]!.parts;
    expect(assistantParts.map((p) => p.kind)).toEqual([
      'reasoning',
      'plan',
      'tool_group',
      'diff_patch',
      'tool_group',
      'text'
    ]);
    expect(assistantParts[0]).toMatchObject({ kind: 'reasoning', streaming: false, collapsedByDefault: true, durationMs: 300 });
    expect(assistantParts[2]).toMatchObject({ kind: 'tool_group', status: 'completed', collapsedByDefault: true, calls: ['t1:completed', 't2:completed'] });
    expect(assistantParts[4]).toMatchObject({ kind: 'tool_group', status: 'failed', collapsedByDefault: false, calls: ['t3:failed'] });

    // Persisted history projection matches canonical part structure
    const persisted: PersistedChatItem[] = [
      {
        id: 'hist-1',
        projectId: 'p1',
        agentId: 'a1',
        runId: 'r1',
        role: 'assistant',
        turn: 1,
        thinking: 'Checking...',
        text: 'All set.',
        toolSteps: [
          { callId: 'c1', toolName: 'read_file', args: {}, status: 'completed', startedAt: 1 },
          { callId: 'c2', toolName: 'edit_file', args: {}, status: 'completed', startedAt: 2, filePath: 'src/app.ts', diffPreview: unifiedDiff }
        ],
        createdAt: 100
      }
    ];
    const projectedHistory = projectPersistedHistory(persisted);
    expect(projectedHistory[0]?.parts.map((p) => p.kind)).toEqual(['reasoning', 'tool_group', 'diff_patch', 'text']);
  });
});
