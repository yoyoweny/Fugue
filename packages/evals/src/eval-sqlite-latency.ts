import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { OrchestratorStore } from '@fugue/orchestrator';
import type { CanonicalMessage } from '@fugue/protocol';
import { computePercentile, withTempEvalDir } from './helpers.js';
import type {
  EvalCaseResult,
  LatencyBenchmarkStats,
  SqliteTailBenchmarkOptions
} from './types.js';

/**
 * Suite (d): 5,000-message (~1 KiB each) O(1) SQLite tail update latency benchmark (`P2-22`).
 * Asserts `P95 <= 5 ms` on a real on-disk WAL SQLite database.
 */
export async function runSqliteTailUpdateLatencyBenchmark(
  options: SqliteTailBenchmarkOptions = {}
): Promise<{ result: EvalCaseResult; stats: LatencyBenchmarkStats }> {
  const startedAt = performance.now();
  const messageCount = options.messageCount ?? 5_000;
  const warmupIterations = options.warmupIterations ?? 5;
  const measuredIterations = options.measuredIterations ?? 25;
  const maxP95Ms = options.maxP95Ms ?? 5;

  return withTempEvalDir('fugue-eval-sqlite-bench-', async (rootDir) => {
    const workspaceDir = join(rootDir, 'workspace');
    await mkdir(workspaceDir, { recursive: true });
    const dbPath = join(rootDir, 'bench-5000.sqlite');
    const store = new OrchestratorStore(dbPath);

    try {
      const project = store.insertProject({
        projectId: 'proj-bench-5000',
        name: 'SQLite Tail Benchmark',
        workspaceRoot: workspaceDir,
        createdAt: 1_000
      });
      const agent = store.insertAgent({
        agentId: 'agent-bench-5000',
        projectId: project.projectId,
        displayName: 'Bench-Agent',
        engineType: 'native',
        modelId: 'gpt-4.1',
        lifecycleState: 'WAITING',
        isolationMode: 'shared_tree',
        createdAt: 1_000
      });

      const payload1KiB = 'x'.repeat(960);
      const messages: CanonicalMessage[] = Array.from(
        { length: messageCount },
        (_, idx): CanonicalMessage => ({
          id: `msg_${idx}`,
          role: idx % 2 === 0 ? 'user' : 'assistant',
          turnIndex: Math.floor(idx / 2) + 1,
          createdAt: 10_000 + idx,
          blocks: [
            {
              type: 'text',
              text: `Turn#${idx}:${payload1KiB}`
            }
          ]
        })
      );

      // Initial bulk seed of 5,000 messages (~5 MiB canonical JSON)
      store.replaceAgentMessages({
        projectId: project.projectId,
        agentId: agent.agentId,
        messages
      });
      if (store.listAgentMessages(agent.agentId).length !== messageCount) {
        throw new Error(`Expected ${messageCount} seeded messages.`);
      }

      const tailIndex = messageCount - 1;

      // Warmup iterations
      for (let w = 0; w < warmupIterations; w += 1) {
        const updatedTail: CanonicalMessage = {
          ...messages[tailIndex]!,
          blocks: [{ type: 'text', text: `Warmup#${w}:${payload1KiB}` }]
        };
        messages[tailIndex] = updatedTail;
        store.appendOrUpdateAgentMessages({
          projectId: project.projectId,
          agentId: agent.agentId,
          startIndex: tailIndex,
          messages: [updatedTail]
        });
      }

      // Measured iterations updating the single dirty tail message in-place
      const samplesMs: number[] = [];
      for (let i = 0; i < measuredIterations; i += 1) {
        const updatedTail: CanonicalMessage = {
          ...messages[tailIndex]!,
          blocks: [{ type: 'text', text: `Measured#${i}:${payload1KiB}` }]
        };
        messages[tailIndex] = updatedTail;
        const t0 = performance.now();
        store.appendOrUpdateAgentMessages({
          projectId: project.projectId,
          agentId: agent.agentId,
          startIndex: tailIndex,
          messages: [updatedTail]
        });
        const elapsedMs = performance.now() - t0;
        samplesMs.push(Number(elapsedMs.toFixed(4)));
      }

      const sorted = [...samplesMs].sort((a, b) => a - b);
      const stats: LatencyBenchmarkStats = {
        messageCount,
        warmupIterations,
        measuredIterations,
        minMs: sorted[0] ?? 0,
        medianMs: computePercentile(sorted, 50),
        p95Ms: computePercentile(sorted, 95),
        maxMs: sorted[sorted.length - 1] ?? 0,
        samplesMs
      };

      const reloaded = store.listAgentMessages(agent.agentId);
      const persistedCount = reloaded.length;
      const lastBlock = reloaded[tailIndex]?.blocks[0];
      const expectedTailPrefix = `Measured#${measuredIterations - 1}:`;
      if (
        persistedCount !== messageCount ||
        !lastBlock ||
        lastBlock.type !== 'text' ||
        !lastBlock.text.startsWith(expectedTailPrefix)
      ) {
        throw new Error('Tail message integrity check failed after incremental updates.');
      }

      if (stats.p95Ms > maxP95Ms) {
        throw new Error(
          `SQLite tail update P95 latency (${stats.p95Ms} ms) exceeded target budget (${maxP95Ms} ms).`
        );
      }

      const result: EvalCaseResult = {
        scenarioId: 'eval-04-sqlite-5000-msg-tail-latency',
        category: 'persistence_latency_benchmark',
        passed: true,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
        assertionsChecked: 3,
        details: {
          messageCount: stats.messageCount,
          minMs: stats.minMs,
          medianMs: stats.medianMs,
          p95Ms: stats.p95Ms,
          maxMs: stats.maxMs
        }
      };

      return { result, stats };
    } finally {
      store.close();
    }
  });
}
