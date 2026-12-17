import { CATASTROPHIC_COMMAND_REGEX } from './constants.js';
import {
  extractToolTargetPaths,
  findMatchingDirectoryGrant
} from './directory-grants.js';
import {
  areShellSegmentsAllowedByPrefixes,
  areShellSegmentsAllowedBySessionRules,
  matchesDeniedPattern
} from './policy-matchers.js';
import {
  classifyShellCommandSafety,
  classifySingleSegment,
  isHighRiskShellForDirectoryGrant
} from './risk-classifier.js';
import { parseShellSegments } from './shell-parser.js';
import type {
  EvaluateToolPermissionInput,
  ToolPermissionEvaluation
} from './types.js';

/**
 * Returns deduplicated session rule keys for all non-read-only segments in a tool call
 * (skipping read-only segments like `cd`, `ls`, `echo`, `wc`, `sed -n` so `rememberForSession`
 * records `run_shell:python3` instead of `run_shell:cd`).
 */
export function buildToolPermissionRuleKeys(
  toolName: string,
  args: Record<string, unknown>
): string[] {
  if (toolName !== 'run_shell') {
    return [toolName];
  }

  const rawCommand = typeof args['command'] === 'string' ? args['command'].trim() : '';
  if (!rawCommand) {
    return ['run_shell'];
  }

  const parsed = parseShellSegments(rawCommand);
  const nonReadOnlyKeys: string[] = [];
  const seen = new Set<string>();
  let firstPrefix: string | undefined;

  for (const seg of parsed.segments) {
    const segCheck = classifySingleSegment(seg);
    if (firstPrefix === undefined && segCheck.prefix !== undefined) {
      firstPrefix = segCheck.prefix;
    }
    if (!segCheck.safeReadOnly && segCheck.prefix !== undefined) {
      const key = `run_shell:${segCheck.prefix}`;
      if (!seen.has(key)) {
        seen.add(key);
        nonReadOnlyKeys.push(key);
      }
    }
  }

  if (nonReadOnlyKeys.length > 0) {
    return nonReadOnlyKeys;
  }
  if (firstPrefix !== undefined) {
    return [`run_shell:${firstPrefix}`];
  }
  return ['run_shell'];
}

export function buildToolPermissionRuleKey(
  toolName: string,
  args: Record<string, unknown>
): string {
  const keys = buildToolPermissionRuleKeys(toolName, args);
  return keys[0] ?? toolName;
}

function tryUpgradeWithDirectoryGrant(params: {
  toolName: string;
  args: Record<string, unknown>;
  rawCommand: string;
  workspaceRoot: string | undefined;
  sessionAllowedDirectories: readonly string[] | undefined;
  shellDangerous: boolean;
  ruleKey: string;
  ruleKeys: string[];
}): ToolPermissionEvaluation | undefined {
  const {
    toolName,
    args,
    rawCommand,
    workspaceRoot,
    sessionAllowedDirectories,
    shellDangerous,
    ruleKey,
    ruleKeys
  } = params;

  if (!sessionAllowedDirectories || sessionAllowedDirectories.length === 0) {
    return undefined;
  }

  if (toolName === 'run_shell') {
    if (shellDangerous || rawCommand.length === 0 || isHighRiskShellForDirectoryGrant(rawCommand)) {
      return undefined;
    }
  }

  const targetPaths = extractToolTargetPaths(toolName, args, workspaceRoot ?? '');
  if (targetPaths.length === 0) {
    return undefined;
  }

  const matchedDir = findMatchingDirectoryGrant(targetPaths, sessionAllowedDirectories, {
    resolveSymlinks: true,
    workspaceRoot
  });
  if (matchedDir === undefined) {
    return undefined;
  }

  return {
    decision: 'allow',
    reason: `Matched session directory grant: ${matchedDir}`,
    ruleKey,
    ruleKeys,
    matchedDirectoryGrant: matchedDir
  };
}

/**
 * Evaluates whether a tool invocation should be automatically allowed, require user approval,
 * or be denied under the active `ExecutionPermissionPolicy`, optional session allow rules,
 * and optional directory-scoped session grants.
 */
export function evaluateToolPermission(
  input: EvaluateToolPermissionInput
): ToolPermissionEvaluation {
  const {
    toolName,
    defaultPermission,
    isReadOnly,
    args,
    policy,
    sessionAllowRules,
    sessionAllowedDirectories,
    workspaceRoot
  } = input;
  const ruleKeys = buildToolPermissionRuleKeys(toolName, args);
  const ruleKey = ruleKeys[0] ?? toolName;

  if (defaultPermission === 'deny') {
    return {
      decision: 'deny',
      reason: `Tool "${toolName}" is denied by tool definition.`,
      ruleKey,
      ruleKeys
    };
  }

  const rawCommand =
    toolName === 'run_shell' && typeof args['command'] === 'string'
      ? args['command'].trim()
      : '';

  // Redline 1 & deniedCommandPatterns ALWAYS win — NEVER silently auto-allowed or bypassed!
  if (toolName === 'run_shell' && rawCommand.length > 0) {
    if (CATASTROPHIC_COMMAND_REGEX.test(rawCommand)) {
      return {
        decision: 'deny',
        reason: 'Blocked catastrophic shell command.',
        ruleKey,
        ruleKeys
      };
    }
    const matchedDenied = matchesDeniedPattern(rawCommand, policy.deniedCommandPatterns);
    if (matchedDenied !== undefined) {
      return {
        decision: 'ask',
        reason: `Shell command matches denied pattern "${matchedDenied}" and requires explicit approval.`,
        ruleKey,
        ruleKeys
      };
    }
  }

  if (isReadOnly || defaultPermission === 'auto_allow') {
    return {
      decision: 'allow',
      reason: 'Read-only or auto-allowed tool.',
      ruleKey,
      ruleKeys
    };
  }

  if (policy.mode === 'full_auto') {
    return {
      decision: 'allow',
      reason: 'Allowed by full_auto permission mode.',
      ruleKey,
      ruleKeys
    };
  }

  const shellSafety =
    toolName === 'run_shell' && rawCommand.length > 0
      ? classifyShellCommandSafety(rawCommand, { workspaceRoot })
      : undefined;

  if (
    toolName === 'run_shell' &&
    shellSafety !== undefined &&
    policy.allowSafeReadOnlyShell &&
    shellSafety.safeReadOnly &&
    !shellSafety.dangerous
  ) {
    return {
      decision: 'allow',
      reason: shellSafety.reason,
      ruleKey,
      ruleKeys
    };
  }

  if (sessionAllowRules && sessionAllowRules.size > 0) {
    if (toolName === 'run_shell' && rawCommand.length > 0) {
      if (
        areShellSegmentsAllowedBySessionRules({
          rawCommand,
          policy,
          sessionAllowRules,
          workspaceRoot
        })
      ) {
        return {
          decision: 'allow',
          reason: `Allowed by session rule "${ruleKey}".`,
          ruleKey,
          ruleKeys
        };
      }
    } else if (sessionAllowRules.has(ruleKey) || sessionAllowRules.has(toolName)) {
      return {
        decision: 'allow',
        reason: `Allowed by session rule "${ruleKey}".`,
        ruleKey,
        ruleKeys
      };
    }
  }

  const askOrDirectoryGrant = (
    askReason: string,
    shellDangerous = false
  ): ToolPermissionEvaluation => {
    const upgraded = tryUpgradeWithDirectoryGrant({
      toolName,
      args,
      rawCommand,
      workspaceRoot,
      sessionAllowedDirectories,
      shellDangerous,
      ruleKey,
      ruleKeys
    });
    if (upgraded !== undefined) {
      return upgraded;
    }
    return {
      decision: 'ask',
      reason: askReason,
      ruleKey,
      ruleKeys
    };
  };

  if (policy.mode === 'ask') {
    return askOrDirectoryGrant(
      'Approval required by ask permission mode.',
      shellSafety?.dangerous ?? false
    );
  }

  // Smart auto mode (`policy.mode === 'auto'`)
  if (toolName === 'edit_file' || toolName === 'write_file') {
    if (policy.workspaceWritePolicy === 'auto') {
      return {
        decision: 'allow',
        reason: 'Workspace file edits are auto-allowed by policy.',
        ruleKey,
        ruleKeys
      };
    }
    return askOrDirectoryGrant('Workspace file edits require approval by policy.');
  }

  if (toolName === 'run_shell') {
    const safety = shellSafety ?? classifyShellCommandSafety(rawCommand, { workspaceRoot });

    if (
      safety.safeWorkspaceAuto &&
      !safety.dangerous &&
      (!safety.writesWorkspaceFiles || policy.workspaceWritePolicy === 'auto')
    ) {
      return {
        decision: 'allow',
        reason: safety.reason,
        ruleKey,
        ruleKeys
      };
    }

    if (
      rawCommand.length > 0 &&
      !safety.dangerous &&
      policy.allowedCommandPrefixes.length > 0 &&
      areShellSegmentsAllowedByPrefixes({ rawCommand, policy, workspaceRoot })
    ) {
      return {
        decision: 'allow',
        reason: 'Matched configured allowed command prefix.',
        ruleKey,
        ruleKeys
      };
    }

    return askOrDirectoryGrant(safety.reason, safety.dangerous);
  }

  return askOrDirectoryGrant(`Mutating tool "${toolName}" requires approval.`);
}
