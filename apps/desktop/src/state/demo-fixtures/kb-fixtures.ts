import type { KnowledgeCollection, KnowledgeDocumentMeta } from '@fugue/protocol';
import type { KnowledgeDocumentExcerpt } from '../workbench-types';
import { DEMO_BASE_TIME } from './projects-and-agents';

export function createDemoKbFixtures(): {
  kbCollections: KnowledgeCollection[];
  kbDocuments: KnowledgeDocumentMeta[];
  kbExcerpts: Record<string, KnowledgeDocumentExcerpt>;
} {
  const kbCollections: KnowledgeCollection[] = [
    {
      collectionId: 'col-global-security',
      name: 'Enterprise Data Security Policies',
      scope: 'global',
      defaultTier: 'confidential',
      embeddingModel: 'bge-m3-int8',
      embeddingDim: 1024,
      createdAt: DEMO_BASE_TIME - 86_400_000 * 90
    },
    {
      collectionId: 'col-global-payments',
      name: 'Payment & PCI Tokenization Standards',
      scope: 'global',
      defaultTier: 'internal',
      embeddingModel: 'bge-m3-int8',
      embeddingDim: 1024,
      createdAt: DEMO_BASE_TIME - 86_400_000 * 60
    },
    {
      collectionId: 'col-proj-checkout',
      name: 'Checkout Engine v3 Architecture Specs',
      scope: 'project',
      projectId: 'proj-checkout-core',
      defaultTier: 'internal',
      embeddingModel: 'bge-m3-int8',
      embeddingDim: 1024,
      createdAt: DEMO_BASE_TIME - 86_400_000 * 14
    },
    {
      collectionId: 'col-proj-telemetry',
      name: 'Edge Telemetry Protocol Specs',
      scope: 'project',
      projectId: 'proj-telemetry-sdk',
      defaultTier: 'public',
      embeddingModel: 'bge-m3-int8',
      embeddingDim: 1024,
      createdAt: DEMO_BASE_TIME - 86_400_000 * 5
    }
  ];

  const kbDocuments: KnowledgeDocumentMeta[] = [
    {
      docId: 'doc-sec-v1',
      collectionId: 'col-global-security',
      lineageId: 'POL-DATA-SEC',
      title: 'API Idempotency & Secret Handling Policy',
      version: 'v1.0',
      status: 'superseded',
      effectiveFrom: '2024-01-01',
      effectiveUntil: '2025-02-28',
      changeSummary: 'Initial 1-hour idempotency TTL baseline.',
      accessTier: 'internal',
      sourceUri: 'kb://policies/POL-DATA-SEC-v1.0.md',
      fileSha256: '4a9f0c11b2e0d41a',
      indexedAt: DEMO_BASE_TIME - 86_400_000 * 400
    },
    {
      docId: 'doc-sec-v2',
      collectionId: 'col-global-security',
      lineageId: 'POL-DATA-SEC',
      title: 'API Idempotency & Secret Handling Policy',
      version: 'v2.0',
      status: 'superseded',
      effectiveFrom: '2025-03-01',
      effectiveUntil: '2026-02-28',
      supersedesDocId: 'doc-sec-v1',
      changeSummary: 'Extended TTL to 12h and added tenant scoping.',
      accessTier: 'internal',
      sourceUri: 'kb://policies/POL-DATA-SEC-v2.0.md',
      fileSha256: '7c31b5e921f041de',
      indexedAt: DEMO_BASE_TIME - 86_400_000 * 180
    },
    {
      docId: 'doc-sec-v3',
      collectionId: 'col-global-security',
      lineageId: 'POL-DATA-SEC',
      title: 'API Idempotency & Secret Handling Policy',
      version: 'v3.1',
      status: 'active',
      effectiveFrom: '2026-03-01',
      supersedesDocId: 'doc-sec-v2',
      changeSummary:
        'Mandates 24h retention, SHA-256 request digest verification, and HTTP 409 on payload mismatch.',
      accessTier: 'internal',
      sourceUri: 'kb://policies/POL-DATA-SEC-v3.1.md',
      fileSha256: '9f84e2a001bc67e2',
      indexedAt: DEMO_BASE_TIME - 86_400_000 * 14
    },
    {
      docId: 'doc-sec-vault-conf',
      collectionId: 'col-global-security',
      lineageId: 'POL-HSM-KEY',
      title: 'HSM Master Key Rotation Runbook',
      version: 'v4.0',
      status: 'active',
      effectiveFrom: '2026-01-15',
      changeSummary: 'Private-LAN & local-model clearance required; never routed to public cloud models.',
      accessTier: 'confidential',
      sourceUri: 'kb://policies/POL-HSM-KEY-v4.0.md',
      fileSha256: '2b77aa094f8d22e1',
      indexedAt: DEMO_BASE_TIME - 86_400_000 * 45
    },
    {
      docId: 'doc-pci-v1',
      collectionId: 'col-global-payments',
      lineageId: 'POL-PCI-TOKEN',
      title: 'Card Vault Tokenization Standard',
      version: 'v1.0',
      status: 'archived',
      effectiveFrom: '2023-06-01',
      effectiveUntil: '2025-08-31',
      changeSummary: 'Legacy server-proxied tokenization flow (deprecated).',
      accessTier: 'internal',
      sourceUri: 'kb://payments/POL-PCI-TOKEN-v1.0.md',
      fileSha256: '11a8cc40de9231fa',
      indexedAt: DEMO_BASE_TIME - 86_400_000 * 500
    },
    {
      docId: 'doc-pci-v2',
      collectionId: 'col-global-payments',
      lineageId: 'POL-PCI-TOKEN',
      title: 'Card Vault Tokenization Standard',
      version: 'v2.0',
      status: 'active',
      effectiveFrom: '2025-09-01',
      supersedesDocId: 'doc-pci-v1',
      changeSummary:
        'Requires isolated vault iframe single-use token exchange; zero PAN in React state or logs.',
      accessTier: 'internal',
      sourceUri: 'kb://payments/POL-PCI-TOKEN-v2.0.md',
      fileSha256: '5e29f4d87c0018be',
      indexedAt: DEMO_BASE_TIME - 86_400_000 * 120
    },
    {
      docId: 'doc-checkout-api-v3',
      collectionId: 'col-proj-checkout',
      lineageId: 'SPEC-CHECKOUT-API',
      title: 'Checkout v3 State Machine & Ledger Spec',
      version: 'v3.0',
      status: 'active',
      effectiveFrom: '2026-03-05',
      changeSummary: 'Defines PaymentIntent transitions and balanced double-entry journal invariants.',
      accessTier: 'internal',
      sourceUri: 'docs/specs/checkout-v3.md',
      fileSha256: 'a90e7f33c41289b0',
      indexedAt: DEMO_BASE_TIME - 86_400_000 * 8
    },
    {
      docId: 'doc-tel-spec-v1',
      collectionId: 'col-proj-telemetry',
      lineageId: 'SPEC-TELEMETRY-RING',
      title: 'Edge Telemetry Offline Ring Buffer Spec',
      version: 'v1.2',
      status: 'active',
      effectiveFrom: '2026-02-10',
      changeSummary: 'Specifies 500-event / 64 KiB flush threshold and monotonic sequence recovery.',
      accessTier: 'public',
      sourceUri: 'docs/specs/offline-ring-buffer.md',
      fileSha256: '8d112fa44190ef33',
      indexedAt: DEMO_BASE_TIME - 86_400_000 * 4
    }
  ];

  const kbExcerpts: Record<string, KnowledgeDocumentExcerpt> = {
    'doc-sec-v3': {
      docId: 'doc-sec-v3',
      sectionId: 'sec-4-2-idempotency',
      sectionPath: 'Ch.4 Mutating APIs > 4.2 Idempotency & Replay Guards',
      lines: [
        { lineNumber: 42, content: '### 4.2 Mandatory Idempotency Retention (Effective 2026-03-01)' },
        { lineNumber: 44, content: 'All mutating checkout and ledger endpoints MUST require an `Idempotency-Key` header.' },
        { lineNumber: 47, content: 'Keys MUST be scoped by `(tenant_id, idempotency_key)` and retained for at least **24 hours (86,400s)**.' },
        { lineNumber: 51, content: 'Each lease stores the canonical SHA-256 digest of the original JSON request payload.' },
        { lineNumber: 55, content: 'Replays with matching digests return the original cached status & body; replays with' },
        { lineNumber: 58, content: 'differing digests MUST fail fast with **HTTP 409 Conflict (`IDEMPOTENCY_PAYLOAD_MISMATCH`)**.' }
      ]
    },
    'doc-pci-v2': {
      docId: 'doc-pci-v2',
      sectionId: 'sec-6-1-vault-tokens',
      sectionPath: 'Ch.6 Client Tokenization > 6.1 Zero-PAN Frontend Boundary',
      lines: [
        { lineNumber: 114, content: '### 6.1 Zero-PAN Client Boundary (v2.0 Active)' },
        { lineNumber: 117, content: 'Primary Account Numbers (PAN) and CVV codes MUST never enter application JS memory,' },
        { lineNumber: 120, content: 'component state stores, HTTP telemetry snapshots, or `.trace/*.jsonl` logs.' },
        { lineNumber: 124, content: 'Frontend payment sheets MUST invoke `vaultRef.tokenizeOnce()` inside the hosted vault frame' },
        { lineNumber: 129, content: 'and transmit only the opaque single-use `paymentTokenId` (`tok_live_*`) with an `Idempotency-Key`.' }
      ]
    },
    'doc-tel-spec-v1': {
      docId: 'doc-tel-spec-v1',
      sectionId: 'sec-2-flush-policy',
      sectionPath: 'Ch.2 Transport > 2.1 Ring Buffer Flush Watermarks',
      lines: [
        { lineNumber: 18, content: '### 2.1 Flush Watermarks' },
        { lineNumber: 22, content: 'The embedded ring buffer accumulates telemetry frames in memory and flushes asynchronously' },
        { lineNumber: 27, content: 'when either **500 events** are queued OR the compressed payload exceeds **64 KiB**.' },
        { lineNumber: 32, content: 'Backpressure drops oldest debug spans first while preserving fatal crash envelopes.' }
      ]
    }
  };

  return { kbCollections, kbDocuments, kbExcerpts };
}
