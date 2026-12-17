import type {
  TaskStatus,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';

export interface CollaborationToolScope {
  projectId: string;
  agentId: string;
}

export const VALID_TASK_STATUSES = new Set<TaskStatus>([
  'pending',
  'ready',
  'in_progress',
  'completed',
  'blocked'
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new TypeError(`Argument "${key}" must be a string.`);
  }
  return val;
}

export function readRequiredString(args: Record<string, unknown>, key: string): string {
  const val = readOptionalString(args, key);
  if (!val || val.trim().length === 0) {
    throw new TypeError(`Argument "${key}" must be a non-empty string.`);
  }
  return val;
}

export function readOptionalStringArray(
  args: Record<string, unknown>,
  key: string
): string[] | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!Array.isArray(val) || !val.every((item): item is string => typeof item === 'string')) {
    throw new TypeError(`Argument "${key}" must be an array of strings.`);
  }
  return val;
}

export function verifyScopeContext(
  scope: CollaborationToolScope,
  ctx: ToolExecutionContext
): ToolExecutionResult | undefined {
  if (ctx.projectId !== scope.projectId) {
    return {
      ok: false,
      output: `CrossProjectIsolationError: Execution context project "${ctx.projectId}" does not match bound collaboration scope "${scope.projectId}".`
    };
  }
  if (ctx.agentId !== scope.agentId) {
    return {
      ok: false,
      output: `ValidationError: Execution context agent "${ctx.agentId}" does not match bound collaboration scope "${scope.agentId}".`
    };
  }
  return undefined;
}

export function formatToolError(err: unknown): ToolExecutionResult {
  if (err instanceof Error) {
    return {
      ok: false,
      output: `${err.name}: ${err.message}`
    };
  }
  return {
    ok: false,
    output: `Error: ${String(err)}`
  };
}
