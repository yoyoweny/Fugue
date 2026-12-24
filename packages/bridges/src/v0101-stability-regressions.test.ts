import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { spawnAndInitializeAcpTransport } from './acp/jsonrpc-transport.js';
import { AcpProcessPool } from './acp/process-pool.js';

function createMockChild() {
  const child = new EventEmitter() as unknown as ChildProcess;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  (child as unknown as { stdin: PassThrough }).stdin = stdin;
  (child as unknown as { stdout: PassThrough }).stdout = stdout;
  (child as unknown as { stderr: PassThrough }).stderr = stderr;
  (child as unknown as { pid: number }).pid = 777123;
  (child as unknown as { kill: () => boolean }).kill = () => true;
  return { child, stdin, stdout, stderr };
}

describe('v0.10.1 bridges stability regressions', () => {
  it('QA-P0-05: handles child.stdin EPIPE error gracefully without uncaught exception and rejects pending RPCs', async () => {
    const { child, stdin, stdout } = createMockChild();
    let initResponded = false;
    stdin.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (!initResponded && text.includes('"initialize"')) {
        initResponded = true;
        const req = JSON.parse(text) as { id: number };
        stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } })}\n`
        );
      }
    });

    const init = await spawnAndInitializeAcpTransport({
      launcher: { command: 'mock-acp', args: [] },
      workspaceRoot: '/var/tmp/fugue-ws',
      env: {},
      initializeTimeoutMs: 2_000,
      spawnImpl: () => child,
      killProcessGroupImpl: () => {
        setImmediate(() => child.emit('close', 1, null));
      }
    });
    expect(init.ok).toBe(true);
    if (!init.ok) return;

    const pendingRpc = init.session.sendRequest('session/prompt', { text: 'hello' }, 5_000);
    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    // Emitting error on child.stdin must NOT throw an uncaught EventEmitter error
    expect(() => stdin.emit('error', epipe)).not.toThrow();

    await expect(pendingRpc).rejects.toThrow(/EPIPE|stdin/i);
    await init.session.waitExit;
  });

  it('QA-P1-04: decodes multi-byte UTF-8 Chinese/emoji split across stdout & stderr chunks with zero U+FFFD', async () => {
    const { child, stdin, stdout, stderr } = createMockChild();
    const expectedText = '你好世界🚀赋格商业化稳定性清零测试🔥';
    const expectedStderr = '警告：跨块多字节日志✅';

    stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (!line.trim()) continue;
        const req = JSON.parse(line) as { id?: number; method?: string };
        if (req.method === 'initialize') {
          stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } })}\n`
          );
        } else if (req.method === 'echo') {
          const fullFrame = Buffer.from(
            `${JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { text: expectedText } })}\n`,
            'utf8'
          );
          // Split every 2 bytes so 3-byte Chinese chars & 4-byte emoji split mid-codepoint!
          for (let i = 0; i < fullFrame.length; i += 2) {
            stdout.write(fullFrame.subarray(i, Math.min(i + 2, fullFrame.length)));
          }
          const fullErr = Buffer.from(expectedStderr, 'utf8');
          for (let i = 0; i < fullErr.length; i += 2) {
            stderr.write(fullErr.subarray(i, Math.min(i + 2, fullErr.length)));
          }
        }
      }
    });

    const init = await spawnAndInitializeAcpTransport({
      launcher: { command: 'mock-acp-utf8', args: [] },
      workspaceRoot: '/var/tmp/fugue-ws',
      env: {},
      initializeTimeoutMs: 2_000,
      spawnImpl: () => child,
      killProcessGroupImpl: () => {
        setImmediate(() => child.emit('close', 0, null));
      }
    });
    expect(init.ok).toBe(true);
    if (!init.ok) return;

    const res = await init.session.sendRequest<{ text: string }>('echo', {}, 2_000);
    expect(res.text).toBe(expectedText);
    expect(res.text).not.toContain('\uFFFD');
    expect(init.session.getStderr()).toBe(expectedStderr);
    expect(init.session.getStderr()).not.toContain('\uFFFD');

    init.session.terminateGracefully(true);
    await init.session.waitExit;
  });

  it('QA-P2-04: AcpProcessPool prunes expired agentEpochs and keyEpochs on evictExpiredIdle', async () => {
    let clock = 1_000;
    const pool = new AcpProcessPool({
      maxWarmProcesses: 2,
      idleTtlMs: 100,
      epochTtlMs: 200,
      sweepIntervalMs: 0,
      now: () => clock
    });

    for (let i = 0; i < 20; i += 1) {
      await pool.evict(`agent-${i}`);
      await pool.evict(`agent-${i}`, 'acp:codex');
    }

    const internal = pool as unknown as {
      agentEpochs: Map<string, unknown>;
      keyEpochs: Map<string, unknown>;
    };
    expect(internal.agentEpochs.size).toBe(20);
    expect(internal.keyEpochs.size).toBe(20);

    // Before TTL: epochs remain tracked
    clock += 150;
    pool.evictExpiredIdle();
    expect(internal.agentEpochs.size).toBe(20);
    expect(internal.keyEpochs.size).toBe(20);

    // Past epochTtlMs: stale entries are pruned cleanly
    clock += 100;
    pool.evictExpiredIdle();
    expect(internal.agentEpochs.size).toBe(0);
    expect(internal.keyEpochs.size).toBe(0);

    // P2-4: Exceeding MAX_TRACKED_EPOCHS (2048) triggers immediate bounded pruning & bumps poolEpoch fail-closed
    const preBurstEpoch = pool.captureSpawnEpoch('burst-agent-0', 'acp:codex');
    for (let i = 0; i < 2_100; i += 1) {
      await pool.evict(`burst-agent-${i}`);
    }
    expect(internal.agentEpochs.size).toBeLessThanOrEqual(2_048);
    expect(pool.isSpawnEpochStale('burst-agent-0', 'acp:codex', preBurstEpoch)).toBe(true);
    await pool.dispose();
  });
});
