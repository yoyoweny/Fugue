import type {
  ChatTurnMessage,
  MultiAgentDiffCard,
  PendingToolApproval
} from '../workbench-types';
import { DEMO_BASE_TIME } from './projects-and-agents';

export function createDemoMessagesAndDiffs(): {
  messages: ChatTurnMessage[];
  diffs: MultiAgentDiffCard[];
  approvals: PendingToolApproval[];
} {
  const messages: ChatTurnMessage[] = [
    {
      id: 'msg-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      role: 'user',
      turn: 1,
      text: 'Act as the technical lead for the Checkout v3 revamp—coordinate Agents 1, 2, 4, 5, 6, 7, and 8 while leaving Agents 9 and 10 untouched. Verify our idempotency and card tokenization rules against the active enterprise policies before merging.',
      createdAt: DEMO_BASE_TIME - 5_900_000
    },
    {
      id: 'msg-2',
      projectId: 'proj-checkout-core',
      agentId: 'agent-lead-3',
      role: 'assistant',
      turn: 1,
      thinking:
        'Checked workspace_list_agents() -> 10 project agents. Formed Ad-Hoc CollabGroup "Checkout Revamp 8-Agent Squad" scoped strictly to 8 members; Solo-9 and Solo-10 stay completely isolated with zero board injection. Queried kb_search("idempotency key rotation card tokenization") with default status=active temporal filter.',
      text: 'I formed the scoped **Checkout Revamp 8-Agent Squad** (`grp-checkout-revamp`) without touching Standalone Agents 9 or 10.\n\nTwo active enterprise compliance rules govern this merge:\n1. **Idempotency & Replay Protection**: Under the active security policy [[cite:doc-sec-v3#L42-L58]], every mutating payment endpoint must persist a tenant-scoped idempotency key for 24 hours alongside a SHA-256 request payload digest and return `HTTP 409` on payload mismatch.\n2. **Zero-PAN Frontend Tokenization**: Per the active PCI gateway standard [[cite:doc-pci-v2#L114-L129]], raw card numbers must never enter client JS state or trace logs—`fe-1` must exchange directly for single-use vault tokens (`tok_live_*`).\n\nBoth `fe-1` (`ca/checkout/fe-1`) and `be-auth` (`ca/checkout/be-auth`) have clean diffs ready below, and `fe-2` (`bridge:opencode`) is awaiting your approval to run the web test suite.',
      createdAt: DEMO_BASE_TIME - 420_000
    },
    {
      id: 'msg-fe1-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-1',
      role: 'user',
      turn: 1,
      text: 'Implement the tokenized PaymentSheet submit flow in your isolated worktree and confirm zero PAN retention.',
      createdAt: DEMO_BASE_TIME - 1_800_000
    },
    {
      id: 'msg-fe1-2',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-1',
      role: 'assistant',
      turn: 1,
      thinking:
        'Verified PaymentSheet.tsx uses hosted vault iframe postMessage token exchange and only commits opaque paymentTokenId to Zustand store. Checked PCI requirement doc-pci-v2#L114-L129.',
      text: 'Updated `src/web/payment-sheet/usePaymentSubmit.ts` in worktree `ca/checkout/fe-1` to exchange directly for single-use vault tokens and attach a deterministic UUIDv7 `Idempotency-Key` header per [[cite:doc-pci-v2#L114-L129]].',
      createdAt: DEMO_BASE_TIME - 650_000
    },
    {
      id: 'msg-fe2-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-2',
      role: 'assistant',
      turn: 1,
      text: 'Patched `src/web/order-summary/promoCalculator.ts` via `bridge:opencode`. Waiting for approval to execute `pnpm --filter checkout-web test` inside worktree `ca/checkout/fe-2`.',
      createdAt: DEMO_BASE_TIME - 300_000
    },
    {
      id: 'msg-solo9-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-solo-9',
      role: 'user',
      turn: 1,
      text: 'Quick standalone question: why does SQLite WAL mode perform well for concurrent readers?',
      createdAt: DEMO_BASE_TIME - 2_000_000
    },
    {
      id: 'msg-solo9-2',
      projectId: 'proj-checkout-core',
      agentId: 'agent-solo-9',
      role: 'assistant',
      turn: 1,
      text: 'In WAL mode, writers append pages to the `-wal` file rather than overwriting the main database file in place, so readers never block writers and writers never block readers. Because this agent is ungrouped, zero squad board messages or task snapshots are mounted in my Tier-0 prompt.',
      createdAt: DEMO_BASE_TIME - 1_950_000
    },
    {
      id: 'msg-tel1-1',
      projectId: 'proj-telemetry-sdk',
      agentId: 'agent-tel-1',
      role: 'user',
      turn: 1,
      text: 'Verify our Edge Telemetry SDK offline ring-buffer flush threshold against the project spec.',
      createdAt: DEMO_BASE_TIME - 1_500_000
    },
    {
      id: 'msg-tel1-2',
      projectId: 'proj-telemetry-sdk',
      agentId: 'agent-tel-1',
      role: 'assistant',
      turn: 1,
      text: 'Confirmed in isolated workspace `/workspaces/edge-telemetry-sdk`: per [[cite:doc-tel-spec-v1#L18-L32]], batches flush every 500 events or 64 KiB compressed payload, whichever occurs first.',
      createdAt: DEMO_BASE_TIME - 1_420_000
    }
  ];

  const diffs: MultiAgentDiffCard[] = [
    {
      id: 'diff-be-auth-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-be-5',
      agentLabel: 'be-auth (deepseek-reasoner)',
      branchName: 'ca/checkout/be-auth',
      filePath: 'src/services/idempotency/guard.ts',
      toolName: 'edit_file',
      summary: 'Enforce 24h scoped idempotency TTL & SHA-256 request fingerprint check',
      additions: 14,
      deletions: 3,
      timestamp: DEMO_BASE_TIME - 780_000,
      diffPreview: [
        '@@ -38,9 +38,20 @@ export async function acquireIdempotencyLease(ctx: LeaseContext) {',
        '-  const ttlSeconds = 3600;',
        '-  const existing = await store.findByKey(ctx.key);',
        '-  if (existing) return existing.cachedResponse;',
        '+  const ttlSeconds = 86_400; // POL-DATA-SEC v3.1 (24h retention)',
        '+  const payloadDigest = sha256Canonical(ctx.body);',
        '+  const existing = await store.findByTenantAndKey(ctx.tenantId, ctx.key);',
        '+  if (existing) {',
        '+    if (existing.payloadDigest !== payloadDigest) {',
        '+      throw new IdempotencyPayloadMismatchError(ctx.key);',
        '+    }',
        '+    return existing.cachedResponse;',
        '+  }',
        '+  await store.reserve({ tenantId: ctx.tenantId, key: ctx.key, payloadDigest, ttlSeconds });',
        '   return undefined;',
        ' }'
      ].join('\n')
    },
    {
      id: 'diff-fe-1-1',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-1',
      agentLabel: 'fe-1 (claude-sonnet-4-5)',
      branchName: 'ca/checkout/fe-1',
      filePath: 'src/web/payment-sheet/usePaymentSubmit.ts',
      toolName: 'edit_file',
      summary: 'Exchange vaulted card token without storing PAN in client state',
      additions: 9,
      deletions: 4,
      timestamp: DEMO_BASE_TIME - 610_000,
      diffPreview: [
        '@@ -19,8 +19,13 @@ export async function submitCheckout(vaultRef: VaultIframeHandle, amount: number',
        '-  const cardPayload = await vaultRef.readCardFields();',
        '-  return api.post("/v3/payments", { card: cardPayload, amount });',
        '+  const { tokenId, expiresAt } = await vaultRef.tokenizeOnce();',
        '+  const idempotencyKey = crypto.randomUUID();',
        '+  return api.post(',
        '+    "/v3/payments",',
        '+    { paymentTokenId: tokenId, tokenExpiresAt: expiresAt, amount },',
        '+    { headers: { "Idempotency-Key": idempotencyKey } }',
        '+  );',
        ' }'
      ].join('\n')
    }
  ];

  const approvals: PendingToolApproval[] = [
    {
      callId: 'call-opencode-test-42',
      projectId: 'proj-checkout-core',
      agentId: 'agent-fe-2',
      runId: 'run-fe2-009',
      toolName: 'run_shell',
      args: {
        command: 'pnpm --filter checkout-web test -- promoCalculator.test.ts',
        cwd: '/workspaces/checkout-engine/.worktrees/fe-2',
        timeoutMs: 60_000
      },
      requestedAt: DEMO_BASE_TIME - 260_000,
      status: 'pending'
    }
  ];

  return { messages, diffs, approvals };
}
