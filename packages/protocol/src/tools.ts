export type ExecutionPermissionMode = 'auto' | 'ask' | 'full_auto';

export type WorkspaceWritePolicy = 'auto' | 'ask';

export interface ExecutionPermissionPolicy {
  mode: ExecutionPermissionMode;
  workspaceWritePolicy: WorkspaceWritePolicy;
  allowSafeReadOnlyShell: boolean;
  allowedCommandPrefixes: string[];
  deniedCommandPatterns: string[];
}

export const ALL_EXECUTION_PERMISSION_MODES: readonly ExecutionPermissionMode[] = [
  'auto',
  'ask',
  'full_auto'
];

export const DEFAULT_EXECUTION_PERMISSION_POLICY: ExecutionPermissionPolicy = {
  mode: 'auto',
  workspaceWritePolicy: 'auto',
  allowSafeReadOnlyShell: true,
  allowedCommandPrefixes: [],
  deniedCommandPatterns: [
    'rm -rf /',
    'rm -rf ~',
    'mkfs',
    'dd if=',
    ':(){:|:&};:',
    'sudo '
  ]
};

export function normalizeExecutionPermissionMode(
  value: unknown
): ExecutionPermissionMode | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'auto' || trimmed === 'ask' || trimmed === 'full_auto') {
    return trimmed;
  }
  return undefined;
}
