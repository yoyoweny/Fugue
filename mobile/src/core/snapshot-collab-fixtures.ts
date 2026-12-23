import type { PastedTextSnippet } from '../components/composer/paste-snippet-model';
import type { ReferencedPeerChip } from '../components/composer/peer-mention-model';
import type { HostNodeWorkspaceCache } from '../store/types';
import type { StandaloneMobileSession } from './mobile-types';
import {
  buildRichWorkbenchFixtures,
  SNAPSHOT_AGENT_ID,
  SNAPSHOT_HOST_ID,
  SNAPSHOT_PROJECT_ID
} from './snapshot-fixtures';

export const SNAPSHOT_CODEX_AGENT_ID = 'snapshot-agent-codex';
export const SNAPSHOT_GEMINI_AGENT_ID = 'snapshot-agent-gemini';

/**
 * Deterministic Quiet Power Phase 2/3 collaboration showcase fixture:
 * - Incoming peer request (`peerOrigin` from Codex with terracotta left stripe);
 * - Outgoing cross-vendor delegation card (`peerHandoff` to Codex, expanded round-trip);
 * - Active background run on Codex triggering Quiet Cross-Device Live Relay Bar;
 * - Composer pre-seeded with `@Codex` bidirectional chip, `@Gemini` read-only fallback chip,
 *   and collapsed `粘贴片段 · 42 行` large-paste chip.
 */
export function buildQuietPowerCollabShowcase(now: number): {
  hostWorkspaces: Record<string, HostNodeWorkspaceCache>;
  standaloneSessions: StandaloneMobileSession[];
  initialPeerChips: ReferencedPeerChip[];
  initialPastedSnippets: PastedTextSnippet[];
} {
  const base = buildRichWorkbenchFixtures(now);
  const messages = [
    {
      id: 'collab-msg-origin-1',
      projectId: SNAPSHOT_PROJECT_ID,
      agentId: SNAPSHOT_AGENT_ID,
      runId: 'collab-run-0',
      role: 'user' as const,
      turn: 1,
      text: 'I finished updating the adaptive dialog metrics and snapshot fixtures. Can you review the mobile sheet spacing on iPad portrait & landscape?',
      peerOrigin: {
        senderAgentId: SNAPSHOT_CODEX_AGENT_ID,
        senderDisplayName: 'Core Sync Tests',
        senderEngineType: 'acp:codex' as const,
        senderProjectId: SNAPSHOT_PROJECT_ID
      },
      createdAt: now - 140_000
    },
    ...base.messages.slice(0, 1),
    {
      id: 'collab-msg-handoff-1',
      projectId: SNAPSHOT_PROJECT_ID,
      agentId: SNAPSHOT_AGENT_ID,
      runId: 'collab-run-1',
      role: 'assistant' as const,
      turn: 2,
      text: 'Layout bounds look crisp on both 768pt split and 1024pt 3-column viewports. I delegated final Vitest regression verification to Codex.',
      originEngineType: 'acp:claude-code' as const,
      originModelId: 'claude-sonnet-4-5',
      durationMs: 1_840,
      toolSteps: [
        {
          callId: 'collab-call-1',
          toolName: 'send_to_peer_agent',
          args: {
            targetAgentId: SNAPSHOT_CODEX_AGENT_ID,
            message: 'Run mobile/src/core Vitest suite and confirm adaptive dialog metrics match 20pt radius & hairline edges.'
          },
          status: 'completed' as const,
          ok: true,
          outputPreview:
            'Verified **51/51** mobile Vitest assertions passed in `10.1s` with zero hairline/nesting regressions.',
          peerHandoff: {
            direction: 'outgoing' as const,
            peerAgentId: SNAPSHOT_CODEX_AGENT_ID,
            peerDisplayName: 'Core Sync Tests',
            peerEngineType: 'acp:codex' as const,
            status: 'replied' as const,
            summary: 'Verified 51/51 mobile assertions passed cleanly.'
          },
          durationMs: 1_420,
          startedAt: now - 90_000,
          finishedAt: now - 88_580
        }
      ],
      createdAt: now - 88_000
    }
  ];

  const workspace: HostNodeWorkspaceCache = {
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
          displayName: 'iPad Workbench Audit',
          engineType: 'acp:claude-code',
          peerCollabCapability: 'bidirectional',
          modelId: 'claude-sonnet-4-5',
          isolationMode: 'shared_tree',
          reasoningEffort: 'medium',
          lifecycleState: 'WAITING',
          createdAt: now - 120_000
        },
        {
          agentId: SNAPSHOT_CODEX_AGENT_ID,
          projectId: SNAPSHOT_PROJECT_ID,
          displayName: 'Core Sync Tests',
          engineType: 'acp:codex',
          peerCollabCapability: 'bidirectional',
          modelId: 'gpt-5-codex',
          isolationMode: 'shared_tree',
          lifecycleState: 'WORKING',
          createdAt: now - 7_200_000
        },
        {
          agentId: SNAPSHOT_GEMINI_AGENT_ID,
          projectId: SNAPSHOT_PROJECT_ID,
          displayName: 'UI Spec Audit',
          engineType: 'acp:gemini',
          peerCollabCapability: 'context_only',
          modelId: 'gemini-2.5-pro',
          isolationMode: 'shared_tree',
          lifecycleState: 'WAITING',
          createdAt: now - 10_800_000
        }
      ]
    },
    selectedProjectId: SNAPSHOT_PROJECT_ID,
    selectedAgentId: SNAPSHOT_AGENT_ID,
    messagesByAgent: {
      [SNAPSHOT_AGENT_ID]: messages,
      [SNAPSHOT_CODEX_AGENT_ID]: [],
      [SNAPSHOT_GEMINI_AGENT_ID]: []
    },
    pendingApprovalsByAgent: {},
    pendingChoicesByAgent: {},
    activePlanByAgent: { [SNAPSHOT_AGENT_ID]: base.activePlan },
    activeSwarmByAgent: {},
    diffsByAgent: { [SNAPSHOT_AGENT_ID]: base.diffs },
    artifactsByAgent: { [SNAPSHOT_AGENT_ID]: base.artifacts }
  };

  return {
    hostWorkspaces: { [SNAPSHOT_HOST_ID]: workspace },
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
    initialPeerChips: [
      {
        agentId: SNAPSHOT_CODEX_AGENT_ID,
        displayName: 'Core Sync Tests',
        engineType: 'acp:codex',
        projectId: SNAPSHOT_PROJECT_ID,
        projectName: 'ConsumAgent',
        readOnly: false
      },
      {
        agentId: SNAPSHOT_GEMINI_AGENT_ID,
        displayName: 'UI Spec Audit',
        engineType: 'acp:gemini',
        projectId: SNAPSHOT_PROJECT_ID,
        projectName: 'ConsumAgent',
        readOnly: true
      }
    ],
    initialPastedSnippets: [
      {
        id: 'snap-paste-42',
        text: Array.from({ length: 42 }, (_, i) => `[06:10:${String(i).padStart(2, '0')}] PASS check-${i + 1}`).join('\n'),
        lineCount: 42,
        charCount: 1620,
        previewLine: '[06:10:00] PASS check-1'
      }
    ]
  };
}
