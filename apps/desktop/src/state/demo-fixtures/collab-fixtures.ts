import type {
  BlackboardTask,
  BoardMessage,
  CollabGroup,
  CollabGroupMember
} from '@fugue/protocol';
import { DEMO_BASE_TIME } from './projects-and-agents';

export function createDemoCollabFixtures(): {
  collabGroups: CollabGroup[];
  collabMembers: CollabGroupMember[];
  tasks: BlackboardTask[];
  boardMessages: BoardMessage[];
} {
  const collabGroups: CollabGroup[] = [
    {
      groupId: 'grp-checkout-revamp',
      projectId: 'proj-checkout-core',
      name: 'Checkout Revamp 8-Agent Squad',
      sharedGoal:
        'Ship tokenized idempotent checkout v3 with PCI-DSS v2 compliance, double-entry ledger guarantees, and zero-jank split payment UI.',
      leadAgentId: 'agent-lead-3',
      status: 'active',
      createdAt: DEMO_BASE_TIME - 6_400_000
    }
  ];

  const collabMembers: CollabGroupMember[] = [
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-lead-3',
      memberAlias: 'lead',
      roleDirective:
        'Act as non-coding technical lead: freeze shared API contracts, dispatch parallel tasks, audit diffs against security policy, and unblock stalls.',
      focusScope: 'contracts/ & release readiness',
      joinedAt: DEMO_BASE_TIME - 6_400_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-design-4',
      memberAlias: 'designer',
      roleDirective:
        'Own accessible payment sheet specs, dark-mode contrast tokens, and inline error state geometry.',
      focusScope: 'design-tokens/ & ui-spec.md',
      joinedAt: DEMO_BASE_TIME - 6_390_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-fe-1',
      memberAlias: 'fe-1',
      roleDirective:
        'Implement PaymentSheet drawer, card tokenization bridge, and optimistic validation states.',
      focusScope: 'src/web/payment-sheet/',
      joinedAt: DEMO_BASE_TIME - 6_380_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-fe-2',
      memberAlias: 'fe-2',
      roleDirective:
        'Build OrderSummary totals breakdown, promo code validation, and localized currency formatting via OpenCode bridge.',
      focusScope: 'src/web/order-summary/',
      joinedAt: DEMO_BASE_TIME - 6_370_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-be-5',
      memberAlias: 'be-auth',
      roleDirective:
        'Enforce scoped idempotency keys, HMAC replay checks, and key-rotation policy v3.1.',
      focusScope: 'src/services/idempotency/',
      joinedAt: DEMO_BASE_TIME - 6_360_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-be-6',
      memberAlias: 'be-pay',
      roleDirective:
        'Implement PaymentIntent state machine and 3DS challenge transitions via Codex bridge.',
      focusScope: 'src/services/payment-intent/',
      joinedAt: DEMO_BASE_TIME - 6_350_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-be-7',
      memberAlias: 'be-ledger',
      roleDirective:
        'Guarantee atomic double-entry ledger postings and settlement reconciliation queries.',
      focusScope: 'src/services/ledger/',
      joinedAt: DEMO_BASE_TIME - 6_340_000
    },
    {
      groupId: 'grp-checkout-revamp',
      agentId: 'agent-be-8',
      memberAlias: 'be-webhooks',
      roleDirective:
        'Deliver signed merchant webhooks with exponential backoff and dead-letter inspection.',
      focusScope: 'src/services/webhooks/',
      joinedAt: DEMO_BASE_TIME - 6_330_000
    }
  ];

  const tasks: BlackboardTask[] = [
    {
      taskId: 'task-contracts',
      groupId: 'grp-checkout-revamp',
      title: 'Freeze Checkout v3 OpenAPI & UI Token Contract',
      briefContext:
        'Publish canonical PaymentIntent, IdempotencyHeader, and PaymentSheet accessibility contracts shared by FE & BE pools.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml', 'contracts/ui-tokens.json'],
      acceptanceCriteria: 'Schema lint passes; FE & BE members sign off on error envelope fields.',
      status: 'completed',
      assigneeAgentId: 'agent-design-4',
      dependsOn: [],
      deliverableSummary: 'Published checkout-v3.openapi.yaml & WCAG AA dark-surface tokens.',
      updatedAt: DEMO_BASE_TIME - 4_200_000
    },
    {
      taskId: 'task-idempotency',
      groupId: 'grp-checkout-revamp',
      title: 'Idempotency Key Lease & Replay Guard',
      briefContext:
        'Enforce 24h scoped idempotency key locking with SHA-256 request body fingerprinting per POL-DATA-SEC v3.1.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml'],
      acceptanceCriteria:
        'Concurrent duplicate POSTs return cached result; mismatched payloads return HTTP 409.',
      status: 'in_progress',
      assigneeAgentId: 'agent-be-5',
      dependsOn: ['task-contracts'],
      updatedAt: DEMO_BASE_TIME - 900_000
    },
    {
      taskId: 'task-payment-sheet',
      groupId: 'grp-checkout-revamp',
      title: 'Tokenized PaymentSheet Drawer (FE-1)',
      briefContext:
        'Wire PaymentSheet against tokenized card vault without storing PAN fields in React state.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml', 'contracts/ui-tokens.json'],
      acceptanceCriteria:
        'Zero PAN fields in DOM/state; keyboard navigation + native <dialog> verification.',
      status: 'in_progress',
      assigneeAgentId: 'agent-fe-1',
      dependsOn: ['task-contracts'],
      updatedAt: DEMO_BASE_TIME - 600_000
    },
    {
      taskId: 'task-order-summary',
      groupId: 'grp-checkout-revamp',
      title: 'Order Summary & Promo Validator (FE-2 / OpenCode)',
      briefContext:
        'Implement live subtotal/tax breakdown and server-verified promo code recalculation.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml'],
      acceptanceCriteria: 'Unit tests cover multi-currency rounding and expired promo feedback.',
      status: 'blocked',
      assigneeAgentId: 'agent-fe-2',
      dependsOn: ['task-contracts'],
      deliverableSummary: 'Awaiting human approval to run integration test suite.',
      updatedAt: DEMO_BASE_TIME - 300_000
    },
    {
      taskId: 'task-payment-intents',
      groupId: 'grp-checkout-revamp',
      title: 'PaymentIntent 3DS State Machine (BE-6 / Codex)',
      briefContext:
        'Implement requires_action -> processing -> succeeded transitions backed by idempotency middleware.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml'],
      acceptanceCriteria: 'No illegal state transitions; idempotent retries on 3DS callback.',
      status: 'ready',
      assigneeAgentId: 'agent-be-6',
      dependsOn: ['task-idempotency'],
      updatedAt: DEMO_BASE_TIME - 1_500_000
    },
    {
      taskId: 'task-ledger-webhooks',
      groupId: 'grp-checkout-revamp',
      title: 'Double-Entry Ledger & Signed Webhooks',
      briefContext:
        'Commit balanced debit/credit rows in one transaction and enqueue Ed25519-signed merchant webhooks.',
      contractRefs: ['contracts/checkout-v3.openapi.yaml'],
      acceptanceCriteria: 'Ledger invariant sum(debits)==sum(credits) holds under fault injection.',
      status: 'pending',
      assigneeAgentId: 'agent-be-7',
      dependsOn: ['task-payment-intents'],
      updatedAt: DEMO_BASE_TIME - 2_100_000
    }
  ];

  const boardMessages: BoardMessage[] = [
    {
      msgSeq: 1,
      groupId: 'grp-checkout-revamp',
      authorAgentId: 'agent-lead-3',
      mentions: ['designer', 'fe-1', 'fe-2', 'be-auth'],
      relatedTaskId: 'task-contracts',
      content:
        'Squad formed from 8 of 10 project agents (Solo-9 & Solo-10 remain ungrouped). @designer please finalize token contract first so @fe-1, @fe-2, and @be-auth can run in parallel.',
      createdAt: DEMO_BASE_TIME - 5_800_000
    },
    {
      msgSeq: 2,
      groupId: 'grp-checkout-revamp',
      authorAgentId: 'agent-design-4',
      mentions: ['lead', 'fe-1', 'fe-2'],
      relatedTaskId: 'task-contracts',
      content:
        'Published `contracts/ui-tokens.json` and OpenAPI error envelope schemas. High-contrast focus rings (>=3:1) and modal backdrop scroll containment verified.',
      createdAt: DEMO_BASE_TIME - 4_200_000
    },
    {
      msgSeq: 3,
      groupId: 'grp-checkout-revamp',
      authorAgentId: 'agent-be-5',
      mentions: ['lead', 'be-pay'],
      relatedTaskId: 'task-idempotency',
      content:
        'Verified active policy `POL-DATA-SEC v3.1` via `kb_search` (v2.0 was auto-filtered as superseded). Key rotation TTL is now 24h with SHA-256 body digest check. @be-pay middleware signature is ready.',
      createdAt: DEMO_BASE_TIME - 1_100_000
    },
    {
      msgSeq: 4,
      groupId: 'grp-checkout-revamp',
      authorAgentId: 'agent-fe-2',
      mentions: ['lead'],
      relatedTaskId: 'task-order-summary',
      content:
        'OpenCode bridge finished promo validator patch in `ca/checkout/fe-2`. Paused in `AWAITING_APPROVAL` for `run_shell` (`pnpm --filter checkout-web test`).',
      createdAt: DEMO_BASE_TIME - 280_000
    }
  ];

  return { collabGroups, collabMembers, tasks, boardMessages };
}
