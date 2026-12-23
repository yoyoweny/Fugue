import {
  clampSwarmMaxWorkers,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES,
  DEFAULT_SWARM_MAX_WORKERS,
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  type AgentInstanceSummary,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import { RIGHT_PANEL_DEFAULT_WIDTH, clampRightPanelWidth } from '../workbench-tabs-state';
import type { TurnVersionGroup, TurnVersionSnapshot } from '../workbench-types';

export type ThemePreference = 'system' | 'dark' | 'light';
export type LocalePreference = 'system' | 'zh-CN' | 'en';
export type SendShortcutPreference = 'enter' | 'mod-enter';

export const STORAGE_KEYS = {
  theme: 'fugue.pref.theme',
  locale: 'fugue.pref.locale',
  sendShortcut: 'fugue.pref.sendShortcut',
  reasoningEffortByAgent: 'fugue.pref.reasoningEffortByAgent',
  autoDownloadUpdates: 'fugue.pref.autoDownloadUpdates',
  rightPanelWidth: 'fugue.pref.rightPanelWidth',
  pinnedAgentIds: 'fugue.pref.pinnedAgentIds',
  anonymousDiagnosticsEnabled: 'fugue.pref.anonymousDiagnosticsEnabled',
  turnVersionsByKey: 'fugue.turnVersionsByKey'
} as const;

export const VALID_THEMES: ReadonlySet<string> = new Set<ThemePreference>(['system', 'dark', 'light']);
export const VALID_LOCALES: ReadonlySet<string> = new Set<LocalePreference>(['system', 'zh-CN', 'en']);
export const VALID_SHORTCUTS: ReadonlySet<string> = new Set<SendShortcutPreference>([
  'enter',
  'mod-enter'
]);

export function clonePermissionPolicy(
  policy?: ExecutionPermissionPolicy
): ExecutionPermissionPolicy {
  const source = policy ?? DEFAULT_EXECUTION_PERMISSION_POLICY;
  return {
    mode: normalizeExecutionPermissionMode(source.mode) ?? DEFAULT_EXECUTION_PERMISSION_POLICY.mode,
    workspaceWritePolicy: source.workspaceWritePolicy === 'ask' ? 'ask' : 'auto',
    allowSafeReadOnlyShell: Boolean(source.allowSafeReadOnlyShell),
    allowedCommandPrefixes: [...(source.allowedCommandPrefixes ?? [])],
    deniedCommandPatterns: [...(source.deniedCommandPatterns ?? [])]
  };
}

export function cloneGeneralPreferences(
  prefs?: Partial<GeneralUserPreferences>
): GeneralUserPreferences {
  return {
    customInstructions:
      typeof prefs?.customInstructions === 'string'
        ? prefs.customInstructions
        : DEFAULT_GENERAL_USER_PREFERENCES.customInstructions,
    defaultExpandThinking:
      typeof prefs?.defaultExpandThinking === 'boolean'
        ? prefs.defaultExpandThinking
        : DEFAULT_GENERAL_USER_PREFERENCES.defaultExpandThinking,
    desktopNotifications:
      typeof prefs?.desktopNotifications === 'boolean'
        ? prefs.desktopNotifications
        : DEFAULT_GENERAL_USER_PREFERENCES.desktopNotifications,
    ...(prefs?.swarmMaxWorkers !== undefined
      ? {
          swarmMaxWorkers: clampSwarmMaxWorkers(
            prefs.swarmMaxWorkers,
            DEFAULT_SWARM_MAX_WORKERS
          )
        }
      : {}),
    ...(prefs?.updateChannel === 'stable' || prefs?.updateChannel === 'beta'
      ? { updateChannel: prefs.updateChannel }
      : {}),
    ...(typeof prefs?.anonymousDiagnosticsEnabled === 'boolean'
      ? { anonymousDiagnosticsEnabled: prefs.anonymousDiagnosticsEnabled }
      : {}),
    ...(typeof prefs?.shareCrossEngineMemory === 'boolean'
      ? { shareCrossEngineMemory: prefs.shareCrossEngineMemory }
      : {}),
    ...(typeof prefs?.autoProbeLocalAcpOnBoot === 'boolean'
      ? { autoProbeLocalAcpOnBoot: prefs.autoProbeLocalAcpOnBoot }
      : {})
  };
}

export function sanitizeStringList(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of list) {
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export function mergeReasoningEffortsFromAgents(
  current: Readonly<Record<string, ReasoningEffortLevel>>,
  agents: readonly AgentInstanceSummary[]
): Record<string, ReasoningEffortLevel> {
  let changed = false;
  const next: Record<string, ReasoningEffortLevel> = { ...current };
  for (const agent of agents) {
    const normalized = normalizeReasoningEffort(agent.reasoningEffort);
    if (normalized !== undefined && ownRecordGet(next, agent.agentId) !== normalized) {
      setOwnRecordValue(next, agent.agentId, normalized);
      changed = true;
    }
  }
  return changed ? next : (current as Record<string, ReasoningEffortLevel>);
}

export function omitRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.hasOwn(record, key)) {
    return record;
  }
  const next = { ...record };
  delete next[key];
  return next;
}

export function getSafeStorage(): Storage | undefined {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    if (
      storage &&
      typeof storage.getItem === 'function' &&
      typeof storage.setItem === 'function'
    ) {
      return storage;
    }
  } catch {
    // Ignore restricted/unavailable localStorage in Node or hardened WebViews.
  }
  return undefined;
}

export function readStoredPreference<T extends string>(
  key: string,
  validValues: ReadonlySet<string>,
  fallback: T
): T {
  const storage = getSafeStorage();
  if (!storage) {
    return fallback;
  }
  try {
    const raw = storage.getItem(key);
    if (raw && validValues.has(raw)) {
      return raw as T;
    }
  } catch {
    // Ignore read failure.
  }
  return fallback;
}

export function writeStoredValue(key: string, value: string): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(key, value);
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

export function readStoredBooleanPreference(key: string, fallback: boolean): boolean {
  const storage = getSafeStorage();
  if (!storage) {
    return fallback;
  }
  try {
    const raw = storage.getItem(key);
    if (raw === 'true') {
      return true;
    }
    if (raw === 'false') {
      return false;
    }
  } catch {
    // Ignore read failure.
  }
  return fallback;
}

export function readStoredRightPanelWidth(): number {
  const storage = getSafeStorage();
  if (!storage) {
    return RIGHT_PANEL_DEFAULT_WIDTH;
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.rightPanelWidth);
    if (!raw) {
      return RIGHT_PANEL_DEFAULT_WIDTH;
    }
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) {
      return clampRightPanelWidth(parsed);
    }
  } catch {
    // Ignore read failure.
  }
  return RIGHT_PANEL_DEFAULT_WIDTH;
}

export function readStoredReasoningMap(): Record<string, ReasoningEffortLevel> {
  const storage = getSafeStorage();
  if (!storage) {
    return {};
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.reasoningEffortByAgent);
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, ReasoningEffortLevel> = {};
    for (const [agentId, level] of Object.entries(parsed as Record<string, unknown>)) {
      if (isUnsafeRecordKey(agentId)) continue;
      const normalized = normalizeReasoningEffort(level);
      if (normalized) {
        result[agentId] = normalized;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function readStoredPinnedAgentIds(): string[] {
  const storage = getSafeStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.pinnedAgentIds);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string') {
        const clean = item.trim();
        if (clean.length > 0 && !seen.has(clean)) {
          seen.add(clean);
          result.push(clean);
        }
      }
    }
    return result;
  } catch {
    return [];
  }
}

const MAX_STORED_TURN_VERSION_GROUPS = 30;
const MAX_STORED_VERSION_TEXT_CHARS = 24_000;

export function readStoredTurnVersions(): Record<string, TurnVersionGroup> {
  const storage = getSafeStorage();
  if (!storage) {
    return {};
  }
  try {
    const raw = storage.getItem(STORAGE_KEYS.turnVersionsByKey);
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, TurnVersionGroup> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (isUnsafeRecordKey(key) || typeof val !== 'object' || val === null) continue;
      const rec = val as { versions?: unknown; activeIndex?: unknown };
      if (!Array.isArray(rec.versions) || rec.versions.length === 0) continue;
      const versions: TurnVersionSnapshot[] = [];
      for (const item of rec.versions) {
        if (typeof item !== 'object' || item === null) continue;
        const snap = item as Partial<TurnVersionSnapshot>;
        if (typeof snap.id !== 'string' || typeof snap.text !== 'string') continue;
        versions.push({
          id: snap.id,
          text: snap.text,
          ...(typeof snap.thinking === 'string' ? { thinking: snap.thinking } : {}),
          ...(Array.isArray(snap.toolSteps) ? { toolSteps: snap.toolSteps } : {}),
          ...(typeof snap.modelId === 'string' ? { modelId: snap.modelId } : {}),
          ...(snap.originEngineType !== undefined ? { originEngineType: snap.originEngineType } : {}),
          createdAt: typeof snap.createdAt === 'number' ? snap.createdAt : 0
        });
      }
      if (versions.length === 0) continue;
      const rawIdx =
        typeof rec.activeIndex === 'number' && Number.isFinite(rec.activeIndex)
          ? Math.trunc(rec.activeIndex)
          : versions.length;
      out[key] = {
        versions,
        activeIndex: Math.max(0, Math.min(versions.length, rawIdx))
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function writeStoredTurnVersions(groups: Readonly<Record<string, TurnVersionGroup>>): void {
  const entries = Object.entries(groups).filter(
    ([key, group]) => !isUnsafeRecordKey(key) && group.versions.length > 0
  );
  const trimmedEntries = entries.slice(-MAX_STORED_TURN_VERSION_GROUPS);
  const compact: Record<string, TurnVersionGroup> = {};
  for (const [key, group] of trimmedEntries) {
    compact[key] = {
      activeIndex: group.activeIndex,
      versions: group.versions.slice(-6).map((snap) => ({
        id: snap.id,
        text: snap.text.slice(0, MAX_STORED_VERSION_TEXT_CHARS),
        ...(snap.thinking !== undefined ? { thinking: snap.thinking.slice(0, 8_000) } : {}),
        ...(snap.toolSteps && snap.toolSteps.length > 0
          ? { toolSteps: snap.toolSteps.slice(0, 12) }
          : {}),
        ...(snap.modelId !== undefined ? { modelId: snap.modelId } : {}),
        ...(snap.originEngineType !== undefined ? { originEngineType: snap.originEngineType } : {}),
        createdAt: snap.createdAt
      }))
    };
  }
  writeStoredValue(STORAGE_KEYS.turnVersionsByKey, JSON.stringify(compact));
}

export function sortAgentsWithPinnedFirst(
  agents: readonly AgentInstanceSummary[],
  pinnedAgentIds: readonly string[]
): AgentInstanceSummary[] {
  if (pinnedAgentIds.length === 0) {
    return [...agents];
  }
  const pinOrder = new Map<string, number>();
  pinnedAgentIds.forEach((id, idx) => {
    pinOrder.set(id, idx);
  });
  const pinned: AgentInstanceSummary[] = [];
  const unpinned: AgentInstanceSummary[] = [];
  for (const agent of agents) {
    if (pinOrder.has(agent.agentId)) {
      pinned.push(agent);
    } else {
      unpinned.push(agent);
    }
  }
  pinned.sort((a, b) => (pinOrder.get(a.agentId) ?? 0) - (pinOrder.get(b.agentId) ?? 0));
  return [...pinned, ...unpinned];
}

export function ownRecordGet<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string
): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

export function isUnsafeRecordKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

export function setOwnRecordValue<T>(
  record: Record<string, T>,
  key: string,
  value: T
): void {
  if (key === '__proto__') {
    Object.defineProperty(record, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    });
  } else {
    record[key] = value;
  }
}

export function withOwnRecordValue<T>(
  record: Readonly<Record<string, T>>,
  key: string,
  value: NoInfer<T>
): Record<string, T> {
  const next = { ...record };
  setOwnRecordValue(next, key, value);
  return next;
}
