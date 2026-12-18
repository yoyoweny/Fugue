import type { AnchoredStateCard } from '@fugue/protocol';
import type { InspectorCompactionRecord, InspectorTurnTelemetry } from '../workbench-types';
import { DEMO_BASE_TIME } from './projects-and-agents';

export function createDemoTelemetryFixtures(): {
  inspectorTurns: InspectorTurnTelemetry[];
  compactions: InspectorCompactionRecord[];
} {
  const previousStateCard: AnchoredStateCard = {
    compactionGeneration: 2,
    slot1_goalAndHardConstraintsRef: [
      'Ship Checkout v3 with 8-agent squad; leave Solo-9 and Solo-10 isolated',
      'Zero PAN fields in client JS memory or trace logs'
    ],
    slot2_architecturalConsensus: [
      'OpenAPI v3 error envelope frozen in contracts/checkout-v3.openapi.yaml',
      'Worktree isolation enabled for FE-1, FE-2, BE-5, BE-6, BE-7'
    ],
    slot3_modifiedFilesLedger: [
      {
        path: 'contracts/checkout-v3.openapi.yaml',
        symbolsChanged: ['PaymentIntent', 'ErrorEnvelope'],
        changeSummary: 'Defined canonical v3 payment schemas'
      },
      {
        path: 'src/services/idempotency/guard.ts',
        symbolsChanged: ['acquireIdempotencyLease'],
        changeSummary: 'Added initial 12h tenant-scoped lease lookup'
      }
    ],
    slot4_ruledOutHypothesesAndFixes: [
      {
        issue: 'Duplicate retry race under concurrent checkout POSTs',
        failedAttempt: 'In-memory Map lock per Node worker process',
        rootCauseOrResolution: 'Fails across multiple workers; replaced with SQLite/DB atomic lease row'
      }
    ],
    slot5_keyUserDirectivesVerbatim: [
      'Act as the project lead—do not write feature code yourself; coordinate the 8 agents.'
    ],
    slot6_currentActiveFocus: 'Auditing idempotency TTL against enterprise policy before unlocking BE-6',
    slot7_pendingNextSteps: [
      'Verify POL-DATA-SEC active version via kb_search',
      'Review FE-1 vault tokenization diff',
      'Approve FE-2 OpenCode test execution'
    ]
  };

  const nextStateCard: AnchoredStateCard = {
    compactionGeneration: 3,
    slot1_goalAndHardConstraintsRef: [
      'Ship Checkout v3 with 8-agent squad; leave Solo-9 and Solo-10 isolated',
      'Zero PAN fields in client JS memory or trace logs',
      'Enforce POL-DATA-SEC v3.1 (24h TTL + SHA-256 digest + HTTP 409 mismatch)'
    ],
    slot2_architecturalConsensus: [
      'OpenAPI v3 error envelope frozen in contracts/checkout-v3.openapi.yaml',
      'Worktree isolation enabled for FE-1, FE-2, BE-5, BE-6, BE-7',
      'Single-use vault tokens (tok_live_*) exchanged exclusively inside hosted iframe'
    ],
    slot3_modifiedFilesLedger: [
      {
        path: 'contracts/checkout-v3.openapi.yaml',
        symbolsChanged: ['PaymentIntent', 'ErrorEnvelope'],
        changeSummary: 'Defined canonical v3 payment schemas'
      },
      {
        path: 'src/services/idempotency/guard.ts',
        symbolsChanged: ['acquireIdempotencyLease', 'sha256Canonical'],
        changeSummary: 'Upgraded to 24h TTL with SHA-256 digest mismatch HTTP 409 guard'
      },
      {
        path: 'src/web/payment-sheet/usePaymentSubmit.ts',
        symbolsChanged: ['submitCheckout'],
        changeSummary: 'Switched to vaultRef.tokenizeOnce() and UUIDv7 Idempotency-Key'
      }
    ],
    slot4_ruledOutHypothesesAndFixes: [
      {
        issue: 'Duplicate retry race under concurrent checkout POSTs',
        failedAttempt: 'In-memory Map lock per Node worker process',
        rootCauseOrResolution: 'Replaced with atomic tenant-scoped lease + SHA-256 body fingerprint'
      },
      {
        issue: 'Stale 12h TTL cited from POL-DATA-SEC v2.0',
        failedAttempt: 'Unfiltered full-text lookup returned superseded v2.0 clause',
        rootCauseOrResolution: 'Temporal filter status=active resolved authoritative v3.1 (24h TTL)'
      }
    ],
    slot5_keyUserDirectivesVerbatim: [
      'Act as the project lead—do not write feature code yourself; coordinate the 8 agents.'
    ],
    slot6_currentActiveFocus: 'Unblocking FE-2 approval gate and handing off verified idempotency contract to BE-6',
    slot7_pendingNextSteps: [
      'Approve FE-2 OpenCode test execution',
      'Start PaymentIntent 3DS state machine in BE-6 (ca/checkout/be-pay)',
      'Run double-entry ledger invariant verification with BE-7'
    ]
  };

  const inspectorTurns: InspectorTurnTelemetry[] = [
    {
      id: 'insp-turn-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      turn: 11,
      modelId: 'claude-sonnet-4-5',
      estimatedInputTokens: 118_420,
      calibrationFactor: 1.044,
      effectiveContextLimit: 180_000,
      triggerThreshold: 163_616,
      cacheBreakpoints: [0, 1, 2],
      usage: {
        inputTokens: 119_100,
        cacheReadTokens: 98_240,
        cacheWriteTokens: 12_450,
        outputTokens: 1_280,
        reasoningTokens: 420
      },
      stopReason: 'tool_use',
      ttftMs: 495,
      totalLatencyMs: 2_840,
      timestamp: DEMO_BASE_TIME - 820_000,
      requestSnapshot: {
        url: 'https://api.anthropic.com/v1/messages',
        headers: {
          'content-type': 'application/json',
          'x-api-key': '[REDACTED]',
          'anthropic-version': '2023-06-01'
        },
        body: {
          model: 'claude-sonnet-4-5',
          max_tokens: 16384,
          stream: true,
          system: [
            { segment: 'S1_GLOBAL_STATIC', cache_control: { type: 'ephemeral' }, chars: 14_210 },
            { segment: 'S2_TIER0_ANCHORS_AND_KB_CATALOG', cache_control: { type: 'ephemeral' }, chars: 9_840 },
            { segment: 'S3_STATE_CARD_GEN2', cache_control: { type: 'ephemeral' }, chars: 3_620 }
          ],
          messages_count: 14,
          tools_count: 12
        }
      }
    },
    {
      id: 'insp-turn-2',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      turn: 12,
      modelId: 'claude-sonnet-4-5',
      estimatedInputTokens: 132_940,
      calibrationFactor: 1.032,
      effectiveContextLimit: 180_000,
      triggerThreshold: 163_616,
      cacheBreakpoints: [0, 1, 2],
      usage: {
        inputTokens: 133_400,
        cacheReadTokens: 116_850,
        cacheWriteTokens: 4_120,
        outputTokens: 1_940,
        reasoningTokens: 580
      },
      stopReason: 'end_turn',
      ttftMs: 385,
      totalLatencyMs: 2_310,
      timestamp: DEMO_BASE_TIME - 420_000,
      requestSnapshot: {
        url: 'https://api.anthropic.com/v1/messages',
        headers: {
          'content-type': 'application/json',
          'x-api-key': '[REDACTED]',
          'anthropic-version': '2023-06-01'
        },
        body: {
          model: 'claude-sonnet-4-5',
          max_tokens: 16384,
          stream: true,
          system: [
            { segment: 'S1_GLOBAL_STATIC', cache_control: { type: 'ephemeral' }, chars: 14_210 },
            { segment: 'S2_TIER0_ANCHORS_AND_KB_CATALOG', cache_control: { type: 'ephemeral' }, chars: 9_840 },
            { segment: 'S3_STATE_CARD_GEN3', cache_control: { type: 'ephemeral' }, chars: 4_195 }
          ],
          messages_count: 8,
          tools_count: 12,
          prefix_byte_aligned: true
        }
      }
    },
    {
      id: 'insp-turn-tel-1',
      projectId: 'proj-telemetry-sdk',
      agentId: 'agent-tel-1',
      turn: 3,
      modelId: 'claude-sonnet-4-5',
      estimatedInputTokens: 28_600,
      calibrationFactor: 1.018,
      effectiveContextLimit: 180_000,
      triggerThreshold: 163_616,
      cacheBreakpoints: [0, 1],
      usage: {
        inputTokens: 28_920,
        cacheReadTokens: 24_110,
        cacheWriteTokens: 1_840,
        outputTokens: 640
      },
      stopReason: 'end_turn',
      ttftMs: 310,
      totalLatencyMs: 1_450,
      timestamp: DEMO_BASE_TIME - 1_420_000,
      requestSnapshot: {
        url: 'https://api.anthropic.com/v1/messages',
        headers: {
          'content-type': 'application/json',
          'x-api-key': '[REDACTED]'
        },
        body: {
          model: 'claude-sonnet-4-5',
          max_tokens: 16384,
          stream: true,
          system: [
            { segment: 'S1_GLOBAL_STATIC', cache_control: { type: 'ephemeral' }, chars: 14_210 },
            { segment: 'S2_TIER0_ANCHORS_AND_KB_CATALOG', cache_control: { type: 'ephemeral' }, chars: 4_310 }
          ],
          messages_count: 4,
          tools_count: 9
        }
      }
    }
  ];

  const compactions: InspectorCompactionRecord[] = [
    {
      id: 'cmp-gen-3',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      beforeTokens: 164_820,
      afterTokens: 48_910,
      previousStateCard,
      stateCard: nextStateCard,
      timestamp: DEMO_BASE_TIME - 520_000
    }
  ];

  return { inspectorTurns, compactions };
}
