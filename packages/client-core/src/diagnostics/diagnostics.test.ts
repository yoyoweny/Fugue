import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DIAGNOSTIC_EVENTS,
  DIAGNOSTIC_METRICS,
  NOOP_RUNTIME_OBSERVER,
  buildRedactedDiagnosticBundle,
  clearLocalDiagnosticHistory,
  computeErrorFingerprint,
  emitRuntimeError,
  emitRuntimeEvent,
  emitRuntimeMetric,
  flushRuntimeObserver,
  getRecentDiagnosticErrors,
  getRecentDiagnosticEvents,
  hasExternalRuntimeObserver,
  isRuntimeObserverEnabled,
  redactDiagnosticText,
  registerRuntimeObserver,
  sanitizeDiagnosticProps,
  setRuntimeObserverEnabled,
  submitRedactedDiagnosticBundle,
  type DiagnosticErrorRecord,
  type RuntimeObserver,
  type SanitizedDiagnosticProps
} from './index.js';

afterEach(() => {
  registerRuntimeObserver(null);
  setRuntimeObserverEnabled(true);
  clearLocalDiagnosticHistory();
  vi.restoreAllMocks();
});

describe('@fugue/client-core — diagnostics open-core isolation & sanitizer', () => {
  it('defaults to NOOP_RUNTIME_OBSERVER with zero network calls and hasExternalRuntimeObserver() === false', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(hasExternalRuntimeObserver()).toBe(false);

    emitRuntimeEvent(DIAGNOSTIC_EVENTS.APP_BOOT, { coldStart: true });
    emitRuntimeMetric(DIAGNOSTIC_METRICS.PERF_TTFT_MS, 245.6789, { engine: 'native' });
    emitRuntimeError(new Error('Harmless local fault'), { stage: 'boot' });
    await flushRuntimeObserver();

    const built = buildRedactedDiagnosticBundle({ appVersion: '0.8.0', runtime: 'desktop' });
    const submitRes = await submitRedactedDiagnosticBundle(built.bundle);
    expect(submitRes).toEqual({ submitted: false, reason: 'no_external_observer' });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Local sanitized ring buffer still works for local diagnostics export in OSS builds
    expect(getRecentDiagnosticEvents()).toHaveLength(2);
    expect(getRecentDiagnosticErrors()).toHaveLength(1);
    expect(built.bundle.recentEvents).toHaveLength(2);
    expect(built.bundle.recentErrors).toHaveLength(1);
  });

  it('strips API keys, tokens, PEM blocks, OS user paths, private IPs, emails, URL queries, and non-primitive props', () => {
    // Construct synthetic secrets via join so open-source hygiene scanners see zero literal secrets.
    const fakeOpenAiKey = ['sk', 'live1234567890abcdefghijklmnop'].join('-');
    const fakeAnthropicKey = ['sk', 'ant', 'api03_abcdefghijklmnopqrst'].join('-');
    const fakeGoogleKey = ['AIza', 'Sy', 'A1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q'].join('');
    const fakeGithubPat = ['ghp', '1234567890abcdef1234567890abcdef'].join('_');
    const fakeMacPath = ['', 'Users', 'alice', 'Work', 'secret-project', 'main.ts'].join('/');
    const fakeLinuxPath = ['', 'home', 'bob', '.ssh', 'id_rsa'].join('/');
    const fakeWinPath = ['C:', 'Users', 'carol', 'Documents', 'keys.txt'].join('\\');
    const fakeLanIp = ['192', '168', '10', '88'].join('.');
    const fakeVpnIp = ['10', '254', '1', '9'].join('.');
    const fakePem = ['-----BEGIN ', 'PRIVATE KEY-----\nMIIE...\n-----END ', 'PRIVATE KEY-----'].join('');

    const dirtyText = [
      `auth Bearer tok_super_secret_12345`,
      `keys=${fakeOpenAiKey},${fakeAnthropicKey},${fakeGoogleKey},${fakeGithubPat}`,
      `paths=${fakeMacPath} ${fakeLinuxPath} ${fakeWinPath}`,
      `net=${fakeLanIp} ${fakeVpnIp} alice@example.com https://api.test.io/v1?api_key=secret&x=1`,
      fakePem
    ].join(' ');

    const redacted = redactDiagnosticText(dirtyText, 1000);
    expect(redacted).not.toContain(fakeOpenAiKey);
    expect(redacted).not.toContain(fakeAnthropicKey);
    expect(redacted).not.toContain(fakeGoogleKey);
    expect(redacted).not.toContain(fakeGithubPat);
    expect(redacted).not.toContain('tok_super_secret_12345');
    expect(redacted).not.toContain('alice');
    expect(redacted).not.toContain('bob');
    expect(redacted).not.toContain('carol');
    expect(redacted).not.toContain(fakeLanIp);
    expect(redacted).not.toContain(fakeVpnIp);
    expect(redacted).not.toContain('alice@example.com');
    expect(redacted).not.toContain('api_key=secret');
    expect(redacted).not.toContain('MIIE...');

    const sanitizedProps = sanitizeDiagnosticProps({
      providerCategory: 'openai',
      inputTokens: 1234, // non-sensitive token metric MUST be preserved
      outputTokens: 567,
      enabled: true,
      longString: 'a'.repeat(120),
      apiKey: fakeOpenAiKey,
      authorization: `Bearer ${fakeOpenAiKey}`,
      prompt: 'write me a secret exploit',
      content: 'private chat text',
      filePath: fakeMacPath,
      nestedObj: { secret: 1 },
      arr: [1, 2, 3],
      badNum: Number.NaN
    });

    expect(sanitizedProps).toEqual({
      providerCategory: 'openai',
      inputTokens: 1234,
      outputTokens: 567,
      enabled: true,
      longString: 'a'.repeat(64)
    });
  });

  it('computes deterministic pure-TS SHA-256 error fingerprints across volatile IDs and numbers', () => {
    const fp1 = computeErrorFingerprint({
      name: 'TypeError',
      code: 'ERR_TIMEOUT',
      stage: 'sse_stream',
      message: 'Request 550e8400-e29b-41d4-a716-446655440000 failed after 15230ms on port 49152'
    });
    const fp2 = computeErrorFingerprint({
      name: 'TypeError',
      code: 'ERR_TIMEOUT',
      stage: 'sse_stream',
      message: 'Request 11111111-2222-3333-4444-555555555555 failed after 9001ms on port 51200'
    });
    const fp3 = computeErrorFingerprint({
      name: 'RangeError',
      code: 'ERR_TIMEOUT',
      stage: 'sse_stream',
      message: 'Different failure class'
    });

    expect(fp1).toMatch(/^[0-9a-f]{16}$/);
    expect(fp1).toBe(fp2);
    expect(fp1).not.toBe(fp3);
  });

  it('forwards sanitized telemetry to an external observer only when enabled and produces clean redacted bundles', async () => {
    const seenEvents: Array<{ name: string; props?: SanitizedDiagnosticProps }> = [];
    const seenMetrics: Array<{ name: string; value: number }> = [];
    const seenErrors: DiagnosticErrorRecord[] = [];
    let enabledFlag = true;

    const mockObserver: RuntimeObserver = {
      trackEvent(name, props) {
        if (enabledFlag) seenEvents.push({ name, props });
      },
      trackMetric(name, value) {
        if (enabledFlag) seenMetrics.push({ name, value });
      },
      trackError(record) {
        if (enabledFlag) seenErrors.push(record);
      },
      async submitDiagnosticBundle() {
        return { submitted: true, bundleId: 'DIAG-9F2A1' };
      },
      async flush() {},
      setEnabled(next) {
        enabledFlag = next;
      },
      isEnabled() {
        return enabledFlag;
      }
    };

    registerRuntimeObserver(mockObserver);
    expect(hasExternalRuntimeObserver()).toBe(true);
    expect(isRuntimeObserverEnabled()).toBe(true);

    const fakeMacPath = ['', 'Users', 'founder', 'repo', 'secret.ts'].join('/');
    const fakeKey = ['sk', 'secretvalue1234567890abcdef'].join('-');

    emitRuntimeEvent(DIAGNOSTIC_EVENTS.MODE_SWITCHED, {
      mode: 'plan',
      prompt: 'never leak this prompt',
      filePath: fakeMacPath
    });
    emitRuntimeMetric(DIAGNOSTIC_METRICS.PERF_E2EE_UNLOCK_MS, 412.5, { kdf: 'pbkdf2' });
    const err = new Error(`Failed reading ${fakeMacPath} with ${fakeKey}`);
    err.stack = `Error: boom\n    at loadConfig (${fakeMacPath}:42:10)\n    at start (file://${fakeMacPath}:9:2)`;
    emitRuntimeError(err, { stage: 'startup' });

    expect(seenEvents).toEqual([{ name: 'mode.switched', props: { mode: 'plan' } }]);
    expect(seenMetrics).toEqual([{ name: 'perf.e2ee_unlock_ms', value: 412.5 }]);
    expect(seenErrors).toHaveLength(1);
    expect(seenErrors[0]!.message).not.toContain('founder');
    expect(seenErrors[0]!.message).not.toContain(fakeKey);
    expect(seenErrors[0]!.stackFrames?.[0]).not.toContain('founder');

    // Disabling observer immediately stops remote forwarding while preserving local history for export
    setRuntimeObserverEnabled(false);
    expect(isRuntimeObserverEnabled()).toBe(false);
    emitRuntimeEvent(DIAGNOSTIC_EVENTS.WORKBENCH_TAB_OPENED, { tab: 'diff' });
    expect(seenEvents).toHaveLength(1);

    const built = buildRedactedDiagnosticBundle({
      appVersion: '0.8.0',
      runtime: 'desktop',
      platform: 'darwin',
      arch: 'arm64',
      activeProviderCategories: ['anthropic', 'openai', 'openai'],
      activeAcpCategories: ['claude-code'],
      note: `User note mentioning ${fakeMacPath} and ${fakeKey}`
    });
    expect(built.bundle.activeProviderCategories).toEqual(['anthropic', 'openai']);
    expect(built.bundle.activeAcpCategories).toEqual(['claude-code']);
    expect(built.json).not.toContain('founder');
    expect(built.json).not.toContain(fakeKey);
    expect(built.json).not.toContain('never leak this prompt');
    expect(built.summary).toContain('Fugue Redacted Diagnostics Report');

    const submitRes = await submitRedactedDiagnosticBundle(built.bundle);
    expect(submitRes).toEqual({ submitted: true, bundleId: 'DIAG-9F2A1' });

    registerRuntimeObserver(null);
    expect(hasExternalRuntimeObserver()).toBe(false);
    expect(NOOP_RUNTIME_OBSERVER.isEnabled()).toBeTypeOf('boolean');
  });
});
