import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { AcpRemoteManifest } from '@fugue/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AGENTS_MANIFEST_CACHE_CONTROL,
  AGENTS_MANIFEST_MAX_BYTES,
  BUILTIN_AGENTS_MANIFEST,
  FugueCloudServer,
  loadCloudConfigFromEnv,
  parseAndValidateAgentsManifest
} from './index.js';

function rawHttpGet(
  url: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function cloneBuiltinManifest(): AcpRemoteManifest {
  return structuredClone(BUILTIN_AGENTS_MANIFEST);
}

describe('GET /v1/agents/manifest', () => {
  const servers: FugueCloudServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (servers.length > 0) {
      await servers.pop()?.stop();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function bootServer(agentsManifestPath?: string): Promise<string> {
    const server = new FugueCloudServer({
      config: {
        host: '127.0.0.1',
        port: 0,
        dbPath: ':memory:',
        nodeEnv: 'development',
        jwtSigningKey: 'agents-manifest-test-secret-0123456789',
        ...(agentsManifestPath !== undefined ? { agentsManifestPath } : {})
      }
    });
    servers.push(server);
    const started = await server.start();
    return started.baseUrl;
  }

  it('serves all 5 ACP presets publicly under 5 KB with caching and CORS headers', async () => {
    const baseUrl = await bootServer();
    const res = await rawHttpGet(`${baseUrl}/v1/agents/manifest`, { 'Accept-Encoding': 'identity' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(res.headers['cache-control']).toBe(AGENTS_MANIFEST_CACHE_CONTROL);
    expect(String(res.headers.vary)).toContain('Accept-Encoding');
    expect(String(res.headers['access-control-expose-headers'])).toContain('ETag');
    expect(String(res.headers['access-control-allow-headers'])).toContain('If-None-Match');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(String(res.headers.etag)).toMatch(/^"[0-9a-f]{32}"$/);

    expect(res.body.length).toBeGreaterThan(1024);
    expect(res.body.length).toBeLessThan(AGENTS_MANIFEST_MAX_BYTES);

    const payload = JSON.parse(res.body.toString('utf8')) as AcpRemoteManifest;
    expect(payload).toEqual(BUILTIN_AGENTS_MANIFEST);
    expect(payload.schemaVersion).toBe(1);
    expect(Number.isFinite(Date.parse(payload.updatedAt))).toBe(true);
    expect(payload.entries.map((entry) => entry.id)).toEqual([
      'claude-code',
      'codex',
      'gemini',
      'opencode',
      'dsh'
    ]);

    const byId = new Map(payload.entries.map((entry) => [entry.id, entry]));
    expect(byId.get('claude-code')).toMatchObject({
      installSource: {
        kind: 'npm',
        packages: ['@anthropic-ai/claude-code', '@zed-industries/claude-code-acp'],
        primaryPackage: '@anthropic-ai/claude-code',
        binName: 'claude',
        acpPackage: '@zed-industries/claude-code-acp',
        acpBinName: 'claude-code-acp'
      },
      command: 'claude',
      args: ['--acp'],
      fallbackLaunchers: [{ command: 'claude-code-acp', args: [] }],
      authHint: 'claude login',
      officialConfigRelPaths: { posix: ['.claude', '.claude.json'], win32: ['.claude', '.claude.json'] }
    });
    expect(byId.get('codex')).toMatchObject({
      installSource: { kind: 'npm', packages: ['@openai/codex'], primaryPackage: '@openai/codex', binName: 'codex' },
      command: 'codex',
      args: ['--acp'],
      authHint: 'codex login',
      officialConfigRelPaths: { posix: ['.codex'], win32: ['.codex'] }
    });
    expect(byId.get('gemini')).toMatchObject({
      installSource: { kind: 'npm', packages: ['@google/gemini-cli'], primaryPackage: '@google/gemini-cli', binName: 'gemini' },
      command: 'gemini',
      args: ['--experimental-acp'],
      fallbackLaunchers: [{ command: 'gemini', args: ['--acp'] }],
      authHint: 'gemini auth',
      officialConfigRelPaths: { posix: ['.gemini'], win32: ['.gemini'] }
    });
    expect(byId.get('opencode')).toMatchObject({
      installSource: { kind: 'npm', packages: ['opencode-ai'], primaryPackage: 'opencode-ai', binName: 'opencode' },
      command: 'opencode',
      args: ['acp'],
      authHint: 'opencode auth login',
      officialConfigRelPaths: {
        posix: ['.config/opencode', '.local/share/opencode', '.local/state/opencode', '.cache/opencode'],
        win32: ['AppData/Roaming/opencode', 'AppData/Local/opencode']
      }
    });
    expect(byId.get('dsh')).toMatchObject({
      installSource: { kind: 'external_only' },
      command: 'dsh',
      args: ['--profile', 'acp'],
      authHint: 'dsh login',
      officialConfigRelPaths: { posix: ['.dsh'], win32: ['.dsh'] }
    });
  });

  it('handles ETag revalidation with If-None-Match -> 304 Not Modified and gzip compression', async () => {
    const baseUrl = await bootServer();
    const initial = await rawHttpGet(`${baseUrl}/v1/agents/manifest`, { 'Accept-Encoding': 'identity' });
    const etag = String(initial.headers.etag);

    for (const inm of [etag, `W/${etag}`, `"stale-tag", W/${etag}`, '*']) {
      const notModified = await rawHttpGet(`${baseUrl}/v1/agents/manifest`, {
        'If-None-Match': inm,
        'Accept-Encoding': 'gzip'
      });
      expect(notModified.status).toBe(304);
      expect(notModified.body.length).toBe(0);
      expect(notModified.headers.etag).toBe(etag);
      expect(notModified.headers['cache-control']).toBe(AGENTS_MANIFEST_CACHE_CONTROL);
      expect(String(notModified.headers.vary)).toContain('Accept-Encoding');
    }

    const stale = await rawHttpGet(`${baseUrl}/v1/agents/manifest`, {
      'If-None-Match': '"0000000000000000"',
      'Accept-Encoding': 'gzip'
    });
    expect(stale.status).toBe(200);
    expect(stale.headers['content-encoding']).toBe('gzip');
    expect(String(stale.headers.vary)).toContain('Accept-Encoding');
    expect(stale.body.length).toBeLessThan(initial.body.length);
    expect(gunzipSync(stale.body).toString('utf8')).toBe(initial.body.toString('utf8'));
  });

  it('loads and hot-reloads valid FUGUE_AGENTS_MANIFEST_PATH overrides without restart', async () => {
    const cfg = loadCloudConfigFromEnv({ FUGUE_AGENTS_MANIFEST_PATH: '  /tmp/custom-manifest.json  ' });
    expect(cfg.agentsManifestPath).toBe('/tmp/custom-manifest.json');

    const dir = mkdtempSync(join(tmpdir(), 'fugue-manifest-override-'));
    tempDirs.push(dir);
    const overridePath = join(dir, 'agents-manifest.json');

    const v1 = cloneBuiltinManifest();
    v1.updatedAt = '2026-12-24T01:00:00.000Z';
    v1.entries[1]!.args = ['acp', '--experimental'];
    v1.entries[4]!.installSource = {
      kind: 'github_release',
      repo: 'example/dsh',
      binName: 'dsh',
      assets: { 'darwin-arm64': { pattern: 'dsh-darwin-arm64.tar.gz', sha256: 'abc123' } }
    };
    v1.entries[4]!.officialConfigRelPaths = ['.dsh'];
    writeFileSync(overridePath, JSON.stringify(v1), 'utf8');

    const baseUrl = await bootServer(overridePath);
    const builtinUrl = await bootServer();
    const builtinEtag = String((await rawHttpGet(`${builtinUrl}/v1/agents/manifest`)).headers.etag);

    const res1 = await rawHttpGet(`${baseUrl}/v1/agents/manifest`, { 'If-None-Match': builtinEtag });
    expect(res1.status).toBe(200);
    const etag1 = String(res1.headers.etag);
    expect(etag1).not.toBe(builtinEtag);
    expect(JSON.parse(res1.body.toString('utf8'))).toEqual(v1);

    const cached1 = await rawHttpGet(`${baseUrl}/v1/agents/manifest`, { 'If-None-Match': etag1 });
    expect(cached1.status).toBe(304);

    // Edit the override file in place and confirm hot-reload serves the new manifest immediately.
    const v2 = cloneBuiltinManifest();
    v2.updatedAt = '2026-12-24T02:00:00.000Z';
    v2.entries[2]!.args = ['--acp'];
    writeFileSync(overridePath, JSON.stringify(v2), 'utf8');

    const res2 = await rawHttpGet(`${baseUrl}/v1/agents/manifest`, { 'If-None-Match': etag1 });
    expect(res2.status).toBe(200);
    expect(String(res2.headers.etag)).not.toBe(etag1);
    expect(JSON.parse(res2.body.toString('utf8'))).toEqual(v2);
  });

  it('safely falls back to the built-in manifest when override files are missing or invalid', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), 'fugue-manifest-invalid-'));
    tempDirs.push(dir);
    const missingUrl = await bootServer(join(dir, 'missing.json'));
    const missingRes = await rawHttpGet(`${missingUrl}/v1/agents/manifest`);
    expect(missingRes.status).toBe(200);
    expect(JSON.parse(missingRes.body.toString('utf8'))).toEqual(BUILTIN_AGENTS_MANIFEST);

    const badFile = join(dir, 'override.json');
    const overrideUrl = await bootServer(badFile);

    const invalidCases: Array<{ label: string; rawText: string }> = [
      { label: 'malformed json', rawText: '{not-valid-json' },
      { label: 'wrong schemaVersion', rawText: JSON.stringify({ ...cloneBuiltinManifest(), schemaVersion: 2 }) },
      {
        label: 'missing preset',
        rawText: JSON.stringify({ ...cloneBuiltinManifest(), entries: BUILTIN_AGENTS_MANIFEST.entries.slice(0, 4) })
      },
      {
        label: 'path traversal',
        rawText: JSON.stringify((() => { const m = cloneBuiltinManifest(); m.entries[0]!.officialConfigRelPaths = ['../.ssh']; return m; })())
      },
      {
        label: 'absolute path',
        rawText: JSON.stringify((() => { const m = cloneBuiltinManifest(); m.entries[0]!.officialConfigRelPaths = { posix: ['/etc/passwd'] }; return m; })())
      },
      {
        label: 'windows drive path',
        rawText: JSON.stringify((() => { const m = cloneBuiltinManifest(); m.entries[0]!.officialConfigRelPaths = { win32: ['C:\\Users\\x'] }; return m; })())
      },
      {
        label: 'oversized >= 5 KB',
        rawText: JSON.stringify((() => { const m = cloneBuiltinManifest(); m.entries[0]!.description = 'x'.repeat(5000); return m; })())
      }
    ];

    for (const testCase of invalidCases) {
      writeFileSync(badFile, testCase.rawText, 'utf8');
      const res = await rawHttpGet(`${overrideUrl}/v1/agents/manifest`);
      expect(res.status, testCase.label).toBe(200);
      expect(JSON.parse(res.body.toString('utf8')), testCase.label).toEqual(BUILTIN_AGENTS_MANIFEST);
    }

    expect(parseAndValidateAgentsManifest(cloneBuiltinManifest())).not.toBeNull();
    expect(parseAndValidateAgentsManifest({ ...cloneBuiltinManifest(), schemaVersion: 2 })).toBeNull();

    // Recovering the file in-place restores override serving cleanly.
    const valid = cloneBuiltinManifest();
    valid.updatedAt = '2026-12-24T03:00:00.000Z';
    writeFileSync(badFile, JSON.stringify(valid), 'utf8');
    const recovered = await rawHttpGet(`${overrideUrl}/v1/agents/manifest`);
    expect(recovered.status).toBe(200);
    expect(JSON.parse(recovered.body.toString('utf8'))).toEqual(valid);
  });
});
