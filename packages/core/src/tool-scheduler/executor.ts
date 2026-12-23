import type {
  AgentEventPayload,
  ExecutionMode,
  ExecutionPermissionPolicy,
  PostToolVerificationHook,
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult,
  UiOpenUrlAction,
  UserChoiceAnswer,
  UserChoiceRequest
} from '@fugue/protocol';
import { formatRuntimeErrorMessage } from './parser.js';
import { evaluatePlanModeGuard, resolveToolCallPermission } from './plan-guard.js';
import type {
  ApprovalHandler,
  InlineEventQueue,
  ParsedToolCall,
  ToolCallExecutionOutcome,
  UserChoiceHandler
} from './types.js';

export function createCallToolContext(params: {
  baseToolCtx: ToolExecutionContext;
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  inlineQueue: InlineEventQueue<AgentEventPayload>;
  userChoiceHandler?: UserChoiceHandler;
  signal?: AbortSignal;
}): ToolExecutionContext {
  const { baseToolCtx, projectId, agentId, runId, callId, inlineQueue, userChoiceHandler, signal } =
    params;

  const emitUiAction = (action: UiOpenUrlAction): void => {
    inlineQueue.push({
      type: 'ui.open_url',
      url: action.url,
      target: action.target,
      ...(action.title !== undefined ? { title: action.title } : {})
    });
  };

  if (!userChoiceHandler) {
    return {
      ...baseToolCtx,
      emitUiAction
    };
  }

  return {
    ...baseToolCtx,
    emitUiAction,
    askUserChoice: async (req): Promise<UserChoiceAnswer> => {
      const fullReq: UserChoiceRequest = {
        projectId,
        agentId,
        runId,
        callId,
        question: req.question,
        options: req.options.map((opt) => ({
          id: opt.id,
          label: opt.label,
          ...(opt.description !== undefined ? { description: opt.description } : {})
        })),
        ...(req.allowMultiple !== undefined ? { allowMultiple: req.allowMultiple } : {}),
        ...(req.allowCustomInput !== undefined ? { allowCustomInput: req.allowCustomInput } : {})
      };

      inlineQueue.push({
        type: 'interaction.choice_requested',
        callId: fullReq.callId,
        question: fullReq.question,
        options: fullReq.options,
        ...(fullReq.allowMultiple !== undefined ? { allowMultiple: fullReq.allowMultiple } : {}),
        ...(fullReq.allowCustomInput !== undefined
          ? { allowCustomInput: fullReq.allowCustomInput }
          : {})
      });

      let answer: UserChoiceAnswer;
      try {
        if (signal) {
          if (signal.aborted) {
            answer = { selectedOptionIds: [], cancelled: true };
          } else {
            let onAbort!: () => void;
            const abortedPromise = new Promise<UserChoiceAnswer>((resolve) => {
              onAbort = () => resolve({ selectedOptionIds: [], cancelled: true });
              signal.addEventListener('abort', onAbort, { once: true });
            });
            try {
              answer = await Promise.race([userChoiceHandler(fullReq), abortedPromise]);
            } finally {
              signal.removeEventListener('abort', onAbort);
            }
          }
        } else {
          answer = await userChoiceHandler(fullReq);
        }
      } catch (err) {
        inlineQueue.push({
          type: 'interaction.choice_resolved',
          callId: fullReq.callId,
          selectedOptionIds: [],
          cancelled: true
        });
        throw err;
      }

      inlineQueue.push({
        type: 'interaction.choice_resolved',
        callId: fullReq.callId,
        selectedOptionIds: [...answer.selectedOptionIds],
        ...(answer.customText !== undefined ? { customText: answer.customText } : {}),
        ...(answer.cancelled !== undefined ? { cancelled: answer.cancelled } : {})
      });

      return answer;
    }
  };
}

export async function runPostToolVerificationHooks(params: {
  hooks?: readonly PostToolVerificationHook[];
  toolName: string;
  args: Record<string, unknown>;
  result: ToolExecutionResult;
  ctx: ToolExecutionContext;
}): Promise<string> {
  const { hooks, toolName, args, result, ctx } = params;
  if (!hooks || hooks.length === 0) {
    return result.output;
  }

  const failedDiagnostics: string[] = [];
  for (const hook of hooks) {
    let matched = false;
    try {
      matched = hook.shouldRun(toolName, args, result);
    } catch {
      matched = false;
    }
    if (!matched) {
      continue;
    }

    try {
      const hookResult = await hook.run(ctx, toolName, args);
      if (!hookResult.ok) {
        failedDiagnostics.push(
          `[POST-TOOL VERIFICATION FAILED | hook=${hookResult.hookName} | duration=${hookResult.durationMs}ms]\n${hookResult.diagnostics.trim()}`
        );
      }
    } catch (err) {
      failedDiagnostics.push(
        `[POST-TOOL VERIFICATION FAILED | hook=${hook.name}]\nHook execution error: ${formatRuntimeErrorMessage(err)}`
      );
    }
  }

  if (failedDiagnostics.length === 0) {
    return result.output;
  }

  return `${result.output}\n\n${failedDiagnostics.join('\n\n')}`;
}

export async function executeSingleToolCall(params: {
  call: ParsedToolCall;
  toolMap: ReadonlyMap<string, SandboxedTool>;
  toolCtx: ToolExecutionContext;
  verificationHooks?: readonly PostToolVerificationHook[];
}): Promise<ToolCallExecutionOutcome> {
  const { call, toolMap, toolCtx, verificationHooks } = params;

  if (call.schemaError !== undefined) {
    return {
      call,
      toolResult: {
        type: 'tool_result',
        callId: call.callId,
        toolName: call.toolName,
        content: call.schemaError,
        isError: true
      },
      durationMs: 0,
      doomArgs: { __rawArgumentsJson: call.rawArgumentsJson }
    };
  }

  const tool = toolMap.get(call.toolName);
  if (!tool) {
    return {
      call,
      toolResult: {
        type: 'tool_result',
        callId: call.callId,
        toolName: call.toolName,
        content: `TOOL_NOT_FOUND_ERROR: Tool "${call.toolName}" is not registered.`,
        isError: true
      },
      durationMs: 0,
      doomArgs: call.args
    };
  }

  if (tool.definition.defaultPermission === 'deny') {
    return {
      call,
      toolResult: {
        type: 'tool_result',
        callId: call.callId,
        toolName: call.toolName,
        content: `PERMISSION_DENIED: Tool "${call.toolName}" is denied by policy.`,
        isError: true
      },
      durationMs: 0,
      doomArgs: call.args
    };
  }

  const startMs = Date.now();
  try {
    const result = await tool.execute(call.args, toolCtx);
    const outputWithVerification = await runPostToolVerificationHooks({
      hooks: verificationHooks,
      toolName: call.toolName,
      args: call.args,
      result,
      ctx: toolCtx
    });
    const durationMs = Math.max(0, Date.now() - startMs);
    return {
      call,
      toolResult: {
        type: 'tool_result',
        callId: call.callId,
        toolName: call.toolName,
        content: outputWithVerification,
        isError: !result.ok,
        ...(result.archivedArtifactPath !== undefined
          ? { archivedArtifactPath: result.archivedArtifactPath }
          : {})
      },
      durationMs,
      doomArgs: call.args,
      ...(result.peerHandoff !== undefined ? { peerHandoff: result.peerHandoff } : {})
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startMs);
    return {
      call,
      toolResult: {
        type: 'tool_result',
        callId: call.callId,
        toolName: call.toolName,
        content: `TOOL_EXECUTION_ERROR: ${formatRuntimeErrorMessage(err)}`,
        isError: true
      },
      durationMs,
      doomArgs: call.args
    };
  }
}

export function canExecuteToolBatchInParallel(params: {
  parsedToolCalls: readonly ParsedToolCall[];
  toolMap: ReadonlyMap<string, SandboxedTool>;
  executionMode?: ExecutionMode;
  permissionPolicy?: ExecutionPermissionPolicy;
  sessionAllowRules: ReadonlySet<string>;
  workspaceRoot?: string;
  approvalHandler?: ApprovalHandler;
}): boolean {
  const {
    parsedToolCalls,
    toolMap,
    executionMode,
    permissionPolicy,
    sessionAllowRules,
    workspaceRoot,
    approvalHandler
  } = params;

  return (
    parsedToolCalls.length > 1 &&
    parsedToolCalls.every((call) => {
      if (call.schemaError !== undefined) {
        return true;
      }
      if (call.toolName === 'ask_user_choice') {
        return false;
      }
      const tool = toolMap.get(call.toolName);
      if (!tool) {
        return true;
      }
      const planGuard = evaluatePlanModeGuard({
        executionMode,
        tool,
        callArgs: call.args,
        workspaceRoot
      });
      if (!planGuard.allowed) {
        return false;
      }
      if (!tool.definition.readOnly) {
        return false;
      }
      const perm = resolveToolCallPermission({
        tool,
        callArgs: call.args,
        policy: permissionPolicy,
        sessionAllowRules,
        workspaceRoot
      });
      if (perm.decision === 'deny') {
        return false;
      }
      if (perm.decision === 'ask' && approvalHandler) {
        return false;
      }
      return true;
    })
  );
}
