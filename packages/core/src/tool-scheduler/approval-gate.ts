import type { EventEnvelope } from '@fugue/protocol';
import type { ToolPermissionEvaluation } from '@fugue/tools';
import { normalizeDirectoryScopeRule } from './plan-guard.js';
import type {
  ApprovalHandler,
  ParsedToolCall,
  ScheduleToolCallsParams
} from './types.js';

export type ApprovalGateOutcome =
  | { aborted: true }
  | {
      aborted: false;
      approved: boolean;
      denialFeedback?: string;
      approvalStartMs: number;
    };

/**
 * Runs the interactive tool-approval gate when policy requires `'ask'` and an
 * `approvalHandler` is installed, persisting `rememberForSession` and
 * `allowDirectoryScope` grants into `sessionAllowRules`.
 */
export async function* runToolApprovalGate(params: {
  projectId: string;
  agentId: string;
  runId: string;
  call: ParsedToolCall;
  perm: ToolPermissionEvaluation;
  workspaceRoot?: string;
  sessionAllowRules: Set<string>;
  onSessionAllowRulesChanged?: (rules: readonly string[]) => void | Promise<void>;
  approvalHandler?: ApprovalHandler;
  signal?: AbortSignal;
  emit: ScheduleToolCallsParams['emit'];
}): AsyncGenerator<EventEnvelope, ApprovalGateOutcome> {
  const {
    projectId,
    agentId,
    runId,
    call,
    perm,
    workspaceRoot,
    sessionAllowRules,
    onSessionAllowRulesChanged,
    approvalHandler,
    signal,
    emit
  } = params;

  const approvalStartMs = Date.now();
  if (perm.decision !== 'ask' || approvalHandler === undefined) {
    return { aborted: false, approved: true, approvalStartMs };
  }

  yield await emit({
    type: 'tool.approval_required',
    callId: call.callId,
    toolName: call.toolName,
    args: { ...call.args }
  });

  const decision = await approvalHandler({
    projectId,
    agentId,
    runId,
    callId: call.callId,
    toolName: call.toolName,
    args: { ...call.args }
  });

  if (signal?.aborted) {
    yield await emit({
      type: 'tool.approval_resolved',
      callId: call.callId,
      toolName: call.toolName,
      approved: false,
      feedback: 'Run aborted while awaiting approval.'
    });
    return { aborted: true };
  }

  const approved = decision.approved;
  const denialFeedback = decision.feedback;

  if (approved && (decision.rememberForSession || decision.allowDirectoryScope)) {
    let added = false;
    if (decision.rememberForSession) {
      const keysToRemember =
        perm.ruleKeys && perm.ruleKeys.length > 0 ? perm.ruleKeys : [perm.ruleKey];
      for (const key of keysToRemember) {
        if (!sessionAllowRules.has(key)) {
          sessionAllowRules.add(key);
          added = true;
        }
      }
    }
    if (decision.allowDirectoryScope !== undefined) {
      const dirRule = normalizeDirectoryScopeRule(decision.allowDirectoryScope, workspaceRoot);
      if (dirRule !== undefined && !sessionAllowRules.has(dirRule)) {
        sessionAllowRules.add(dirRule);
        added = true;
      }
    }
    if (added && onSessionAllowRulesChanged !== undefined) {
      await onSessionAllowRulesChanged(Array.from(sessionAllowRules));
    }
  }

  yield await emit({
    type: 'tool.approval_resolved',
    callId: call.callId,
    toolName: call.toolName,
    approved,
    ...(denialFeedback !== undefined && denialFeedback.trim().length > 0
      ? { feedback: denialFeedback.trim() }
      : {})
  });

  return {
    aborted: false,
    approved,
    ...(denialFeedback !== undefined ? { denialFeedback } : {}),
    approvalStartMs
  };
}
