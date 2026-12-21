import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AcpBridge,
  CodexBridge,
  isCodexGenericModelAlias,
  probeAcpSessionMetadata,
  readCodexLocalModelCatalog
} from './index.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createFakeChildProcess(): ChildProcess & {
  stdinStream: PassThrough;
  stdoutStream: PassThrough;
  stderrStream: PassThrough;
} {
  const emitter = new EventEmitter();
  const stdinStream = new PassThrough();
  const stdoutStream = new PassThrough();
  const stderrStream = new PassThrough();
  const child = Object.assign(emitter, {
    pid: 42424,
    stdin: stdinStream,
    stdout: stdoutStream,
    stderr: stderrStream,
    stdinStream,
    stdoutStream,
    stderrStream,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    killed: false,
    kill: vi.fn(() => {
      child.killed = true;
      setImmediate(() => child.emit('close', 0, null));
      return true;
    })
  });
  return child as unknown as ChildProcess & {
    stdinStream: PassThrough;
    stdoutStream: PassThrough;
    stderrStream: PassThrough;
  };
}

describe('Codex local non-sensitive model catalog & generic alias safety', () => {
  it('parses models_cache.json + top-level config.toml, hides visibility=hide models, and never touches auth.json', () => {
    const codexHome = createTempDir('fugue-codex-home-');
    writeFileSync(
      path.join(codexHome, 'models_cache.json'),
      JSON.stringify({
        fetched_at: '2026-12-21T00:00:00Z',
        models: [
          {
            slug: 'gpt-6.3-astra',
            display_name: 'GPT-6.3-Astra',
            description: 'Flagship coding model',
            visibility: 'list',
            default_reasoning_level: 'high',
            supported_reasoning_levels: [
              { effort: 'low', description: 'Fast' },
              { effort: 'medium', description: 'Balanced' },
              { effort: 'high', description: 'Deep' },
              { effort: 'xhigh', description: 'Extra high' },
              { effort: 'high', description: 'Duplicate' },
              { effort: 'unsupported_tier', description: 'Filtered out' }
            ]
          },
          {
            slug: 'gpt-6.2-sol',
            display_name: 'GPT-6.2-Sol',
            visibility: 'list',
            supported_reasoning_efforts: ['minimal', 'low', 'medium']
          },
          {
            slug: 'gpt-internal-hidden',
            display_name: 'Hidden Model',
            visibility: 'hide',
            supported_reasoning_levels: [{ effort: 'high' }]
          },
          {
            slug: 'gpt-fast-no-think',
            display_name: 'GPT Fast',
            visibility: 'list'
          }
        ]
      }),
      'utf8'
    );
    writeFileSync(
      path.join(codexHome, 'config.toml'),
      [
        '# Non-sensitive top-level Codex settings',
        'model = "gpt-6.2-sol"',
        'model_reasoning_effort = "medium"',
        'api_key = "should-never-be-parsed"',
        '',
        '[profiles.custom]',
        'model = "should-not-override-top-level"'
      ].join('\n'),
      'utf8'
    );
    // Plant an unreadable auth.json to verify readCodexLocalModelCatalog never reads it
    const authPath = path.join(codexHome, 'auth.json');
    writeFileSync(authPath, '{"access_token":"secret"}', 'utf8');
    chmodSync(authPath, 0o000);

    try {
      const catalog = readCodexLocalModelCatalog({ env: { CODEX_HOME: codexHome } });
      expect(catalog.defaultModel).toBe('gpt-6.2-sol');
      expect(catalog.defaultReasoningEffort).toBe('medium');
      expect(catalog.models).toEqual([
        {
          modelId: 'gpt-6.3-astra',
          name: 'GPT-6.3-Astra',
          description: 'Flagship coding model',
          supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
          defaultReasoningEffort: 'high'
        },
        {
          modelId: 'gpt-6.2-sol',
          name: 'GPT-6.2-Sol',
          supportedReasoningEfforts: ['minimal', 'low', 'medium']
        },
        {
          modelId: 'gpt-fast-no-think',
          name: 'GPT Fast'
        }
      ]);

      // CodexBridge & AcpBridge(codex) expose discovered metadata immediately
      const codexBridge = new CodexBridge({ env: { CODEX_HOME: codexHome } });
      expect(codexBridge.getDiscoveredMetadata()?.models).toHaveLength(3);
      expect(codexBridge.getDiscoveredMetadata()?.defaultModel).toBe('gpt-6.2-sol');

      const acpCodex = new AcpBridge({
        engineType: 'acp:codex',
        presetId: 'codex',
        env: { CODEX_HOME: codexHome }
      });
      expect(acpCodex.getDiscoveredMetadata()?.models?.map((m) => m.modelId)).toEqual([
        'gpt-6.3-astra',
        'gpt-6.2-sol',
        'gpt-fast-no-think'
      ]);
      expect(acpCodex.getDiscoveredMetadata()?.defaultModel).toBe('gpt-6.2-sol');
    } finally {
      chmodSync(authPath, 0o600);
    }
  });

  it('never passes generic alias (-m acp:codex / codex-default) to codex exec and falls back to discovered config.toml model', async () => {
    const codexHome = createTempDir('fugue-codex-alias-');
    writeFileSync(path.join(codexHome, 'config.toml'), 'model = "gpt-6.2-astra"\n', 'utf8');

    expect(isCodexGenericModelAlias('acp:codex')).toBe(true);
    expect(isCodexGenericModelAlias('bridge:codex')).toBe(true);
    expect(isCodexGenericModelAlias('codex')).toBe(true);
    expect(isCodexGenericModelAlias('codex-default')).toBe(true);
    expect(isCodexGenericModelAlias('gpt-6.2-astra')).toBe(false);

    const spawnedArgs: string[][] = [];
    const bridge = new CodexBridge({
      binaryPath: '/usr/local/bin/codex',
      env: { CODEX_HOME: codexHome },
      spawnImpl: (_cmd, args) => {
        spawnedArgs.push([...args]);
        const child = createFakeChildProcess();
        setImmediate(() => {
          child.stdoutStream.write(
            `${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } })}\n`
          );
          child.stdoutStream.end();
          child.emit('close', 0, null);
        });
        return child;
      },
      killProcessGroupImpl: vi.fn()
    });

    for (const badModel of ['acp:codex', 'bridge:codex', 'codex', 'codex-default']) {
      for await (const _env of bridge.dispatchPrompt({
        projectId: 'p1',
        agentId: 'a1',
        runId: `run-${badModel}`,
        workspaceRoot: codexHome,
        prompt: 'hello',
        model: badModel
      })) {
        // drain
      }
    }

    expect(spawnedArgs).toHaveLength(4);
    for (const args of spawnedArgs) {
      const mIdx = args.indexOf('-m');
      expect(mIdx).toBeGreaterThanOrEqual(0);
      expect(args[mIdx + 1]).toBe('gpt-6.2-astra');
    }
  });

  it('probes read-only ACP session metadata (initialize -> session/new -> clean terminate)', async () => {
    let activeChild: ReturnType<typeof createFakeChildProcess> | undefined;
    const killSpy = vi.fn(() => {
      setImmediate(() => activeChild?.emit('close', 0, null));
    });

    const meta = await probeAcpSessionMetadata({
      launchers: [{ command: 'fake-acp', args: ['--acp'] }],
      env: {},
      cwd: tmpdir(),
      timeoutMs: 2_000,
      killProcessGroupImpl: killSpy,
      spawnImpl: () => {
        const child = createFakeChildProcess();
        activeChild = child;
        let buf = '';
        child.stdinStream.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              const req = JSON.parse(line) as { id: number; method: string };
              if (req.method === 'initialize') {
                child.stdoutStream.write(
                  `${JSON.stringify({
                    jsonrpc: '2.0',
                    id: req.id,
                    result: { protocolVersion: 1, agentCapabilities: { loadSession: true } }
                  })}\n`
                );
              } else if (req.method === 'session/new') {
                child.stdoutStream.write(
                  `${JSON.stringify({
                    jsonrpc: '2.0',
                    id: req.id,
                    result: {
                      sessionId: 'probe-sess-1',
                      models: {
                        currentModelId: 'opencode-pro',
                        availableModels: [
                          { modelId: 'opencode-pro', name: 'OpenCode Pro' },
                          { modelId: 'opencode-lite', name: 'OpenCode Lite' }
                        ]
                      },
                      configOptions: [
                        {
                          id: 'thought_level',
                          name: 'Reasoning',
                          category: 'thought_level',
                          currentValue: 'medium',
                          options: [
                            { value: 'low', name: 'Low' },
                            { value: 'medium', name: 'Medium' },
                            { value: 'high', name: 'High' }
                          ]
                        }
                      ]
                    }
                  })}\n`
                );
              }
            }
            nl = buf.indexOf('\n');
          }
        });
        return child;
      }
    });

    expect(meta?.defaultModel).toBe('opencode-pro');
    expect(meta?.models?.map((m) => m.modelId)).toEqual(['opencode-pro', 'opencode-lite']);
    expect(meta?.configOptions?.[0]?.id).toBe('thought_level');
    expect(killSpy).toHaveBeenCalledWith(activeChild?.pid);
  });
});
