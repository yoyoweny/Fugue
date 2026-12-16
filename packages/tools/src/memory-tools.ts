import type {
  SandboxedTool,
  SkillScope,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';

export const MAX_LEARNED_RULE_CHARS = 1_200;

export interface RecordLearnedRuleInput {
  scope: SkillScope;
  rule: string;
  category?: string;
}

export interface RecordLearnedRuleResult {
  ok: boolean;
  filePath?: string;
  duplicate?: boolean;
  detail?: string;
}

export type OnRecordRuleFn = (
  input: RecordLearnedRuleInput,
  ctx: ToolExecutionContext
) => RecordLearnedRuleResult | void | Promise<RecordLearnedRuleResult | void>;

const SENSITIVE_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/
];

/**
 * Guards persistent `MEMORY.md` files against accidentally storing raw API keys or private keys.
 */
export function containsSensitiveRuleSecret(rule: string): boolean {
  return SENSITIVE_SECRET_PATTERNS.some((pattern) => pattern.test(rule));
}

function normalizeRuleText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ')
    .replace(/^[-*•]\s+/, '')
    .trim();
}

/**
 * Creates the `record_learned_rule` tool for distilling concise, permanent engineering
 * rules or user preferences into project or global `MEMORY.md`.
 */
export function createRecordLearnedRuleTool(onRecordRule: OnRecordRuleFn): SandboxedTool {
  return {
    definition: {
      name: 'record_learned_rule',
      description:
        'Distill a concise, permanent engineering lesson, codebase convention, or user preference into persistent MEMORY.md ' +
        '(use scope="project" for repo-specific rules and scope="global" for cross-project user preferences). ' +
        'Never store secrets, credentials, or ephemeral one-off task notes.',
      defaultPermission: 'auto_allow',
      readOnly: false,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scope: {
            type: 'string',
            enum: ['project', 'global'],
            description: 'Target memory scope: "project" (workspace MEMORY.md) or "global" (user-wide MEMORY.md).'
          },
          rule: {
            type: 'string',
            description:
              'Concise, standalone, actionable rule (1–3 sentences, max 1200 chars; no secrets or API keys).'
          },
          category: {
            type: 'string',
            description: 'Optional short tag such as architecture, workflow, style, testing, or pitfall.'
          }
        },
        required: ['scope', 'rule']
      }
    },
    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawScope = args['scope'];
      if (rawScope !== 'project' && rawScope !== 'global') {
        return {
          ok: false,
          output: 'MEMORY_INVALID_ARGS: "scope" must be either "project" or "global".'
        };
      }

      const rawRule = args['rule'];
      if (typeof rawRule !== 'string') {
        return {
          ok: false,
          output: 'MEMORY_INVALID_ARGS: "rule" must be a non-empty string.'
        };
      }
      const rule = normalizeRuleText(rawRule);
      if (rule.length === 0) {
        return {
          ok: false,
          output: 'MEMORY_INVALID_ARGS: "rule" must be a non-empty concise statement.'
        };
      }
      if (rule.length > MAX_LEARNED_RULE_CHARS) {
        return {
          ok: false,
          output: `MEMORY_INVALID_ARGS: "rule" exceeds ${MAX_LEARNED_RULE_CHARS} chars (${rule.length}); distill it into a concise 1–3 sentence rule.`
        };
      }
      if (containsSensitiveRuleSecret(rule)) {
        return {
          ok: false,
          output:
            'MEMORY_SECRET_BLOCKED: Refused to record rule containing a detected API key, token, or private key.'
        };
      }

      const rawCategory = args['category'];
      if (rawCategory !== undefined && typeof rawCategory !== 'string') {
        return {
          ok: false,
          output: 'MEMORY_INVALID_ARGS: "category" must be a string when provided.'
        };
      }
      const category = typeof rawCategory === 'string' ? rawCategory.trim() : undefined;

      try {
        const result = await onRecordRule(
          {
            scope: rawScope,
            rule,
            ...(category !== undefined && category.length > 0 ? { category } : {})
          },
          ctx
        );
        if (result !== undefined && !result.ok) {
          return {
            ok: false,
            output: `MEMORY_RECORD_FAILED: ${result.detail ?? 'Unable to persist rule.'}`
          };
        }
        const targetLabel = result?.filePath ? ` (${result.filePath})` : '';
        if (result?.duplicate) {
          return {
            ok: true,
            output: `Rule already recorded in ${rawScope} memory${targetLabel}: ${rule}`
          };
        }
        return {
          ok: true,
          output: `Recorded permanent ${rawScope} rule${targetLabel}: ${rule}`
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          output: `MEMORY_RECORD_FAILED: ${message}`
        };
      }
    }
  };
}

/**
 * Creates the persistent memory distillation tool set (`record_learned_rule`).
 */
export function createMemoryTools(onRecordRule: OnRecordRuleFn): SandboxedTool[] {
  return [createRecordLearnedRuleTool(onRecordRule)];
}
