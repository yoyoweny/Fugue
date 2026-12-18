import type { ExternalSkillImportSource, SkillScope, SkillSummary } from '@fugue/protocol';

export interface EditingSkillDraft {
  id?: string;
  scope: SkillScope;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
}

export interface ExternalImportSelection {
  sources: ExternalSkillImportSource[];
  importSkills: boolean;
  importRules: boolean;
  importMcp: boolean;
}

export const ALL_EXTERNAL_IMPORT_SOURCES: readonly ExternalSkillImportSource[] = [
  'antigravity',
  'claude',
  'codex',
  'cursor'
];

export const DEFAULT_NEW_SKILL_TEMPLATE_ZH = `---
name: my-skill
description: 简述何时触发本技能以及核心约束
---

# 适用场景
- 描述该技能应处理的任务类型

# 执行规范
1. 明确要求与输出格式
2. 禁止事项与边界条件
`;

export const DEFAULT_NEW_SKILL_TEMPLATE_EN = `---
name: my-skill
description: Briefly describe when this skill applies and its core guidelines
---

# When to Use
- Describe the task types this skill should guide

# Guidelines
1. Concrete requirements and output expectations
2. Boundaries and pitfalls to avoid
`;

export function formatSkillProvenance(source: SkillSummary['source'], zh: boolean): string | null {
  switch (source) {
    case 'antigravity':
      return 'Antigravity';
    case 'claude':
      return 'Claude';
    case 'codex':
      return 'Codex';
    case 'cursor':
      return 'Cursor';
    case 'native':
      return zh ? '原生' : 'Native';
    default:
      return null;
  }
}
