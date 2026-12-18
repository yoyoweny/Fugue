import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  type ExecutionPermissionPolicy
} from '@fugue/protocol';
import type { WorkbenchDataset } from './workbench-types';

export function cloneDefaultPermissionPolicy(): ExecutionPermissionPolicy {
  return {
    ...DEFAULT_EXECUTION_PERMISSION_POLICY,
    allowedCommandPrefixes: [...DEFAULT_EXECUTION_PERMISSION_POLICY.allowedCommandPrefixes],
    deniedCommandPatterns: [...DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns]
  };
}

export function createEmptyWorkbenchDataset(): WorkbenchDataset {
  return {
    projects: [],
    agents: [],
    collabGroups: [],
    collabMembers: [],
    tasks: [],
    boardMessages: [],
    messages: [],
    diffs: [],
    approvals: [],
    models: [],
    configuredModels: [],
    providerCredentials: [
      { provider: 'openai-compat', configured: false, source: 'none' },
      { provider: 'anthropic', configured: false, source: 'none' },
      { provider: 'gemini', configured: false, source: 'none' }
    ],
    bridgeStatuses: [
      {
        engineType: 'bridge:codex',
        enabled: false,
        available: false,
        model: 'gpt-6.3-astra',
        reasoningEffort: 'default',
        quotaExhausted: false,
        detail: 'Disabled by default (strict opt-in — zero unsolicited local probing).'
      },
      {
        engineType: 'bridge:opencode',
        enabled: false,
        available: false,
        model: 'gpt-4.1',
        quotaExhausted: false,
        detail: 'Disabled by default (strict opt-in — zero unsolicited local probing).'
      }
    ],
    permissionPolicy: cloneDefaultPermissionPolicy(),
    kbCollections: [],
    kbDocuments: [],
    kbExcerpts: {},
    inspectorTurns: [],
    compactions: []
  };
}
