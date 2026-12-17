import type { SandboxedTool } from '@fugue/protocol';
import { createEditFileTool } from './edit-file.js';
import { createFindFilesTool } from './find-files.js';
import { createListDirTool } from './list-dir.js';
import { createReadFileTool } from './read-file.js';
import { createRunShellTool } from './run-shell.js';
import { createSearchFilesTool } from './search-files.js';
import { createWriteFileTool } from './write-file.js';

export type {
  AgentPlanSnapshot,
  AgentPlanStep,
  FileLeaseAcquireParams,
  FileLeaseCoordinator,
  FileLeaseHandle,
  McpContentItem,
  McpInitializeResult,
  McpServerCapabilities,
  McpServerConfig,
  McpStdioTransportConfig,
  McpStreamableHttpTransportConfig,
  McpToolCallResult,
  McpToolDescriptor,
  McpTransportConfig,
  PlanStepStatus,
  PostToolVerificationHook,
  SandboxedTool,
  SkillScope,
  ToolExecutionContext,
  ToolExecutionResult,
  UiOpenUrlAction,
  UserChoiceAnswer,
  UserChoiceOption,
  UserChoiceRequest,
  VerificationHookResult
} from '@fugue/protocol';

export {
  assertPathInSandbox,
  SandboxViolationError,
  type SandboxAccessMode,
  type SandboxViolationCode
} from './sandbox.js';

export { createReadFileTool } from './read-file.js';

export { createListDirTool, DEFAULT_IGNORED_DIRECTORY_NAMES } from './list-dir.js';

export { createFindFilesTool } from './find-files.js';

export {
  buildToolPermissionRuleKey,
  buildToolPermissionRuleKeys,
  classifyShellCommandSafety,
  DirectoryGrantStore,
  evaluateToolPermission,
  extractCommandPrefixFromTokens,
  extractToolTargetPaths,
  findMatchingDirectoryGrant,
  hasRemoteDownloadPipedToInterpreter,
  isHighRiskShellForDirectoryGrant,
  isPathWithinDirectoryScope,
  normalizeDirectoryScope,
  parseShellSegments,
  SessionDirectoryGrants,
  stripSafeRedirectionsAndInspect,
  tokenizeSegment,
  type ClassifyShellCommandOptions,
  type DirectoryGrantOptions,
  type DirectoryGrantStoreOptions,
  type DirectoryScopeMatchOptions,
  type EvaluateToolPermissionInput,
  type ParsedShellSegments,
  type RedirectionScanResult,
  type SegmentOperator,
  type ShellCommandSafetyClassification,
  type ToolPermissionEvaluation
} from './permission-policy.js';

export {
  createEditFileTool,
  rollbackSnapshot,
  type EditMatchLevel,
  type RollbackSnapshotOptions,
  type RollbackSnapshotResult
} from './edit-file.js';

export { createWriteFileTool } from './write-file.js';

export {
  createSearchFilesTool,
  type SearchFilesToolOptions
} from './search-files.js';

export {
  createRunShellTool,
  DEFAULT_SHELL_TIMEOUT_MS,
  MAX_SHELL_OUTPUT_CHARS,
  MAX_SHELL_TIMEOUT_MS,
  truncateHeadTail,
  type RunShellToolOptions
} from './run-shell.js';

export {
  CommandVerificationHook,
  createCommandVerificationHook,
  createTypecheckVerificationHook,
  DEFAULT_MAX_DIAGNOSTIC_CHARS,
  DEFAULT_VERIFICATION_TIMEOUT_MS,
  type CommandVerificationHookConfig,
  type TypecheckVerificationHookOptions
} from './verification-hooks.js';

export {
  SnapshotManager,
  type RollbackRunEntry,
  type RollbackRunResult,
  type SnapshotManagerOptions,
  type SnapshotRecord,
  type SnapshotTargetMapping
} from './snapshot-manager.js';

export {
  createMcpTransport,
  DEFAULT_MCP_TRANSPORT_TIMEOUT_MS,
  McpJsonRpcError,
  McpTransportError,
  StdioMcpTransport,
  StreamableHttpMcpTransport,
  type CreateMcpTransportOptions,
  type FetchFn,
  type JsonRpcErrorObject,
  type JsonRpcId,
  type JsonRpcNotificationMessage,
  type JsonRpcRequestMessage,
  type JsonRpcResponseMessage,
  type McpFetchRequestInit,
  type McpRequestOptions,
  type McpTransport,
  type McpTransportErrorCode,
  type StdioMcpTransportOptions,
  type StreamableHttpMcpTransportOptions
} from './mcp/transport.js';

export {
  DEFAULT_MCP_CLIENT_INFO,
  MCP_PROTOCOL_VERSION,
  McpClient,
  type McpClientOptions
} from './mcp/client.js';

export {
  adaptMcpToolDescriptor,
  createMcpSandboxedTools,
  formatMcpContentItems,
  formatMcpToolName,
  McpToolManager,
  type CreateMcpSandboxedToolsOptions,
  type McpToolManagerOptions,
  type RegisteredMcpServer
} from './mcp/tool-adapter.js';

export {
  createAskUserChoiceTool,
  createGeneralPurposeTools,
  createOpenUrlTool,
  createWebFetchTool,
  createWebSearchTool,
  decodeHtmlEntities,
  DEFAULT_FALLBACK_SEARCH_ENDPOINT,
  DEFAULT_WEB_FETCH_MAX_CHARS,
  DEFAULT_WEB_REQUEST_TIMEOUT_MS,
  DEFAULT_WEB_SEARCH_ENDPOINT,
  DEFAULT_WEB_SEARCH_MAX_RESULTS,
  DEFAULT_WEB_USER_AGENT,
  extractTextFromHtml,
  isPrivateOrReservedIp,
  MAX_WEB_FETCH_CHARS,
  MAX_WEB_FETCH_REDIRECTS,
  MAX_WEB_FETCH_RESPONSE_BYTES,
  MAX_WEB_SEARCH_RESULTS,
  parseBingRssOrHtml,
  parseDuckDuckGoHtml,
  resolveAndValidatePublicHost,
  unwrapDuckDuckGoUrl,
  validateOpenableHttpUrl,
  validatePublicHttpUrl,
  type DnsLookupFn,
  type GeneralToolsFetchFn,
  type GeneralToolsOptions,
  type ResolvedPublicHostResult,
  type UrlValidationResult,
  type WebSearchResultItem
} from './general-tools.js';

export {
  createNonInteractiveEnv,
  sanitizeChildProcessEnv,
  type SpawnFn
} from './process-group.js';

export {
  createPlanTools,
  createUpdatePlanTool,
  MAX_PLAN_STEPS,
  VALID_PLAN_STEP_STATUSES,
  type OnPlanUpdatedFn,
  type PlanToolsOptions
} from './plan-tools.js';

export {
  containsSensitiveRuleSecret,
  createMemoryTools,
  createRecordLearnedRuleTool,
  MAX_LEARNED_RULE_CHARS,
  type OnRecordRuleFn,
  type RecordLearnedRuleInput,
  type RecordLearnedRuleResult
} from './memory-tools.js';

export {
  createBrowserActTool,
  createBrowserInspectTool,
  createBrowserOpenTool,
  createBrowserScreenshotTool,
  createBrowserTools,
  DEFAULT_BROWSER_INSPECT_MAX_CHARS,
  detectBrowserGateFromSignals,
  detectSensitiveActTarget,
  MAX_BROWSER_INSPECT_MAX_CHARS,
  MAX_INLINE_SCREENSHOT_BASE64_CHARS,
  validateBrowserUrl,
  type BrowserActAction,
  type BrowserActRequest,
  type BrowserActResult,
  type BrowserBridgeDriver,
  type BrowserConsoleEntry,
  type BrowserGateKind,
  type BrowserGateStatus,
  type BrowserInspectRequest,
  type BrowserInspectResult,
  type BrowserInteractiveElementSummary,
  type BrowserOpenRequest,
  type BrowserOpenResult,
  type BrowserScreenshotRequest,
  type BrowserScreenshotResult,
  type BrowserToolsOptions
} from './browser-tools.js';

export function createCoreToolSet(): SandboxedTool[] {
  return [
    createReadFileTool(),
    createListDirTool(),
    createFindFilesTool(),
    createEditFileTool(),
    createWriteFileTool(),
    createSearchFilesTool(),
    createRunShellTool()
  ];
}
