import type {
  AgentPlanSnapshot,
  AgentPlanStep,
  PlanStepStatus,
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';

export const MAX_PLAN_STEPS = 50;

export const VALID_PLAN_STEP_STATUSES: ReadonlySet<PlanStepStatus> = new Set([
  'pending',
  'in_progress',
  'completed',
  'skipped'
]);

export type OnPlanUpdatedFn = (
  plan: AgentPlanSnapshot,
  ctx: ToolExecutionContext
) => void | Promise<void>;

export interface PlanToolsOptions {
  /** Optional clock override for deterministic unit tests (defaults to `Date.now`). */
  now?: () => number;
}

function isValidPlanStepStatus(value: unknown): value is PlanStepStatus {
  return typeof value === 'string' && VALID_PLAN_STEP_STATUSES.has(value as PlanStepStatus);
}

/**
 * Creates the `update_plan` tool allowing an agent to publish and maintain a structured
 * execution checklist (`AgentPlanSnapshot`) surfaced in the sticky PlanStepsBar UI.
 */
export function createUpdatePlanTool(
  onPlanUpdated: OnPlanUpdatedFn,
  options: PlanToolsOptions = {}
): SandboxedTool {
  const now = options.now ?? Date.now;

  return {
    definition: {
      name: 'update_plan',
      description:
        'Create or update the structured step-by-step execution plan shown above the user composer. ' +
        'Always send the full ordered list of steps with current statuses; set awaitingApproval=true when pausing for user review before making edits.',
      defaultPermission: 'auto_allow',
      readOnly: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: {
            type: 'string',
            description: 'Optional concise plan title.'
          },
          steps: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_PLAN_STEPS,
            description: 'Full ordered list of plan steps.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: {
                  type: 'string',
                  description: 'Optional stable step identifier (auto-generated if omitted).'
                },
                title: {
                  type: 'string',
                  description: 'Short imperative step title.'
                },
                status: {
                  type: 'string',
                  enum: ['pending', 'in_progress', 'completed', 'skipped'],
                  description: 'Current lifecycle status of this step.'
                }
              },
              required: ['title', 'status']
            }
          },
          awaitingApproval: {
            type: 'boolean',
            description:
              'When true, marks the plan as waiting for user approval before proceeding with implementation.'
          }
        },
        required: ['steps']
      }
    },
    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawSteps = args['steps'];
      if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
        return {
          ok: false,
          output: 'PLAN_INVALID_ARGS: "steps" must be a non-empty array of plan steps.'
        };
      }
      if (rawSteps.length > MAX_PLAN_STEPS) {
        return {
          ok: false,
          output: `PLAN_INVALID_ARGS: "steps" cannot exceed ${MAX_PLAN_STEPS} items (received ${rawSteps.length}).`
        };
      }

      const rawTitle = args['title'];
      if (rawTitle !== undefined && typeof rawTitle !== 'string') {
        return {
          ok: false,
          output: 'PLAN_INVALID_ARGS: "title" must be a string when provided.'
        };
      }
      const title = typeof rawTitle === 'string' ? rawTitle.trim() : undefined;

      const rawAwaitingApproval = args['awaitingApproval'];
      if (rawAwaitingApproval !== undefined && typeof rawAwaitingApproval !== 'boolean') {
        return {
          ok: false,
          output: 'PLAN_INVALID_ARGS: "awaitingApproval" must be a boolean when provided.'
        };
      }

      const usedIds = new Set<string>();
      const steps: AgentPlanStep[] = [];

      for (let idx = 0; idx < rawSteps.length; idx += 1) {
        const entry = rawSteps[idx];
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
          return {
            ok: false,
            output: `PLAN_INVALID_ARGS: steps[${idx}] must be an object with "title" and "status".`
          };
        }
        const record = entry as Record<string, unknown>;
        const stepTitle = typeof record['title'] === 'string' ? record['title'].trim() : '';
        if (stepTitle.length === 0) {
          return {
            ok: false,
            output: `PLAN_INVALID_ARGS: steps[${idx}].title must be a non-empty string.`
          };
        }

        const rawStatus = record['status'];
        if (!isValidPlanStepStatus(rawStatus)) {
          return {
            ok: false,
            output: `PLAN_INVALID_ARGS: steps[${idx}].status must be one of pending, in_progress, completed, skipped.`
          };
        }

        const rawId = typeof record['id'] === 'string' ? record['id'].trim() : '';
        const baseId = rawId.length > 0 ? rawId : `step_${idx + 1}`;
        let stepId = baseId;
        let suffix = 1;
        while (usedIds.has(stepId)) {
          suffix += 1;
          stepId = `${baseId}_${suffix}`;
        }
        usedIds.add(stepId);

        steps.push({
          id: stepId,
          title: stepTitle,
          status: rawStatus
        });
      }

      const snapshot: AgentPlanSnapshot = {
        agentId: ctx.agentId,
        ...(title !== undefined && title.length > 0 ? { title } : {}),
        steps,
        ...(rawAwaitingApproval !== undefined ? { awaitingApproval: rawAwaitingApproval } : {}),
        updatedAt: now()
      };

      try {
        await onPlanUpdated(snapshot, ctx);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          output: `PLAN_UPDATE_FAILED: ${message}`
        };
      }

      const completedCount = steps.filter((s) => s.status === 'completed').length;
      const inProgressCount = steps.filter((s) => s.status === 'in_progress').length;
      const skippedCount = steps.filter((s) => s.status === 'skipped').length;
      const header = snapshot.title ? `Plan "${snapshot.title}" updated` : 'Plan updated';
      const approvalNote = snapshot.awaitingApproval ? ' [awaiting user approval]' : '';
      return {
        ok: true,
        output: `${header} (${completedCount}/${steps.length} completed, ${inProgressCount} in_progress, ${skippedCount} skipped)${approvalNote}.`
      };
    }
  };
}

/**
 * Creates the structured planning tool set (`update_plan`).
 */
export function createPlanTools(
  onPlanUpdated: OnPlanUpdatedFn,
  options: PlanToolsOptions = {}
): SandboxedTool[] {
  return [createUpdatePlanTool(onPlanUpdated, options)];
}
