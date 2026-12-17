import type {
  AgentEventPayload,
  EventEnvelope,
  ToolResultContentBlock
} from '@fugue/protocol';
import { runToolApprovalGate } from './approval-gate.js';
import {
  canExecuteToolBatchInParallel,
  createCallToolContext,
  executeSingleToolCall
} from './executor.js';
import { applyDoomLoopAction, buildToolFinishedPayload } from './parser.js';
import { evaluatePlanModeGuard, resolveToolCallPermission } from './plan-guard.js';
import {
  InlineEventQueue,
  type ScheduleToolCallsParams,
  type ScheduleToolCallsResult,
  type ToolCallExecutionOutcome
} from './types.js';

/**
 * Schedules a batch of parsed tool calls with read-only parallel / mutating serial
 * execution, Plan -> Build mode guards, interactive approval gates, live inline
 * choice/UI events, and doom-loop detection.
 */
export async function* scheduleToolCalls(
  params: ScheduleToolCallsParams
): AsyncGenerator<EventEnvelope, ScheduleToolCallsResult> {
  const {
    projectId,
    agentId,
    runId,
    parsedToolCalls,
    toolMap,
    sortedToolDefinitions,
    baseToolCtx,
    verificationHooks,
    executionMode,
    permissionPolicy,
    sessionAllowRules,
    onSessionAllowRulesChanged,
    approvalHandler,
    userChoiceHandler,
    doomLoop,
    previewChars,
    diffPreviewChars,
    signal,
    emit
  } = params;

  const canExecuteInParallel = canExecuteToolBatchInParallel({
    parsedToolCalls,
    toolMap,
    executionMode,
    permissionPolicy,
    sessionAllowRules,
    workspaceRoot: baseToolCtx.workspaceRoot,
    approvalHandler
  });

  const toolResultBlocks: ToolResultContentBlock[] = [];
  let pauseDetail: string | undefined;

  if (canExecuteInParallel) {
    for (const call of parsedToolCalls) {
      if (call.schemaError !== undefined) {
        continue;
      }
      const tool = toolMap.get(call.toolName);
      if (!tool || tool.definition.defaultPermission === 'deny') {
        continue;
      }
      yield await emit({
        type: 'tool.started',
        callId: call.callId,
        toolName: call.toolName,
        args: { ...call.args }
      });
    }

    const parallelInlineQueue = new InlineEventQueue<AgentEventPayload>();
    const outcomesPromise = Promise.all(
      parsedToolCalls.map((call) =>
        executeSingleToolCall({
          call,
          toolMap,
          verificationHooks,
          toolCtx: createCallToolContext({
            baseToolCtx,
            projectId,
            agentId,
            runId,
            callId: call.callId,
            inlineQueue: parallelInlineQueue,
            userChoiceHandler,
            signal
          })
        })
      )
    ).finally(() => {
      parallelInlineQueue.close();
    });

    for await (const inlinePayload of parallelInlineQueue.drain()) {
      yield await emit(inlinePayload);
    }

    const outcomes = await outcomesPromise;

    if (signal?.aborted) {
      return { toolResultBlocks, aborted: true };
    }

    for (const outcome of outcomes) {
      yield await emit(buildToolFinishedPayload(outcome, previewChars, diffPreviewChars));

      const doomAction = doomLoop.observe(
        outcome.call.toolName,
        outcome.doomArgs,
        outcome.toolResult.isError
      );
      const finalBlock = applyDoomLoopAction(
        doomAction,
        outcome.toolResult,
        outcome.call.toolName,
        doomLoop.fingerprint(outcome.call.toolName, outcome.doomArgs)
      );
      toolResultBlocks.push(finalBlock.block);
      if (finalBlock.pauseDetail !== undefined && pauseDetail === undefined) {
        pauseDetail = finalBlock.pauseDetail;
      }
    }

    return {
      toolResultBlocks,
      ...(pauseDetail !== undefined ? { pauseDetail } : {}),
      aborted: false
    };
  }

  // Strict serial plan-guard, approval, and execution in model-declared order
  for (const call of parsedToolCalls) {
    if (signal?.aborted) {
      return { toolResultBlocks, aborted: true };
    }

    let outcome: ToolCallExecutionOutcome;

    if (call.schemaError !== undefined) {
      outcome = {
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
    } else {
      const tool = toolMap.get(call.toolName);
      if (!tool) {
        const available = sortedToolDefinitions.map((d) => d.name).join(', ');
        outcome = {
          call,
          toolResult: {
            type: 'tool_result',
            callId: call.callId,
            toolName: call.toolName,
            content: `TOOL_NOT_FOUND_ERROR: Tool "${call.toolName}" is not registered. Available tools: [${available}].`,
            isError: true
          },
          durationMs: 0,
          doomArgs: call.args
        };
      } else {
        const planGuard = evaluatePlanModeGuard({
          executionMode,
          tool,
          callArgs: call.args,
          workspaceRoot: baseToolCtx.workspaceRoot
        });

        if (!planGuard.allowed) {
          outcome = {
            call,
            toolResult: {
              type: 'tool_result',
              callId: call.callId,
              toolName: call.toolName,
              content:
                planGuard.reason ??
                `[PLAN_MODE_READ_ONLY] Tool "${call.toolName}" is blocked in Plan mode.`,
              isError: true
            },
            durationMs: 0,
            doomArgs: call.args
          };
        } else {
          const perm = resolveToolCallPermission({
            tool,
            callArgs: call.args,
            policy: permissionPolicy,
            sessionAllowRules,
            workspaceRoot: baseToolCtx.workspaceRoot
          });

          if (perm.decision === 'deny') {
            outcome = {
              call,
              toolResult: {
                type: 'tool_result',
                callId: call.callId,
                toolName: call.toolName,
                content: `PERMISSION_DENIED: Tool "${call.toolName}" is denied by policy (${perm.reason}).`,
                isError: true
              },
              durationMs: 0,
              doomArgs: call.args
            };
          } else {
            const gate = yield* runToolApprovalGate({
              projectId,
              agentId,
              runId,
              call,
              perm,
              workspaceRoot: baseToolCtx.workspaceRoot,
              sessionAllowRules,
              onSessionAllowRulesChanged,
              approvalHandler,
              signal,
              emit
            });
            if (gate.aborted) {
              return { toolResultBlocks, aborted: true };
            }

            if (!gate.approved) {
              const feedbackNote =
                gate.denialFeedback !== undefined && gate.denialFeedback.trim().length > 0
                  ? gate.denialFeedback.trim()
                  : 'No feedback provided.';
              outcome = {
                call,
                toolResult: {
                  type: 'tool_result',
                  callId: call.callId,
                  toolName: call.toolName,
                  content: `USER_APPROVAL_DENIED: Execution of tool "${call.toolName}" was rejected by user. Feedback: ${feedbackNote}`,
                  isError: true
                },
                durationMs: Math.max(0, Date.now() - gate.approvalStartMs),
                doomArgs: call.args
              };
            } else {
              yield await emit({
                type: 'tool.started',
                callId: call.callId,
                toolName: call.toolName,
                args: { ...call.args }
              });

              const serialInlineQueue = new InlineEventQueue<AgentEventPayload>();
              const outcomePromise = executeSingleToolCall({
                call,
                toolMap,
                verificationHooks,
                toolCtx: createCallToolContext({
                  baseToolCtx,
                  projectId,
                  agentId,
                  runId,
                  callId: call.callId,
                  inlineQueue: serialInlineQueue,
                  userChoiceHandler,
                  signal
                })
              }).finally(() => {
                serialInlineQueue.close();
              });

              for await (const inlinePayload of serialInlineQueue.drain()) {
                yield await emit(inlinePayload);
              }

              outcome = await outcomePromise;

              if (signal?.aborted) {
                toolResultBlocks.push(outcome.toolResult);
                return { toolResultBlocks, aborted: true };
              }
            }
          }
        }
      }
    }

    yield await emit(buildToolFinishedPayload(outcome, previewChars, diffPreviewChars));

    const doomAction = doomLoop.observe(
      outcome.call.toolName,
      outcome.doomArgs,
      outcome.toolResult.isError
    );
    const finalBlock = applyDoomLoopAction(
      doomAction,
      outcome.toolResult,
      outcome.call.toolName,
      doomLoop.fingerprint(outcome.call.toolName, outcome.doomArgs)
    );
    toolResultBlocks.push(finalBlock.block);

    if (finalBlock.pauseDetail !== undefined) {
      pauseDetail = finalBlock.pauseDetail;
      break;
    }
  }

  return {
    toolResultBlocks,
    ...(pauseDetail !== undefined ? { pauseDetail } : {}),
    aborted: false
  };
}
