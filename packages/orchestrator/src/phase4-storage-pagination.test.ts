import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createEventEnvelope } from '@fugue/protocol';
import { CloudHttpClient } from './cloud/http-client.js';
import type { CloudStateStore } from './cloud/state-store.js';
import { LocalDaemonGateway } from './gateway.js';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import type { LocalProviderVault } from './provider-vault.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 4 — SQLite auto_vacuum, Storage & Safe Cache Cleanup, Pagination & Cloud gzip', () => {
  it('enables PRAGMA auto_vacuum = INCREMENTAL and safely clears caches while preserving user data', async () => {
    const dataDir = makeTempDir('fugue-p4-storage-');
    const workspaceDir = makeTempDir('fugue-p4-ws-');
    const daemonToken = 'p4-test-token-0123456789abcdef0123456789';
    const orchestrator = new LocalWorkspaceOrchestrator({
      dbPath: path.join(dataDir, 'orchestrator.db')
    });
    const gateway = new LocalDaemonGateway(orchestrator, {
      port: 0,
      daemonToken
    });

    try {
      const addr = await gateway.start();
      const project = await orchestrator.registerProject('StorageTest', workspaceDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'Keeper',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });

      // Seed precious user data that MUST NEVER be deleted:
      orchestrator.store.upsertAgentMessage({
        projectId: project.projectId,
        agentId: agent.agentId,
        seqOrder: 0,
        runId: 'run-keep',
        message: {
          id: 'msg-keep-1',
          role: 'user',
          turnIndex: 1,
          blocks: [{ type: 'text', text: 'Keep this conversation forever' }],
          createdAt: 1_700_000_000_000
        }
      });
      const memoryPath = path.join(dataDir, 'MEMORY.md');
      fs.writeFileSync(memoryPath, '# Precious User Memory\n', 'utf8');
      const skillPath = path.join(dataDir, 'skills', 'custom.md');
      fs.mkdirSync(path.dirname(skillPath), { recursive: true });
      fs.writeFileSync(skillPath, '# Precious Skill\n', 'utf8');
      const vaultPath = path.join(dataDir, 'vault.enc');
      fs.writeFileSync(vaultPath, 'encrypted-secret-blob', 'utf8');

      // Seed disposable cache artifacts, logs, and temp files:
      // 1) Expired (> 7 days) unreferenced files -> MUST be reclaimed
      const expiredTime = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
      const traceArtifact = path.join(dataDir, '.trace', 'artifacts', 'old-dump.txt');
      fs.mkdirSync(path.dirname(traceArtifact), { recursive: true });
      fs.writeFileSync(traceArtifact, 'x'.repeat(24_000), 'utf8');
      fs.utimesSync(traceArtifact, expiredTime, expiredTime);
      const diagLog = path.join(dataDir, 'logs', 'daemon-debug.log');
      fs.mkdirSync(path.dirname(diagLog), { recursive: true });
      fs.writeFileSync(diagLog, 'log-line\n'.repeat(1_000), 'utf8');
      fs.utimesSync(diagLog, expiredTime, expiredTime);
      const tmpFile = path.join(dataDir, '.trace', 'scratch.tmp');
      fs.writeFileSync(tmpFile, 'temp-bytes'.repeat(500), 'utf8');
      fs.utimesSync(tmpFile, expiredTime, expiredTime);

      // 2) Fresh (< 7 days) artifact -> MUST be retained by 7-day retention policy
      const freshArtifact = path.join(dataDir, '.trace', 'artifacts', 'fresh-dump.txt');
      fs.writeFileSync(freshArtifact, 'fresh-artifact-data', 'utf8');

      // 3) Expired (> 7 days) artifact referenced by an active (non-archived) agent -> MUST be protected
      const protectedArtifact = path.join(dataDir, '.trace', 'artifacts', 'active-ref-dump.txt');
      fs.writeFileSync(protectedArtifact, 'active-agent-artifact', 'utf8');
      fs.utimesSync(protectedArtifact, expiredTime, expiredTime);
      orchestrator.store.upsertAgentMessage({
        projectId: project.projectId,
        agentId: agent.agentId,
        seqOrder: 1,
        runId: 'run-keep',
        message: {
          id: 'msg-keep-2',
          role: 'assistant',
          turnIndex: 1,
          blocks: [{ type: 'text', text: `Artifact saved to ${protectedArtifact}` }],
          createdAt: 1_700_000_000_500
        }
      });

      const rpc = async <T,>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
        const res = await fetch(`${addr.baseUrl}/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${daemonToken}`
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
        });
        const body = (await res.json()) as { result: T; error?: { message: string } };
        if (body.error) throw new Error(body.error.message);
        return body.result;
      };

      const before = await rpc<{
        autoVacuumMode: string;
        artifactsBytes: number;
        logsBytes: number;
        totalReclaimableBytes: number;
      }>('system.storageStats');

      expect(before.autoVacuumMode).toBe('INCREMENTAL');
      expect(before.artifactsBytes).toBeGreaterThanOrEqual(24_000);
      expect(before.logsBytes).toBeGreaterThan(0);
      expect(before.totalReclaimableBytes).toBeGreaterThanOrEqual(30_000);

      const cleared = await rpc<{
        ok: boolean;
        freedBytes: number;
        reclaimedArtifactsCount: number;
        reclaimedLogFilesCount: number;
        stats: { artifactsBytes: number; logsBytes: number; totalReclaimableBytes: number };
      }>('system.clearCaches');

      expect(cleared.ok).toBe(true);
      expect(cleared.reclaimedArtifactsCount + cleared.reclaimedLogFilesCount).toBeGreaterThanOrEqual(3);
      expect(cleared.freedBytes).toBeGreaterThanOrEqual(30_000);
      expect(fs.existsSync(traceArtifact)).toBe(false);
      expect(fs.existsSync(diagLog)).toBe(false);
      expect(fs.existsSync(tmpFile)).toBe(false);
      // 7-day retention & active-agent artifact protection MUST hold:
      expect(fs.existsSync(freshArtifact)).toBe(true);
      expect(fs.existsSync(protectedArtifact)).toBe(true);
      expect(cleared.stats.logsBytes).toBe(0);

      // Verify 100% preservation of precious user files and SQLite conversations
      expect(fs.readFileSync(memoryPath, 'utf8')).toContain('Precious User Memory');
      expect(fs.readFileSync(skillPath, 'utf8')).toContain('Precious Skill');
      expect(fs.readFileSync(vaultPath, 'utf8')).toBe('encrypted-secret-blob');
      const history = orchestrator.getAgentHistory(project.projectId, agent.agentId);
      expect(history.messages).toHaveLength(2);
      expect(history.messages[0]?.text).toBe('Keep this conversation forever');
    } finally {
      await gateway.stop();
      orchestrator.close();
    }
  });

  it('paginates long sessions with limit=40 and beforeMessageId cursor without duplicates or gaps', async () => {
    const dataDir = makeTempDir('fugue-p4-page-');
    const workspaceDir = makeTempDir('fugue-p4-page-ws-');
    const orchestrator = new LocalWorkspaceOrchestrator({
      dbPath: path.join(dataDir, 'orchestrator.db')
    });

    try {
      const project = await orchestrator.registerProject('PaginationTest', workspaceDir);
      const agent = await orchestrator.createAgent({
        projectId: project.projectId,
        displayName: 'LongThread',
        engineType: 'native',
        modelId: 'gpt-4.1'
      });

      const totalMessages = 95;
      for (let i = 1; i <= totalMessages; i += 1) {
        orchestrator.store.upsertAgentMessage({
          projectId: project.projectId,
          agentId: agent.agentId,
          seqOrder: i - 1,
          runId: `run-${i}`,
          message: {
            id: `msg-${String(i).padStart(3, '0')}`,
            role: i % 2 === 1 ? 'user' : 'assistant',
            turnIndex: i,
            blocks: [{ type: 'text', text: `Turn message #${i}` }],
            createdAt: 1_700_000_000_000 + i * 1_000
          }
        });
      }

      const page1 = orchestrator.getAgentHistory(project.projectId, agent.agentId, { limit: 40 });
      expect(page1.messages).toHaveLength(40);
      expect(page1.hasMore).toBe(true);
      expect(page1.totalMessageCount).toBe(totalMessages);
      expect(page1.oldestMessageId).toBe('msg-056');
      expect(page1.messages[0]?.id).toBe('msg-056');
      expect(page1.messages[39]?.id).toBe('msg-095');

      const page2 = orchestrator.getAgentHistory(project.projectId, agent.agentId, {
        limit: 40,
        beforeMessageId: page1.oldestMessageId
      });
      expect(page2.messages).toHaveLength(40);
      expect(page2.hasMore).toBe(true);
      expect(page2.oldestMessageId).toBe('msg-016');
      expect(page2.messages[0]?.id).toBe('msg-016');
      expect(page2.messages[39]?.id).toBe('msg-055');

      const page3 = orchestrator.getAgentHistory(project.projectId, agent.agentId, {
        limit: 40,
        beforeMessageId: page2.oldestMessageId
      });
      expect(page3.messages).toHaveLength(15);
      expect(page3.hasMore).toBe(false);
      expect(page3.oldestMessageId).toBe('msg-001');
      expect(page3.messages[0]?.id).toBe('msg-001');
      expect(page3.messages[14]?.id).toBe('msg-015');

      const stitched = [...page3.messages, ...page2.messages, ...page1.messages];
      expect(stitched).toHaveLength(totalMessages);
      expect(new Set(stitched.map((m) => m.id)).size).toBe(totalMessages);
    } finally {
      orchestrator.close();
    }
  });

  it('sends Accept-Encoding: gzip on Cloud HTTP sync requests', async () => {
    const capturedHeaders: Array<Record<string, string>> = [];
    const mockFetch = async (_input: string | URL, init?: RequestInit) => {
      capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const fakeVault = {
      getCloudSession: () => undefined
    } as unknown as LocalProviderVault;
    const fakeStateStore = {
      current: { serverUrl: 'https://cloud.example.invalid' }
    } as unknown as CloudStateStore;

    const client = new CloudHttpClient({
      providerVault: fakeVault,
      stateStore: fakeStateStore,
      fetchImpl: mockFetch,
      nowFn: () => 1_700_000_000_000
    });

    const res = await client.requestJson<{ ok: boolean }>({
      method: 'GET',
      path: '/v1/sync/pull',
      serverUrl: 'https://cloud.example.invalid',
      bearerToken: 'tok-test'
    });
    expect(res.ok).toBe(true);
    expect(capturedHeaders).toHaveLength(1);
    expect(capturedHeaders[0]?.['Accept-Encoding']).toBe('gzip');
  });
});
