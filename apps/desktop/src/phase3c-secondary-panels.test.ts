import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  AnchoredStateCard,
  EmbeddingProviderConfig,
  KbEmbeddingActiveStatus,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  ModelProfile,
  ProviderCredentialStatus,
  SwarmSessionSnapshot
} from '@fugue/protocol';
import {
  HarnessInspectorDrawer,
  type HarnessInspectorDrawerProps
} from './components/HarnessInspectorDrawer';
import {
  KnowledgeManagerView,
  type CreateKbCollectionInput,
  type IngestKbDocumentInput,
  type IngestKbFileInput,
  type KnowledgeManagerViewProps
} from './components/KnowledgeManagerView';
import {
  bumpRevisionVersion,
  formatEmbeddingStatusBadge,
  getFileExtension,
  groupDocumentsByLineage,
  isEmbeddingFallbackActive,
  isSupportedDocFile,
  stagePickedKbFile
} from './components/knowledge/helpers';
import { SwarmCockpit, type SwarmCockpitProps } from './components/SwarmCockpit';
import { SwarmBoardTab } from './components/swarm-cockpit/SwarmBoardTab';
import { SwarmMembersTab } from './components/swarm-cockpit/SwarmMembersTab';
import { WorkerTranscriptView } from './components/swarm-cockpit/WorkerTranscriptView';
import { TokenUsageAndCostSection } from './components/inspector/TokenUsageAndCostSection';
import {
  computeCacheHitMetrics,
  computeSessionEstimatedCost,
  computeTurnEstimatedCost
} from './state/inspector-metrics';
import {
  SwarmHiveGraph,
  buildSwarmHiveStepSnapshot,
  computeSwarmHiveHexPoints,
  type SwarmHiveEdge,
  type SwarmHiveGraphProps,
  type SwarmHiveNode,
  type SwarmHiveStepSnapshot
} from './components/SwarmHiveGraph';
import type {
  InspectorCompactionRecord,
  InspectorTurnTelemetry
} from './state/workbench-types';

const noop = () => undefined;
const asyncNoop = async () => undefined;

const FORBIDDEN_JARGON_REGEX =
  /Harness 检查器|遥测|甜蜜点|Sweet Spot|投影压缩|守护进程|\bDaemon\b|\bWorktree\b/i;

const sampleCollections: KnowledgeCollection[] = [
  {
    collectionId: 'col-global-arch',
    name: 'Architecture Runbooks',
    scope: 'global',
    defaultTier: 'internal',
    embeddingModel: 'text-embedding-3-small',
    embeddingDim: 1536,
    createdAt: 1_765_800_000_000
  },
  {
    collectionId: 'col-proj-api',
    name: 'Project API Specs',
    scope: 'project',
    projectId: 'proj-alpha',
    defaultTier: 'confidential',
    embeddingModel: 'text-embedding-3-small',
    embeddingDim: 1536,
    createdAt: 1_765_800_100_000
  }
];

const sampleDocuments: KnowledgeDocumentMeta[] = [
  {
    docId: 'doc-sec-v1',
    collectionId: 'col-global-arch',
    lineageId: 'lin-security-policy',
    title: 'API Security Policy',
    version: 'v1.0',
    status: 'superseded',
    effectiveFrom: '2026-01-01',
    effectiveUntil: '2026-06-01',
    changeSummary: 'Initial baseline policy.',
    accessTier: 'internal',
    sourceUri: '/workspace/docs/security-v1.md',
    fileSha256: 'a'.repeat(64),
    indexedAt: 1_765_801_000_000
  },
  {
    docId: 'doc-sec-v2',
    collectionId: 'col-global-arch',
    lineageId: 'lin-security-policy',
    title: 'API Security Policy',
    version: 'v2.0',
    status: 'active',
    effectiveFrom: '2026-06-01',
    supersedesDocId: 'doc-sec-v1',
    changeSummary: 'Added strict TLS rotation and audit logging.',
    accessTier: 'internal',
    sourceUri: '/workspace/docs/security-v2.pdf',
    fileSha256: 'b'.repeat(64),
    indexedAt: 1_765_802_000_000
  },
  {
    docId: 'doc-proj-spec',
    collectionId: 'col-proj-api',
    lineageId: 'lin-proj-api',
    title: 'Alpha Endpoint Contract',
    version: 'v1.0',
    status: 'active',
    effectiveFrom: '2026-07-01',
    changeSummary: 'Contract for /workspace/alpha service.',
    accessTier: 'confidential',
    sourceUri: '/workspace/alpha/spec.docx',
    fileSha256: 'c'.repeat(64),
    indexedAt: 1_765_803_000_000
  }
];

const sampleAccounts: ProviderCredentialStatus[] = [
  {
    provider: 'openai-compat',
    providerId: 'openai',
    configured: true,
    source: 'vault',
    baseUrl: 'https://198.51.100.10/v1'
  },
  {
    provider: 'gemini',
    providerId: 'gemini',
    configured: true,
    source: 'vault'
  }
];

const sampleSwarmSession: SwarmSessionSnapshot = {
  swarmId: 'swarm-phase3c',
  groupId: 'grp-phase3c',
  projectId: 'proj-alpha',
  coordinatorAgentId: 'ag-coord',
  title: 'Phase 3C Secondary Panels Audit',
  goal: 'Verify modular knowledge, swarm hive, cockpit, and run details views',
  status: 'active',
  maxWorkers: 4,
  createdAt: 1_765_840_000_000,
  updatedAt: 1_765_840_090_000,
  workers: [
    {
      agentId: 'ag-w1',
      name: 'kb-eng',
      roleDirective: 'Decompose knowledge manager & embedding controls',
      modelId: 'claude-sonnet-4-5',
      state: 'done',
      workspaceMode: 'inherit',
      tokensUsed: 14_200,
      turnsCompleted: 4,
      lastBoardSeq: 2
    },
    {
      agentId: 'ag-w2',
      name: 'hive-eng',
      roleDirective: 'Modularize swarm hive SVG & replay scrubber',
      modelId: 'gpt-5',
      state: 'working',
      workspaceMode: 'worktree',
      tokensUsed: 9_800,
      turnsCompleted: 3,
      lastBoardSeq: 3
    },
    {
      agentId: 'ag-w3',
      name: 'qa-verifier',
      roleDirective: 'Run SSR and contract assertions',
      modelId: 'gemini-3-pro',
      state: 'waiting',
      workspaceMode: 'inherit',
      tokensUsed: 2_400,
      turnsCompleted: 1
    }
  ],
  boardMessages: [
    {
      seq: 1,
      authorAgentId: 'ag-coord',
      authorName: 'coordinator',
      content: '@all Begin Phase 3C secondary panel modularization.',
      mentions: ['all'],
      timestamp: 1_765_840_010_000
    },
    {
      seq: 2,
      authorAgentId: 'ag-w1',
      authorName: 'kb-eng',
      content: '@hive-eng [done] KnowledgeManagerView split complete.',
      mentions: ['hive-eng'],
      timestamp: 1_765_840_040_000
    },
    {
      seq: 3,
      authorAgentId: 'ag-w2',
      authorName: 'hive-eng',
      content: '@qa-verifier Hive graph & cockpit ready for verification.',
      mentions: ['qa-verifier'],
      timestamp: 1_765_840_080_000
    }
  ]
};

const sampleModel: ModelProfile = {
  id: 'claude-sonnet-4-5',
  displayName: 'Claude Sonnet 4.5',
  provider: 'anthropic',
  providerId: 'anthropic',
  dialect: 'anthropic-messages',
  maxContextWindow: 200_000,
  effectiveContextLimit: 128_000,
  maxOutputTokens: 8_192,
  capabilities: {
    tools: true,
    thinking: true,
    vision: true,
    promptCaching: true
  },
  pricingPerMillion: {
    input: 3,
    cacheRead: 0.3,
    cacheWrite: 3.75,
    output: 15
  }
};

const sampleStateCard: AnchoredStateCard = {
  compactionGeneration: 2,
  slot1_goalAndHardConstraintsRef: ['Preserve all public exports across Phase 3C modules'],
  slot2_architecturalConsensus: ['Keep every production module under 380 lines'],
  slot3_modifiedFilesLedger: [
    {
      path: '/workspace/apps/desktop/src/components/KnowledgeManagerView.tsx',
      symbolsChanged: ['KnowledgeManagerView'],
      changeSummary: 'Extracted embedding, ingest, and library sections'
    }
  ],
  slot4_ruledOutHypothesesAndFixes: [
    {
      issue: 'Nested borders on secondary cards',
      failedAttempt: 'Double-bordered form wrappers',
      rootCauseOrResolution: 'Switched to flat tonal surfaces with whisper hairlines'
    }
  ],
  slot5_keyUserDirectivesVerbatim: ['Use natural Run Details and Smart Context wording'],
  slot6_currentActiveFocus: 'Verify SSR output and export contracts for all 4 panels',
  slot7_pendingNextSteps: ['Run remote vitest suite']
};

const sampleTurns: InspectorTurnTelemetry[] = [
  {
    id: 'turn-1',
    projectId: 'proj-alpha',
    agentId: 'ag-main',
    turn: 1,
    modelId: 'claude-sonnet-4-5',
    estimatedInputTokens: 28_500,
    calibrationFactor: 1.012,
    effectiveContextLimit: 128_000,
    triggerThreshold: 96_000,
    cacheBreakpoints: [0, 1],
    usage: {
      inputTokens: 28_500,
      outputTokens: 1_250,
      cacheReadTokens: 22_000,
      cacheWriteTokens: 2_500,
      reasoningTokens: 400
    },
    ttftMs: 420,
    totalLatencyMs: 2_180,
    timestamp: 1_765_840_020_000
  },
  {
    id: 'turn-2',
    projectId: 'proj-alpha',
    agentId: 'ag-main',
    turn: 2,
    modelId: 'claude-sonnet-4-5',
    estimatedInputTokens: 44_200,
    calibrationFactor: 1.005,
    effectiveContextLimit: 128_000,
    triggerThreshold: 96_000,
    cacheBreakpoints: [0, 1, 2],
    usage: {
      inputTokens: 44_200,
      outputTokens: 1_840,
      cacheReadTokens: 36_000,
      cacheWriteTokens: 1_200
    },
    ttftMs: 360,
    totalLatencyMs: 1_940,
    timestamp: 1_765_840_060_000
  }
];

const sampleCompactions: InspectorCompactionRecord[] = [
  {
    id: 'cmp-1',
    projectId: 'proj-alpha',
    agentId: 'ag-main',
    beforeTokens: 98_400,
    afterTokens: 24_100,
    stateCard: sampleStateCard,
    timestamp: 1_765_840_050_000
  }
];

describe('Phase 3C Secondary Panels Modularization & UX Contracts', () => {
  it('KnowledgeManagerView exposes all 4 real Embedding modes, runtime status, and .pdf/.docx/.md/.txt import', () => {
    // Type-level verification of preserved public input interfaces
    const colInput: CreateKbCollectionInput = {
      name: 'Engineering Docs',
      scope: 'global',
      defaultTier: 'internal'
    };
    const docInput: IngestKbDocumentInput = {
      collectionId: 'col-global-arch',
      lineageId: 'lin-test',
      title: 'Test Doc',
      version: 'v1.0',
      effectiveFrom: '2026-08-01',
      accessTier: 'internal',
      sourceUri: '/workspace/docs/test.md',
      content: '# Hello'
    };
    const fileInput: IngestKbFileInput = {
      collectionId: 'col-global-arch',
      fileName: 'architecture.pdf',
      filePath: '/workspace/docs/architecture.pdf',
      lineageId: 'lin-arch',
      title: 'Architecture Spec',
      version: 'v1.0',
      effectiveFrom: '2026-08-01',
      accessTier: 'internal'
    };
    expect(colInput.scope).toBe('global');
    expect(docInput.version).toBe('v1.0');
    expect(fileInput.fileName).toBe('architecture.pdf');

    // Pure helpers check
    expect(getFileExtension('Handbook.DOCX')).toBe('.docx');
    expect(isSupportedDocFile('spec.pdf')).toBe(true);
    expect(isSupportedDocFile('notes.docx')).toBe(true);
    expect(isSupportedDocFile('readme.md')).toBe(true);
    expect(isSupportedDocFile('summary.txt')).toBe(true);
    expect(isSupportedDocFile('archive.exe')).toBe(false);
    expect(bumpRevisionVersion('v1.2')).toBe('v1.3');
    expect(groupDocumentsByLineage(sampleDocuments)).toHaveLength(2);

    const stagedPdf = stagePickedKbFile(
      {
        path: '/workspace/docs/spec.pdf',
        fileName: 'spec.pdf',
        sizeBytes: 20480,
        isBinary: true
      },
      'en'
    );
    expect(stagedPdf.error).toBeUndefined();
    expect(stagedPdf.stagedFile?.isEngineExtracted).toBe(true);
    expect(stagedPdf.suggestedTitle).toBe('spec');

    const embeddingConfig: EmbeddingProviderConfig = {
      mode: 'openai-compat',
      baseUrl: 'https://198.51.100.10/v1',
      model: 'text-embedding-3-small',
      credentialProviderId: 'openai'
    };
    const activeStatus: KbEmbeddingActiveStatus = {
      activeMode: 'openai-compat',
      modelId: 'text-embedding-3-small',
      dimensions: 1536,
      configured: true,
      baseUrl: 'https://198.51.100.10/v1'
    };
    expect(formatEmbeddingStatusBadge(activeStatus, true)).toBe(
      'OpenAI · text-embedding-3-small · 1536d'
    );
    expect(isEmbeddingFallbackActive('openai-compat', activeStatus)).toBe(false);

    const fallbackStatus: KbEmbeddingActiveStatus = {
      activeMode: 'hash',
      modelId: 'local-hash-256',
      dimensions: 256,
      configured: false
    };
    expect(isEmbeddingFallbackActive('openai-compat', fallbackStatus)).toBe(true);

    const globalProps: KnowledgeManagerViewProps = {
      locale: 'zh-CN',
      scopeMode: 'global',
      collections: sampleCollections,
      documents: sampleDocuments,
      embeddingConfig,
      embeddingStatus: activeStatus,
      providerAccounts: sampleAccounts,
      onInspectDocument: noop,
      onCreateCollection: asyncNoop,
      onIngestDocument: asyncNoop,
      onIngestFile: asyncNoop,
      onUpdateEmbeddingConfig: asyncNoop,
      onDeleteDocument: asyncNoop
    };

    const zhGlobalHtml = renderToStaticMarkup(createElement(KnowledgeManagerView, globalProps));
    expect(zhGlobalHtml).toContain('data-testid="kb-embedding-config-section"');
    expect(zhGlobalHtml).toContain('data-embedding-mode-option="auto"');
    expect(zhGlobalHtml).toContain('data-embedding-mode-option="openai-compat"');
    expect(zhGlobalHtml).toContain('data-embedding-mode-option="gemini"');
    expect(zhGlobalHtml).toContain('data-embedding-mode-option="hash"');
    expect(zhGlobalHtml).toContain('data-testid="kb-embedding-status-pill"');
    expect(zhGlobalHtml).toContain('OpenAI · text-embedding-3-small · 1536d');
    expect(zhGlobalHtml).toContain('data-testid="kb-embedding-remote-fields"');
    expect(zhGlobalHtml).toContain('https://198.51.100.10/v1');

    // File ingest section with .pdf / .docx / .md / .txt support
    expect(zhGlobalHtml).toContain('data-testid="kb-file-ingest-section"');
    expect(zhGlobalHtml).toContain('.pdf,.docx,.md,.markdown,.txt');
    expect(zhGlobalHtml).toContain('.pdf · .docx · .md · .txt');
    expect(zhGlobalHtml).toContain('Architecture Runbooks');
    expect(zhGlobalHtml).toContain('API Security Policy');
    expect(zhGlobalHtml).not.toContain('Alpha Endpoint Contract');
    expect(zhGlobalHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);

    // Fallback warning surfaces cleanly when remote mode falls back to hash
    const fallbackHtml = renderToStaticMarkup(
      createElement(KnowledgeManagerView, {
        ...globalProps,
        locale: 'en',
        embeddingStatus: fallbackStatus
      })
    );
    expect(fallbackHtml).toContain('data-testid="kb-embedding-fallback-warning"');
    expect(fallbackHtml).toContain('Local Hash · 256d');
    expect(fallbackHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);

    // Project scope hides global embedding config and filters to project collections/docs
    const projectHtml = renderToStaticMarkup(
      createElement(KnowledgeManagerView, {
        locale: 'en',
        scopeMode: 'project',
        projectId: 'proj-alpha',
        collections: sampleCollections,
        documents: sampleDocuments,
        onInspectDocument: noop,
        onIngestFile: asyncNoop
      })
    );
    expect(projectHtml).not.toContain('data-testid="kb-embedding-config-section"');
    expect(projectHtml).toContain('data-testid="kb-file-ingest-section"');
    expect(projectHtml).toContain('Project API Specs');
    expect(projectHtml).toContain('Alpha Endpoint Contract');
    expect(projectHtml).not.toContain('API Security Policy');
    expect(projectHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);
  });

  it('SwarmHiveGraph preserves all 7 public exports, deterministic hex/snapshot math, and SSR topology render', () => {
    const pts = computeSwarmHiveHexPoints(120, 80, 44).split(' ');
    expect(pts).toHaveLength(6);
    expect(computeSwarmHiveHexPoints(120, 80, 44)).toBe(computeSwarmHiveHexPoints(120, 80, 44));

    const snap0: SwarmHiveStepSnapshot = buildSwarmHiveStepSnapshot(sampleSwarmSession, 0);
    expect(snap0.isLive).toBe(false);
    expect(snap0.activeSenderId).toBe('coordinator');
    expect(snap0.activeRecipientIds).toEqual(['ag-w1', 'ag-w2', 'ag-w3']);
    const sentEdges0: SwarmHiveEdge[] = snap0.edges.filter((e) => e.kind === 'sent');
    expect(sentEdges0).toHaveLength(3);

    const snap1 = buildSwarmHiveStepSnapshot(sampleSwarmSession, 1);
    expect(snap1.doneWorkerCount).toBe(1);
    const doneNode: SwarmHiveNode | undefined = snap1.nodes.find((n) => n.id === 'ag-w1');
    expect(doneNode?.state).toBe('done');
    expect(snap1.edges).toContainEqual({
      id: 'sent:ag-w1->ag-w2',
      fromId: 'ag-w1',
      toId: 'ag-w2',
      kind: 'sent'
    });

    const snapLive = buildSwarmHiveStepSnapshot(sampleSwarmSession, 99);
    expect(snapLive.isLive).toBe(true);
    expect(snapLive.stepIndex).toBe(2);
    expect(snapLive.nodes).toHaveLength(4);
    expect(snapLive.edges).toContainEqual({
      id: 'sent:ag-w2->ag-w3',
      fromId: 'ag-w2',
      toId: 'ag-w3',
      kind: 'sent'
    });

    const graphProps: SwarmHiveGraphProps = {
      session: sampleSwarmSession,
      locale: 'zh-CN',
      onSelectWorker: noop
    };
    const zhHtml = renderToStaticMarkup(createElement(SwarmHiveGraph, graphProps));
    expect(zhHtml).toContain('data-testid="swarm-hive-graph"');
    expect(zhHtml).toContain('<svg');
    expect(zhHtml).toContain('<polygon');
    expect(zhHtml).toContain('data-hive-node="coordinator"');
    expect(zhHtml).toContain('data-hive-node="ag-w1"');
    expect(zhHtml).toContain('data-hive-edge="sent"');
    expect(zhHtml).toContain('已完成');
    expect(zhHtml).toContain('刚发送');
    expect(zhHtml).toContain('等待中');
    expect(zhHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);

    const enHtml = renderToStaticMarkup(
      createElement(SwarmHiveGraph, { ...graphProps, locale: 'en' })
    );
    expect(enHtml).toContain('Tasks done');
    expect(enHtml).toContain('Message just sent');
    expect(enHtml).toContain('Waiting on');
    expect(enHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);
  });

  it('SwarmCockpit renders clean flat empty and active overview views with zero nested border boxes', () => {
    const emptyProps: SwarmCockpitProps = {
      locale: 'zh-CN',
      workerMessagesByAgent: {},
      onRefreshSwarm: noop,
      onStopSwarm: noop,
      onLoadWorkerMessages: async () => [],
      onOpenCitation: noop
    };
    const emptyHtml = renderToStaticMarkup(createElement(SwarmCockpit, emptyProps));
    expect(emptyHtml).toContain('data-testid="swarm-cockpit-empty"');
    expect(emptyHtml).toContain('/swarm');
    expect(emptyHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);

    for (const locale of ['zh-CN', 'en'] as const) {
      const activeHtml = renderToStaticMarkup(
        createElement(SwarmCockpit, {
          ...emptyProps,
          locale,
          swarmSession: sampleSwarmSession
        })
      );
      expect(activeHtml).toContain('data-testid="swarm-cockpit"');
      expect(activeHtml).toContain('data-testid="swarm-overview-tab"');
      expect(activeHtml).toContain('data-swarm-tab="overview"');
      expect(activeHtml).toContain('data-swarm-tab="board"');
      expect(activeHtml).toContain('data-swarm-tab="members"');
      expect(activeHtml).toContain('data-swarm-tab="graph"');
      expect(activeHtml).toContain(sampleSwarmSession.title);
      expect(activeHtml).toContain(sampleSwarmSession.goal);
      expect(activeHtml).toContain('kb-eng');
      expect(activeHtml).toContain('hive-eng');
      expect(activeHtml).toContain(locale === 'zh-CN' ? '独立分支工作区' : 'Isolated Branch');
      // Zero nested bordered cards
      expect(activeHtml).not.toContain('border border-');
      expect(activeHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);
    }

    // Verify decomposed Board, Members, and WorkerTranscript sub-views directly
    const boardHtml = renderToStaticMarkup(
      createElement(SwarmBoardTab, { locale: 'en', entries: sampleSwarmSession.boardMessages })
    );
    expect(boardHtml).toContain('data-testid="swarm-board-tab"');
    expect(boardHtml).toContain('@hive-eng');
    expect(boardHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);

    const membersHtml = renderToStaticMarkup(
      createElement(SwarmMembersTab, {
        locale: 'zh-CN',
        workers: sampleSwarmSession.workers,
        onSelectWorker: noop
      })
    );
    expect(membersHtml).toContain('data-testid="swarm-members-tab"');
    expect(membersHtml).toContain('独立分支工作区');
    expect(membersHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);

    const worker = sampleSwarmSession.workers[0]!;
    const transcriptHtml = renderToStaticMarkup(
      createElement(WorkerTranscriptView, {
        locale: 'en',
        worker,
        messages: [
          {
            id: 'msg-w1',
            agentId: worker.agentId,
            projectId: 'proj-alpha',
            role: 'assistant',
            turn: 1,
            text: 'Completed modular split of KnowledgeManagerView.',
            createdAt: 1_765_840_040_000
          }
        ],
        loading: false,
        onBack: noop,
        onRefresh: noop,
        onOpenCitation: noop
      })
    );
    expect(transcriptHtml).toContain('data-testid="swarm-worker-transcript"');
    expect(transcriptHtml).toContain('Completed modular split of KnowledgeManagerView.');
    expect(transcriptHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);
  });

  it('HarnessInspectorDrawer renders natural Run Details & Smart Context copy with zero forbidden jargon', () => {
    const baseProps: HarnessInspectorDrawerProps = {
      locale: 'zh-CN',
      turns: sampleTurns,
      selectedTurnId: 'turn-2',
      compactions: sampleCompactions,
      activeModel: sampleModel,
      onSelectTurn: noop,
      onClose: noop,
      embedded: false
    };

    const zhHtml = renderToStaticMarkup(createElement(HarnessInspectorDrawer, baseProps));
    expect(zhHtml).toContain('data-testid="run-details-drawer"');
    expect(zhHtml).toContain('<aside');
    expect(zhHtml).toContain('运行详情');
    expect(zhHtml).toContain('智能上下文');
    expect(zhHtml).toContain('data-testid="inspector-smart-context-section"');
    expect(zhHtml).toContain('data-testid="inspector-compaction-history-section"');
    expect(zhHtml).toContain('role="progressbar"');
    expect(zhHtml).toContain('Preserve all public exports across Phase 3C modules');
    expect(zhHtml).not.toContain('Harness 检查器');
    expect(zhHtml).not.toContain('甜蜜点');
    expect(zhHtml).not.toContain('Sweet Spot');
    expect(zhHtml).not.toContain('守护进程');
    expect(zhHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);

    const enHtml = renderToStaticMarkup(
      createElement(HarnessInspectorDrawer, {
        ...baseProps,
        locale: 'en',
        embedded: true
      })
    );
    expect(enHtml).toContain('data-testid="run-details-drawer"');
    expect(enHtml).not.toContain('<aside');
    expect(enHtml).toContain('Smart Context');
    expect(enHtml).toContain('Run Details');
    expect(enHtml).not.toContain('Harness 检查器');
    expect(enHtml).not.toContain('甜蜜点');
    expect(enHtml).not.toContain('Sweet Spot');
    expect(enHtml).not.toContain('守护进程');
    expect(enHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);

    // Token usage, cache hit rate & cost breakdown section
    const selectedTurn = sampleTurns[0]!;
    const cacheMetrics = computeCacheHitMetrics(selectedTurn.usage!, selectedTurn.ttftMs);
    const turnCost = computeTurnEstimatedCost(selectedTurn.usage, sampleModel.pricingPerMillion);
    const sessionCost = computeSessionEstimatedCost(sampleTurns, sampleModel);
    const tokenCostHtml = renderToStaticMarkup(
      createElement(TokenUsageAndCostSection, {
        locale: 'en',
        selectedTurn,
        cacheMetrics,
        turnCost,
        sessionCost,
        isVisible: true
      })
    );
    expect(tokenCostHtml).toContain('data-testid="inspector-token-cost-section"');
    expect(tokenCostHtml).toContain('data-testid="inspector-turn-cost"');
    expect(tokenCostHtml).toContain('data-testid="inspector-session-cost"');
    expect(tokenCostHtml).toContain(`${cacheMetrics.cacheHitPercent}%`);
    expect(tokenCostHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);

    // Empty state renders cleanly without forbidden jargon
    const emptyHtml = renderToStaticMarkup(
      createElement(HarnessInspectorDrawer, {
        ...baseProps,
        turns: [],
        compactions: [],
        embedded: true
      })
    );
    expect(emptyHtml).toContain('当前对话还没有模型调用记录');
    expect(emptyHtml).not.toMatch(FORBIDDEN_JARGON_REGEX);
  });
});
