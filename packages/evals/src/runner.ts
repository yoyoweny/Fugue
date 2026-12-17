import { performance } from 'node:perf_hooks';
import { runContextProjectionAndRecallEval } from './eval-context-projection.js';
import { runEditFileFuzzyCorpusEval } from './eval-edit-file.js';
import { runSecurityBoundaryRegressionEval } from './eval-security-boundaries.js';
import { runSqliteTailUpdateLatencyBenchmark } from './eval-sqlite-latency.js';
import type { EvalSuiteSummary, SqliteTailBenchmarkOptions } from './types.js';

/**
 * Runs the complete Fugue v0.5.0 evaluation & latency regression suite.
 */
export async function runFugueEvaluationSuite(
  benchOptions?: SqliteTailBenchmarkOptions
): Promise<EvalSuiteSummary> {
  const t0 = performance.now();
  const r1 = await runContextProjectionAndRecallEval();
  const r2 = await runEditFileFuzzyCorpusEval();
  const r3 = await runSecurityBoundaryRegressionEval();
  const { result: r4, stats } = await runSqliteTailUpdateLatencyBenchmark(benchOptions);

  const results = [r1, r2, r3, r4];
  const passedCases = results.filter((r) => r.passed).length;

  return {
    passed: passedCases === results.length,
    totalCases: results.length,
    passedCases,
    totalDurationMs: Number((performance.now() - t0).toFixed(2)),
    results,
    sqliteTailLatency: stats
  };
}
