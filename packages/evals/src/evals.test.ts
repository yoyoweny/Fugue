import { describe, expect, it } from 'vitest';
import {
  BUILTIN_EVAL_SCENARIOS,
  computePercentile,
  runContextProjectionAndRecallEval,
  runEditFileFuzzyCorpusEval,
  runFugueEvaluationSuite,
  runSecurityBoundaryRegressionEval,
  runSqliteTailUpdateLatencyBenchmark
} from './index.js';

describe('@fugue/evals runnable harness evaluation & benchmark suite', () => {
  it('exposes all 4 built-in evaluation scenarios and accurate percentile math', () => {
    expect(BUILTIN_EVAL_SCENARIOS).toHaveLength(4);
    expect(computePercentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(computePercentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });

  it('(a) verifies Big->Small->Big context projection & [Tool Clue] cold artifact recall fidelity', async () => {
    const res = await runContextProjectionAndRecallEval();
    expect(res.passed).toBe(true);
    expect(res.assertionsChecked).toBeGreaterThanOrEqual(7);
    expect(typeof res.details.artifactId).toBe('string');
  });

  it('(b) verifies edit_file 3-tier fuzzy match corpus, ambiguity guard, and OCC stale-file protection', async () => {
    const res = await runEditFileFuzzyCorpusEval();
    expect(res.passed).toBe(true);
    expect(res.assertionsChecked).toBe(6);
  });

  it('(c) verifies security boundary regressions (sandbox, SEC-01 env scrubbing, P0-02 vault lock/corrupt, SEC-03 KB, P0-04 peer isolation)', async () => {
    const res = await runSecurityBoundaryRegressionEval();
    expect(res.passed).toBe(true);
    expect(res.assertionsChecked).toBe(9);
  });

  it('(d) benchmarks 5,000-message (~1 KiB each) O(1) SQLite tail update latency with P95 <= 5 ms', async () => {
    const { result, stats } = await runSqliteTailUpdateLatencyBenchmark({
      messageCount: 5_000,
      warmupIterations: 5,
      measuredIterations: 25,
      maxP95Ms: 5
    });
    expect(result.passed).toBe(true);
    expect(stats.messageCount).toBe(5_000);
    expect(stats.p95Ms).toBeLessThanOrEqual(5);
  });

  it('runs the aggregated runFugueEvaluationSuite end-to-end cleanly', async () => {
    const summary = await runFugueEvaluationSuite({
      messageCount: 5_000,
      warmupIterations: 3,
      measuredIterations: 20,
      maxP95Ms: 5
    });
    expect(summary.passed).toBe(true);
    expect(summary.passedCases).toBe(4);
    expect(summary.sqliteTailLatency.p95Ms).toBeLessThanOrEqual(5);
  });
});
