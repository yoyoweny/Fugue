import {
  clampSwarmMaxWorkers,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES,
  normalizeExecutionPermissionMode,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type PermissionsUpdatePolicyRpcParams,
  type PreferencesUpdateRpcParams,
  type WorkspaceWritePolicy
} from '@fugue/protocol';
import { MAX_CUSTOM_INSTRUCTIONS_CHARS } from './types.js';

export function clonePermissionPolicy(policy: ExecutionPermissionPolicy): ExecutionPermissionPolicy {
  return {
    mode: policy.mode,
    workspaceWritePolicy: policy.workspaceWritePolicy,
    allowSafeReadOnlyShell: policy.allowSafeReadOnlyShell,
    allowedCommandPrefixes: [...policy.allowedCommandPrefixes],
    deniedCommandPatterns: [...policy.deniedCommandPatterns]
  };
}

export function sanitizeAllowedCommandPrefixes(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const cleaned = item.replace(/[\r\n]+/g, ' ').trim();
    if (cleaned.length === 0 || seen.has(cleaned)) {
      continue;
    }
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function sanitizeDeniedCommandPatterns(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const noNewlines = item.replace(/[\r\n]+/g, ' ');
    const trimmed = noNewlines.trim();
    if (trimmed.length === 0) {
      continue;
    }
    // Preserve a meaningful trailing space (e.g. 'sudo ') so token-prefix denylist entries match cleanly.
    const normalized =
      noNewlines.endsWith(' ') && !noNewlines.startsWith(' ') ? `${trimmed} ` : trimmed;
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function normalizePermissionPolicy(raw: unknown): ExecutionPermissionPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return clonePermissionPolicy(DEFAULT_EXECUTION_PERMISSION_POLICY);
  }
  const obj = raw as Record<string, unknown>;
  const mode =
    normalizeExecutionPermissionMode(obj.mode) ?? DEFAULT_EXECUTION_PERMISSION_POLICY.mode;
  const workspaceWritePolicy: WorkspaceWritePolicy =
    obj.workspaceWritePolicy === 'auto' || obj.workspaceWritePolicy === 'ask'
      ? obj.workspaceWritePolicy
      : DEFAULT_EXECUTION_PERMISSION_POLICY.workspaceWritePolicy;
  const allowSafeReadOnlyShell =
    typeof obj.allowSafeReadOnlyShell === 'boolean'
      ? obj.allowSafeReadOnlyShell
      : DEFAULT_EXECUTION_PERMISSION_POLICY.allowSafeReadOnlyShell;
  const allowedCommandPrefixes = Array.isArray(obj.allowedCommandPrefixes)
    ? sanitizeAllowedCommandPrefixes(obj.allowedCommandPrefixes)
    : [...DEFAULT_EXECUTION_PERMISSION_POLICY.allowedCommandPrefixes];
  const deniedCommandPatterns = Array.isArray(obj.deniedCommandPatterns)
    ? sanitizeDeniedCommandPatterns(obj.deniedCommandPatterns)
    : [...DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns];

  return {
    mode,
    workspaceWritePolicy,
    allowSafeReadOnlyShell,
    allowedCommandPrefixes,
    deniedCommandPatterns
  };
}

export function cloneGeneralPreferences(prefs: GeneralUserPreferences): GeneralUserPreferences {
  return {
    customInstructions: prefs.customInstructions,
    defaultExpandThinking: prefs.defaultExpandThinking,
    desktopNotifications: prefs.desktopNotifications,
    ...(prefs.swarmMaxWorkers !== undefined
      ? { swarmMaxWorkers: clampSwarmMaxWorkers(prefs.swarmMaxWorkers) }
      : {}),
    ...(prefs.updateChannel === 'stable' || prefs.updateChannel === 'beta'
      ? { updateChannel: prefs.updateChannel }
      : {}),
    ...(typeof prefs.anonymousDiagnosticsEnabled === 'boolean'
      ? { anonymousDiagnosticsEnabled: prefs.anonymousDiagnosticsEnabled }
      : {}),
    ...(typeof prefs.autoProbeLocalAcpOnBoot === 'boolean'
      ? { autoProbeLocalAcpOnBoot: prefs.autoProbeLocalAcpOnBoot }
      : {}),
    ...(typeof prefs.shareCrossEngineMemory === 'boolean'
      ? { shareCrossEngineMemory: prefs.shareCrossEngineMemory }
      : {}),
    ...(typeof prefs.allowPeerAgentCollaboration === 'boolean'
      ? { allowPeerAgentCollaboration: prefs.allowPeerAgentCollaboration }
      : {}),
    ...(prefs.acpRegistryMirror === 'official' || prefs.acpRegistryMirror === 'npmmirror'
      ? { acpRegistryMirror: prefs.acpRegistryMirror }
      : {})
  };
}

export function sanitizeCustomInstructions(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (normalized.trim().length === 0) {
    return '';
  }
  return normalized.slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS);
}

export function normalizeGeneralPreferences(raw: unknown): GeneralUserPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return cloneGeneralPreferences(DEFAULT_GENERAL_USER_PREFERENCES);
  }
  const obj = raw as Record<string, unknown>;
  const customInstructions =
    typeof obj.customInstructions === 'string'
      ? sanitizeCustomInstructions(obj.customInstructions)
      : DEFAULT_GENERAL_USER_PREFERENCES.customInstructions;
  const defaultExpandThinking =
    typeof obj.defaultExpandThinking === 'boolean'
      ? obj.defaultExpandThinking
      : DEFAULT_GENERAL_USER_PREFERENCES.defaultExpandThinking;
  const desktopNotifications =
    typeof obj.desktopNotifications === 'boolean'
      ? obj.desktopNotifications
      : DEFAULT_GENERAL_USER_PREFERENCES.desktopNotifications;
  const swarmMaxWorkers =
    typeof obj.swarmMaxWorkers === 'number' && Number.isFinite(obj.swarmMaxWorkers)
      ? clampSwarmMaxWorkers(obj.swarmMaxWorkers)
      : undefined;
  const updateChannel =
    obj.updateChannel === 'stable' || obj.updateChannel === 'beta'
      ? obj.updateChannel
      : undefined;
  const anonymousDiagnosticsEnabled =
    typeof obj.anonymousDiagnosticsEnabled === 'boolean'
      ? obj.anonymousDiagnosticsEnabled
      : undefined;
  const autoProbeLocalAcpOnBoot =
    typeof obj.autoProbeLocalAcpOnBoot === 'boolean'
      ? obj.autoProbeLocalAcpOnBoot
      : undefined;
  const shareCrossEngineMemory =
    typeof obj.shareCrossEngineMemory === 'boolean'
      ? obj.shareCrossEngineMemory
      : undefined;
  const allowPeerAgentCollaboration =
    typeof obj.allowPeerAgentCollaboration === 'boolean'
      ? obj.allowPeerAgentCollaboration
      : undefined;
  const acpRegistryMirror =
    obj.acpRegistryMirror === 'official' || obj.acpRegistryMirror === 'npmmirror'
      ? obj.acpRegistryMirror
      : undefined;
  return {
    customInstructions,
    defaultExpandThinking,
    desktopNotifications,
    ...(swarmMaxWorkers !== undefined ? { swarmMaxWorkers } : {}),
    ...(updateChannel !== undefined ? { updateChannel } : {}),
    ...(anonymousDiagnosticsEnabled !== undefined ? { anonymousDiagnosticsEnabled } : {}),
    ...(autoProbeLocalAcpOnBoot !== undefined ? { autoProbeLocalAcpOnBoot } : {}),
    ...(shareCrossEngineMemory !== undefined ? { shareCrossEngineMemory } : {}),
    ...(allowPeerAgentCollaboration !== undefined ? { allowPeerAgentCollaboration } : {}),
    ...(acpRegistryMirror !== undefined ? { acpRegistryMirror } : {})
  };
}

export function applyPermissionPolicyPatch(
  current: ExecutionPermissionPolicy,
  patch: PermissionsUpdatePolicyRpcParams
): ExecutionPermissionPolicy {
  const nextMode =
    patch.mode !== undefined
      ? (normalizeExecutionPermissionMode(patch.mode) ?? current.mode)
      : current.mode;
  const nextWorkspaceWrite: WorkspaceWritePolicy =
    patch.workspaceWritePolicy === 'auto' || patch.workspaceWritePolicy === 'ask'
      ? patch.workspaceWritePolicy
      : current.workspaceWritePolicy;
  const nextSafeReadOnly =
    typeof patch.allowSafeReadOnlyShell === 'boolean'
      ? patch.allowSafeReadOnlyShell
      : current.allowSafeReadOnlyShell;
  const nextAllowedPrefixes = Array.isArray(patch.allowedCommandPrefixes)
    ? sanitizeAllowedCommandPrefixes(patch.allowedCommandPrefixes)
    : [...current.allowedCommandPrefixes];
  const nextDeniedPatterns = Array.isArray(patch.deniedCommandPatterns)
    ? sanitizeDeniedCommandPatterns(patch.deniedCommandPatterns)
    : [...current.deniedCommandPatterns];

  return {
    mode: nextMode,
    workspaceWritePolicy: nextWorkspaceWrite,
    allowSafeReadOnlyShell: nextSafeReadOnly,
    allowedCommandPrefixes: nextAllowedPrefixes,
    deniedCommandPatterns: nextDeniedPatterns
  };
}

export function applyGeneralPreferencesPatch(
  current: GeneralUserPreferences,
  patch: PreferencesUpdateRpcParams
): GeneralUserPreferences {
  const nextSwarmMaxWorkers =
    typeof patch.swarmMaxWorkers === 'number' && Number.isFinite(patch.swarmMaxWorkers)
      ? clampSwarmMaxWorkers(patch.swarmMaxWorkers)
      : current.swarmMaxWorkers;
  const nextUpdateChannel =
    patch.updateChannel === 'stable' || patch.updateChannel === 'beta'
      ? patch.updateChannel
      : current.updateChannel;
  const nextAnonymousDiagnosticsEnabled =
    typeof patch.anonymousDiagnosticsEnabled === 'boolean'
      ? patch.anonymousDiagnosticsEnabled
      : current.anonymousDiagnosticsEnabled;
  const nextAutoProbeLocalAcpOnBoot =
    typeof patch.autoProbeLocalAcpOnBoot === 'boolean'
      ? patch.autoProbeLocalAcpOnBoot
      : current.autoProbeLocalAcpOnBoot;
  const nextShareCrossEngineMemory =
    typeof patch.shareCrossEngineMemory === 'boolean'
      ? patch.shareCrossEngineMemory
      : current.shareCrossEngineMemory;
  const nextAllowPeerAgentCollaboration =
    typeof patch.allowPeerAgentCollaboration === 'boolean'
      ? patch.allowPeerAgentCollaboration
      : current.allowPeerAgentCollaboration;
  const nextAcpRegistryMirror =
    patch.acpRegistryMirror === 'official' || patch.acpRegistryMirror === 'npmmirror'
      ? patch.acpRegistryMirror
      : current.acpRegistryMirror;
  return {
    customInstructions:
      typeof patch.customInstructions === 'string'
        ? sanitizeCustomInstructions(patch.customInstructions)
        : current.customInstructions,
    defaultExpandThinking:
      typeof patch.defaultExpandThinking === 'boolean'
        ? patch.defaultExpandThinking
        : current.defaultExpandThinking,
    desktopNotifications:
      typeof patch.desktopNotifications === 'boolean'
        ? patch.desktopNotifications
        : current.desktopNotifications,
    ...(nextSwarmMaxWorkers !== undefined ? { swarmMaxWorkers: nextSwarmMaxWorkers } : {}),
    ...(nextUpdateChannel !== undefined ? { updateChannel: nextUpdateChannel } : {}),
    ...(nextAnonymousDiagnosticsEnabled !== undefined
      ? { anonymousDiagnosticsEnabled: nextAnonymousDiagnosticsEnabled }
      : {}),
    ...(nextAutoProbeLocalAcpOnBoot !== undefined
      ? { autoProbeLocalAcpOnBoot: nextAutoProbeLocalAcpOnBoot }
      : {}),
    ...(nextShareCrossEngineMemory !== undefined
      ? { shareCrossEngineMemory: nextShareCrossEngineMemory }
      : {}),
    ...(nextAllowPeerAgentCollaboration !== undefined
      ? { allowPeerAgentCollaboration: nextAllowPeerAgentCollaboration }
      : {}),
    ...(nextAcpRegistryMirror !== undefined ? { acpRegistryMirror: nextAcpRegistryMirror } : {})
  };
}
