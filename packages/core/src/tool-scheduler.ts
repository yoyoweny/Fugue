import type {
  AgentEventPayload,
  EventEnvelope,
  ExecutionPermissionPolicy,
  PostToolVerificationHook,
  SandboxedTool,
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionResult,
  ToolResultContentBlock,
  UiOpenUrlAction,
  UserChoiceAnswer,
  UserChoiceRequest
} from '@fugue/protocol';
import {
  buildToolPermissionRuleKeys,
  evaluateToolPermission,
  type ToolPermissionEvaluation
} from '@fugue/tools';
import type { DoomLoopAction, DoomLoopDetector } from './doom-loop.js';

export const DEFAULT_OUTPUT_PREVIEW_CHARS = 400;
export const DEFAULT_DIFF_PREVIEW_CHARS = 1_500;

export interface ApprovalRequest {
  projectId: string;
  agentId: string;
  runId: string;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface ApprovalDecision {
  approved: boolean;
  feedback?: string;
  /** When true, remembers the approved permission rule for the rest of this session. */
  rememberForSession?: boolean;
}

export type ApprovalHandler = (req: ApprovalRequest) => Promise<ApprovalDecision>;

export type UserChoiceHandler = (req: UserChoiceRequest) => Promise<UserChoiceAnswer>;

export interface PendingToolCallAccumulator {
  index: number;
  callId: string;
  toolName: string;
  rawArgsChunks: string[];
  ended: boolean;
}

export interface ParsedToolCall {
  index: number;
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  rawArgumentsJson: string;
  schemaError?: string;
}

export interface ToolCallExecutionOutcome {
  call: ParsedToolCall;
  toolResult: ToolResultContentBlock;
  durationMs: number;
  doomArgs: Record<string, unknown>;
}

export class InlineEventQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<() => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) {
      return;
    }
    this.items.push(item);
    const waiter = this.waiters.shift();
    waiter?.();
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()?.();
    }
  }

  async *drain(): AsyncGenerator<T> {
    while (true) {
      while (this.items.length > 0) {
        const next = this.items.shift()!;
        yield next;
      }
      if (this.closed) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
  }
}

export function redactKeyFragments(text: string): string {
  return text
    .replace(/\b(?:sk-[A-Za-z0-9*_.-]{8,}|AIza[A-Za-z0-9*_.-]{12,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9*_.-]{8,}/gi, '$1[REDACTED_KEY]');
}

export function formatRuntimeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactKeyFragments(raw);
}

function truncatePreview(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const safeLimit = Math.max(16, maxChars);
  return `${text.slice(0, safeLimit - 3)}...`;
}

function pickStringArg(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

function splitDiffLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function truncateDiffPreview(diff: string, maxChars: number): string {
  if (diff.length <= maxChars) {
    return diff;
  }
  const suffix = '\n... [diff truncated]';
  const budget = Math.max(32, maxChars - suffix.length);
  return `${diff.slice(0, budget)}${suffix}`;
}

export function sortToolDefinitionsDeterministically(tools: readonly SandboxedTool[]): ToolDefinition[] {
  return tools
    .map((tool) => tool.definition)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Generates bounded unified diff metadata (`filePath` and `diffPreview`) for successful
 * `edit_file` and `write_file` invocations to feed Layer 1 Diff Review panels directly.
 */
export function buildToolDiffMetadata(
  toolName: string,
  args: Record<string, unknown>,
  maxChars: number = DEFAULT_DIFF_PREVIEW_CHARS
): { filePath?: string; diffPreview?: string } {
  if (toolName !== 'edit_file' && toolName !== 'write_file') {
    return {};
  }

  const rawPath = pickStringArg(args, ['path', 'filePath', 'file_path']);
  if (rawPath === undefined || rawPath.trim().length === 0) {
    return {};
  }
  const filePath = rawPath.trim();

  if (toolName === 'edit_file') {
    const oldText = pickStringArg(args, ['oldString', 'old_string', 'target']);
    const newText = pickStringArg(args, ['newString', 'new_string', 'replacement']);
    if (oldText === undefined && newText === undefined) {
      return { filePath };
    }

    const oldLines = splitDiffLines(oldText ?? '');
    const newLines = splitDiffLines(newText ?? '');
    const diffLines: string[] = [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
      ...oldLines.map((line) => `-${line}`),
      ...newLines.map((line) => `+${line}`)
    ];
    return {
      filePath,
      diffPreview: truncateDiffPreview(diffLines.join('\n'), maxChars)
    };
  }

  const content = pickStringArg(args, ['content', 'text']);
  if (content === undefined) {
    return { filePath };
  }

  const newLines = splitDiffLines(content);
  const diffLines: string[] = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${newLines.length} @@`,
    ...newLines.map((line) => `+${line}`)
  ];
  return {
    filePath,
    diffPreview: truncateDiffPreview(diffLines.join('\n'), maxChars)
  };
}

export function buildToolFinishedPayload(
  outcome: ToolCallExecutionOutcome,
  previewChars: number,
  diffPreviewChars: number
): Extract<AgentEventPayload, { type: 'tool.finished' }> {
  const ok = !outcome.toolResult.isError;
  const diffMeta = ok
    ? buildToolDiffMetadata(outcome.call.toolName, outcome.call.args, diffPreviewChars)
    : {};

  return {
    type: 'tool.finished',
    callId: outcome.call.callId,
    toolName: outcome.call.toolName,
    ok,
    outputPreview: truncatePreview(outcome.toolResult.content, previewChars),
    ...(outcome.toolResult.archivedArtifactPath !== undefined
      ? { archivedArtifactPath: outcome.toolResult.archivedArtifactPath }
      : {}),
    durationMs: outcome.durationMs,
    ...(diffMeta.filePath !== undefined ? { filePath: diffMeta.filePath } : {}),
    ...(diffMeta.diffPreview !== undefined ? { diffPreview: diffMeta.diffPreview } : {})
  };
}

export function parseAccumulatedToolCall(acc: PendingToolCallAccumulator): ParsedToolCall {
  const rawArgumentsJson = acc.rawArgsChunks.join('');
  const trimmed = rawArgumentsJson.trim();

  if (trimmed.length === 0) {
    return {
      index: acc.index,
      callId: acc.callId,
      toolName: acc.toolName,
      args: {},
      rawArgumentsJson
    };
  }

  try {
    const parsed: unknown = JSON.parse(rawArgumentsJson);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const actualType = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
      return {
        index: acc.index,
        callId: acc.callId,
        toolName: acc.toolName,
        args: {},
        rawArgumentsJson,
        schemaError: `TOOL_ARG_SCHEMA_ERROR: Arguments for tool "${acc.toolName}" must be a JSON object, but got ${actualType}. Please fix the arguments and retry.`
      };
    }

    return {
      index: acc.index,
      callId: acc.callId,
      toolName: acc.toolName,
      args: parsed as Record<string, unknown>,
      rawArgumentsJson
    };
  } catch (err) {
    return {
      index: acc.index,
      callId: acc.callId,
      toolName: acc.toolName,
      args: {},
      rawArgumentsJson,
      schemaError: `TOOL_ARG_SCHEMA_ERROR: Invalid JSON arguments for tool "${acc.toolName}" (${formatRuntimeErrorMessage(err)}). Please fix the JSON syntax/escaping and re-invoke the tool.`
    };
  }
}

export function appendDoomLoopReminder(block: ToolResultContentBlock): ToolResultContentBlock {
  const reminder = [
    '',
    `[SYSTEM REMINDER - DOOM LOOP WARNING]: Tool "${block.toolName}" has failed 3 consecutive times with identical arguments.`,
    'Stop repeating the same failing call. Re-examine the error output, change your hypothesis, or inspect different context before retrying.'
  ].join('\n');

  return {
    ...block,
    content: `${block.content}${reminder}`
  };
}

export function applyDoomLoopAction(
  action: DoomLoopAction,
  block: ToolResultContentBlock,
  toolName: string,
  fingerprint: string
): { block: ToolResultContentBlock; pauseDetail?: string } {
  if (action === 'inject_reminder') {
    return { block: appendDoomLoopReminder(block) };
  }
  if (action === 'pause') {
    return {
      block,
      pauseDetail: `Doom loop detected: tool "${toolName}" repeated identical failing call (fingerprint=${fingerprint.slice(0, 12)}...). Pausing run for guidance.`
    };
  }
  return { block };
}

export function resolveToolCallPermission(params: {
  tool: SandboxedTool;
  callArgs: Record<string, unknown>;
  policy?: ExecutionPermissionPolicy;
  sessionAllowRules: ReadonlySet<string>;
  workspaceRoot?: string;
}): ToolPermissionEvaluation {
  const { tool, callArgs, policy, sessionAllowRules, workspaceRoot } = params;
  if (policy !== undefined) {
    return evaluateToolPermission({
      toolName: tool.definition.name,
      defaultPermission: tool.definition.defaultPermission,
      isReadOnly: tool.definition.readOnly,
      args: callArgs,
      policy,
      sessionAllowRules,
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
      doomArgs: call.args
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

export interface ScheduleToolCallsParams {
  projectId: string;
  agentId: string;
  runId: string;
  parsedToolCalls: readonly ParsedToolCall[];
  toolMap: ReadonlyMap<string, SandboxedTool>;
  sortedToolDefinitions: readonly ToolDefinition[];
  baseToolCtx: ToolExecutionContext;
  verificationHooks?: readonly PostToolVerificationHook[];
  permissionPolicy?: ExecutionPermissionPolicy;
  sessionAllowRules: Set<string>;
  /** Optional persistence hook invoked whenever `rememberForSession: true` adds new rules. */
  onSessionAllowRulesChanged?: (rules: readonly string[]) => void | Promise<void>;
  approvalHandler?: ApprovalHandler;
  userChoiceHandler?: UserChoiceHandler;
  doomLoop: DoomLoopDetector;
  previewChars: number;
  diffPreviewChars: number;
  signal?: AbortSignal;
  emit: <T extends AgentEventPayload>(payload: T) => Promise<EventEnvelope<T>>;
}

export interface ScheduleToolCallsResult {
  toolResultBlocks: ToolResultContentBlock[];
  pauseDetail?: string;
  aborted: boolean;
}

/**
 * Schedules a batch of parsed tool calls with read-only parallel / mutating serial
 * execution, interactive approval gates, live inline choice/UI events, and doom-loop detection.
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

  const canExecuteInParallel =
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
      if (!tool.definition.readOnly) {
        return false;
      }
      const perm = resolveToolCallPermission({
        tool,
        callArgs: call.args,
        policy: permissionPolicy,
        sessionAllowRules,
        workspaceRoot: baseToolCtx.workspaceRoot
      });
      if (perm.decision === 'deny') {
        return false;
      }
      if (perm.decision === 'ask' && approvalHandler) {
        return false;
      }
      return true;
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

  // Strict serial approval and execution in model-declared order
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
          let approved = true;
          let denialFeedback: string | undefined;
          const approvalStartMs = Date.now();

          if (perm.decision === 'ask' && approvalHandler !== undefined) {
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
              return { toolResultBlocks, aborted: true };
            }

            approved = decision.approved;
            denialFeedback = decision.feedback;
            if (approved && decision.rememberForSession) {
              const keysToRemember =
                perm.ruleKeys && perm.ruleKeys.length > 0 ? perm.ruleKeys : [perm.ruleKey];
              let added = false;
              for (const key of keysToRemember) {
                if (!sessionAllowRules.has(key)) {
                  sessionAllowRules.add(key);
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
          }

          if (!approved) {
            const feedbackNote =
              denialFeedback !== undefined && denialFeedback.trim().length > 0
                ? denialFeedback.trim()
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
              durationMs: Math.max(0, Date.now() - approvalStartMs),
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
