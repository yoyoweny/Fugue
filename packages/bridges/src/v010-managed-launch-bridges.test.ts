import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { AcpBridge } from './acp/bridge.js';
import { diagnoseAcpAgentHealth } from './acp/discovery.js';
import { sanitizeBridgeChildEnv } from './bridge-utils.js';
import { CodexBridge } from './codex/bridge.js';
import type { SpawnLike } from './codex/types.js';

interface RecordedSpawnCall {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv | undefined;
}

function makeFakeChild(options: {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}): ChildProcess {
  const child = new EventEmitter() as unknown as ChildProcess;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  (child as unknown as { stdin: PassThrough }).stdin = stdin;
  (child as unknown as { stdout: PassThrough }).stdout = stdout;
  (child as unknown as { stderr: PassThrough }).stderr = stderr;
  (child as unknown as { pid: number }).pid = 77777;
  (child as unknown as { kill: () => boolean }).kill = () => true;

  setTimeout(() => {
    if (options.stdout) stdout.write(options.stdout);
    if (options.stderr) stderr.write(options.stderr);
    stdout.end();
    stderr.end();
    child.emit('close', options.exitCode ?? 0, null);
  }, 5);

  return child;
}

describe('v0.10.0 Managed Zero-Node Bridge Launch & ELECTRON_RUN_AS_NODE Preservation', () => {
  it('scrubs all FUGUE_* and ELECTRON_* by default, and opts-in strictly to ELECTRON_RUN_AS_NODE=1 only', () => {
    const rawEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      FUGUE_VAULT_KEY: 'super-secret-vault-key',
      FUGUE_DAEMON_TOKEN: 'super-secret-daemon-token',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_NO_ATTACH_CONSOLE: '1',
      ELECTRON_RENDERER_URL: 'http://localhost:5173'
    };

    const defaultSanitized = sanitizeBridgeChildEnv(rawEnv);
    expect(defaultSanitized.PATH).toBe('/usr/bin');
    expect(defaultSanitized.FUGUE_VAULT_KEY).toBeUndefined();
    expect(defaultSanitized.FUGUE_DAEMON_TOKEN).toBeUndefined();
    expect(defaultSanitized.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(defaultSanitized.ELECTRON_NO_ATTACH_CONSOLE).toBeUndefined();
    expect(defaultSanitized.ELECTRON_RENDERER_URL).toBeUndefined();

    const optInSanitized = sanitizeBridgeChildEnv(rawEnv, { preserveElectronRunAsNode: true });
    expect(optInSanitized.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(optInSanitized.FUGUE_VAULT_KEY).toBeUndefined();
    expect(optInSanitized.FUGUE_DAEMON_TOKEN).toBeUndefined();
    expect(optInSanitized.ELECTRON_NO_ATTACH_CONSOLE).toBeUndefined();
    expect(optInSanitized.ELECTRON_RENDERER_URL).toBeUndefined();

    const nonOneOptIn = sanitizeBridgeChildEnv(
      { ELECTRON_RUN_AS_NODE: '0', PATH: '/usr/bin' },
      { preserveElectronRunAsNode: true }
    );
    expect(nonOneOptIn.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it('preserves jsEntry commandPrefixArgs and ELECTRON_RUN_AS_NODE=1 in AcpBridge.isAvailable() and CodexBridge fallback', async () => {
    const calls: RecordedSpawnCall[] = [];
    const execPath = '/opt/Fugue/Fugue';
    const jsEntry = '/var/tmp/managed-agents/codex/node_modules/@openai/codex/cli.js';

    const spawnImpl: SpawnLike = (cmd, args, opts: SpawnOptions) => {
      calls.push({ command: cmd, args: [...args], env: opts.env });
      // 1st call: isAvailable() -> [jsEntry, '--version'] -> exit 0
      if (args.includes('--version')) {
        return makeFakeChild({ stdout: 'codex 1.2.3\n', exitCode: 0 });
      }
      // 2nd call: ACP '--acp' unsupported -> trigger CodexBridge exec fallback
      if (args.includes('--acp')) {
        return makeFakeChild({ stderr: 'error: unknown option --acp\n', exitCode: 2 });
      }
      // 3rd call: CodexBridge fallback -> [jsEntry, 'exec', '--json', ...]
      return makeFakeChild({
        stdout: `${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Fallback ok' } })}\n`,
        exitCode: 0
      });
    };

    const bridge = new AcpBridge({
      engineType: 'acp:codex',
      presetId: 'codex',
      command: execPath,
      commandPrefixArgs: [jsEntry],
      preserveElectronRunAsNode: true,
      args: ['--acp'],
      fallbackToCodexExec: true,
      env: {
        PATH: '/var/tmp/managed-runtime/bin',
        ELECTRON_RUN_AS_NODE: '1',
        FUGUE_VAULT_KEY: 'must-be-scrubbed',
        ELECTRON_OTHER_SECRET: 'must-be-scrubbed'
      },
      spawnImpl
    });

    const available = await bridge.isAvailable();
    expect(available).toBe(true);
    expect(calls[0]).toBeDefined();
    expect(calls[0]!.command).toBe(execPath);
    expect(calls[0]!.args).toEqual([jsEntry, '--version']);
    expect(calls[0]!.env?.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(calls[0]!.env?.FUGUE_VAULT_KEY).toBeUndefined();
    expect(calls[0]!.env?.ELECTRON_OTHER_SECRET).toBeUndefined();

    // Dispatch prompt triggers ACP attempt -> CodexBridge fallback preserving jsEntry + ELECTRON_RUN_AS_NODE=1
    const events = [];
    for await (const env of bridge.dispatchPrompt({
      projectId: 'p1',
      agentId: 'a1',
      runId: 'r1',
      workspaceRoot: '/var/tmp/ws',
      prompt: 'say hi'
    })) {
      events.push(env);
    }

    const acpCall = calls.find((c) => c.args.includes('--acp'));
    expect(acpCall?.command).toBe(execPath);
    expect(acpCall?.args).toEqual([jsEntry, '--acp']);
    expect(acpCall?.env?.ELECTRON_RUN_AS_NODE).toBe('1');

    const codexExecCall = calls.find((c) => c.args.includes('exec'));
    expect(codexExecCall).toBeDefined();
    expect(codexExecCall!.command).toBe(execPath);
    expect(codexExecCall!.args[0]).toBe(jsEntry);
    expect(codexExecCall!.args[1]).toBe('exec');
    expect(codexExecCall!.args[2]).toBe('--json');
    expect(codexExecCall!.env?.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(codexExecCall!.env?.FUGUE_VAULT_KEY).toBeUndefined();
    expect(codexExecCall!.env?.ELECTRON_OTHER_SECRET).toBeUndefined();

    expect(events.some((e) => e.payload.type === 'run.finished' && e.payload.status === 'completed')).toBe(
      true
    );

    await bridge.dispose();
  });

  it('preserves commandPrefixArgs and ELECTRON_RUN_AS_NODE=1 in standalone CodexBridge.isAvailable() and diagnoseAcpAgentHealth()', async () => {
    const codexCalls: RecordedSpawnCall[] = [];
    const jsEntry = '/var/tmp/managed-agents/codex/cli.js';
    const codexBridge = new CodexBridge({
      binaryPath: '/opt/Fugue/Fugue',
      commandPrefixArgs: [jsEntry],
      preserveElectronRunAsNode: true,
      env: { FUGUE_DAEMON_TOKEN: 'scrub-me', ELECTRON_RUN_AS_NODE: '1' },
      spawnImpl: (cmd, args, opts) => {
        codexCalls.push({ command: cmd, args: [...args], env: opts.env });
        return makeFakeChild({ stdout: 'codex 1.0.0\n', exitCode: 0 });
      }
    });

    expect(await codexBridge.isAvailable()).toBe(true);
    expect(codexCalls[0]?.args).toEqual([jsEntry, '--version']);
    expect(codexCalls[0]?.env?.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(codexCalls[0]?.env?.FUGUE_DAEMON_TOKEN).toBeUndefined();

    let capturedProbeEnv: NodeJS.ProcessEnv | undefined;
    let capturedProbeArgs: readonly string[] | undefined;
    const diag = await diagnoseAcpAgentHealth(
      {
        presetId: 'codex',
        displayName: 'Codex',
        command: '/opt/Fugue/Fugue',
        versionArgs: [jsEntry, '--version']
      },
      {
        probe: true,
        preserveElectronRunAsNode: true,
        isExecutable: () => true,
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          ELECTRON_SECRET: 'nope',
          FUGUE_VAULT_KEY: 'nope'
        },
        runProbe: async (_bin, args, opts) => {
          capturedProbeArgs = args;
          capturedProbeEnv = opts.env;
          return { exitCode: 0, stdout: 'codex 1.2.3\n', stderr: '' };
        }
      }
    );
    expect(diag.status).toBe('available');
    expect(capturedProbeArgs).toEqual([jsEntry, '--version']);
    expect(capturedProbeEnv?.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(capturedProbeEnv?.ELECTRON_SECRET).toBeUndefined();
    expect(capturedProbeEnv?.FUGUE_VAULT_KEY).toBeUndefined();
  });
});
