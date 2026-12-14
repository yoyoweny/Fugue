export type EvalSuiteCategory =
  | 'multi_file_engineering'
  | 'multi_compaction_fidelity'
  | 'temporal_kb_anti_hallucination'
  | 'ad_hoc_group_collaboration';

export interface EvalScenario {
  id: string;
  category: EvalSuiteCategory;
  description: string;
}
