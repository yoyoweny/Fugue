export {
  DEFAULT_DIFF_PREVIEW_CHARS,
  DEFAULT_OUTPUT_PREVIEW_CHARS,
  InlineEventQueue,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest,
  type ParsedToolCall,
  type PendingToolCallAccumulator,
  type ScheduleToolCallsParams,
  type ScheduleToolCallsResult,
  type ToolCallExecutionOutcome,
  type UserChoiceHandler
} from './tool-scheduler/types.js';

export {
  appendDoomLoopReminder,
  applyDoomLoopAction,
  buildToolDiffMetadata,
  buildToolFinishedPayload,
  formatRuntimeErrorMessage,
  parseAccumulatedToolCall,
  redactKeyFragments,
  sortToolDefinitionsDeterministically
} from './tool-scheduler/parser.js';

export {
  DIRECTORY_SCOPE_RULE_PREFIX,
  evaluatePlanModeGuard,
  normalizeDirectoryScopeRule,
  PLAN_MODE_ALLOWED_TOOLS,
  resolveToolCallPermission,
  type PlanModeGuardResult
} from './tool-scheduler/plan-guard.js';

export {
  canExecuteToolBatchInParallel,
  createCallToolContext,
  executeSingleToolCall,
  runPostToolVerificationHooks
} from './tool-scheduler/executor.js';

export { scheduleToolCalls } from './tool-scheduler/scheduler.js';
