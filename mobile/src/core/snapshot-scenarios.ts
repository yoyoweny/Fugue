import type { PastedTextSnippet } from '../components/composer/paste-snippet-model';
import type { ReferencedPeerChip } from '../components/composer/peer-mention-model';
import { POCKET_DIRECT_NODE_ID } from './mobile-types';
import { buildQuietPowerCollabShowcase } from './snapshot-collab-fixtures';
import {
  buildRichWorkbenchFixtures,
  buildSnapshotHostSummary,
  SNAPSHOT_AGENT_ID,
  SNAPSHOT_HOST_ID,
  SNAPSHOT_PROJECT_ID
} from './snapshot-fixtures';
import type { MobileStore, MobileStoreSnapshot } from '../store';

export type SnapshotScenarioId =
  | 'empty'
  | 'active_workbench'
  | 'dialog_engine'
  | 'tier2_overlay'
  | 'portrait_collapsed'
  | 'quiet_power_collab'
  | 'command_palette';
export type SnapshotWorkbenchTabId = 'changes' | 'canvas' | 'activity';

export interface SnapshotScenarioUiResult {
  openModelSheet: boolean;
  openCommandPalette?: boolean;
  forceWorkbenchOpen: boolean;
  initialLeftSidebarOpen?: boolean;
  initialWorkbenchPref?: 'auto' | 'open' | 'closed';
  initialWorkbenchTab?: SnapshotWorkbenchTabId;
  initialPeerChips?: ReferencedPeerChip[];
  initialPastedSnippets?: PastedTextSnippet[];
  defaultExpandPeerHandoff?: boolean;
}

const VALID_SCENARIOS: ReadonlySet<SnapshotScenarioId> = new Set([
  'empty',
  'active_workbench',
  'dialog_engine',
  'tier2_overlay',
  'portrait_collapsed',
  'quiet_power_collab',
  'command_palette'
]);

// Direct literal reads required so `babel-preset-expo` statically inlines `EXPO_PUBLIC_*` into bundles.
const BUILD_TIME_SNAPSHOT_SCENARIO =
  typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO : undefined;
const BUILD_TIME_SNAPSHOT_THEME =
  typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_FUGUE_SNAPSHOT_THEME : undefined;

/**
 * Resolves the build-time snapshot scenario flag. Returns `null` when unset so production
 * and default development builds run with zero snapshot overrides.
 */
export function resolveSnapshotScenario(
  env?: Record<string, string | undefined>
): SnapshotScenarioId | null {
  const raw = (
    env !== undefined ? env.EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO : BUILD_TIME_SNAPSHOT_SCENARIO
  )?.trim();
  if (!raw) return null;
  return VALID_SCENARIOS.has(raw as SnapshotScenarioId) ? (raw as SnapshotScenarioId) : null;
}

/**
 * Resolves optional theme override strictly when a snapshot scenario is active.
 */
export function resolveSnapshotThemeOverride(
  env?: Record<string, string | undefined>
): 'light' | 'dark' | null {
  if (!resolveSnapshotScenario(env)) return null;
  const raw = (
    env !== undefined ? env.EXPO_PUBLIC_FUGUE_SNAPSHOT_THEME : BUILD_TIME_SNAPSHOT_THEME
  )
    ?.trim()
    .toLowerCase();
  if (raw === 'light' || raw === 'dark') return raw;
  return null;
}

/**
 * Seeds deterministic local state strictly in memory when `EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO`
 * is explicitly set for automated UI snapshot capture.
 */
export function applySnapshotScenarioToStore(
  store: MobileStore,
  scenario: SnapshotScenarioId,
  env?: Record<string, string | undefined>
): SnapshotScenarioUiResult {
  const now = store.nowFn();
  const themeOverride = resolveSnapshotThemeOverride(env);
  const host = buildSnapshotHostSummary(now);
  if (scenario === 'quiet_power_collab') {
    const showcase = buildQuietPowerCollabShowcase(now);
    store.updateSnapshot(
      {
        onboardingDismissed: true,
        relayState: 'connected',
        allowPeerAgentCollaboration: true,
        selectedNodeId: SNAPSHOT_HOST_ID,
        hostDevices: [host],
        accountDevices: [host],
        ...(themeOverride ? { themePreference: themeOverride } : {}),
        standaloneSessions: showcase.standaloneSessions,
        activeStandaloneSessionId: 'snap-standalone-1',
        hostWorkspaces: showcase.hostWorkspaces
      },
      false
    );
    return {
      openModelSheet: false,
      forceWorkbenchOpen: false,
      initialLeftSidebarOpen: true,
      initialWorkbenchPref: 'auto',
      initialWorkbenchTab: 'changes',
      initialPeerChips: showcase.initialPeerChips,
      initialPastedSnippets: showcase.initialPastedSnippets,
      defaultExpandPeerHandoff: true
    };
  }

  const isEmpty = scenario === 'empty';
  const fixtures = isEmpty ? null : buildRichWorkbenchFixtures(now);

  const patch: Partial<MobileStoreSnapshot> = {
    onboardingDismissed: true,
    relayState: 'connected',
    selectedNodeId: SNAPSHOT_HOST_ID,
    hostDevices: [host],
    accountDevices: [host],
    ...(themeOverride ? { themePreference: themeOverride } : {}),
    standaloneSessions: [
      {
        sessionId: 'snap-standalone-1',
        title: 'Design system review',
        modelId: 'deepseek-reasoner',
        reasoningEffort: 'medium',
        messages: [],
        artifacts: [],
        transcriptLoaded: true,
        messageCount: 0,
        createdAt: now - 3_600_000,
        updatedAt: now - 3_600_000
      }
    ],
    activeStandaloneSessionId: 'snap-standalone-1',
    hostWorkspaces: {
      [SNAPSHOT_HOST_ID]: {
        deviceId: SNAPSHOT_HOST_ID,
        projects: [
          {
            projectId: SNAPSHOT_PROJECT_ID,
            name: 'ConsumAgent',
            workspaceRoot: '~/Workspace/ConsumAgent',
            createdAt: now - 86_400_000
          }
        ],
        agentsByProject: {
          [SNAPSHOT_PROJECT_ID]: [
            {
              agentId: SNAPSHOT_AGENT_ID,
              projectId: SNAPSHOT_PROJECT_ID,
              displayName: isEmpty ? 'New session' : 'iPad Workbench Audit',
              engineType: 'acp:claude-code',
              modelId: 'claude-sonnet-4-5',
              isolationMode: 'shared_tree',
              reasoningEffort: 'medium',
              lifecycleState: 'WAITING',
              createdAt: now - 120_000
            },
            {
              agentId: 'snapshot-agent-codex',
              projectId: SNAPSHOT_PROJECT_ID,
              displayName: 'Core Sync Tests',
              engineType: 'acp:codex',
              modelId: 'gpt-5-codex',
              isolationMode: 'shared_tree',
              lifecycleState: 'WAITING',
              createdAt: now - 7_200_000
            }
          ]
        },
        selectedProjectId: SNAPSHOT_PROJECT_ID,
        selectedAgentId: SNAPSHOT_AGENT_ID,
        messagesByAgent: {
          [SNAPSHOT_AGENT_ID]: fixtures?.messages ?? [],
          'snapshot-agent-codex': []
        },
        pendingApprovalsByAgent: {},
        pendingChoicesByAgent: {},
        activePlanByAgent: fixtures ? { [SNAPSHOT_AGENT_ID]: fixtures.activePlan } : {},
        activeSwarmByAgent: {},
        diffsByAgent: {
          [SNAPSHOT_AGENT_ID]: fixtures?.diffs ?? []
        },
        artifactsByAgent: {
          [SNAPSHOT_AGENT_ID]: fixtures?.artifacts ?? []
        }
      }
    }
  };

  store.updateSnapshot(patch, false);

  return {
    openModelSheet: scenario === 'dialog_engine',
    openCommandPalette: scenario === 'command_palette',
    forceWorkbenchOpen: scenario === 'tier2_overlay',
    initialLeftSidebarOpen: scenario === 'portrait_collapsed' ? false : undefined,
    initialWorkbenchPref:
      scenario === 'tier2_overlay'
        ? 'open'
        : scenario === 'portrait_collapsed'
          ? 'closed'
          : 'auto',
    initialWorkbenchTab:
      scenario === 'active_workbench' ||
      scenario === 'tier2_overlay' ||
      scenario === 'portrait_collapsed'
        ? 'changes'
        : undefined
  };
}

export { POCKET_DIRECT_NODE_ID };
