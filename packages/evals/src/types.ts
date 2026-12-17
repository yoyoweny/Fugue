export type EvalSuiteCategory =
  | 'multi_file_engineering'
  | 'multi_compaction_fidelity'
  | 'temporal_kb_anti_hallucination'
  | 'ad_hoc_group_collaboration'
  | 'security_boundary_regression'
  | 'persistence_latency_benchmark';

export interface EvalScenario {
  id: string;
  category: EvalSuiteCategory;
  description: string;
}

export interface EvalCaseResult {
  scenarioId: string;
  category: EvalSuiteCategory;
  passed: boolean;
  durationMs: number;
  assertionsChecked: number;
  details: Record<string, unknown>;
}

export interface LatencyBenchmarkStats {
  messageCount: number;
  warmupIterations: number;
  measuredIterations: number;
  minMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  samplesMs: number[];
}

export interface EvalSuiteSummary {
  passed: boolean;
  totalCases: number;
  passedCases: number;
  totalDurationMs: number;
  results: EvalCaseResult[];
  sqliteTailLatency: LatencyBenchmarkStats;
}

export interface SqliteTailBenchmarkOptions {
  messageCount?: number;
  warmupIterations?: number;
  measuredIterations?: number;
  maxP95Ms?: number;
}

export const BUILTIN_EVAL_SCENARIOS: readonly EvalScenario[] = [
  {
    id: 'eval-01-big-small-big-projection-and-recall',
    category: 'multi_compaction_fidelity',
    description:
      'Verifies lossless Big->Small->Big window-scoped context projection and content-addressed [Tool Clue] cold artifact recall.'
  },
  {
    id: 'eval-02-edit-file-three-tier-corpus',
    category: 'multi_file_engineering',
    description:
      'Verifies edit_file L1 exact, L2 CRLF/indentation normalized, ambiguity guard, OCC stale-file protection, and L3 closest-region diagnostics.'
  },
  {
    id: 'eval-03-security-boundary-regressions',
    category: 'security_boundary_regression',
    description:
      'Verifies workspace sandbox traversal/symlink defense, child env secret scrubbing, locked/corrupt v2 vault write blocks, KB path blocks, and cross-project peer isolation.'
  },
  {
    id: 'eval-04-sqlite-5000-msg-tail-latency',
    category: 'persistence_latency_benchmark',
    description:
      'Benchmarks O(1) incremental SQLite tail message update latency in a 5,000-message session (target P95 <= 5 ms).'
  }
];
