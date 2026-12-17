import type {
  ExecutionMode,
  ExecutionPermissionPolicy,
  SandboxedTool
} from '@fugue/protocol';
import {
  buildToolPermissionRuleKeys,
  classifyShellCommandSafety,
  evaluateToolPermission,
  extractToolTargetPaths,
  findMatchingDirectoryGrant,
  isHighRiskShellForDirectoryGrant,
  normalizeDirectoryScope,
  type ToolPermissionEvaluation
} from '@fugue/tools';

export const PLAN_MODE_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  'update_plan',
  'ask_user_choice'
]);

export const DIRECTORY_SCOPE_RULE_PREFIX = 'dir_scope:';

export interface PlanModeGuardResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Enforces explicit Plan -> Build execution discipline:
 * - In `'build'` (or omitted) mode, all tools proceed normally.
 * - In `'plan'` mode, permits read-only tools, planning tools (`update_plan`),
 *   user-choice tools (`ask_user_choice`), and verified strictly read-only shell commands.
 * - Intercepts mutating file tools and non-read-only shell commands BEFORE approval/execution.
 */
export function evaluatePlanModeGuard(params: {
  executionMode?: ExecutionMode;
  tool: SandboxedTool;
  callArgs: Record<string, unknown>;
  workspaceRoot?: string;
}): PlanModeGuardResult {
  if (params.executionMode !== 'plan') {
    return { allowed: true };
  }

  const { tool, callArgs, workspaceRoot } = params;
  const toolName = tool.definition.name;

  if (PLAN_MODE_ALLOWED_TOOLS.has(toolName) || tool.definition.readOnly === true) {
    return { allowed: true };
  }

  if (toolName === 'run_shell') {
    const rawCommand = typeof callArgs['command'] === 'string' ? callArgs['command'].trim() : '';
    if (rawCommand.length > 0) {
      const safety = classifyShellCommandSafety(rawCommand, { workspaceRoot });
      if (safety.safeReadOnly && !safety.dangerous) {
        return { allowed: true };
      }
      return {
        allowed: false,
        reason:
          `[PLAN_MODE_READ_ONLY] Shell command is blocked in Plan mode because it is not strictly read-only (${safety.reason}). ` +
          'Stay in read-only exploration, finalize your structured plan with `update_plan` (setting awaitingApproval=true when ready), ' +
          'and wait for the user to confirm switching to Build mode before executing mutating commands.'
      };
    }
    return {
      allowed: false,
      reason:
        '[PLAN_MODE_READ_ONLY] Empty or invalid `run_shell` command is blocked in Plan mode. ' +
        'Finalize your plan with `update_plan` and let the user confirm switching to Build mode before executing mutations.'
    };
  }

  return {
    allowed: false,
    reason:
      `[PLAN_MODE_READ_ONLY] Tool "${toolName}" is blocked in Plan mode because write and mutating operations are disabled. ` +
      'Continue read-only inspection, finalize your plan via `update_plan` (set awaitingApproval=true), ' +
      'and let the user confirm switching to Build mode before making file or workspace changes.'
  };
}

export function normalizeDirectoryScopeRule(
  rawScope: string,
  workspaceRoot?: string
): string | undefined {
  try {
    const normalized = normalizeDirectoryScope(rawScope, workspaceRoot);
    return `${DIRECTORY_SCOPE_RULE_PREFIX}${normalized}`;
  } catch {
    return undefined;
  }
}

export function extractSessionAllowedDirectories(
  sessionAllowRules: ReadonlySet<string>
): string[] {
  const dirs: string[] = [];
  for (const rule of sessionAllowRules) {
    if (!rule.startsWith(DIRECTORY_SCOPE_RULE_PREFIX)) {
      continue;
    }
    const dir = rule.slice(DIRECTORY_SCOPE_RULE_PREFIX.length).trim();
    if (dir.length > 0) {
      dirs.push(dir);
    }
  }
  return dirs;
}

export function resolveToolCallPermission(params: {
  tool: SandboxedTool;
  callArgs: Record<string, unknown>;
  policy?: ExecutionPermissionPolicy;
  sessionAllowRules: ReadonlySet<string>;
  workspaceRoot?: string;
}): ToolPermissionEvaluation {
  const { tool, callArgs, policy, sessionAllowRules, workspaceRoot } = params;
  const sessionAllowedDirectories = extractSessionAllowedDirectories(sessionAllowRules);

  if (policy !== undefined) {
    return evaluateToolPermission({
      toolName: tool.definition.name,
      defaultPermission: tool.definition.defaultPermission,
      isReadOnly: tool.definition.readOnly,
      args: callArgs,
      policy,
      sessionAllowRules,
      ...(sessionAllowedDirectories.length > 0 ? { sessionAllowedDirectories } : {}),
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {})
    });
  }

  const ruleKeys = buildToolPermissionRuleKeys(tool.definition.name, callArgs);
  const ruleKey = ruleKeys[0] ?? tool.definition.name;

  if (tool.definition.defaultPermission === 'deny') {
    return {
      decision: 'deny',
      reason: `Tool "${tool.definition.name}" is denied by policy.`,
      ruleKey,
      ruleKeys
    };
  }

  if (tool.definition.defaultPermission === 'ask_user') {
    if (
      sessionAllowRules.has(tool.definition.name) ||
      (ruleKeys.length > 0 && ruleKeys.every((key) => sessionAllowRules.has(key)))
    ) {
      return {
        decision: 'allow',
        reason: `Allowed by session rule "${ruleKey}".`,
        ruleKey,
        ruleKeys
      };
    }

    if (sessionAllowedDirectories.length > 0) {
      const cmd = typeof callArgs['command'] === 'string' ? callArgs['command'] : '';
      const blockedHighRiskShell =
        tool.definition.name === 'run_shell' && isHighRiskShellForDirectoryGrant(cmd);
      if (!blockedHighRiskShell) {
        const targets = extractToolTargetPaths(
          tool.definition.name,
          callArgs,
          workspaceRoot ?? process.cwd()
        );
        const matchedDirectoryGrant = findMatchingDirectoryGrant(
          targets,
          sessionAllowedDirectories,
          { ...(workspaceRoot !== undefined ? { workspaceRoot } : {}) }
        );
        if (matchedDirectoryGrant !== undefined) {
          return {
            decision: 'allow',
            reason: `Matched session directory grant: ${matchedDirectoryGrant}`,
            ruleKey,
            ruleKeys,
            matchedDirectoryGrant
          };
        }
      }
    }

    return {
      decision: 'ask',
      reason: `Tool "${tool.definition.name}" requires user approval.`,
      ruleKey,
      ruleKeys
    };
  }

  return {
    decision: 'allow',
    reason: 'Auto-allowed tool.',
    ruleKey,
    ruleKeys
  };
}
