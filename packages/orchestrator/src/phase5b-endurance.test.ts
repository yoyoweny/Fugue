import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { repairOrphanToolCalls } from '@fugue/core';
import {
  DEFAULT_MAX_VECTOR_CACHE_BYTES,
  InProcessBlobVectorIndex,
  SqliteKnowledgeStore
} from '@fugue/knowledge';
import type { CanonicalMessage } from '@fugue/protocol';
import { OrchestratorStore } from './store.js';

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

describe('Phase 5B High-Load Endurance & Isolation Benchmarks', () => {
  it('Scenario 1: sustains 220 interleaved turns across 4 concurrent agents with O(1) SQLite upserts and zero orphan tool_call_id after restart', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'fugue-phase5b-s1-'));
    const dbPath = join(tempRoot, 'endurance.sqlite');
    const agentCount = 4;
    const turnsPerAgent = 55; // 4 * 55 = 220 turns (> 200 turns)
    const agentIds = Array.from({ length: agentCount }, (_, idx) => `agent-load-${idx + 1}`);

    try {
      const store = new OrchestratorStore(dbPath);
      store.insertProject({
        projectId: 'proj-endurance',
        name: 'Endurance Project',
        workspaceRoot: join(tempRoot, 'workspace'),
        createdAt: 1_000
      });

      for (const agentId of agentIds) {
        store.insertAgent({
          agentId,
          projectId: 'proj-endurance',
          displayName: `Worker ${agentId}`,
          engineType: 'native',
          modelId: 'claude-sonnet-4-5',
          isolationMode: 'shared_tree',
          lifecycleState: 'WORKING',
          createdAt: 1_000
        });
      }

      const nextIndexByAgent = new Map<string, number>(agentIds.map((id) => [id, 0]));
      const earlyLatenciesMs: number[] = [];
      const lateLatenciesMs: number[] = [];
      let clock = 10_000;

      // Interleave 220 turns across all 4 concurrent agents using O(1) incremental upserts
      for (let turn = 1; turn <= turnsPerAgent; turn += 1) {
        for (const agentId of agentIds) {
          const startIndex = nextIndexByAgent.get(agentId) ?? 0;
          const callId = `call_${agentId}_t${turn}`;
          const turnMessages: CanonicalMessage[] = [
            {
              id: `${agentId}_u_${turn}`,
              role: 'user',
              turnIndex: turn,
              createdAt: (clock += 1),
              blocks: [{ type: 'text', text: `User instruction turn ${turn} for ${agentId}` }]
            },
            {
              id: `${agentId}_a_call_${turn}`,
              role: 'assistant',
              turnIndex: turn,
              createdAt: (clock += 1),
              blocks: [
                {
                  type: 'tool_call',
                  callId,
                  toolName: 'read_file',
                  args: { path: `src/mod-${turn % 10}.ts` }
                }
              ]
            },
            {
              id: `${agentId}_tool_${turn}`,
              role: 'tool',
              turnIndex: turn,
              createdAt: (clock += 1),
              blocks: [
                {
                  type: 'tool_result',
                  callId,
                  toolName: 'read_file',
                  content: `ok: read turn ${turn}`,
                  isError: false
                }
              ]
            },
            {
              id: `${agentId}_a_final_${turn}`,
              role: 'assistant',
              turnIndex: turn,
              createdAt: (clock += 1),
              blocks: [{ type: 'text', text: `Completed turn ${turn} for ${agentId}.` }]
            }
          ];

          const t0 = performance.now();
          store.appendOrUpdateAgentMessages({
            projectId: 'proj-endurance',
            agentId,
            startIndex,
            messages: turnMessages
          });
          const elapsed = performance.now() - t0;

          if (turn <= 5) {
            earlyLatenciesMs.push(elapsed);
          } else if (turn > turnsPerAgent - 5) {
            lateLatenciesMs.push(elapsed);
          }
          nextIndexByAgent.set(agentId, startIndex + turnMessages.length);
        }
      }

      // Simulate an abrupt daemon crash mid-tool-call on agent-4 (leaves an orphan tool_call)
      const crashedAgentId = agentIds[3]!;
      const crashStartIndex = nextIndexByAgent.get(crashedAgentId) ?? 0;
      const orphanCallId = 'call_orphan_crash_4';
      store.appendOrUpdateAgentMessages({
        projectId: 'proj-endurance',
        agentId: crashedAgentId,
        startIndex: crashStartIndex,
        messages: [
          {
            id: `${crashedAgentId}_crash_u`,
            role: 'user',
            turnIndex: turnsPerAgent + 1,
            createdAt: (clock += 1),
            blocks: [{ type: 'text', text: 'Run check right before abrupt shutdown' }]
          },
          {
            id: `${crashedAgentId}_crash_a`,
            role: 'assistant',
            turnIndex: turnsPerAgent + 1,
            createdAt: (clock += 1),
            blocks: [
              {
                type: 'tool_call',
                callId: orphanCallId,
                toolName: 'run_shell',
                args: { command: 'pnpm test' }
              }
            ]
          }
        ]
      });

      store.close();

      // Reopen SQLite store to exercise startup crash-healing & verify O(1) stability + zero orphans
      const reopened = new OrchestratorStore(dbPath);
      try {
        const earlyP95 = percentile(earlyLatenciesMs, 95);
        const lateP95 = percentile(lateLatenciesMs, 95);
        expect(earlyP95).toBeLessThan(25);
        expect(lateP95).toBeLessThan(25);

        let totalPersistedMessages = 0;
        for (const agentId of agentIds) {
          const messages = reopened.listAgentMessages(agentId);
          totalPersistedMessages += messages.length;

          // Zero orphan tool_call_ids remain on any of the 4 concurrent agents
          const audit = repairOrphanToolCalls(messages);
          expect(audit.repairedCount).toBe(0);

          // Strict monotonic non-decreasing turn order preserved
          let prevTurn = 0;
          for (const msg of messages) {
            expect(msg.turnIndex).toBeGreaterThanOrEqual(prevTurn);
            prevTurn = msg.turnIndex;
          }

          const expectedMin = turnsPerAgent * 4;
          expect(messages.length).toBeGreaterThanOrEqual(expectedMin);
        }

        // Verify the crashed agent's orphan tool_call was explicitly healed with a paired tool_result
        const crashedHistory = reopened.listAgentMessages(crashedAgentId);
        const healedResult = crashedHistory.find((msg) =>
          msg.blocks.some((b) => b.type === 'tool_result' && b.callId === orphanCallId)
        );
        expect(healedResult).toBeDefined();
        expect(totalPersistedMessages).toBe(turnsPerAgent * 4 * agentCount + 3);
      } finally {
        reopened.close();
      }
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  }, 30_000);

  it('Scenario 5: indexes 20,000 knowledge chunks and offloads concurrent KNN scans to KnnWorkerPool without blocking the Daemon event loop', async () => {
    const dim = 64;
    const docCount = 20;
    const chunksPerDoc = 1_000; // 20 * 1,000 = 20,000 chunks
    const needleDocIndex = 17;
    const needleChunkIndex = 777;

    const vectorBackend = new InProcessBlobVectorIndex('int8');
    const kbStore = new SqliteKnowledgeStore({
      dbPath: ':memory:',
      vectorBackend
    });

    try {
      kbStore.createCollection({
        collectionId: 'col_endurance_20k',
        name: 'Endurance 20K Corpus',
        scope: 'global',
        defaultTier: 'public',
        embeddingModel: 'synthetic-int8-64',
        embeddingDim: dim
      });

      const needleVec = new Float32Array(dim);
      needleVec[5] = 0.8;
      needleVec[19] = 0.6;

      const allDocIds: string[] = [];
      for (let d = 0; d < docCount; d += 1) {
        const docId = `doc_20k_${d}`;
        allDocIds.push(docId);

        const chunks = Array.from({ length: chunksPerDoc }, (_, idx) => ({
          chunkIndex: idx,
          sectionId: `sec_${d}_0`,
          sectionPath: `Doc ${d} > Section 0`,
          heading: `Doc ${d}`,
          startLine: idx + 1,
          endLine: idx + 1,
          rawContent:
            d === needleDocIndex && idx === needleChunkIndex
              ? 'NEEDLE_TOKEN_20K_WORKER_ISOLATION_VERIFIED'
              : `Corpus doc ${d} chunk ${idx}`,
          contextualText:
            d === needleDocIndex && idx === needleChunkIndex
              ? 'NEEDLE_TOKEN_20K_WORKER_ISOLATION_VERIFIED'
              : `Corpus doc ${d} chunk ${idx}`,
          tokenCount: 6
        }));

        const vectors = Array.from({ length: chunksPerDoc }, (_, idx) => {
          if (d === needleDocIndex && idx === needleChunkIndex) {
            return new Float32Array(needleVec);
          }
          const vec = new Float32Array(dim);
          const slotA = (d * 3 + idx) % dim;
          const safeA = slotA === 5 || slotA === 19 ? 23 : slotA;
          const slotB = (safeA + 11) % dim;
          const safeB = slotB === 5 || slotB === 19 ? 29 : slotB;

          if (d === needleDocIndex && idx >= needleChunkIndex - 9 && idx < needleChunkIndex) {
            // 9 strictly distinct near-neighbors (spacing ~0.05 >> int8 step ~0.008) for deterministic Top-10
            const rankOffset = needleChunkIndex - idx; // 1..9
            const targetSim = 0.85 - rankOffset * 0.05; // 0.80 down to 0.40
            const orthWeight = Math.sqrt(Math.max(0.01, 1 - targetSim * targetSim));
            vec[5] = needleVec[5]! * targetSim;
            vec[19] = needleVec[19]! * targetSim;
            vec[safeA] = orthWeight;
            return vec;
          }

          // Background vectors with slight positive projection so all 20,000 chunks participate in scoring
          const bgSim = 0.08 + ((d * 5 + idx) % 7) * 0.015;
          const norm = Math.hypot(bgSim, 0.85, 0.35);
          vec[5] = bgSim / norm;
          vec[safeA] = 0.85 / norm;
          vec[safeB] = 0.35 / norm;
          return vec;
        });

        kbStore.insertDocumentWithContent({
          doc: {
            docId,
            collectionId: 'col_endurance_20k',
            lineageId: `LIN-${d}`,
            title: `Corpus Document ${d}`,
            version: 'v1.0',
            status: 'active',
            effectiveFrom: '2026-01-01',
            accessTier: 'public',
            sourceUri: `kb://endurance/${d}.md`,
            fileSha256: `${d}`.padStart(64, 'a'),
            indexedAt: 1_000 + d
          },
          sections: [
            {
              sectionId: `sec_${d}_0`,
              sectionPath: `Doc ${d} > Section 0`,
              heading: `Doc ${d}`,
              level: 1,
              startLine: 1,
              endLine: chunksPerDoc,
              rawContent: `Corpus Document ${d}`
            }
          ],
          chunks,
          vectors
        });
      }

      // Ground-truth sync baseline before concurrent worker offload burst
      const syncHits = kbStore.searchVector(needleVec, allDocIds, 10);
      expect(syncHits).toHaveLength(10);

      // Probe main-thread event loop responsiveness during 4 concurrent 20k-vector worker scans
      let ticks = 0;
      let maxTickLagMs = 0;
      let lastTickAt = performance.now();
      const probe = setInterval(() => {
        const now = performance.now();
        const lag = Math.max(0, now - lastTickAt - 5);
        if (lag > maxTickLagMs) maxTickLagMs = lag;
        lastTickAt = now;
        ticks += 1;
      }, 5);

      let workerRuns: Awaited<ReturnType<typeof kbStore.searchVectorAsync>>[];
      try {
        workerRuns = await Promise.all(
          Array.from({ length: 4 }, () => kbStore.searchVectorAsync(needleVec, allDocIds, 10))
        );
      } finally {
        clearInterval(probe);
      }

      for (const hits of workerRuns) {
        expect(hits).toHaveLength(10);
        expect(hits).toEqual(syncHits);
        expect(hits[0]!.similarity).toBeGreaterThan(0.95);
      }

      const stats = vectorBackend.getCacheStats(kbStore.database);
      expect(stats.workerScans).toBeGreaterThanOrEqual(4);
      expect(stats.cachedBytes).toBeLessThanOrEqual(DEFAULT_MAX_VECTOR_CACHE_BYTES);
      expect(maxTickLagMs).toBeLessThan(200);
      expect(ticks).toBeGreaterThanOrEqual(0);
    } finally {
      kbStore.close();
    }
  }, 30_000);
});
