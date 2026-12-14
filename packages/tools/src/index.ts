import type { SandboxedTool } from '@consumagent/protocol';
import { createEditFileTool } from './edit-file.js';
import { createReadFileTool } from './read-file.js';
import { createRunShellTool } from './run-shell.js';
import { createSearchFilesTool } from './search-files.js';
import { createWriteFileTool } from './write-file.js';

export type {
  FileLeaseAcquireParams,
  FileLeaseCoordinator,
  FileLeaseHandle,
  PostToolVerificationHook,
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult,
  VerificationHookResult
} from '@consumagent/protocol';

export {
  assertPathInSandbox,
  SandboxViolationError,
  type SandboxAccessMode,
  type SandboxViolationCode
} from './sandbox.js';

export { createReadFileTool } from './read-file.js';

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

export function createCoreToolSet(): SandboxedTool[] {
  return [
    createReadFileTool(),
    createEditFileTool(),
    createWriteFileTool(),
    createSearchFilesTool(),
    createRunShellTool()
  ];
}
