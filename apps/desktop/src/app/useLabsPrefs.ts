import { useCallback, useState } from 'react';
import {
  readStoredBooleanPreference,
  writeStoredValue
} from '../state/helpers/preferences-storage';
import type { PendingToolApproval, WorkbenchPaneTab } from '../state/workbench-types';

export const LABS_STORAGE_KEYS = {
  developerDiagnostics: 'fugue.labs.developerDiagnostics',
  labsSwarm: 'fugue.labs.swarm'
} as const;

export interface FilterWorkbenchTabsOptions {
  developerDiagnosticsEnabled: boolean;
  labsSwarmEnabled: boolean;
  hasActiveSwarmSession: boolean;
}

/**
 * Enforces §2.2 default exposure discipline:
 * - `HarnessInspectorDrawer` (`inspector` tab) is hidden unless `developerDiagnosticsEnabled`.
 * - `SwarmCockpit` (`swarm` tab) is hidden unless `labsSwarmEnabled` or a live `/swarm` session exists.
 */
export function filterVisibleWorkbenchTabs(
  tabs: readonly WorkbenchPaneTab[],
  options: FilterWorkbenchTabsOptions
): WorkbenchPaneTab[] {
  return tabs.filter((tab) => {
    if (tab.kind === 'inspector' && !options.developerDiagnosticsEnabled) {
      return false;
    }
    if (tab.kind === 'swarm' && !options.labsSwarmEnabled && !options.hasActiveSwarmSession) {
      return false;
    }
    return true;
  });
}

/**
 * Derives active session directory-level allow grants from approved tool approvals,
 * minus any paths explicitly revoked by the user in Settings -> Permissions.
 */
export function deriveActiveDirectoryGrants(
  approvals: readonly PendingToolApproval[],
  revokedDirectories: ReadonlySet<string>
): string[] {
  const seen = new Set<string>();
  const grants: string[] = [];
  for (const approval of approvals) {
    if (approval.status !== 'approved') {
      continue;
    }
    const scope = approval.allowDirectoryScope?.trim();
    if (!scope || revokedDirectories.has(scope) || seen.has(scope)) {
      continue;
    }
    seen.add(scope);
    grants.push(scope);
  }
  return grants;
}

export function useLabsPrefs() {
  const [developerDiagnosticsEnabled, setDeveloperDiagnosticsState] = useState<boolean>(() =>
    readStoredBooleanPreference(LABS_STORAGE_KEYS.developerDiagnostics, false)
  );
  const [labsSwarmEnabled, setLabsSwarmState] = useState<boolean>(() =>
    readStoredBooleanPreference(LABS_STORAGE_KEYS.labsSwarm, false)
  );
  const [revokedDirectoryGrants, setRevokedDirectoryGrants] = useState<ReadonlySet<string>>(
    () => new Set<string>()
  );

  const setDeveloperDiagnosticsEnabled = useCallback((enabled: boolean) => {
    setDeveloperDiagnosticsState(enabled);
    writeStoredValue(LABS_STORAGE_KEYS.developerDiagnostics, String(enabled));
  }, []);

  const setLabsSwarmEnabled = useCallback((enabled: boolean) => {
    setLabsSwarmState(enabled);
    writeStoredValue(LABS_STORAGE_KEYS.labsSwarm, String(enabled));
  }, []);

  const revokeDirectoryGrant = useCallback((dirPath: string) => {
    const clean = dirPath.trim();
    if (!clean) {
      return;
    }
    setRevokedDirectoryGrants((prev) => {
      if (prev.has(clean)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(clean);
      return next;
    });
  }, []);

  return {
    developerDiagnosticsEnabled,
    setDeveloperDiagnosticsEnabled,
    labsSwarmEnabled,
    setLabsSwarmEnabled,
    revokedDirectoryGrants,
    revokeDirectoryGrant
  };
}
